# Mail Manager 0.4.0-rc.1 — consolidation candidate

This is a release candidate profile, not a published stable version or installation authorization. The npm package remains at 0.3.2 pending final release review.

## Evidence and scope

The post-pilot runtime was installed from ce72dc89eb32dc617dd420b917f3d262c79812a2 plus the 12 reported live source-file updates for JSON formatting, systemd recovery, PDF diagnostics, private credential ACLs and single-use dispatch recovery. The source inventory is generated from c40a499556cc58032310295ea48f45c9f7660087 with the self-mailbox pilot installer excluded (it was separately staged under the pilot directory, not copied into the runtime). The underlying 285-file candidate was verified against OVH on 2026-12-10; this overlay adds one source file and changes three. Its 286-file inventory has not been installed or verified on OVH.

The full repository retains historical diagnostic code, fixtures and tests. The archive retains the existing src/ops dependency closure, including dormant lab modules, rather than deleting unverified dependencies. It is not a minimal clean-room runtime. The manifest excludes the pilot installer; historical scripts in the archive are not an activation instruction. No production config, credentials, database, PDF, node_modules or Caddy private config is packaged.

## Build and verification

From this repository root, offline:

    python3 release/build-runtime.py --root . --archive /tmp/mail-manager-runtime.tar
    python3 release/build-runtime.py --root .

The builder checks every pinned file, emits a deterministic uncompressed tar and prints its SHA-256. A second build from the same source must be byte-identical. Locked dependencies must be provisioned separately. The verifier may also be run against the existing runtime by an authorized operator with read access; it checks listed file content, not systemd flags, filesystem ownership, unlisted files or live config. It does not deploy.

## Required production profile

- MCP authenticated read/prepare, permanent PDF capture/storage and owner approval remain enabled only where already authorized.
- Owner dispatch and recovery flags off; dispatch socket and pilot routes absent.
- Existing independent identities, exact host policy, owner ingress, one-use controls and receipt history preserved.
- No production commercial send capability is enabled. This overlay adds a separately gated, disabled-by-default commercial profile; see [commercial dispatch candidate](commercial-dispatch.md).
- The one-use internal pilot has been closed. The SMTP receipt and IMAP receipt were verified separately; received attachment bytes were not independently inspected. Prior uncertain outcomes remain intact.

## Remaining release gates

1. Verify complete live source parity, active service flags and private boundary configuration against the inventory.
2. Review dormant laboratory code and the dependency graph before any minimal distribution or main merge. Preserve history.
3. Prepare transactional release promotion and rollback preserving all persistent databases, stage files, root approvals and credentials; no replay or reset.
4. Implement and review the separately authorized exact commercial dispatch profile (per recipient, draft digest, owner consent, suppression and no automatic retry), with no change to default disabled mode.
5. Separate owner approval for merge, release/deployment and each actual commercial send. A passing CI is not authorization.

No change to live services is performed by this branch.
