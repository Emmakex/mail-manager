// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import nodemailer from 'nodemailer';
import type { SendMailOptions } from 'nodemailer';
import type { Mailbox } from './config.ts';
import type { Draft } from './outbox.ts';
import type { Presentation } from './reviewed-send.ts';
import {replyHeaders} from './reply-contract.ts';

// Construct the exact MIME options without opening a network connection.
export function buildMail(draft:Draft,messageId:string,presentation?:Presentation):SendMailOptions{
  return {from:draft.from,to:draft.to,subject:draft.subject,text:draft.body,
    ...(presentation?{html:presentation.html,...(presentation.attachment?{attachments:[{filename:presentation.attachment.filename,content:presentation.attachment.content,contentType:'application/pdf'}]}:{})}:{}),
    ...(draft.thread?replyHeaders(draft.thread):{}),
    messageId,envelope:{from:draft.from,to:[draft.to]},disableFileAccess:true,disableUrlAccess:true};
}

export async function sendOne(mailbox:Mailbox,password:string,draft:Draft,messageId:string,presentation?:Presentation){
  if(draft.from!==mailbox.address)throw Error('Sender mismatch');
  const smtp=nodemailer.createTransport({
    host:mailbox.smtpHost,port:mailbox.smtpPort,secure:mailbox.smtpPort===465,
    requireTLS:mailbox.smtpPort===587,tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},
    auth:{user:mailbox.address,pass:password},
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,
    logger:false,debug:false,disableFileAccess:true,disableUrlAccess:true
  });
  const timer=setTimeout(()=>smtp.close(),45000);
  try{
    const info=await smtp.sendMail(buildMail(draft,messageId,presentation));
    return info.accepted.length===1&&String(info.accepted[0]).toLowerCase()===draft.to.toLowerCase()&&info.rejected.length===0;
  }finally{clearTimeout(timer);smtp.close();}
}
