# Mail Manager

<!-- emmakex-portfolio-overview:v1 -->
> **EN:** Self-hosted multi-mailbox communication gateway with authenticated MCP and human-reviewed outreach.
>
> **ES:** Gateway multibuzón autogestionado con MCP autenticado y revisión humana de comunicaciones.

[Public portfolio](https://github.com/Emmakex/Emmakex/blob/main/docs/PORTFOLIO.md) · [Documentation standard](https://github.com/Emmakex/Emmakex/blob/main/docs/DOCUMENTATION_STANDARD.md)
<!-- /emmakex-portfolio-overview -->


Independent self-hosted multi-mailbox gateway using IMAP and SMTP, with an authenticated MCP interface. It supports human-reviewed commercial communications and response tracking in an external CRM.

Copyright (c) 2026 Eduardo Yauri. All rights reserved. See [LICENSE](LICENSE).

## Brand routing policy

Owner decision, 2026-12-02:

| Brand | Mailbox group |
| --- | --- |
| Emmake | Emmake |
| Fliparas | Own mailbox |
| IA Empleado | Own mailbox |
| Kairoseth | Own mailbox |
| Escenora | Emmake |
| GSLHub | Emmake |
| Eduardo Yauri Luna | Emmake |
| AI voice assistants | IA Empleado (proposed; owner confirmation pending) |

A mailbox group is not an email address. Actual mailbox addresses, provider endpoints, passwords, CRM identifiers and signatures are configured privately at deployment. Do not silently fall back to another mailbox if a dedicated mailbox is unconfigured or unavailable. Shared Emmake transport must retain the selected brand in the reviewed signature.

## Initial delivery gates

1. Configure and verify dedicated mailboxes with TLS-protected IMAP and SMTP, and verify authenticated sending identity, SPF, DKIM and DMARC.
2. Read replies without destructive mailbox operations; keep mailbox identity and UIDVALIDITY/UID distinct.
3. Prepare individual drafts, verify permitted contact channels, and bind owner approval to exact mailbox, recipient and message content.
4. Send once, record an immutable receipt and reconcile ambiguous SMTP outcomes without blind retries.
5. Connect the existing CRM through private configuration. No production deployment or scheduled outreach until tests and owner authorization.

## Security

Public source code only. Never commit credentials, private mailbox data, actual prospect records, CRM IDs, logs with personal data or production configuration. Use secret references, synthetic test fixtures, least privilege and authenticated tools. No unauthenticated send endpoint. No automated unsolicited bulk outreach.

## Status

Version **0.5.0** adds WireGuard private roaming owner access on top of 0.4.0, with operator-confirmed private HTTPS, public denial, browser access from two networks, and controlled stop/start. The full host reboot and complete commercial-disable rehearsal remain pending maintenance. See [Phase 18 evidence](release/NOTES-v0.5.0.md).

Version **0.4.0** consolidates authenticated MCP reads and draft preparation, direct PDF storage, independent owner approval and reviewed first-contact dispatch. One internal SMTP delivery with matching IMAP receipt was verified. The dedicated commercial browser channel was activated by the owner on OVH on 2026-12-10; direct MCP sending remains disabled. First external delivery and repeat-contact support remain unverified/not implemented respectively. See [release profile](release/README.md), [commercial dispatch](release/commercial-dispatch.md) and [technical evidence](docs/commercial-pdf-attachments.md). Publishing source does not install or activate it.
