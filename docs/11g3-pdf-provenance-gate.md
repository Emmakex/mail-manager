# Phase 11G.3 — PDF provenance gate

Date: 2026-12-06. Laboratory branch only; no runtime or permission change.

## Observed evidence

The authenticated connection check returned `sendingEnabled: false`. Two synthetic fixtures (owner-uploaded and ChatGPT-generated) returned `referenceReceived: true`, `declaredPdfMime: application/pdf`, `bytesRetrieved: false`, `provenanceVerified: false`, `attachmentStored: false`, `approvalCreated: false`, and `sent: false`. These are reference acceptance results, not proof of origin, byte integrity, or delivery.

Reviewed certified source: `0a5219fa11fd64c43d6a64aca274b97da5cb3f1e`, `src/pdf-reference-only.ts`, `src/pdf-reference-tool.ts`, `src/chatgpt-pdf-download.ts`. Pilot activation script: `8384fecd70dfd7731238fd1b5c8e6258dd7cd6b2` (45-minute automatic rollback; download worker excluded).

## Gate

The reference-only handler checks canonical HTTPS URL syntax and optional declared MIME; the `openai/fileParams` declaration is a transport contract, not cryptographic attestation of origin. A file ID and a syntactically valid URL are not proof that the provider generated the reference. Keep `provenanceVerified: false` unless a separately trusted evidence mechanism actually verifies it. Exact destination matching, TLS and later SHA-256 comparison provide distinct controls; do not relabel them as provider attestation.

Before any binary pilot, review a redacted host-only observation from the actual host-provided reference for each fixture, without printing signed URLs, path, query, tokens, file ID, or document bytes. Do not infer the destination from another application or filename. If the current tool cannot expose this metadata safely, design a separate read-only lab diagnostic and certify it offline before requesting any deployment. No DNS or HTTP requests in this metadata-only step.

## Acceptance criteria for a proposed metadata diagnostic

- Accept only the actual host-supplied reference, with strict schema and canonical HTTPS parsing; reject malformed URLs, userinfo, explicit ports, fragments and non-PDF declared MIME.
- Return only minimally necessary redacted metadata (e.g. exact destination hostname for owner review) and explicit false values for bytes retrieved, provenance verified, attachment stored, approval created and sent.
- Treat hostname matching as destination policy only; never grant a permit or mark provenance verified based on untrusted metadata alone.
- Test both fixture origins, malformed input, unexpected host, redaction of URL/token/file ID and zero network/storage/CRM/approval/send side effects.
- Do not enable the digest socket, create a destination permit, extend the temporary pilot, modify scopes, or deploy without a separate authorized review.

Status: reference acceptance observed for both inputs; provenance gate OPEN. Binary transfer and storage are not authorized by this record.
