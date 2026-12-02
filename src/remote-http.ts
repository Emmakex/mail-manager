// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { makeHttpServer } from './http-server.ts';

const privateIp=(ip:string)=>isIPv4(ip)&&(ip.startsWith('10.')||ip.startsWith('192.168.')||/^172\.(1[6-9]|2\d|3[01])\./.test(ip));
const host=process.env.MAIL_MANAGER_REMOTE_HOST??'';
const peer=process.env.MAIL_MANAGER_REMOTE_PEER??'';
const key=process.env.MAIL_MANAGER_REMOTE_TOKEN??'';
const port=18766;
if(!privateIp(host)||!privateIp(peer)||host===peer)throw Error('Explicit private bridge addresses required');
if(!Object.values(networkInterfaces()).flat().some(i=>i?.address===host&&!i.internal))throw Error('Bridge address not present');
if(!/^[a-f0-9]{64}$/.test(key)||key===process.env.MAIL_MANAGER_STAGING_TOKEN)throw Error('Dedicated remote key required');
const server=makeHttpServer(key,port,{host,peer});
server.listen(port,host);
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>server.close());
