// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Authenticated loopback or restricted reverse-proxy transport.
import { createServer } from 'node:http';
import { createHash,timingSafeEqual } from 'node:crypto';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createServer as createTools } from './server.ts';

const digest=(value:string)=>createHash('sha256').update(value,'utf8').digest();
export type RemoteProfile={host:string;peer:string};
export function makeHttpServer(token:string,port:number,remote?:RemoteProfile) {
  if(!/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw new Error('Missing or invalid private staging token');
  if(!Number.isInteger(port)||port<1024||port>65535) throw new Error('Invalid loopback port');
  const expected=digest('Bearer '+token);
  const handler=createMcpHandler(()=>createTools(remote?'remote':'local'));
  const nodeHandler=toNodeHandler(handler);
  const hosts=new Set(remote?[remote.host+':'+port]:['127.0.0.1:'+port,'localhost:'+port]);
  const server=createServer({requestTimeout:30000,headersTimeout:10000,maxHeaderSize:8192},(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    const reject=(status:number)=>{res.statusCode=status;res.end();};
    if((remote&&req.socket.remoteAddress!==remote.peer)||!hosts.has(req.headers.host??'')||req.headers.origin!==undefined) return reject(403);
    if(!remote&&req.url==='/health'&&req.method==='GET'){
      res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({ok:true,sendingEnabled:process.env.MAIL_MANAGER_SEND_ENABLED==='true'&&process.env.MAIL_MANAGER_OUTBOX==='/var/lib/mail-manager/outbox.sqlite',reviewedSendingEnabled:process.env.MAIL_MANAGER_REVIEWED_SEND_ENABLED==='true'&&process.env.MAIL_MANAGER_OUTBOX==='/var/lib/mail-manager/outbox.sqlite'}));
    }
    if(req.url!=='/mcp') return reject(404);
    const auth=req.headers.authorization;
    if(typeof auth!=='string'||!timingSafeEqual(digest(auth),expected)){
      res.setHeader('WWW-Authenticate','Bearer');return reject(401);
    }
    if(req.method!=='POST'&&req.method!=='GET'&&req.method!=='DELETE')return reject(405);
    // Staging clients are bounded to one owner and this listener is not public.
    if(req.method==='POST'){
      const length=req.headers['content-length'];
      if(typeof length!=='string'||!/^\d+$/.test(length)||Number(length)>65536)return reject(413);
      if(req.headers['transfer-encoding']!==undefined)return reject(400);
    }
    void Promise.resolve(nodeHandler(req,res)).catch(()=>{
      if(!res.headersSent)res.statusCode=500;
      res.end();
    });
  });
  server.maxConnections=16;
  server.keepAliveTimeout=5000;
  server.on('close',()=>{void handler.close();});
  return server;
}
