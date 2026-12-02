# OVH staging deployment checklist

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

This is a non-executed deployment plan. Do not copy production credentials into GitHub or Google Sheets. No changes to existing sites, gateways, mail providers, DNS, Nginx/Caddy or firewall. No public endpoint in this phase.

1. On the authorized OVH host, inspect available memory, existing service identities, Node version, listener ports and service names. Run bash ops/preflight.sh from the reviewed checkout. A missing dedicated account is expected before provisioning. Review any failure; do not overwrite existing service or change the shared system Node installation automatically.
2. Before installing, verify the reviewed commit, lockfile, dependency licenses and production audit; run npm ci --ignore-scripts and CI tests using the supported Node 24 runtime. Use an isolated runtime if the shared host needs another version.
3. With owner approval, create a dedicated unprivileged service identity mail-manager, a root-managed code directory /opt/mail-manager, and a private /etc/mail-manager directory. Confirm paths do not already belong to another application. The configuration file must be owned by mail-manager and mode 0600. A systemd EnvironmentFile containing secrets must be root-owned mode 0600. Do not pass passwords on command lines.
4. Configure only approved dedicated mailboxes. Emmake remains on the existing ChatGPT Gmail connection. Start with an empty mailboxes object. Set the staging token through the private secret file, generated from 32 random bytes. Do not log or publish it.
5. Review the systemd example and adapt the absolute Node path to the isolated runtime. Validate the unit before installation. The service listens only on 127.0.0.1:18765. Do not add a public reverse-proxy route or allow external access.
6. Verify /health and an unauthenticated /mcp request (must reject). Use an authorized private client to initialize MCP and list exactly the two read-only tools. Do not fetch email content or send mail. Then provision one actual mailbox and run its probe.
7. Rollback: stop and disable only the newly installed staging service, revoke its token and remove its unit if needed; retain private config securely until the owner decides to remove it. Do not touch unrelated services.

Public OAuth integration is a separate stage: inspect the existing authorized MCP gateway's routing and token validation, choose issuer and exact resource audience, restrict scopes to mail read/probe, implement OAuth discovery/challenge and revocation tests, then obtain explicit authorization before changing ingress. The loopback bearer token is not an OAuth implementation.
