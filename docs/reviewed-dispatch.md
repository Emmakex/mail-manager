# Reviewed commercial dispatch — deployment candidate

This extends the existing Mail Manager and CRM bridge. It does not expose a sending tool on the public reverse-proxy endpoint, create another platform, or enable sending by default.

## Trust boundaries

- Existing remote MCP: read inbox, reserve drafts, read receipts, check suppression. Never sends.
- Existing private loopback MCP at `127.0.0.1:18765/mcp`: reviewed dispatch with `MAIL_MANAGER_REVIEWED_SEND_ENABLED=true`. Keep the old `MAIL_MANAGER_SEND_ENABLED=false`. The two flags are independent; the health response shows both.
- CRM worker on the same host: `MAIL_CRM_REVIEWED_SEND_ENABLED=true` plus `MAIL_MANAGER_LOCAL_TOKEN` equal to the private loopback service token and different from the remote token. No credential in CRM, source, logs or command-line arguments. Local requests explicitly use the loopback address, bypass proxy settings and reject redirects.
- Root operator: independently reviews the exact draft and approves the presentation for one hour. A CRM approval alone cannot dispatch.
- The existing shared SQLite reservation, suppression, claim and terminal receipt checks remain in force. A transport failure is never retried automatically.

## Approval and PDF staging

Install the reviewed source only after CI passes. Keep code, dependencies and configuration used by root approval commands trusted and not writable by the mailbox service. Verify deployed unit names, file owners and environment configuration locally; never paste tokens into chat.

The root-owned directory `/etc/mail-manager/reviewed` must not be writable by the mailbox service (suggested mode 0750, group of the dedicated mailbox service; parent root-owned and non-writable by that group). Use the existing owner CLI to preview the immutable draft:

```sh
sudo node ops/approve-draft.ts preview DRAFT_UUID
```

For a reviewed PDF exported from the existing Drive, stage the file privately on OVH, inspect the exact contents, verify the filename and compute SHA-256 locally. Maximum one PDF, 5 MiB. No remote URL fetch, executable attachment, arbitrary filesystem attachment path supplied by CRM, or automatic publication of Drive files. PDF magic, size and digest are checked; this is not malware scanning.

After the owner approves recipient, sender, subject, body, evidence, and exact PDF bytes, the owner invokes:

```sh
sudo node ops/approve-reviewed.ts DRAFT_UUID DRAFT_DIGEST /private/reviewed/profile.pdf PDF_SHA256 profile.pdf
```

Without a PDF, omit the last three arguments. Approval creates root-owned manifest and optional PDF; the filename and hash bind the attachment to the exact reserved draft. HTML is rendered deterministically from the reviewed text, with escaping and equivalent plain text; the stored signature is preserved. No arbitrary HTML or external assets. Existing reservations remain unchanged. If an old draft contains a broken link or needs new wording, do not approve it until that reservation has been safely reconciled. The command never sends.

Approvals are single-draft and expire after one hour. Root must review and remove expired manifest/PDF before a fresh approval, only when the ledger remains `prepared` and no manual sending occurred. Do not remove active or uncertain reservations. Set a retention procedure for staged PDFs and approvals; no automatic deletion is included in this change.

## Gateway

Add `mail_send_approved` to the operation validation in the existing Gateway sheet only after the worker and local server are deployed and tested. A unique pending request with dedicated brand and JSON `{"preparation":"MM-YYYYMMDD-NNNN"}` refers to an existing completed preparation. It must not include recipient, body, attachment, URL, or credentials. The current Outreach row must be Verificado / Aprobado / Borrador, the lead must still be eligible, and its original reservation fingerprint must match. Existing approval, duplicate, exclusion and exact sender gates remain applicable.

The worker reads the current ledger first. It writes a non-pending marker before dispatch and re-reads queue and commercial context. The local service requires reviewed-v1 mode and a root approval. The ledger claims the draft exactly once and records SMTP acceptance or uncertainty. The worker stores the verified receipt in Gateway correo including Message-ID, time and next review date; an accepted receipt is not a delivery confirmation.

No automatic changes to Outreach Center or Clientes potenciales are made by this bridge. Reconcile those rows and Seguimiento against the verified receipt, not against a claimed send or a pending job. Sheets has no atomic cross-system compare-and-swap; perform final checks and avoid concurrent edits during dispatch. If the bridge crashes, a row moves, or the result is uncertain, use the existing read-only `mail_get_receipt` reference to reconcile. Never requeue the same send blindly. A terminal receipt is not grounds to submit another email.

## Release gates

- Type checking and offline tests (including MIME, exact PDF, approval, suppression, duplicate claim, CRM snapshot, local transport, timeout and remote denial).
- Backup local source and bridge; install only the exact reviewed commit. Preserve all SQLite records and production configuration.
- Keep both new flags false initially. Verify local and remote profiles, authentication, health and no send through the public endpoint. Validate existing read-only CRM operations.
- Enable the opt-in local route and worker only after the owner has reviewed the deployment. Validate using an internal recipient and synthetic document; confirm exactly one accepted Message-ID and actual received multipart MIME. Verify rejected missing/expired approval and disabled flags, no automatic retry, and receipt reconciliation.
- Commercial dispatch only with individually approved, current and complete evidence. No live external test, no mass outreach, no new ChatGPT automation. Form submissions are outside this mail transport.

This document is a candidate deployment procedure, not evidence that the new functionality is installed or certified in production.
