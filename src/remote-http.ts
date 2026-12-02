// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { isIPv4 } from 'node:net';
import { makeHttpServer } from './http-server.ts';

const privateIp=(ip:string)=>isIPv4(ip)&&(ip.startsWith('10.')||ip.startsWith('192.168.')||/^172\.(1[6-9]|2\d|3[01])\./.test(ip));
const host=process.env.MAIL_MANAGER_REMOTE_HOST??'';
const peer=process.env.MAIL_MANAGER_REMOTE_PEER??'';
const key=process.env.MAIL_MANAGER_REMOTE_TOKEN??'';
const port=18766;
if(!privateIp(host)||!privateIp(peer)||host===peer)throw Error('Explicit private bridge addresses required');
// Explicit bind fails closed if the bridge IP is unavailable. Interface enumeration
// requires AF_NETLINK on Linux and is incompatible with the restricted service.
if(!/^[a-f0-9]{64}$/.test(key)||key===process.env.MAIL_MANAGER_STAGING_TOKEN)throw Error('Dedicated remote key required');
const server=makeHttpServer(key,port,{host,peer});
server.once('error',()=>{console.error('Remote listener bind failed');process.exitCode=1;});
server.listen(port,host,()=>console.log('Restricted remote listener ready'));
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>server.close());
