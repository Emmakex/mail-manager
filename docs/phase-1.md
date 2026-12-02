# Phase 1 — private mailbox connectivity foundation

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

## Scope and status

Local stdio MCP prototype plus private authenticated loopback HTTP staging (see remote-staging.md). Two tools: mail_list_groups and mail_probe. No public endpoint, inbox message content, deletion, flag mutation, sendMail, automatic outreach, CRM writes or deployment. Local process access is the trust boundary; do not expose this process to untrusted users or a public bridge. Public remote MCP with OAuth authentication is a separate gate.

## Setup on an authorized private machine

Install Node.js 24. Install from committed package-lock.json using npm ci --ignore-scripts, then npm run check and npm test. Review third-party license notices before distribution. Copy config.example.json outside the repository to an owner-only file (mode 0600). Replace synthetic values with the actual provider settings and mailbox address privately. Configure each password through a secret manager or protected environment file on the host. Do not share passwords in chat, arguments, repository, Sheets, or logs.

Hostinger Email typically uses IMAP 993, SMTP 465 (implicit TLS) or 587 (required STARTTLS), but confirm provider settings and actual mailbox entitlement first. Emmake, Escenora, GSLHub and Eduardo Yauri Luna are routed to the already-connected Gmail account in the operator's ChatGPT environment. Mail Manager reports that route as external; it cannot access or export the Gmail connector's credentials. Only Fliparas, IA Empleado and Kairoseth are configured for local IMAP/SMTP. No silent fallback. Set MAIL_MANAGER_CONFIG to the protected file path. Start with npm start from a trusted local MCP client.

List groups before testing one authorized mailbox at a time. mail_probe authenticates to both providers and opens INBOX read-only; it does not fetch message bodies or send mail. SMTP verify alone does not establish deliverability, verified From address or SPF/DKIM/DMARC. No fallback for unavailable dedicated groups. Voice assistants are excluded pending routing approval.

## Acceptance

- Initial CI run 46955823384, source head 0d141c7460a895f9df674d73c6ddff55709096a9: install, typecheck, 8/8 configuration tests passed. This is historical evidence; rerun for the updated Gmail routing.
- CI run 46957800040: updated Nodemailer 10.6.3, 11/11 tests passed, zero known production vulnerabilities reported by npm audit. The 36 resolved package versions and integrity hashes from this run are committed in package-lock.json. Declared licenses: MIT, MIT-0, Apache-2.0, ISC, and MIT OR EUPL-1.1+ (choose MIT for the dual-licensed dependency); retain upstream license/notice files. This is a metadata inventory, not a legal certification. Final npm ci validation remains required.
- Confirm TLS and actual authorized mailbox connection using an isolated service identity.
- Add authenticated remote MCP transport, scoped permissions and audit logs before any remote exposure.
- Later: separate draft approval and exactly-once execution policy with persistent receipt, manual reconciliation on ambiguous SMTP outcome, suppression rules and CRM integration.

No production credentials or personal information in public source. No deployment until the owner authorizes it.
