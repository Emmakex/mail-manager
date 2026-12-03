// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed-scope internal SMTP certification. Not a commercial sending path.
import { Outbox,executeApproved } from './outbox.ts';
import { dedicatedGroups,type DedicatedGroup } from './config.ts';

export const TEST_RECIPIENT='clientes@emmake.com';
const expectedSenders:Record<DedicatedGroup,string>={
  kairoseth:'clientes@kairoseth.com',
  iaempleado:'clientes@iaempleado.com',
  fliparas:'clientes@fliparas.com'
};
export function testBrand(value:string):DedicatedGroup{
  if(!dedicatedGroups.includes(value as DedicatedGroup))throw Error('Invalid internal test brand');
  return value as DedicatedGroup;
}
export function internalInput(brand:DedicatedGroup){
  return {
    brand,leadId:'LEAD-999999900010',to:TEST_RECIPIENT,
    subject:'MM-SMTP-CERT-20261203-'+brand.toUpperCase(),
    body:'Prueba tecnica interna de Mail Manager. No es una comunicacion comercial. No responder salvo para una prueba autorizada.',
    basis:'Internal owner mailbox certification only',
    evidenceUrl:'https://example.invalid/internal-smtp-certification'
  };
}
export function testPath(brand:DedicatedGroup){
  return '/var/lib/mail-manager/smtp-cert-20261203-'+testBrand(brand)+'.sqlite';
}
export function prepareInternal(box:Outbox,production:Outbox,brand:DedicatedGroup,from:string){
  if(from!==expectedSenders[brand]||production.isSuppressed(TEST_RECIPIENT))throw Error('Internal sender or recipient blocked');
  return box.prepare(internalInput(brand),from);
}
export async function executeInternal(box:Outbox,production:Outbox,brand:DedicatedGroup,from:string,expected:string,send:Parameters<typeof executeApproved>[3]['send']){
  if(!/^[a-f0-9]{64}$/.test(expected))throw Error('Exact reviewed digest required');
  const prepared=prepareInternal(box,production,brand,from);
  if(prepared.digest!==expected||prepared.status!=='prepared')throw Error('Internal test not approved or already attempted');
  return executeApproved(box,prepared.id,expected,{
    enabled:true,
    verify:()=>{
      if(production.isSuppressed(TEST_RECIPIENT))throw Error('Internal recipient blocked');
      const d=box.draft(prepared.id);
      if(d.from!==from||d.to!==TEST_RECIPIENT||d.brand!==brand||d.digest!==expected)throw Error('Internal test scope mismatch');
    },
    send:async(d,id)=>{
      if(production.isSuppressed(TEST_RECIPIENT))throw Error('Internal recipient blocked');
      return send(d,id);
    }
  });
}
