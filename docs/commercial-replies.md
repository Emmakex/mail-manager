# Commercial replies — staged candidate

This candidate extends the existing Mail Manager, not a second MCP. It is
text-only and intentionally limited to an exact direct reply to an accepted
first-contact message. Further turns in the same conversation, Reply-To
overrides, cross-domain senders, forwarded messages, attachments, and bulk
replies are out of scope and fail closed. No existing first-contact
reservation is altered or reused.

## Prepare reference

The OAuth tool mail_prepare_reply takes exactly brand, reply (REP-NNNN),
and snapshot (SHA-256 of the canonical CRM reply). It requires mail:read
and mail:prepare, not a send scope. The existing peer-checked, framed
Unix preparation broker and execution lock are reused. The private mailbox
service alone re-reads the exact INBOX UID and UIDVALIDITY. It must match
the selected Message-ID, sender, subject and In-Reply-To to the accepted
original. The sender must be a single address in the exact original
recipient domain; this is a conservative linkage check, not a claim of
DKIM/SPF or human identity authentication. The owner reviews the exact
recipient, content and thread identifiers.

## CRM prerequisite (not provisioned by this change)

Create a private tab named Respuestas comerciales with these exact
headers, in order (A:L):

ID respuesta | ID contacto comercial | Marca | UID INBOX | UIDVALIDITY |
Message-ID entrante | Remitente entrante | Asunto | Mensaje / borrador |
Evidencia / condiciones | Autorización de preparación | Estado

Use one unique REP-NNNN row for one incoming message. Record explicit
owner preparation authorization in evidence; use Autorizada and Borrador
only after that authorization. Store UIDVALIDITY as text. Use the exact
canonical subject Re: followed by the original subject; do not prepend
another Re:. Use bridge/crm_reply_prepare.py reply_snapshot with the
existing Outreach Center and Clientes potenciales plus the new tab.
Create exactly one Gateway correo row for mail_prepare_reply, the
dedicated brand and Pendiente, with JSON containing only reply and
snapshot. Add this operation to the existing Gateway validation list
only during controlled provisioning. The scheduled CRM processor
deliberately ignores this operation. The targeted broker burns the
queue reference to Error before reservation, and never resets an
uncertain attempt. A completed entry contains only redacted metadata,
including draft ID/digest; reconcile by mail_get_receipt.

The SQLite reply_drafts table is additive, created only by the first
explicit eligible preparation. It enforces unique incoming Message-ID
and reply reference, including accepted, sending and uncertain states.
First-contact uniqueness remains in drafts; subsequent first contacts
cannot claim a reply recipient belonging to a different lead.
Suppression applies to both the original recipient and reply recipient.

## Independent owner approval

The existing WireGuard private portal reads the reply by its UUID, shows
both thread headers in the review and final confirmation, and binds
them into the immutable draft digest. It reuses the owner session, CSRF,
root-reviewed manifest, short-lived signed dispatch grant and one-shot
commercial attempt/claim. SMTP sets In-Reply-To to the inbound
Message-ID and References to the original accepted Message-ID followed
by that inbound Message-ID. No caller-supplied headers are passed to SMTP.
No local MCP send route can send a reply. Reply PDF storage/approval
and reviewed dispatch with an attachment are denied.

## Deliberately disabled by default

Three independent preparation switches, plus one dispatch switch:
* MAIL_OAUTH_REPLY_PREPARE=1 in the existing OAuth gateway, only with
  MAIL_OAUTH_PREPARE=1 and its existing validated socket.
* MAIL_CRM_REPLY_PREPARE_ENABLED=1 in the existing private CRM prepare
  broker only. Install the new bridge/crm_reply_prepare.py alongside
  the revised broker and crm_status.py.
* MAIL_MANAGER_REPLY_PREPARE_ENABLED=1 in the restricted remote
  mailbox service only. Its raw internal shape is not the public
  OAuth schema.
* MAIL_OWNER_REPLY_DISPATCH_ENABLED=1 in the existing dedicated owner
  dispatch worker, only with the existing commercial-reviewed profile.

Do not enable any switch in production based on this PR alone.
Before staging, require green CI, audit runtime inventory, validate
the installed revisions of all split services, provision the CRM tab
and validation without modifying prior OUT records, and take a
consistent SQLite backup. Stage with flags off first. Verify original
read-only and first-contact behavior unchanged, unauthorized OAuth
and non-owner requests denied, wrong UIDVALIDITY, wrong sender, header
injection, changed snapshot, duplicate inbound, suppression and
uncertain attempts blocked. Use synthetic mailbox/SMTP transport
before separately authorizing a real reply through the existing
private portal. Verify the exact receipt and record the follow-up
in Seguimiento; no automatic sending or reply generation.

Rollback: disable the new flags, reconcile any prepared/sending/
uncertain reply, and revert service revisions only after verifying
the preserved ledger. Do not delete the reply ledger or reset an
uncertain claim. This candidate is not a production deployment,
a release, or a new credential/permission grant.

## Narrow recovery of a consumed text reply approval

A disabled reply dispatch gate may reject a final confirmation before the durable
commercial dispatch reservation. A prepared receipt alone does not establish that
no attempt was reserved. Before provisioning a recovery permit, the operator must
reconcile the exact reply UUID/digest, receipt prepared with null message ID, zero
owner_commercial_dispatch_attempts, zero prior recovery consumptions, exactly one
consumed text decision, matching root manifest with no PDF, and valid unextended
expiry. Fail closed if any evidence is missing, expired, changed, or uncertain.
Use the existing private systemd credential dispatch-recovery.json, with purpose
owner-text-reply-recovery-v1, a unique random recoveryId, the exact existing
manifest and expiresAt no later than its original expiry. Enable only after
separate operator review and a consistent backup. No credential or actual draft
belongs in source control. The authenticated portal rechecks the consumed decision
and immutable reply, then requires a fresh CSRF-bound final confirmation. Recovery
is consumed before invoking transport, with the original commercial reservation
and claim protections unchanged. Never reset a consumed recovery or dispatch
attempt, extend an expired approval, or automatically submit. Restore the recovery
flag to off after reconciliation. No recovery for non-reply text or attachments
through this new purpose; the existing PDF recovery remains unchanged.
