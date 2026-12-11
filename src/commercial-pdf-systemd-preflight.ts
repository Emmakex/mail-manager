// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Pure, fixed-unit preflight. No execution here; the operator supplies
// real systemctl/systemd-analyze and lstat adapters.
export const commercialJobUnits=[
  'mail-commercial-pdf-storage.socket','mail-commercial-pdf-storage@.service',
  'mailpdfjob.slice','mail-commercial-pdf-job-expiry.timer',
  'mail-commercial-pdf-job-expiry.service','mail-commercial-pdf-pilot-rollback.timer',
  'mail-commercial-pdf-pilot-rollback.service','mail-commercial-pdf-storage@job.service'
] as const;
type Probe={unitFiles:(unit:string)=>string;property:(unit:string,property:string)=>string;exists:(path:string)=>boolean;unitPaths:()=>string[];stage?:(code:string)=>void};
const deny=()=>Error('Commercial PDF job units not idle.');
export function classifyUnitFileListing(r:{status:number|null;signal:string|null;error?:Error;stdout:string;stderr:string}){
  // systemctl returns 1 for an empty exact-name listing. Accept only that
  // precise result; a timeout, signal, stderr or output on exit 1 is fatal.
  if(r.error||r.signal!==null||r.stderr.trim()!==''||typeof r.stdout!=='string')throw deny();
  if(r.status===0)return r.stdout;
  if(r.status===1&&r.stdout.trim()==='')return '';
  throw deny();
}
// Both activation and recovery parse actual line-delimited systemd output.
export function parseSystemdUnitPaths(stdout:string){
  const paths=stdout.split('\n').filter(Boolean);
  if(!paths.length||paths.length>128||paths.some(x=>!x.startsWith('/')||x.includes('\0')||x.includes('\r')||x.includes('\n')||x.includes('\\')))throw deny();
  return paths;
}
export function assertCommercialJobUnitsIdle(p:Probe){
  p.stage?.('UNIT_PATHS');
  const paths=p.unitPaths();
  if(!paths.length||paths.length>128||paths.some(x=>!x.startsWith('/')||x.includes('\0')||x.includes('\n')))throw deny();
  for(const [index,unit] of commercialJobUnits.entries()){
    p.stage?.('UNIT_'+index+'_FILES');
    // systemctl show is invalid for a template; inspect installed unit files
    // and exact drop-in directories instead. The caller separately enumerates
    // all actual worker instances and checks singleton socket/claim absence.
    if(p.unitFiles(unit).trim())throw deny();
    p.stage?.('UNIT_'+index+'_PATHS');
    for(const path of paths){
      if(p.exists(path+'/'+unit)||p.exists(path+'/'+unit+'.d'))throw deny();
    }
    if(unit.includes('@.'))continue;
    p.stage?.('UNIT_'+index+'_LOAD');
    const load=p.property(unit,'LoadState');
    if(load==='not-found')continue;
    // systemd synthesizes an empty inactive slice object when queried.
    // Accept only this specific inert object, never an installed slice,
    // a transient unit, a live cgroup or one with effective drop-ins.
    p.stage?.('UNIT_'+index+'_INERT_SLICE');
    if(unit!=='mailpdfjob.slice'||load!=='loaded'||
       p.property(unit,'ActiveState')!=='inactive'||p.property(unit,'SubState')!=='dead'||
       p.property(unit,'FragmentPath')!==''||p.property(unit,'DropInPaths')!==''||
       p.property(unit,'Transient')!=='no'||p.property(unit,'ControlGroup')!==''||
       p.property(unit,'IPAddressAllow')!==''||p.property(unit,'IPAddressDeny')!=='')throw deny();
  }
}
