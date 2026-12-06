// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {makeLedgerReadBroker} from './ledger-read-broker.ts';
import {createLedgerQueries} from './ledger-read-query.ts';
if(process.getuid?.()===0||process.env.LISTEN_PID!==String(process.pid)||process.env.LISTEN_FDS!=='1')throw Error('systemd socket activation required');
const server=makeLedgerReadBroker(createLedgerQueries('/var/lib/mail-manager/outbox.sqlite'));
server.listen({fd:3},()=>console.log('MAIL_LEDGER_READ_READY'));
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{server.close();server.closeAllConnections();});
