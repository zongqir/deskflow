package auth

import (
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

const DefaultMaxRateLimitRecords = 4096

func stripHostPort(addr string) string {
	host := strings.TrimSpace(addr)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if strings.HasPrefix(strings.ToLower(host), "::ffff:") {
		host = host[len("::ffff:"):]
	}
	return host
}

func normalizeIP(raw string) string {
	host := stripHostPort(raw)
	if host == "" {
		return ""
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return ""
	}
	return ip.String()
}

// ParseTrustedProxies parses comma-separated IP addresses or CIDRs.
// Returns nil when unset so callers fall back to default loopback + RFC1918 trust.
// Returns a non-nil slice when raw is non-empty (fail-closed if all entries are invalid).
func ParseTrustedProxies(raw string) []*net.IPNet {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	out := make([]*net.IPNet, 0)
	for _, item := range strings.Split(trimmed, ",") {
		entry := strings.Trim(strings.TrimSpace(item), "[]")
		if entry == "" {
			continue
		}
		if strings.Contains(entry, "/") {
			if _, ipNet, err := net.ParseCIDR(entry); err == nil && ipNet != nil {
				out = append(out, ipNet)
			}
			continue
		}
		ip := net.ParseIP(entry)
		if ip == nil {
			continue
		}
		if v4 := ip.To4(); v4 != nil {
			out = append(out, &net.IPNet{IP: v4, Mask: net.CIDRMask(32, 32)})
		} else {
			out = append(out, &net.IPNet{IP: ip, Mask: net.CIDRMask(128, 128)})
		}
	}
	return out
}

func isLoopbackAddress(addr string) bool {
	host := stripHostPort(addr)
	ip := net.ParseIP(host)
	if ip == nil {
		return host == "127.0.0.1" || host == "::1"
	}
	return ip.IsLoopback()
}

func isTrustedProxyAddressWithList(addr string, custom []*net.IPNet) bool {
	host := stripHostPort(addr)
	ip := net.ParseIP(host)
	if custom != nil {
		if ip == nil {
			return false
		}
		for _, ipNet := range custom {
			if ipNet.Contains(ip) {
				return true
			}
		}
		return false
	}
	if ip == nil {
		return host == "127.0.0.1" || host == "::1"
	}
	if ip.IsLoopback() {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 10 || (v4[0] == 192 && v4[1] == 168) || (v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31) {
			return true
		}
	}
	return false
}

// IsSecureRequestForConfig reports whether the request arrived over HTTPS (or via a trusted reverse proxy signaling HTTPS).
func IsSecureRequestForConfig(r *http.Request, cfg Config) bool {
	if r.TLS != nil {
		return true
	}
	remote := r.RemoteAddr
	if remote != "" && !isTrustedProxyAddressWithList(remote, cfg.TrustedProxies) {
		return false
	}
	lastProto := ""
	for _, hdr := range r.Header.Values("X-Forwarded-Proto") {
		for _, part := range strings.Split(hdr, ",") {
			if p := strings.ToLower(strings.TrimSpace(part)); p != "" {
				lastProto = p
			}
		}
	}
	return lastProto == "https"
}

// IsSecureRequest reports whether the request arrived over HTTPS using default proxy trust boundaries.
func IsSecureRequest(r *http.Request) bool {
	return IsSecureRequestForConfig(r, Config{})
}

// GetClientIP extracts the effective client IP while enforcing proxy trust boundaries:
//   - CF-Connecting-IP is ONLY honored from loopback (where host-network cloudflared connects),
//     and only when unambiguous (single header value without commas),
//     preventing header spoofing through non-Cloudflare reverse proxies such as Caddy (:14321).
//   - Untrusted X-Real-IP is ignored because Caddy does not strip client-supplied X-Real-IP.
//   - All X-Forwarded-For header lines are parsed in order right-to-left skipping trusted proxy hops.
func GetClientIP(r *http.Request) string {
	return getClientIP(r, true, nil)
}

func GetClientIPWithConfig(r *http.Request, trustCFHeader bool) string {
	return getClientIP(r, trustCFHeader, nil)
}

func GetClientIPForConfig(r *http.Request, cfg Config) string {
	return getClientIP(r, !cfg.DisableCFHeader, cfg.TrustedProxies)
}

func getClientIP(r *http.Request, trustCFHeader bool, trustedProxies []*net.IPNet) string {
	remote := stripHostPort(r.RemoteAddr)
	if remote == "" {
		remote = "127.0.0.1"
	}
	if trustCFHeader && isLoopbackAddress(remote) {
		var cfVals []string
		for _, hdr := range r.Header.Values("CF-Connecting-IP") {
			if v := strings.TrimSpace(hdr); v != "" {
				cfVals = append(cfVals, v)
			}
		}
		if len(cfVals) == 1 && !strings.Contains(cfVals[0], ",") {
			if cfIP := normalizeIP(cfVals[0]); cfIP != "" {
				return cfIP
			}
		}
	}
	if isTrustedProxyAddressWithList(remote, trustedProxies) {
		var hops []string
		for _, hdr := range r.Header.Values("X-Forwarded-For") {
			for _, p := range strings.Split(hdr, ",") {
				if ip := normalizeIP(p); ip != "" {
					hops = append(hops, ip)
				}
			}
		}
		for i := len(hops) - 1; i >= 0; i-- {
			if !isTrustedProxyAddressWithList(hops[i], trustedProxies) {
				return hops[i]
			}
		}
		if len(hops) > 0 {
			return hops[len(hops)-1]
		}
	}
	if norm := normalizeIP(remote); norm != "" {
		return norm
	}
	return remote
}

type failRecord struct {
	fails       int
	firstFailAt time.Time
	lastFailAt  time.Time
	lockedUntil time.Time
}

type LoginRateLimiter struct {
	mu         sync.Mutex
	records    map[string]*failRecord
	maxFails   int
	maxRecords int
	window     time.Duration
	lock       time.Duration
}

func NewLoginRateLimiter(maxFails int, window, lock time.Duration) *LoginRateLimiter {
	return NewLoginRateLimiterWithCap(maxFails, window, lock, DefaultMaxRateLimitRecords)
}

func NewLoginRateLimiterWithCap(maxFails int, window, lock time.Duration, maxRecords int) *LoginRateLimiter {
	if maxFails <= 0 {
		maxFails = 10
	}
	if window <= 0 {
		window = 15 * time.Minute
	}
	if lock <= 0 {
		lock = 15 * time.Minute
	}
	if maxRecords <= 0 {
		maxRecords = DefaultMaxRateLimitRecords
	}
	return &LoginRateLimiter{
		records:    make(map[string]*failRecord),
		maxFails:   maxFails,
		maxRecords: maxRecords,
		window:     window,
		lock:       lock,
	}
}

func (l *LoginRateLimiter) Check(ip string, now time.Time) (bool, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	rec, ok := l.records[ip]
	if !ok {
		return true, 0
	}
	if rec.lockedUntil.After(now) {
		sec := int((rec.lockedUntil.Sub(now) + time.Second - 1) / time.Second)
		if sec < 1 {
			sec = 1
		}
		return false, sec
	}
	if now.Sub(rec.firstFailAt) > l.window {
		delete(l.records, ip)
	}
	return true, 0
}

func (l *LoginRateLimiter) evictOverflowLocked(now time.Time) {
	if len(l.records) < l.maxRecords {
		return
	}
	for k, v := range l.records {
		if !v.lockedUntil.After(now) && now.Sub(v.firstFailAt) > l.window {
			delete(l.records, k)
		}
	}
	if len(l.records) < l.maxRecords {
		return
	}

	// Evict oldest unlocked entries first so an attacker flooding fake IPs can NEVER wipe active lockouts.
	type candidate struct {
		key string
		at  time.Time
	}
	unlocked := make([]candidate, 0, len(l.records))
	for k, v := range l.records {
		if !v.lockedUntil.After(now) {
			unlocked = append(unlocked, candidate{key: k, at: v.lastFailAt})
		}
	}
	targetFree := l.maxRecords / 8
	if targetFree < 1 {
		targetFree = 1
	}
	need := len(l.records) - l.maxRecords + targetFree
	if len(unlocked) > 0 {
		sort.Slice(unlocked, func(i, j int) bool { return unlocked[i].at.Before(unlocked[j].at) })
		for i := 0; i < len(unlocked) && need > 0; i++ {
			delete(l.records, unlocked[i].key)
			need--
		}
	}
	if len(l.records) < l.maxRecords {
		return
	}

	// Extreme fallback: every tracked IP is actively locked. Evict only the soonest-to-expire entries, never wiping all.
	locked := make([]candidate, 0, len(l.records))
	for k, v := range l.records {
		locked = append(locked, candidate{key: k, at: v.lockedUntil})
	}
	sort.Slice(locked, func(i, j int) bool { return locked[i].at.Before(locked[j].at) })
	overflow := len(l.records) - l.maxRecords + 1
	for i := 0; i < len(locked) && i < overflow; i++ {
		delete(l.records, locked[i].key)
	}
}

func (l *LoginRateLimiter) RecordFailure(ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	cur, ok := l.records[ip]
	if ok && now.Sub(cur.firstFailAt) <= l.window {
		cur.fails++
		cur.lastFailAt = now
		if cur.fails >= l.maxFails {
			cur.lockedUntil = now.Add(l.lock)
		}
		return
	}
	if !ok {
		l.evictOverflowLocked(now)
	}
	rec := &failRecord{fails: 1, firstFailAt: now, lastFailAt: now}
	if rec.fails >= l.maxFails {
		rec.lockedUntil = now.Add(l.lock)
	}
	l.records[ip] = rec
}

func (l *LoginRateLimiter) Clear(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.records, ip)
}
