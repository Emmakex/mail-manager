# Drive attachments and owner approval — staged implementation

Goal: remove per-message SCP/SSH while preserving the existing reviewed-dispatch trust boundary. This change contains the isolated, read-only Drive PDF retrieval primitive, a one-shot connectivity preflight, a pure owner-approval verification contract, and offline tests. It does not configure credentials, create a public endpoint, write approval files or send mail.

## Proposed stages

1. Owner-controlled private document folder; only the owner and a dedicated retrieval identity have access. No public links, domain-wide delegation, broad Drive sharing or production IDs in source. Provision a separate service account with the Drive read-only scope, grant reader access only to the designated folder, verify the account has no other Drive access, and load credentials from a protected systemd credential. The folder ID is trusted server configuration, not a CRM input. Disable environment proxies and enforce a bounded total execution time for the retrieval worker. The existing CRM service account and its Sheets permissions remain unchanged.
2. Select a stored binary PDF by Drive file ID, exact filename, SHA-256 and size. Direct children only; reject shortcuts, native Docs, trashed objects, mismatched metadata, redirects, oversized and changed content. Fetch via the fixed Google Drive API host and verify exact downloaded bytes. A PDF magic check is not malware detection. Before rendering previews, introduce appropriate PDF parsing, resource limits and isolation; reject unsupported or unsafe content. No remote URL fetch, no arbitrary local paths and no automatic publication.
3. Create a separate owner approval service, not an extension of the remote MCP send profile. Use independently authenticated owner sessions (verified Google subject allowlist, OIDC state/nonce/PKCE, CSRF, secure cookies, reauthentication/passkey for approval). Display the immutable sender, recipient, subject, body, evidence and exact PDF bytes. Approval binds the existing draft UUID/digest, attachment digest/size/name, explicit owner action, time and one-hour expiry. The CRM is not an approval authority. The service must not run arbitrary root commands; a narrowly scoped local broker validates authorization and performs exclusive, atomic staging into the existing protected manifest directory. Keep the mailbox service and CRM worker unable to modify approval manifests or credentials. Design and review this broker before implementing it.
4. Only after owner approval, queue the existing mail_send_approved reference. Keep local-only dispatch, old send flag disabled, remote send denied, suppression checks, immutable CRM snapshot, one-time claim and terminal receipts. Preserve existing pending reservations. No blind retries.
5. Certify with a synthetic PDF and internal recipient: exact hash, malformed/moved/changed file rejection, revoked access, missing/expired approval, wrong owner, CSRF/replay, duplicate claim, no remote send, received multipart MIME, and ledger reconciliation. No real external test, no mass sending. Review retention and private staging cleanup without deleting evidence for uncertain sends.
6. Deploy only the reviewed commit after CI and explicit owner approval; rollback independently. Retain the current CLI as emergency fallback. No new scheduled ChatGPT task.

## Current status

The import helper is deliberately not called by the CRM bridge or mail transport. The preflight creates a dedicated authenticated Drive read-only session, restricts token refresh to the fixed Google token endpoint, disables environment proxies and rejects redirects. Provisioning, the owner portal, broker, persistence and dispatch integration remain future work. Offline fixtures are synthetic and contain no customer data or deployment configuration.

## Private connectivity preflight (not yet deployed)

Use the existing Google Cloud environment, enable Drive API if required, and provision a dedicated service account with no project-wide roles or delegated user access. Share only the intended private attachment folder with the dedicated account as Viewer. Do not share My Drive or make the folder public. Keep its credentials separate from the Sheets worker. Review the organization's key policy; do not bypass restrictions or expose service-account keys in chat, Sheets or Git.

The example unit uses a dynamic unprivileged user, read-only filesystem, a 90-second total timeout and systemd credentials. Install only after source review and CI. The trusted administrator supplies root-protected `/etc/mail-manager-drive/drive.json` and `/etc/mail-manager-drive/preflight.json` (mode 0600, directory 0700). The latter contains exactly these fields, populated privately with the verified document reference:

```json
{"folder_id":"folder_test_1234","file_id":"document_test_1234","filename":"profile.pdf","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","size":100}
```

These are synthetic placeholders, not actual file identifiers. The one-shot preflight downloads and verifies bytes in memory, logs only success and byte count or a generic failure, and does not create an approval, persist the PDF or send anything. Certify the installed Google authentication library and live permissions before integration. Test denied access outside the folder and revoked sharing. A successful preflight is not a certification of the browser approval path. No new persistent timer is required.

## Owner approval verification contract (offline foundation)

`src/owner-review-grant.ts` defines a versioned, domain-separated Ed25519 handoff from a future independently authenticated owner portal to a narrow broker. It accepts a configured public key and owner subject, not a key or identity supplied by the CRM. It checks the signed draft UUID/digest, attachment filename/size/hash, nonce, audience and expiry, verifies the exact PDF bytes, and derives a candidate manifest compatible with the existing reviewed-dispatch format. Grant validity is five minutes from the owner review; the manifest expires one hour from that same review, not from a later handoff.

This primitive is not authentication or a complete approval protocol. The future signer must authenticate the owner, show the immutable draft and exact reviewed PDF, verify an explicit fresh user action and bind its own challenge to that content. Keep its private signing key inaccessible to CRM, the remote MCP and mailbox service. The broker must load the actual integrity-checked draft, enforce prepared status and suppression, atomically consume the nonce and prevent a second approval or replay, and stage the exact bytes with protected ownership. Failure or crash must not permit silent retries. Do not mount these functions as a public endpoint or connect them to mail dispatch without those additional controls. Existing CLI approvals remain unchanged.

Offline tests use ephemeral keys and synthetic PDFs only; no real user, customer, file reference or credential is committed. A passing signature test does not prove browser authentication, durable replay protection or production authorization.
