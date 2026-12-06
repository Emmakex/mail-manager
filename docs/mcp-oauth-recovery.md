# MCP OAuth recovery — phase 1

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

## Baselines

Mail Manager main: 2f20f1509994b1c6de8daa0037838827616f11a3 (package 0.3.2).
Social Media Manager reference: d7b2f3ffe071b39f31aa7887a7d22a1e688203f9.

The Mail Manager HTTP implementation accepts a static bearer, returns a bare Bearer challenge and routes only /mcp (plus local health). No OAuth protected-resource metadata or authorization-server metadata is implemented there. The historic remote discovery failure is consistent with that code; the current live edge has not been measured. Remote send and approval are deliberately absent. The Drive bridge supports verified PDF retrieval but still requires independent trusted approval. Do not equate transport acceptance with delivery.

Social Media Manager's reference docs cover a dedicated confidential OAuth client with exact callback, PKCE S256, restricted issuer/audience/scopes, a narrow HTTPS gateway, bounded ui_locales compatibility, independent owner web review, and isolated file-reference/byte probes. These are patterns to adapt, not a reason to copy social credentials, identities, paths, scopes or provider-specific code.

## Phase 1: non-mutating diagnostic

Run using Node 24+ from this candidate checkout against the operator-confirmed canonical HTTPS Mail Manager endpoint (no tokens, query strings or credentials):

    node ops/check-public-mcp.ts https://mail.example.invalid/mcp/mail-manager

The example hostname is synthetic. The diagnostic sends a credential-free MCP initialize and GET requests to the path-specific and origin-level protected-resource metadata endpoints. It never follows redirects, fetches arbitrary advertised URLs, calls tools, or prints response bodies. It checks a 401 Bearer challenge with exact resource_metadata target, a matching resource URI and HTTPS authorization-server entries. A successful result only establishes this limited discovery contract, not OAuth login, issuer validation, token exchange or authenticated MCP tool availability. A failure is an observation to investigate, not proof of a specific infrastructure fault.

The offline fixtures reproduce the legacy 401/404 gap and verify a valid metadata response, mismatched resource and redirects. CI must pass before moving to the next stage.

## Migration gates (proposed 0.4.0)

1. Record sanitized live discovery, service health, edge route and deployed commit; preserve existing private service and CRM bridge. Compare known-good social connector behavior without copying secrets. Confirm actual ChatGPT connector capability.
2. Stage a distinct Mail Manager OAuth client/resource and narrow gateway with exact callback, issuer/audience/subject/scope/expiry, PKCE, refresh and revocation tests. Keep existing private bearer service isolated. First expose only a synthetic status tool. Validate actual ChatGPT login and authenticated initialize/tools/list/tools/call. No mailbox or SMTP access yet.
3. Add separately scoped mailbox read and draft tools; verify existing CRM routing, suppression and idempotency. Deny direct remote approval and direct SMTP calls. Use fixtures and an internal mailbox first.
4. Add separate owner review web flow binding sender, recipient, exact subject/body, draft digest and attachment hash with expiry and one-time approval. Protect sessions and CSRF; isolate approval writes from MCP. Existing local reviewed dispatch and ledger remain authoritative until a reviewed migration is certified.
5. Adapt host file references for PDF only after verifying actual ChatGPT attachment support. Exact allowlisted HTTPS destination, short authorization window, no redirects, bounded bytes, size and digest, magic and suitable file safety checks, private storage and retention. Keep verified Drive retrieval as fallback. No arbitrary URLs, paths or client-supplied authorization.
6. Only after explicit deployment authorization, test one internal recipient, exact MIME and single accepted receipt, rejection of missing/expired approval and replay, and CRM reconciliation. Ambiguous SMTP outcomes must not retry blindly. Roll back to existing service and CRM bridge on failure.

No production configuration, OAuth credentials, personal prospect data, CRM rows or email delivery are changed by phase 1. No new automation. No external outreach. A public status or file probe alone does not certify sending.

## Reference code

- Mail Manager: src/http-server.ts, src/remote-http.ts, docs/private-plugin-ingress.md, docs/reviewed-dispatch.md, docs/drive-reviewed-attachments.md.
- Social Media Manager: docs/chatgpt-confidential-oauth.md, docs/public-connection-runtime.md, docs/owner-review-runtime.md, src/mcp/chatgpt-file-probe.ts.
