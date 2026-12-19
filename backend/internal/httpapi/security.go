package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

const (
	appContentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
	maxLoginBodyBytes        = 4 * 1024
)

func applySecurityHeaders(w http.ResponseWriter, isAPI bool) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	if !isAPI {
		h.Set("Content-Security-Policy", appContentSecurityPolicy)
	}
}

func isMutatingMethod(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

func canonicalHostPort(scheme, hostport string) string {
	h := strings.ToLower(strings.TrimSpace(hostport))
	if h == "" {
		return ""
	}
	host, port, err := net.SplitHostPort(h)
	if err != nil {
		if strings.HasPrefix(h, "[") && strings.HasSuffix(h, "]") {
			return h
		}
		if strings.Contains(h, ":") {
			return "[" + h + "]"
		}
		return h
	}
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		if strings.Contains(host, ":") {
			return "[" + host + "]"
		}
		return host
	}
	return net.JoinHostPort(host, port)
}

func isLoopbackHostOnly(hostport string) bool {
	h := strings.ToLower(strings.TrimSpace(hostport))
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	h = strings.Trim(h, "[]")
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

func isSameOriginHeader(rawURL string, r *http.Request, allowDevLoopback bool) bool {
	return isSameOriginHeaderForSecure(rawURL, r, allowDevLoopback, auth.IsSecureRequest(r))
}

func isSameOriginHeaderForSecure(rawURL string, r *http.Request, allowDevLoopback, expectedSecure bool) bool {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	expectedScheme := "http"
	if expectedSecure {
		expectedScheme = "https"
	}
	if scheme != expectedScheme {
		return false
	}
	originHost := canonicalHostPort(scheme, u.Host)
	reqHost := canonicalHostPort(expectedScheme, r.Host)
	if originHost != "" && originHost == reqHost {
		return true
	}
	if allowDevLoopback && scheme == "http" && isLoopbackHostOnly(originHost) && isLoopbackHostOnly(reqHost) {
		return true
	}
	return false
}

func isJSONContentType(ct string) bool {
	mediaType, _, err := mime.ParseMediaType(ct)
	if err != nil {
		return false
	}
	return strings.EqualFold(mediaType, "application/json")
}

func isZipUploadContentType(ct string) bool {
	mediaType, _, err := mime.ParseMediaType(ct)
	if err != nil {
		return false
	}
	return strings.EqualFold(mediaType, "application/zip") ||
		strings.EqualFold(mediaType, "application/x-zip-compressed") ||
		strings.EqualFold(mediaType, "application/octet-stream")
}

// enforceAPICSRF blocks cross-origin and sibling-subdomain (*.example.com) state-changing browser requests.
func (a *App) enforceAPICSRF(w http.ResponseWriter, r *http.Request) bool {
	if !isMutatingMethod(r.Method) {
		return true
	}
	// Reject simple cross-site/form Content-Types (e.g. text/plain, form-urlencoded) on all mutating API calls.
	if ct := strings.TrimSpace(r.Header.Get("Content-Type")); ct != "" {
		if r.URL.Path == "/api/boards/import-zip" {
			if !isZipUploadContentType(ct) {
				writeJSON(w, r, http.StatusUnsupportedMediaType, map[string]string{"error": "Content-Type must be application/zip"})
				return false
			}
		} else if !isJSONContentType(ct) {
			writeJSON(w, r, http.StatusUnsupportedMediaType, map[string]string{"error": "Content-Type must be application/json"})
			return false
		}
	}

	// Browser Fetch Metadata: reject cross-site AND same-site (sibling subdomain) requests.
	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs != "" {
		if sfs != "same-origin" && sfs != "none" {
			writeJSON(w, r, http.StatusForbidden, map[string]string{"error": "Cross-origin request blocked"})
			return false
		}
	}

	allowDevLoopback := !a.currentAuthCfg().Enabled
	expectedSecure := a.isSecureRequest(r)
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		if !isSameOriginHeaderForSecure(origin, r, allowDevLoopback, expectedSecure) {
			writeJSON(w, r, http.StatusForbidden, map[string]string{"error": "Cross-origin request blocked"})
			return false
		}
		return true
	}

	// Fallback for browsers omitting Origin on mutating requests carrying session cookies.
	if ref := strings.TrimSpace(r.Header.Get("Referer")); ref != "" {
		if auth.ParseCookieHeader(r.Header.Get("Cookie"), auth.CookieName) != "" {
			if !isSameOriginHeaderForSecure(ref, r, allowDevLoopback, expectedSecure) {
				writeJSON(w, r, http.StatusForbidden, map[string]string{"error": "Cross-origin request blocked"})
				return false
			}
		}
	}
	return true
}

func decodeJSONBody(w http.ResponseWriter, r *http.Request, dst any, disallowUnknown, allowEmpty bool) (int, string) {
	return decodeJSONBodyWithLimit(w, r, dst, disallowUnknown, allowEmpty, maxBodyBytes)
}

func decodeJSONBodyWithLimit(w http.ResponseWriter, r *http.Request, dst any, disallowUnknown, allowEmpty bool, limit int64) (int, string) {
	ct := strings.TrimSpace(r.Header.Get("Content-Type"))
	if ct != "" {
		if !isJSONContentType(ct) {
			return http.StatusUnsupportedMediaType, "Content-Type must be application/json"
		}
	} else if !allowEmpty {
		return http.StatusUnsupportedMediaType, "Content-Type must be application/json"
	} else if r.ContentLength > 0 {
		return http.StatusUnsupportedMediaType, "Content-Type must be application/json"
	} else if r.ContentLength == 0 || r.Body == nil {
		return 0, ""
	} else {
		// Transfer-Encoding: chunked (ContentLength == -1): probe 1 byte to block non-empty body without Content-Type.
		var probe [1]byte
		n, err := io.ReadFull(r.Body, probe[:])
		if n > 0 {
			return http.StatusUnsupportedMediaType, "Content-Type must be application/json"
		}
		if errors.Is(err, io.EOF) {
			return 0, ""
		}
		return http.StatusBadRequest, "Invalid JSON payload"
	}

	r.Body = http.MaxBytesReader(w, r.Body, limit)
	dec := json.NewDecoder(r.Body)
	if disallowUnknown {
		dec.DisallowUnknownFields()
	}
	err := dec.Decode(dst)
	if err != nil {
		if errors.Is(err, io.EOF) {
			if allowEmpty {
				return 0, ""
			}
			return http.StatusBadRequest, "Request body is required"
		}
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return http.StatusRequestEntityTooLarge, "Payload too large"
		}
		return http.StatusBadRequest, "Invalid JSON payload"
	}
	// Reject trailing garbage tokens after the root JSON document.
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return http.StatusBadRequest, "Invalid JSON payload"
	}
	return 0, ""
}
