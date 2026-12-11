# Phase 2 — status-only OAuth resource lab

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

Candidate adapted from Social Media Manager's resource policy and introspection patterns to Mail Manager's existing MCP SDK v2. No dependency changes, new service, listener entry point, real issuer credentials, public routing or production configuration.

The only tool is mail_get_status. The lab does not import the existing mailbox factory and does not expose approval or SMTP even if the caller tries the old tool name. Every MCP request revalidates a token through the injected trusted introspection adapter; no cached allow decision. Strict single audience, exact issuer, owner subject and client_id, active flag, expiry, optional nbf and exact mail:read scope. The expected client_id claim must be confirmed against real Keycloak introspection; no fallback to another claim without review. The introspection client's own credentials are distinct from the ChatGPT OAuth client. The fixed HTTPS endpoint comes from trusted operator configuration; no caller-supplied URLs.

The HTTP lab accepts loopback only, checks exact Host, rejects Origin and duplicate Authorization, and publishes resource metadata. It uses the existing official SDK adapter and bounded requests. Tests include synthetic claims, adapter failures, real loopback MCP initialize/list/call and revocation. No actual issuer or ChatGPT login is certified by these tests. The status tool is read-only and has no access to CRM, SQLite or account data.

Next: validate live discovery from phase 1; create a separate private Mail Manager realm/client candidate with exact callback, PKCE S256, restricted issuer and resource-bound claims. Verify actual issuer discovery, token exchange, refresh, revocation and ui_locales; then connect through a dedicated narrow gateway, including tool-level OAuth metadata compatibility with SDK v2. Do not mount the public route or reuse Social Media Manager credentials. No send capability until independent owner web review and internal recipient certification.
