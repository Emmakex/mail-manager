// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Pure, fixed-unit preflight. No execution here; the operator supplies
// real systemctl/systemd-analyze and lstat adapters.
export const commercialJobUnits=[
  'mail-commercial-pdf-storage.socket','mail-commercial-pdf-storage@.service',
  'mailpdfjob.slice','mail-commercial-pdf-job-expiry.timer',
  'mail-commercial-pdf-job-expiry.service','mail-commercial-pdf-pilot-rollback.timer',
  'mail-commercial-pdf-pilot-rollback.service'
] as const;
type Probe={unitFiles:(unit:string)=>string;property:(unit:string,property:string)=>string;exists:(path:string)=>boolean;unitPaths:()=>string[]};
const deny=()=>Error('Commercial PDF job units not idle.');
export function assertCommercialJobUnitsIdle(p:Probe){
  const paths=p.unitPaths();
  if(!paths.length||paths.length>128||paths.some(x=>!x.startsWith('/')||x.includes('\0')||x.includes('\n')))throw deny();
  for(const unit of commercialJobUnits){
    // systemctl show is invalid for a template; inspect installed unit files
    // and exact drop-in directories instead. The caller separately enumerates
    // all actual worker instances and checks singleton socket/claim absence.
    if(p.unitFiles(unit).trim())throw deny();
    for(const path of paths){
      if(p.exists(path+'/'+unit)||p.exists(path+'/'+unit+'.d'))throw deny();
    }
    if(unit.includes('@.'))continue;
    const load=p.property(unit,'LoadState');
    if(load==='not-found')continue;
    // systemd synthesizes an empty inactive slice object when queried.
    // Accept only this specific inert object, never an installed slice,
    // a transient unit, a live cgroup or one with effective drop-ins.
    if(unit!=='mailpdfjob.slice'||load!=='loaded'||
       p.property(unit,'ActiveState')!=='inactive'||p.property(unit,'SubState')!=='dead'||
       p.property(unit,'FragmentPath')!==''||p.property(unit,'DropInPaths')!==''||
       p.property(unit,'Transient')!=='no'||p.property(unit,'ControlGroup')!==''||
       p.property(unit,'IPAddressAllow')!==''||p.property(unit,'IPAddressDeny')!=='')throw deny();
  }
}
