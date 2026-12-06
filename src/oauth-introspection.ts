// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed trusted RFC 7662 endpoint. Never follows redirects or logs tokens.
type Config=Readonly<{endpoint:string;clientId:string;clientSecret:string}>;
const encode=(value:string)=>new URLSearchParams({v:value}).toString().slice(2);
export function createIntrospector(cfg:Config,send:typeof fetch=fetch){
  const endpoint=new URL(cfg.endpoint);
  if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||
    !cfg.clientId||cfg.clientId.length>256||!cfg.clientSecret||cfg.clientSecret.length>4096)throw Error('Invalid introspection configuration');
  const authorization='Basic '+Buffer.from(encode(cfg.clientId)+':'+encode(cfg.clientSecret),'utf8').toString('base64');
  return async(token:string):Promise<unknown>=>{
    try{
      if(!token||token.length>8192||!/^[A-Za-z0-9._~+\/-]+=*$/.test(token))throw Error();
      const res=await send(endpoint.href,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3000),
        headers:{authorization,accept:'application/json','content-type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({token,token_type_hint:'access_token'}).toString()});
      if(!res.ok||res.redirected||!/^application\/json(?:\s*;|$)/i.test(res.headers.get('content-type')??'')||!res.body){
        await res.body?.cancel();throw Error();
      }
      const reader=res.body.getReader();
      const chunks:Uint8Array[]=[];let size=0;
      try{
        for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32768)throw Error();chunks.push(value);}
      }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
      const data:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      if(!data||typeof data!=='object'||Array.isArray(data)||typeof (data as Record<string,unknown>).active!=='boolean')throw Error();
      return data;
    }catch{throw Error('Token introspection unavailable');}
  };
}
