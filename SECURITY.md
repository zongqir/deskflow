# Security Policy

## Reporting a Vulnerability

Please do **not** open a public issue for security vulnerabilities.

Instead, report privately via [GitHub Security Advisories](https://github.com/zongqir/deskflow/security/advisories/new) with:
- A concise description of the issue and potential impact
- Reproduction steps or a minimal proof of concept
- Affected version / commit and deployment mode (Docker, single binary, or standalone Pages)

You can expect an acknowledgment within 72 hours.

## Security Design Highlights

- **HTML sanitization**: dual allowlist sanitizers on both frontend (`dompurify`) and Go backend (`bluemonday` + `golang.org/x/net/html` AST filtering).
- **Authentication**: no open public sign-up; salted `scrypt` password hashes, password-fingerprint session revocation, HMAC-SHA256 `HttpOnly` cookies, SHA-256 hashed Bearer API tokens (zero plaintext at rest), and per-IP login rate limiting.
- **Fail-closed env reload**: deleting, emptying, or corrupting `AUTH_USERS` after startup never downgrades authentication to open mode.
- **Same-origin CSRF & path traversal defense**: mutating API requests enforce same-origin checks (blocking sibling subdomains); path traversal is rejected with `403` before `ServeMux` normalization.
