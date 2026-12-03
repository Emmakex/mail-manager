// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Server-rendered owner review view. No authentication, persistence or dispatch.
// The future controller must supply a verified owner session and a server-bound,
// expiring challenge. Never populate these fields from arbitrary request data.
import * as z from 'zod/v4';
import type {Draft} from './outbox.ts';
import {reviewedSchema,validatePdf} from './reviewed-send.ts';
import type {ReviewedApproval} from './reviewed-send.ts';

const challengeSchema=z.strictObject({
  reviewId:z.uuid(),
  csrf:z.string().regex(/^[A-Za-z0-9_-]{43,128}$/)
});
export type ReviewChallenge=z.infer<typeof challengeSchema>;

export const reviewHeaders=Object.freeze({
  'Content-Type':'text/html; charset=utf-8',
  'Cache-Control':'no-store, private',
  'Pragma':'no-cache',
  'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
});

function escape(value:string){
  return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

export function reviewPage(draft:Draft,attachment:NonNullable<ReviewedApproval['attachment']>|null,
  pdf:Buffer,challenge:ReviewChallenge):{html:string;headers:typeof reviewHeaders}{
  const c=challengeSchema.parse(challenge);
  const a=reviewedSchema.shape.attachment.unwrap().nullable().parse(attachment);
  if(a)validatePdf(pdf,a);
  else if(pdf.length!==0)throw Error('Unexpected attachment bytes');
  // All customer-controlled values are displayed as escaped text. No external
  // links or embedded PDF/script. Download is a separate authenticated endpoint
  // which must serve the exact challenge-bound bytes as an attachment.
  const e=escape;
  const html=`<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Revisión comercial · Mail Manager</title>
<style>
:root{color-scheme:light dark;--accent:#20599a;--line:#8391a366;--paper:#f6f8fb;--ink:#172538}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 system-ui,sans-serif}
main{max-width:48rem;margin:auto;padding:clamp(1rem,4vw,2.5rem)}header{margin-bottom:1.5rem}
.brand{font-size:.875rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
h1{font-size:clamp(1.7rem,4vw,2.3rem);line-height:1.2;margin:.5rem 0}h2{font-size:1.2rem;margin:0 0 .75rem}
section{border:1px solid var(--line);border-radius:1rem;background:#fff;padding:1.25rem;margin:1rem 0}
dl{margin:0}dt{font-weight:650;margin-top:.7rem}dd{margin:0;overflow-wrap:anywhere}
.message{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0}
.hash{font: .85rem/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
.actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1rem}
button,a.download{font:inherit;font-weight:650;border-radius:.6rem;padding:.7rem 1rem;min-height:44px;text-decoration:none}
button{border:1px solid currentColor;cursor:pointer;background:transparent;color:inherit}
button.primary,a.download{background:var(--accent);color:white;border:1px solid var(--accent)}
:focus-visible{outline:3px solid #bc7100;outline-offset:3px}
label{display:flex;align-items:flex-start;gap:.6rem}input[type=checkbox]{width:1.25rem;height:1.25rem;flex:none;margin-top:.3rem}
@media(prefers-color-scheme:dark){:root{--paper:#101820;--ink:#edf2f8;--accent:#245d9d}section{background:#1b2733}}
</style></head>
<body><main><header><div class="brand">Mail Manager · Revisión privada</div><h1>Autorizar colaboración comercial</h1>
<p>Comprueba el destinatario, el mensaje y los adjuntos, si existen, antes de aprobar. La autorización no envía el correo por sí sola.</p></header>
<section aria-labelledby="details"><h2 id="details">Datos del mensaje</h2><dl>
<dt>Marca</dt><dd>${e(draft.brand)}</dd><dt>Referencia</dt><dd>${e(draft.leadId)}</dd>
<dt>Remitente</dt><dd>${e(draft.from)}</dd><dt>Destinatario</dt><dd>${e(draft.to)}</dd>
<dt>Asunto</dt><dd>${e(draft.subject)}</dd><dt>Base de contacto</dt><dd>${e(draft.basis)}</dd>
<dt>Fuente</dt><dd>${e(draft.evidenceUrl)}</dd></dl></section>
<section aria-labelledby="message"><h2 id="message">Mensaje completo</h2><p class="message">${e(draft.body)}</p></section>
<section aria-labelledby="document"><h2 id="document">Documento adjunto</h2>
${a?`<p><strong>${e(a.filename)}</strong> · ${a.size.toLocaleString('es-ES')} bytes</p>\n<p>SHA-256 <span class="hash">${e(a.sha256)}</span></p>\n<a class="download" href="/review/${c.reviewId}/document" download>Descargar PDF para revisar</a>`:"<p>Sin adjuntos. No se enviará ningún archivo.</p>"}</section>
<section aria-labelledby="decision"><h2 id="decision">Tu decisión</h2>
<form method="post" action="/review/${c.reviewId}/approve">
<input type="hidden" name="csrf" value="${e(c.csrf)}">
<label><input name="confirm" type="checkbox" value="yes" required><span>${a?'He revisado el destinatario, el mensaje completo y el PDF exacto.':'He revisado el destinatario y el mensaje completo, sin adjuntos.'} Autorizo un único intento de envío durante una hora.</span></label>
<div class="actions"><button class="primary" type="submit">Autorizar envío</button></div></form>
<form method="post" action="/review/${c.reviewId}/reject"><input type="hidden" name="csrf" value="${e(c.csrf)}">
<div class="actions"><button type="submit">Rechazar autorización</button></div></form>
<p>El servidor debe volver a verificar la sesión y la autorización antes de registrar tu decisión.</p></section>
</main></body></html>`;
  return {html,headers:reviewHeaders};
}
