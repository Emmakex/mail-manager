// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Transport-independent bounded response validation. No DNS, HTTPS or socket imports.
import {MAX_PDF} from './reviewed-send.ts';
const denied=()=>Error('PDF reference or download rejected');
type Reply=Readonly<{status:number;headers:Record<string,string|string[]|undefined>;body:AsyncIterable<Uint8Array>}>;
export type PdfReplyProgress='download-http-status'|'download-headers'|'download-body'|'download-format';
export async function collectPdfReply(r:Reply,check:()=>void=()=>{},progress:(phase:PdfReplyProgress)=>void=()=>{}):Promise<Buffer>{
  check();
  const h=r.headers,length=h['content-length'];
  progress('download-http-status');
  if(r.status!==200)throw denied();
  progress('download-headers');
  if(h['content-type']!=='application/pdf'||h['content-range']!==undefined||
      (h['content-encoding']!==undefined&&h['content-encoding']!=='identity')||
      (length!==undefined&&(typeof length!=='string'||!/^[1-9]\d{0,7}$/.test(length)||Number(length)>MAX_PDF)))throw denied();
  const chunks:Buffer[]=[];let size=0;
  try{
  progress('download-body');
  for await(const chunk of r.body){
    check();
    if(!(chunk instanceof Uint8Array))throw denied();
    size+=chunk.byteLength;if(size>MAX_PDF)throw denied();
    if(chunk.byteLength)chunks.push(Buffer.from(chunk));
  }
  check();
  if(size<5||(length!==undefined&&size!==Number(length)))throw denied();
  progress('download-format');
  const bytes=Buffer.concat(chunks,size);
  // Format signature and a final EOF marker are basic sanity checks only,
  // not structural PDF validation, malware screening or provenance.
  if(bytes.subarray(0,5).toString('ascii')!=='%PDF-'||
     !/%%EOF[\x09\x0a\x0c\x0d\x20]*$/.test(bytes.subarray(-1024).toString('latin1')))throw denied();
  return bytes;
  }finally{for(const chunk of chunks)chunk.fill(0);}
}
