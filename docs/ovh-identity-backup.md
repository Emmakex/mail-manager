# Phase 6 — controlled deployment preparation

The operator's read-only OVH preflight confirms Node 24, sufficient current capacity, active Mail Manager/CRM services, free 18082, loopback Keycloak at 18445, and the original MCP returning 401 while OAuth metadata returns 404. The coexistence CI 47515964111 passed against a disposable persistent PostgreSQL database. The shared public MCP route must remain untouched.

Proposed dedicated origin: https://mail-mcp.kairoseth.com . Confirm its DNS record points at the authorized OVH host, not merely that the name resolves. No DNS change is made by this branch. The exact callback belongs to the new ChatGPT connector and is entered privately when creating the realm package.

Operator-invoked `bash ops/ovh-identity-backup.sh check` verifies exact known identity containers, private bindings, and expected realm counts (smm=1, smm-lab=1, mail-manager=0), and reports a heuristic IPv4 DNS comparison with social.kairoseth.com. The check is read-only. Any mismatch blocks further action; it is not permission to change configuration.

After review, `bash ops/ovh-identity-backup.sh backup` additionally takes a logical PostgreSQL custom-format dump into a fresh mode-0700 directory under the operator home. The archive and checksum are private; the dump contains sensitive identity data. Never copy it to GitHub, chat, shared drives or other unapproved locations. It checks archive readability and checksum, not a live restoration. Partial files are retained privately on failure for operator diagnosis. No passwords, token claims or database contents are printed. Backup retention, off-host encrypted protection and a current pre-import backup remain operational decisions.

The CI laboratory now actually restores its synthetic dump into a separate disposable database and boots Keycloak without realm import files. It repeats original owner and client authentication and refresh/revocation on the restored database before proceeding with additive import and Mail Manager gateway tests on the original disposable database. This validates the recovery method on synthetic data, not the live OVH backup or active session preservation.

Remaining deployment gates: confirm DNS and connector callback, verify this CI, create private realm package, review actual Compose override and rollback, take fresh verified backup, then separately approve controlled Keycloak recreation and public Caddy routing. Do not stop or recreate production containers or replace the legacy bearer route in this phase.
