// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,chmod,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Outbox} from '../src/outbox.ts';
import {openWalKeeper} from '../src/ledger-wal-keeper.ts';
import {createLedgerQueries} from '../src/ledger-read-query.ts';
test('keeper creates WAL sidecars with no active transaction and sees current ledger writes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ledger-wal-'));const path=join(dir,'outbox.sqlite');
  try{
    const initial=new Outbox(path);initial.close();await chmod(path,0o600);
    const keeper=openWalKeeper(path);
    try{
      for(const suffix of ['-wal','-shm'])assert.ok((await stat(path+suffix)).isFile());
      const reads=createLedgerQueries(path);
      const input={to:'fixture@example.invalid',leadId:'LEAD-1234'};
      assert.deepEqual(await reads.contact(input),{blocked:false,reserved:false});
      assert.throws(()=>keeper.exec('DELETE FROM drafts'));
      const writer=new Outbox(path);
      try{writer.suppress(input.to,'owner-block');}finally{writer.close();}
      assert.deepEqual(await reads.contact(input),{blocked:true,reserved:false});
    }finally{keeper.close();}
    const missing=join(dir,'missing.sqlite');assert.throws(()=>openWalKeeper(missing));await assert.rejects(stat(missing));
  }finally{await rm(dir,{recursive:true,force:true});}
});
