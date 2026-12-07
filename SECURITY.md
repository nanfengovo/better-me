# Security Policy

## Local-First Security Architecture

BetterMe is designed as a local-first desktop and workstation application:

- **Credential Storage**: OAuth tokens and source PATs are encrypted via OS-backed secret stores (`CredentialEncryption` in `@better-me/agent-contracts`: macOS Keychain, Windows DPAPI, Linux `libsecret`, or Electron `safeStorage`). Plaintext or Electron `basic_text` fallbacks are explicitly rejected.
- **No Silent Billing Fallback**: ChatGPT subscription-plan mode never falls back silently to paid API keys.
- **Loopback & Origin Isolation**: Local Agent Host and Job Service bind to `127.0.0.1`, enforce strict `Origin` allowlists and per-owner bearer token authentication, and set `Cache-Control: no-store` on credential/session routes.
- **No Telemetry or Personal Data Exfiltration**: User resumes, fact stores, and career artifacts remain local unless explicitly submitted to a user-configured model endpoint.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security issues privately through GitHub Security Advisories on `nanfengovo/better-me` (or contact the repository maintainers directly) with:

1. A clear description of the vulnerability and affected component/file path.
2. Steps to reproduce or a minimal proof of concept.
3. Potential impact (e.g., credential exposure, origin bypass, XSS, or path traversal).

We will acknowledge receipt promptly and coordinate a fix before public disclosure.
