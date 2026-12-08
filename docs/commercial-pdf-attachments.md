# Commercial PDF attachment path — after verified transfer

## Accepted evidence, 6 December 2026

The owner selected the synthetic PDF through ChatGPT, reviewed the exact destination and authorized one digest-only transfer in the independent HTTPS portal. MCP `mail_get_pdf_receipt` returned state verified, integrityVerified true, bytesRetrieved true, size 27032, mime application/pdf, SHA-256 93c4058064b7d4e5217b3ec7365db84b8fdc66db7b1d4dcf388bca3cfc621742. Review ID 7f40ab48375d84c82ee55da27be618bd1ba339595a6d3be12d268254b4c18990. The receipt explicitly reports provenanceVerified false, attachmentStored false, approvalCreated false and sent false. This proves matching bytes, not provider provenance. On 8 December 2026, an authenticated MCP lookup of the same persistent receipt again returned `verified`, the exact SHA-256 and 27032 bytes, with `provenanceVerified`, `attachmentStored`, `approvalCreated` and `sent` all false. This establishes later receipt readability; the live rollback configuration was not independently inspected during that lookup. No existing diagnostic consent authorizes storage or commercial use.

## Next implementation, without a new CRM or mail transport

- Use the existing exact prepared draft ID and digest, not a new untrusted recipient or body. Re-read the prepared draft through the established private draft reader, including suppression and message-id checks.
- Require a new independent owner decision explicitly permitting storage of the exact selected PDF, SHA-256, size, safe filename and draft binding. The existing diagnostic review and receipt cannot authorize storage. Keep the existing pinned host/IP, one-use and byte-limit protections.
- New internal `commercial-pdf-stage.ts` primitive provides an exclusive atomic private package, exact hash/size, expiry (at most one hour), draft ID/digest binding, capacity 32 and no manifest creation. Root or the dedicated storage UID can read only against an independently reviewed binding; no gateway read access to bytes. Directory is to be provisioned by the operator as a dedicated non-root storage UID, mode 0700. This is not a public tool, approval mechanism or deployment. Tests cover duplicate publication, corruption, expiry, unsafe names and wrong draft binding.
- Wire a separately authorized storage worker and a browser form with storage-specific commitment, durable state/receipt and bounded cleanup. Do not copy PDF bytes into the current digest receipt. No automatic transfer retry. Expiry prevents reuse but does not erase stored bytes; implement explicit bounded cleanup before any real storage deployment.
- Extend the existing independent owner review/publisher to bind the attachment to the exact draft; present filename, bytes and SHA-256 to owner. The root approval boundary must independently validate current ledger, suppression, the consumed owner decision and the staged file. Use the existing `reviewedSchema` and `approvedPresentation` for the final approved immutable manifest and MIME. No sending from browser or attachment staging.
- Do not use any existing text-only approval to authorize an attachment. Do not expose root file publication or SMTP as an unrestricted MCP action.
- One synthetic storage test against an isolated draft, no external email. Only after owner authorizes that specific test and validates cleanup and root boundary, move to a real commercial draft. Individual send approval remains separate.

This commit implements the staging primitive only, not owner decision, download routing, lifecycle, privileged publisher or SMTP integration. No production modification or actual attachment storage is performed.

## Storage decision and retention core

The current branch now adds `CommercialPdfConsent`: a separate purpose-specific browser CSRF commitment, exact draft and reference-commitment binding, durable owner-session-bound decision and one-time claim before dispatch. The existing diagnostic review and email approval cannot grant storage. The reader must be the established private prepared-draft reader (including suppression checks). A caller must compute the reference commitment over the exact private reference and independently verify the approved grant at the worker boundary. No raw file reference or signed URL goes to the consent database. The internal grant is not a transferable bearer token.

The bounded cleanup primitive runs only with the dedicated storage identity and a quiesced worker; a production operator must install exclusive coordination and retention execution before enabling storage. It unlinks expired files and stale private temporary files, ignores foreign names and refuses unsafe links/permissions. No claim of physical media erasure. No cleanup schedule or production storage is enabled.

Next: actual storage-specific browser route, pinned worker and authenticated dispatch wiring; use the existing private approval publisher for final exact draft+attachment approval. The previous digest-only pilot remains unchanged. This commit is candidate code with offline tests, not a production deployment.

## Verification checkpoint — 8 December 2026

- Candidate commit `544ec08811ae75bd460f0ba1b4a79cacce393657`: [Mail Manager CI](https://github.com/Emmakex/mail-manager/actions/runs/47686060063) completed successfully (pull request event).
- Authenticated MCP status: mailbox access enabled, sending disabled. Dedicated groups Fliparas, IA Empleado and Kairoseth report configuration and credentials available; this is readiness, not a new IMAP/SMTP connectivity test.
- Next implementation gate: distinct storage-specific owner HTTP route, exact draft/reference binding and authenticated one-use worker dispatch. Keep diagnostic consent separate; require bounded cleanup and a separately authorized synthetic storage test before any real attachment storage. Final draft approval and send remain separate.
- Documentation-only checkpoint. No production changes, downloads, new approvals, storage, email sending or merge to main.

## Storage-specific browser candidate

The optional owner HTTP adapter now exposes a dedicated GET review and separate POST approve/reject paths only when a `CommercialPdfConsent` adapter is injected. It renders exact draft identity, recipient, message, filename, size, hash and expiry, using the existing escaping and security headers. No file reference is accepted in browser fields. A review must have been created by a trusted private caller in the same authenticated session; a new login cannot adopt it. The storage decision cannot approve or send mail and does not dispatch/download/store anything. The production worker and public edge are deliberately unchanged. Synthetic HTTP integration coverage exercises the real consent/session implementation; CI must pass before any activation.

Remaining: trusted intake and session-bound review creation, independently authenticated storage dispatch/worker and retention coordination, then isolated synthetic storage certification. No public activation or commercial send is included.

## Private dispatch and storage worker candidate

The owner HTTP integration passed CI on commit `d3761725865a5d7da0e3e7f7c00e3ddb9920b231` ([run 48040056220](https://github.com/Emmakex/mail-manager/actions/runs/48040056220)). The new offline worker contract consumes the storage-specific consent before dispatch, commits to the exact private reference, authenticates the immutable request using a dedicated 32-byte key, re-reads the exact draft at both boundaries, burns a separate worker-side claim before obtaining bytes, checks SHA-256 and size, wipes temporary buffers, and records a redacted durable receipt. Failed/unknown outcomes must be reconciled, never automatically retried. Synthetic tests exercise the real staging/cleanup primitive under a non-root identity and a corrupt transfer without storage. The production portal, edge, sockets, real downloader and SMTP remain unchanged. The HMAC is not peer authentication or provider provenance; the future private Unix broker must independently authenticate peers, provision key material, enforce bounded cancellation and cleanup, and provide trusted session-bound intake with pinned host/IP. No live dispatch or storage is enabled by this commit.
