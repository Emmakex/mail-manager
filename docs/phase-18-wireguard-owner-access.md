# Phase 18 — roaming private owner access

Status (2026-12-12): deployed on the reviewed OVH host, operator-confirmed browser access and second-network roaming. Controlled service stop/start verified. Full reboot, commercial-overlay disable, migration rollback and independent security assessment remain pending maintenance. No email was sent by migration operators.

See [v0.5.0 release evidence](../release/NOTES-v0.5.0.md). The following design and historical gates record the staged deployment sequence, not a generic fresh-host runbook. Do not rerun historical pilot or activation commands against an active service.

## Architecture and invariants

Use a self-hosted WireGuard peer per authorized device, not a public-IP allowlist
rotation. Initial candidate network 10.77.18.0/30, server .1, Mac .2, UDP 51820.
These are provisional until the real route, Docker IPAM and firewall inventories
pass. No full-tunnel VPN, default route, general forwarding or masquerading.
The client routes only the dedicated service address. Private keys are generated
on the devices that use them and never enter GitHub, CRM, ChatGPT, logs or shell
arguments. Add more devices only by individual peer enrollment and revocation.

Preserve the existing HTTPS origin and certificate validation. A private DNS
mapping or locally reviewed hostname override is a candidate for the owner
browser; do not alter public DNS or MCP OAuth metadata. Docker port publishing
can perform NAT, so verify the authenticated WireGuard source reaches the
intended edge as the exact peer address. Do not trust caller-supplied forwarding
headers, a shared Docker gateway, or a broad private subnet. Require an exact
per-peer /32 and demonstrate denial from a non-peer. If the source is lost, use
a separately reviewed dedicated private ingress design rather than weakening
the matcher. Prevent access from the tunnel to SSH, other vhosts, databases,
admin API and unrelated containers; inspect both host input and Docker forward
chains. The only intended access is the owner portal HTTPS routes, not the
public MCP or other private applications.

Keep the independent owner password, session/CSRF expiry, durable one-use
approvals, exact message/digest review, and commercial dispatch protection.
Direct MCP dispatch and commercial recovery stay disabled. No reuse of an
expired or uncertain approval, no duplicate first-contact reservation.

## Gate 18.1 — host inventory (read-only)

Run from an exact reviewed checkout on the authorized OVH host:

    sudo python3 -I -B ops/ovh-wireguard-owner-preflight.py

Outputs contain only capability flags, candidate addresses and service state;
not the actual public allowed IP or any key. Verify no address or interface
collision, no existing config, free UDP port, kernel support, firewall backend,
HTTPS mapping and current commercial configuration parity. A completed
inventory does not prove that the external provider firewall admits UDP, that
a peer is reachable, or that Docker preserves the client source. Review results
before choosing the installer and firewall rules.

## Subsequent release gates

1. Stage a single peer and a narrowly scoped firewall policy with tested rollback
   and out-of-band SSH preserved. Do not replace existing firewall rules or
   enable unrestricted forwarding. Check OVH provider firewall separately.
2. Certify tunnel handshake and private destination reachability from the Mac.
   Validate HTTPS certificate, DNS/route isolation, negative tests for other
   services, vhosts and unregistered peers. Use synthetic nonexistent draft only;
   no login/approval of real mail for connectivity certification.
3. Stage exact Caddy delta for both owner route matchers and all activation /
   disable profiles used by the active release. The v0.4.0 rollback compares
   approval.caddy and dispatch.caddy byte-for-byte, and historical generators
   require a public IPv4. Update or explicitly retire affected operator paths;
   never silently break rollback. Preserve full unrelated runtime configuration.
4. Only after tests and explicit operator confirmation, activate durable peer-only
   ingress and revoke the obsolete public IP allowlist. Check public owner route
   denied, OAuth resource and MCP reads intact, approval and dispatch sockets
   unchanged, and no mail sent. Certify recovery/rollback before promotion.
5. Verify from a second Wi-Fi or mobile hotspot without reconfiguring server.
   Reconcile any expired/consumed prior approval before renewed human review.
   Existing ledger and commercial records are immutable during migration.

No claim of a completed VPN deployment until all gates pass. Other applications
and additional devices are outside initial scope.

References: https://www.wireguard.com/quickstart/ ;
https://docs.docker.com/engine/network/port-publishing/ ;
https://docs.docker.com/engine/network/packet-filtering-firewalls/ .
