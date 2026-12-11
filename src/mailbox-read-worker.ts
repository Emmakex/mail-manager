// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Dedicated read-only service. Existing private mailbox config; no send/approval/outbox imports.
import {loadConfig,listGroups,selectMailbox} from './config.ts';
import {listMessages,readMessage} from './inbox.ts';
import {makeMailboxReadBroker} from './mailbox-read-broker.ts';
const config=loadConfig(process.env.MAIL_MANAGER_CONFIG);
if(process.getuid?.()===0||!process.env.MAIL_MANAGER_CONFIG||process.env.LISTEN_PID!==String(process.pid)||process.env.LISTEN_FDS!=='1')throw Error('systemd socket activation required');
const server=makeMailboxReadBroker({
  groups:async()=>listGroups(config),
  list:async({brand,limit})=>{const a=selectMailbox(config,brand);return {group:a.group,data:await listMessages(a.mailbox,a.password,limit)};},
  read:async({brand,uid,uidValidity})=>{const a=selectMailbox(config,brand);return {group:a.group,data:await readMessage(a.mailbox,a.password,uid,uidValidity)};}
});
server.listen({fd:3},()=>console.log('MAIL_READ_BROKER_READY'));
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{server.close();server.closeAllConnections();});
