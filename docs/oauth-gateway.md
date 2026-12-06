# Phase 4A — status-only loopback gateway

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

Prior CI 47514806804 certified the real disposable Keycloak 26.8.2 issuer, token claims, SDK status tool, refresh and revocation. This candidate keeps the same SDK and private issuer TLS backend (127.0.0.1:18445, verified localhost certificate). A new unprivileged gateway binds 127.0.0.1:18082 by default. It requires an exact owner-private realm package, does not read the ChatGPT client secret or owner password, and rejects unsafe file ownership, permissions and cross-product bindings. It imports no mailbox factory.

A narrow route table publishes path-specific protected-resource and authorization-server metadata, OIDC discovery, certificates, guarded authorization GET, login POST, token and revocation POST, bounded login assets and the status-only MCP transport. Unknown resource, alternate callback, wrong scope, unsupported grants, duplicate form keys and wrong client are rejected before forwarding. Introspection is private only. No public admin, management, other realm, registration, arbitrary upstream, owner approval, mailbox or SMTP route. The raw issuer must remain inaccessible from public networks. The gateway expects the TLS edge to preserve exact public Host; it does not trust forwarded headers. The backend port, frontend origin and certificate lifecycle must be verified on the actual host, not inferred.

CI extends the existing real issuer lab to run the same synthetic OAuth flow through the public-shaped gateway. It checks both metadata endpoints, early rejection and forbidden paths, actual status with a real token, no direct send, confidential exchange, refresh and revocation. The external HTTPS edge, browser CSS/JS and actual ChatGPT OAuth UI are not certified by a loopback HTTP test. The status tool's host-specific OAuth metadata compatibility remains to verify. No deployment, new public DNS, real account, production change or mail delivery.

Candidate runtime invocation (private operator only, after review and with a verified CA):

    node src/oauth-gateway.ts /private/mail-manager-oauth-candidate /private/issuer-ca.crt

Do not run against production before confirming the existing Mail Manager endpoint, exact connector callback, edge topology, dedicated service identity, resource/realm import, and rollback plan. No secrets or callback identifiers in Git, chat or logs. Keep current CRM and private Mail Manager services unchanged.
