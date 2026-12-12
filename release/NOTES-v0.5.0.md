# Mail Manager v0.5.0 — private roaming owner access

Source release of the Phase 18 migration on top of v0.4.0. No automatic installation, production mutation, new sending entitlement or SMTP operation.

## Delivered
- Single enrolled WireGuard peer and narrow HTTPS-only private ingress; public owner namespace closed while the authenticated MCP remains available.
- TLS hostname/certificate retained, exact immediate peer matcher and discard access logger, with local client hostname mapping.
- Root-only staged profiles and integrity manifests, durable access gate, boot-enabled service, commercial-disable integration, explicit rollback to the former restricted public profile.
- Existing independent owner login, exact draft approvals, durable one-use dispatch and no automatic retries remain in place. Direct MCP sending remains disabled.

## Operator evidence (2026-12-12)
- Exact source commit f48a0731fd7c7c5b9dafb840e54d12fcd64007ad, CI 48995293791 passed existing checks.
- Both temporary pilots completed and rolled back; original Caddy runtime restored exactly.
- Offline combined Caddy comparison passed; permanent activation and public closure verified.
- Synthetic private HTTPS review returned 200; direct public review returned 404; SSH through the tunnel was denied during the canary.
- Owner confirmed browser access and access from a second network. Controlled stop/start passed with public owner namespace remaining closed, all five checked mail services preserved and MCP reads available.

## Limits
- Full host reboot, abrupt power-loss recovery, complete commercial-overlay disable/recovery, migration rollback to the old public profile, broader non-peer/adversarial tests and independent security audit are not certified. Use a reviewed maintenance window; do not invoke the historical commercial operator directly or rerun the activation on an active host.
- This is not a general-purpose VPN or turnkey fresh-host installer. The Mac hostname override routes all access to the mail hostname through the tunnel. A lost client key requires separately reviewed revocation; no general remote recovery mechanism is added.
- No external commercial delivery is certified by this migration. Repeat-contact support remains outside scope.
- The reproducible archive pins the previous runtime source closure, metadata version and Phase 18 operator scripts; it is not a live-server backup or a complete byte-for-byte production inventory. Use the reviewed Git checkout for operator procedures.
