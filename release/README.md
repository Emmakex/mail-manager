# Mail Manager — stable source releases

**0.5.0:** [Private roaming owner access release notes](NOTES-v0.5.0.md). The archive includes the v0.4.0 pinned runtime closure, updated version metadata and the Phase 18 operators (297 files). The `post-pilot-approval-only` manifest profile remains the historical runtime baseline, not a byte-for-byte inventory of the deployed commercial and WireGuard services. The v0.5.0 release uses its own explicit publication marker on main, after CI, with no deployment step.

## Historical 0.4.0 release

This version consolidates the approval-only runtime and the individually owner-enabled commercial first-contact overlay. It is a source release, not a fresh installation or authorization to contact any recipient.

## Evidence

- Approval-only candidate 65a576240f68f89f2e6b6c2393719c26c2d60c7a: CI 48622864584 passed. The operator verified all 285 inventoried runtime files against OVH, eight permanent services active, dispatch disabled, and reproducible archive SHA-256 9a04493ab12970883fe93c424792f326385b0355da0cb7a6211712b281943bb7 on 2026-12-10.
- Commercial overlay ef097f6c83225c4394c214c61e9c35371627a2de: CI 48627395888 passed. Operator 1e15fd7483b684a37c0cd2404c22c4db9ab948bb, CI 48628596993 passed. Owner reported staged then explicitly activated three dedicated brands, exact Caddy delta verified and no email sent by operator.
- The internal test was accepted by SMTP and independently matched in INBOX. Received attachment bytes were not independently inspected. First external delivery is not yet demonstrated.
- This release changes package version metadata from 0.3.2 to 0.4.0, without dependency changes. The live runtime still has the preceding package metadata; no claim of complete 286-file parity after commercial activation is made.

## Build and verification

    python3 release/build-runtime.py --root . --archive /tmp/mail-manager-runtime.tar
    python3 release/build-runtime.py --root .

The source inventory pins 286 files. The archive is deterministic and excludes the separately staged self-mailbox pilot installer, production configuration, credentials, databases, actual mail, PDF files and node_modules. The existing source/ops closure retains dormant historical lab modules and operator scripts for reproducibility and audit; this is not a minimal clean-room runtime. Do not execute historical lab installers in production. Locked dependencies are provisioned separately.

GitHub Actions checks the pinned inventory and two independent archive builds. On an explicitly marked main merge for v0.4.0, the publication job runs only after successful CI and publishes the archive, checksum and inventory. No deployment job or SMTP action is included.

## Security and operations

- Default distribution is disabled for dispatch. Commercial sending must be separately configured by an authorized operator and requires independent browser review and final confirmation for each exact draft.
- Existing OVH activation was explicitly authorized for the three dedicated groups. Emmake retains Gmail. Direct MCP sending stays disabled.
- Exact signed grant, root approval, attachment hash, configured brand/sender, suppression, durable one-use reservation and atomic outbox claim are enforced. No automatic retries or bulk sending.
- Recovery mode stays disabled for the commercial profile. Preserve all uncertain outcomes. No reset or reuse of old permissions.
- Repeat outreach to a previously reserved lead or recipient requires a separate reviewed follow-up design. Public contact information is not itself proof of permission to send; assess applicable contact rules and consent separately.
- Use [commercial dispatch](commercial-dispatch.md) for scope and activation/disable evidence. New installations, full fresh-host promotion, rollback rehearsal and complete independent security review are not certified by this source release.

Copyright (c) 2026 Eduardo Yauri. All rights reserved. See LICENSE.
