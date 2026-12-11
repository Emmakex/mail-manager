// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed synthetic data only. Never accept a real file reference.
import {makeDraft} from '../../src/outbox.ts';
import {sha256} from '../../src/reviewed-send.ts';
export const pdf=Buffer.from('%PDF-1.4\nCommercial storage isolated fixture\n%%EOF\n');
export const reference='https://example.com/fixture.pdf?synthetic=isolated';
export const key=Buffer.alloc(32,7);
export const reviewId='a'.repeat(64);
export const draft={...makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Synthetic fixture',body:'No actual email',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',0),id:'12345678-1234-4234-8234-123456789abc'};
export function binding(expiresAt:number){return {purpose:'commercial-pdf-storage-v1' as const,reviewId,draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'fixture.pdf',size:pdf.length,sha256:sha256(pdf)},expiresAt};}
