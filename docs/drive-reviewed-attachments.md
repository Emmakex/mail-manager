# Drive attachments through the existing CRM Gateway

This simplified candidate reuses the established Google service account, private commercial library, CRM queue, root-reviewed approval and local reviewed-dispatch transport. It supersedes the proposed full browser portal for the immediate PDF-transfer objective; no new OAuth client, login portal, daemon, schedule or platform is needed.

## Trust boundaries and setup

- Use the existing CRM service account. Share only explicitly intended commercial PDF files with that identity as Viewer. Do not share My Drive or use public links. The owner may choose to share a dedicated commercial folder as Viewer, but that is not required for this first single-file test.
- Enable the Google Drive API in the existing Cloud project if necessary. The Sheets session keeps its existing spreadsheet scope; the attachment fetch uses a separate read-only Drive token issued with the same service-account identity. A shared service account can read other items it has been granted access to; review its ACLs and grant no unrelated access. Do not add domain-wide delegation or new project roles.
- The configured folder ID comes from trusted operator configuration for the Gateway, not from the queue. Only direct-child binary PDFs are accepted. Google metadata, size, SHA-256, filename and downloaded content must match. A magic-byte check is not malware scanning.
- Default disabled: `MAIL_CRM_DRIVE_PDF_ENABLED` and `MAIL_CRM_DRIVE_FOLDER_ID` belong in existing protected bridge configuration. No changes to the existing sending flags or remote MCP profile.
- The one-shot preflight example remains optional for isolated diagnostics, not a requirement for a new service or account.

## Gateway verification

Only after deploying the reviewed candidate with its read-only flag enabled, add `mail_check_attachment` to the existing Gateway operation validation. Create a unique pending job with brand `todas` and exact JSON in its reference cell:

```json
{"file_id":"document_test_1234","filename":"profile.pdf","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","size":100}
```

These are synthetic placeholders. The configured folder ID is deliberately not a job parameter. The worker downloads in memory and returns only verification status, exact hash, byte count and `envio_autorizado:false`. No attachment bytes, names, credentials, PDF contents or download URLs are written to the result. A successful check is not an approval and does not create a send reservation. No arbitrary URLs, local paths or alternate credentials may be supplied. Existing timer, duplicate protections and queue semantics remain unchanged.

## Direct retrieval during owner approval

`bridge/approve_drive_pdf.py` is an optional interactive root-only replacement for the manual SCP/PDF-copy portion of the existing approval workflow. The owner reviews the private PDF in Drive and the exact local draft, then confirms the action. The script retrieves the exact PDF with the existing service credential, verifies it again, stages a temporary private copy, and invokes the existing `ops/approve-reviewed.ts` with the exact draft digest, PDF hash and filename. It never sends mail. The temporary copy is removed; the existing root-owned manifest and protected PDF are published by the original approved CLI.

Example (synthetic placeholders, after deployment and local preflight):

```sh
sudo python3 -B /opt/mail-manager/bridge/approve_drive_pdf.py \
  --draft-id DRAFT_UUID --digest DRAFT_SHA256 \
  --folder-id PRIVATE_FOLDER_ID --file-id DRIVE_FILE_ID \
  --filename profile.pdf --sha256 PDF_SHA256 --size PDF_BYTES
```

Verify the actual installation path, root-owned code/dependencies, Node runtime and existing credential ownership (root-only) before executing. The CLI must not be exposed via HTTP, remote MCP, sudoers for the CRM worker, or an unauthenticated queue operation. No automatic retries after uncertain publication; reconcile the protected manifest and ledger first. Preserve existing approval expiry, exclusion and one-time submission checks. Existing `mail_send_approved` remains unchanged and receives only its preparation reference.

**Scope:** this removes manual PDF copying and makes Drive the reusable attachment source. It does NOT remove the independent local owner approval requirement. CRM edits alone cannot authorize an SMTP dispatch. Completely eliminating terminal approval would require a separately trusted owner authorization mechanism; do not silently substitute CRM flags for that control.

## Deployment and acceptance

1. Pass existing CI and new offline tests. Review the exact candidate commit; obtain owner approval for installation. Backup the live source/config and preserve all SQLite records.
2. Install the necessary files into the existing worker and trusted owner CLI installation with the flag initially disabled; validate existing Sheets and Mail Manager operations. Verify the actual credential has only the intended access, the Drive API works, and the known PDF metadata and bytes match. Do not disclose credential contents.
3. Enable attachment verification only; test one privately shared synthetic PDF and one denied/out-of-folder reference. Confirm no approval or mail is generated. Test the direct owner approval with a synthetic PDF and internal recipient only; inspect received MIME, attachment SHA-256 and exact single receipt. No new external commercial contact or automatic retry.
4. Only use the direct retrieval workflow for individually approved existing commercial drafts after the internal test succeeds. No new automation or independent portal.

This is candidate code and a procedure, not evidence of live deployment or successful Google API access from OVH.
