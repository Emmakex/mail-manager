// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { makeHttpServer } from './http-server.ts';
const port=Number(process.env.MAIL_MANAGER_HTTP_PORT??'18765');
const server=makeHttpServer(process.env.MAIL_MANAGER_STAGING_TOKEN??'',port);
server.listen(port,'127.0.0.1');
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>server.close());
