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
	return strings.TrimPrefix(host, "::ffff:")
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

func isLoopbackAddress(addr string) bool {
	host := stripHostPort(addr)
	ip := net.ParseIP(host)
	if ip == nil {
		return host == "127.0.0.1" || host == "::1"
	}
	return ip.IsLoopback()
}

func isTrustedProxyAddress(addr string) bool {
	host := stripHostPort(addr)
	ip := net.ParseIP(host)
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

// IsSecureRequest reports whether the request arrived over HTTPS (or via a trusted reverse proxy signaling HTTPS).
func IsSecureRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	remote := r.RemoteAddr
	if remote != "" && !isTrustedProxyAddress(remote) {
		return false
	}
	if xfp := r.Header.Get("X-Forwarded-Proto"); xfp != "" {
		first := strings.ToLower(strings.TrimSpace(strings.Split(xfp, ",")[0]))
		if first == "https" {
			return true
		}
	}
	return false
}

// GetClientIP extracts the effective client IP while enforcing proxy trust boundaries:
//   - CF-Connecting-IP is ONLY honored from loopback (where host-network cloudflared connects),
//     preventing header spoofing through non-Cloudflare reverse proxies such as Caddy (:14321).
//   - Untrusted X-Real-IP is ignored because Caddy does not strip client-supplied X-Real-IP.
//   - X-Forwarded-For is parsed right-to-left skipping trusted proxy hops and rejecting non-IP garbage.
func GetClientIP(r *http.Request) string {
	return GetClientIPWithConfig(r, true)
}

func GetClientIPWithConfig(r *http.Request, trustCFHeader bool) string {
	remote := stripHostPort(r.RemoteAddr)
	if remote == "" {
		remote = "127.0.0.1"
	}
	if trustCFHeader && isLoopbackAddress(remote) {
		if cfIP := normalizeIP(r.Header.Get("CF-Connecting-IP")); cfIP != "" {
			return cfIP
		}
	}
	if isTrustedProxyAddress(remote) {
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			var hops []string
			for _, p := range parts {
				if ip := normalizeIP(p); ip != "" {
					hops = append(hops, ip)
				}
			}
			for i := len(hops) - 1; i >= 0; i-- {
				if !isTrustedProxyAddress(hops[i]) {
					return hops[i]
				}
			}
			if len(hops) > 0 {
				return hops[len(hops)-1]
			}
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
