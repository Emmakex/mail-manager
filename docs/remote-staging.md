# Loopback HTTP staging

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

Run the shared MCP factory through the official Node adapter. This is a private local staging listener, not a production remote connector. It binds only to 127.0.0.1. No public reverse proxy configuration, external OAuth server or ChatGPT registration is included. Only mailbox listing and connectivity probes are exposed; send capability is absent.

On a private authorized host, provision a cryptographically random staging token of at least 32 bytes (base64url) through an owner-only secret store. Set MAIL_MANAGER_STAGING_TOKEN and optionally MAIL_MANAGER_HTTP_PORT (default 18765), then npm run start:http. Do not put the token in public files, chat, shell history, URL, CI logs or command-line arguments. Keep all real mailbox configuration outside the source tree. No remote ingress without a separate authorization review.

GET /health gives minimal process status. /mcp requires the exact bearer credential for every request; Host restricted to loopback, browser Origin rejected, POST length limited, no write tools. This token is only for local staging or an authorized private tunnel, not the final ChatGPT authentication mechanism.

Before public access: lock dependencies and check licenses/vulnerabilities; select a dedicated service identity and unused port; configure verified HTTPS endpoint and proper OAuth token validation (issuer, audience, scopes, expiry, revocation) compatible with ChatGPT; verify auth challenges, per-tool authorization, rate limiting, audit logs, negative integration tests, and explicit owner deployment authorization. No production SMTP until approval and receipt controls are certified. The existing Gmail connection remains external to this process.
