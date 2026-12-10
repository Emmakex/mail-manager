// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertCommercialJobUnitsIdle,commercialJobUnits,classifyUnitFileListing,parseSystemdUnitPaths} from '../src/commercial-pdf-systemd-preflight.ts';
function fixture(){
  const files=new Map<string,string>(),properties=new Map<string,string>(),paths=new Set<string>(),queries:string[]=[];
  const slice='mailpdfjob.slice';
  for(const [key,value] of Object.entries({LoadState:'loaded',ActiveState:'inactive',SubState:'dead',FragmentPath:'',DropInPaths:'',Transient:'no',ControlGroup:'',IPAddressAllow:'',IPAddressDeny:''}))properties.set(slice+':'+key,value);
  const probe={
    unitFiles:(unit:string)=>files.get(unit)??'',
    property:(unit:string,key:string)=>{queries.push(unit);if(unit.includes('@.'))throw Error('invalid template query');return properties.get(unit+':'+key)??'not-found';},
    exists:(path:string)=>paths.has(path),
    unitPaths:()=>['/etc/systemd/system','/run/systemd/system','/usr/lib/systemd/system']
  };
  return {files,properties,paths,queries,probe,slice};
}
test('real observed inactive synthesized slice and absent template are accepted without show on template',()=>{
  const f=fixture();assert.doesNotThrow(()=>assertCommercialJobUnitsIdle(f.probe));assert.ok(!f.queries.some(x=>x.includes('@.')));
});
test('existing unit file or drop-in always blocks provisioning',()=>{
  for(const unit of commercialJobUnits){
    const f=fixture();f.files.set(unit,unit+' disabled');assert.throws(()=>assertCommercialJobUnitsIdle(f.probe));
    const g=fixture();g.paths.add('/run/systemd/system/'+unit+'.d');assert.throws(()=>assertCommercialJobUnitsIdle(g.probe));
  }
});
test('only an inert unconfigured slice can be accepted as loaded',()=>{
  for(const [k,v] of Object.entries({ActiveState:'active',SubState:'running',FragmentPath:'/etc/systemd/system/mailpdfjob.slice',DropInPaths:'/etc/systemd/system/mailpdfjob.slice.d/test.conf',Transient:'yes',ControlGroup:'/mailpdfjob.slice',IPAddressAllow:'8.8.8.8/32',IPAddressDeny:'any'})){
    const f=fixture();f.properties.set(f.slice+':'+k,v);assert.throws(()=>assertCommercialJobUnitsIdle(f.probe));
  }
  const f=fixture();f.properties.set('mail-commercial-pdf-storage.socket:LoadState','loaded');assert.throws(()=>assertCommercialJobUnitsIdle(f.probe));
});

test('systemctl empty exact-name listing exits 1 without error; reject real failures',()=>{
  const empty={status:1,signal:null,stdout:'',stderr:''};
  assert.equal(classifyUnitFileListing(empty),'');
  assert.equal(classifyUnitFileListing({...empty,status:0,stdout:'unit.service disabled'}),'unit.service disabled');
  for(const bad of [{...empty,status:2},{...empty,status:null,signal:'SIGTERM'},{...empty,error:Error('timeout')},{...empty,stderr:'Failed to connect to bus'},{...empty,stdout:'unexpected output'}])assert.throws(()=>classifyUnitFileListing(bad));
});

test('real multiline systemd unit paths are parsed identically for activation and recovery',()=>{
  const text='/etc/systemd/system\n/run/systemd/system\n/usr/lib/systemd/system\n';
  const f=fixture();
  const probe={...f.probe,unitPaths:()=>parseSystemdUnitPaths(text)};
  assert.deepEqual(probe.unitPaths(),f.probe.unitPaths());
  assert.doesNotThrow(()=>assertCommercialJobUnitsIdle(probe));
  f.paths.add('/run/systemd/system/mail-commercial-pdf-storage.socket.d');
  assert.throws(()=>assertCommercialJobUnitsIdle(probe));
  assert.throws(()=>parseSystemdUnitPaths('/etc/systemd/system\\n/run/systemd/system'));
});
