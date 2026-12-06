# Phase 5A — read-only OVH preflight

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

CI 47515285888 certified the status-only gateway and real Keycloak integration at ee90c6c7fe2965203871c734d3b5f903d01c9e19. The earlier CI 47515260729 failed TypeScript checking; issuer lab passed. Explicit kind narrowing fixed the type error, not the authorization rules.

Historical operator context identifies https://mcp.kairoseth.com/mcp/mail-manager as the old HTTPS ingress. It reportedly routed to the restricted Mail Manager bearer listener on 18766; site-control also uses this public origin. This is historical, not a current deployment inspection. Keep the existing endpoint and CRM operational. Do not silently replace the route or modify the site-control service.

Run from the reviewed checkout on the authorized OVH host, as the normal operator:

    bash ops/ovh-oauth-preflight.sh

The script reads only service state, memory/disk availability, listener counts, selected container states, the private Keycloak port mapping, sanitized Caddy route match heuristics, and unauthenticated HTTPS status codes. It does not print Caddy configuration, process environments, mailbox addresses, tokens, cookies, callbacks, credentials or response bodies. It does not import a realm, restart a container, modify a file, or send mail. The route scan is deliberately conservative: path matches are across any host, not a proof of effective routing; expressions, nested routes and catch-all handlers can be missed. Unknown Docker access or unknown inventory requires local inspection, not a bypass.

Deployment decisions after the actual output:

- Check Node 24, port 18082 availability, exact loopback-only Keycloak binding at 18445, current Mail Manager/CRM status and Caddy network topology. Never replace a live port listener. Existing 18765 and 18766 may be occupied intentionally.
- Establish the public origin and the exact callback of a new dedicated ChatGPT connector. The previous mcp.kairoseth.com route is a shared origin; the new gateway also needs realm-specific metadata and login endpoints plus shared /resources browser assets. A dedicated origin or carefully scoped coexistence must be reviewed before any change, including DNS, certificate and cookie boundaries. No arbitrary host or new DNS assumed.
- Validate a second realm import in a disposable persistent identity stack alongside the existing realm(s). Before any actual import, confirm exact realm absence, verified database backup, non-overwriting mechanism, controlled restart impact and recovery path. No reuse of Social Media Manager secrets.
- Install a new status-only service separately from existing mail-manager-staging/remote and CRM timer. No mailbox configuration or outbox access for this service. Use owner-private config, reviewed immutable release, verified CA and a dedicated identity. Confirm service persistence and rollback.
- Caddy is containerized; 127.0.0.1 inside its container is not the host loopback. A separately reviewed, narrow host bridge must preserve the gateway's local peer and exact public Host checks; no public raw port or weakened peer/TLS policy. Test existing services before/after any routing changes. Public OAuth, browser assets and the real ChatGPT client still require end-to-end certification.

No production modifications in this PR phase. No automatic import, activation, email dispatch or new automation.
