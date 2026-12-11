// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// CI-only gateway-side client: actual OAuth MCP request, private relay, no owner credential.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createPdfIntakeSocketLab} from '../../src/pdf-intake-socket-lab.ts';
import {makeStatusLab} from '../../src/oauth-status-lab.ts';
import {createResourcePolicy} from '../../src/oauth-resource.ts';
const path=process.argv[2],gid=Number(process.argv[3]);
const client=createPdfIntakeSocketLab(path,0,gid);
const ref={download_url:'https://fixture.example.test/a?sig=synthetic',file_id:'fixture-id',mime_type:'application/pdf'};
const cfg={resource:'https://mail.example.invalid/mcp/mail-manager',issuer:'https://issuer.example.invalid/realms/mail',subject:'synthetic-owner',clientId:'fixture'};
const policy=createResourcePolicy(cfg,async()=>({active:true,iss:cfg.issuer,sub:cfg.subject,client_id:cfg.clientId,aud:cfg.resource,exp:Math.floor(Date.now()/1000)+60,scope:'mail:read'}));
const server=makeStatusLab(policy,undefined,undefined,undefined,true,undefined,client).listen(0,'127.0.0.1');
await once(server,'listening');
try{
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const res=await fetch(url,{method:'POST',headers:{authorization:'Bearer fixture','content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'mail_prepare_pdf_review_lab',arguments:{pdf:ref}}})});
  assert.equal(res.status,200);const body=await res.text();
  assert.match(body,/\/owner\/pdf-review\?reviewId=[a-f0-9]{64}/);
  assert.doesNotMatch(body,/sig=synthetic|fixture-id/);
  await assert.rejects(client.acceptSynthetic(ref));
  console.log('PDF_INTAKE_GATEWAY_MCP_PEER_OK');
}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
