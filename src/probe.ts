// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import type { Mailbox } from './config.ts';

const tls={rejectUnauthorized:true,minVersion:'TLSv1.2' as const};
export async function probe(mailbox: Mailbox,password:string) {
  const imap = new ImapFlow({
    host:mailbox.imapHost,port:mailbox.imapPort,secure:true,
    auth:{user:mailbox.address,pass:password},tls,
    logger:false,connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000
  });
  // Do not leak provider errors or unsolicited event payloads.
  imap.on('error',()=>{});
  let imapAuthenticated=false, inboxReadable=false, smtpAuthenticated=false;
  try {
    await imap.connect(); imapAuthenticated=true;
    await imap.mailboxOpen('INBOX',{readOnly:true}); inboxReadable=true;
  } catch { /* sanitized status only */ }
  finally { imap.close(); }
  const smtp=nodemailer.createTransport({
    host:mailbox.smtpHost,port:mailbox.smtpPort,secure:mailbox.smtpPort===465,
    requireTLS:mailbox.smtpPort===587,tls,
    auth:{user:mailbox.address,pass:password},
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000,
    logger:false,debug:false
  });
  try { smtpAuthenticated=await smtp.verify(); }
  catch { /* sanitized status only */ }
  finally { smtp.close(); }
  return {imapAuthenticated,inboxReadable,smtpAuthenticated,
    sendingEnabled:false, note:'SMTP authentication does not certify delivery or sender authorization.'};
}
