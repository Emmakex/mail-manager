// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Bounded public ingress protection. Client IP is a rate-limit hint, never auth.
import {isIP,SocketAddress} from 'node:net';
import {createHash,randomBytes} from 'node:crypto';
const LIMIT=256,WINDOW=60_000,PER_SOURCE=12,GLOBAL=96;
export const OWNER_CLIENT_HEADER='x-mail-owner-client-ip';
export function ownerSource(value:unknown):string|undefined{
  if(typeof value!=='string'||value.length>64||value.includes('%')||!isIP(value))return undefined;
  try{
    const family=isIP(value)===4?'ipv4':'ipv6';
    const addr=new SocketAddress({address:value,family}).address;
    if(family==='ipv6'){
      // inet_ntop can return IPv4-mapped addresses in dotted notation.
      const mapped=addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
      if(mapped&&isIP(mapped[1])===4)return mapped[1];
      // Group IPv6 addresses by /64 to limit trivial address rotation.
      // SocketAddress canonicalizes; expand compressed groups first.
      const [left,right]=addr.split('::');
      const a=left?left.split(':'):[],b=right?right.split(':'):[];
      const groups=right===undefined?a:[...a,...Array(8-a.length-b.length).fill('0'),...b];
      if(groups.length!==8)return undefined;
      // IPv4-mapped IPv6 must share the same IPv4 quota.
      if(groups.slice(0,5).every(x=>parseInt(x,16)===0)&&parseInt(groups[5],16)===65535){
        const hi=parseInt(groups[6],16),lo=parseInt(groups[7],16);
        return [hi>>8,hi&255,lo>>8,lo&255].join('.');
      }
      return groups.slice(0,4).map(x=>parseInt(x,16).toString(16)).join(':')+'::/64';
    }
    return addr;
  }catch{return undefined;}
}
export class OwnerIngress{
  #salt=randomBytes(32);
  #sources=new Map<string,number[]>();
  #global:number[]=[];
  key(raw:unknown){
    const source=ownerSource(raw);
    return source===undefined?undefined:createHash('sha256').update(this.#salt).update(source).digest('hex');
  }
  admit(key:string,now:number){
    if(!/^[a-f0-9]{64}$/.test(key)||!Number.isSafeInteger(now))return false;
    this.#global=this.#global.filter(t=>t>now-WINDOW);
    for(const [k,v] of this.#sources){
      const live=v.filter(t=>t>now-WINDOW);
      if(live.length)this.#sources.set(k,live);else this.#sources.delete(k);
    }
    const bucket=this.#sources.get(key)??[];
    if(this.#global.length>=GLOBAL||bucket.length>=PER_SOURCE||(!this.#sources.has(key)&&this.#sources.size>=LIMIT))return false;
    bucket.push(now);this.#sources.set(key,bucket);this.#global.push(now);return true;
  }
}
