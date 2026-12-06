// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {makeOwnerDraftServer,localOwnerDraftReader} from './owner-draft-reader.ts';
if(process.getuid?.()===0||process.env.LISTEN_PID!==String(process.pid)||process.env.LISTEN_FDS!=='1'||process.argv.length!==2)throw Error('Private socket activation required');
const server=makeOwnerDraftServer(localOwnerDraftReader('/var/lib/mail-manager/outbox.sqlite'));
server.listen({fd:3},()=>console.log('MAIL_OWNER_DRAFT_READER_READY'));
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{server.close();server.closeAllConnections();});
