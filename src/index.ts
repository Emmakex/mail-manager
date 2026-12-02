// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server.ts';
void serveStdio(()=>createServer('local'));
