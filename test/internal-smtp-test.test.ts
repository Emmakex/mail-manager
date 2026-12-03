// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Outbox } from '../src/outbox.ts';
import { prepareInternal,executeInternal,TEST_RECIPIENT,testBrand,testPath } from '../src/internal-smtp-test.ts';

test('internal SMTP uses fixed scope and exact digest, never retries',async()=>{
  const production=new Outbox(':memory:');
  const box=new Outbox(':memory:');
  let sends=0;
  try{
    assert.throws(()=>testBrand('emmake'));
    assert.throws(()=>prepareInternal(box,production,'kairoseth','unrelated@example.invalid'));
    const d=prepareInternal(box,production,'kairoseth','clientes@kairoseth.com');
    assert.equal(prepareInternal(box,production,'kairoseth','clientes@kairoseth.com').id,d.id);
    const send=async(draft:Parameters<Parameters<typeof executeInternal>[5]>[0])=>{
      sends++;
      assert.equal(draft.to,TEST_RECIPIENT);
      assert.equal(draft.from,'clientes@kairoseth.com');
      return true;
    };
    await assert.rejects(executeInternal(box,production,'kairoseth','clientes@kairoseth.com','0'.repeat(64),send));
    assert.equal(sends,0);
    const receipt=await executeInternal(box,production,'kairoseth','clientes@kairoseth.com',d.digest,send);
    assert.equal(receipt.status,'accepted');
    assert.equal(receipt.deliveryConfirmed,false);
    await assert.rejects(executeInternal(box,production,'kairoseth','clientes@kairoseth.com',d.digest,send));
    assert.equal(sends,1);
    assert.equal(production.db.prepare('SELECT count(*) AS n FROM drafts').get()?.n,0);
  }finally{box.close();production.close();}
});
test('global suppression blocks internal test even after reservation',async()=>{
  const production=new Outbox(':memory:');const box=new Outbox(':memory:');
  let sends=0;
  try{
    const d=prepareInternal(box,production,'fliparas','clientes@fliparas.com');
    production.suppress(TEST_RECIPIENT,'owner-block');
    await assert.rejects(executeInternal(box,production,'fliparas','clientes@fliparas.com',d.digest,async()=>{sends++;return true;}));
    assert.equal(sends,0);
    assert.equal(box.receipt(d.id).status,'prepared');
  }finally{box.close();production.close();}
});
test('independent fixed ledgers do not weaken commercial deduplication',()=>{
  const production=new Outbox(':memory:');
  const boxes=[new Outbox(':memory:'),new Outbox(':memory:'),new Outbox(':memory:')];
  try{
    const brands=['kairoseth','iaempleado','fliparas'] as const;
    assert.equal(new Set(brands.map(testPath)).size,3);
    const ds=brands.map((b,i)=>prepareInternal(boxes[i],production,b,'clientes@'+b+'.com'));
    assert.equal(new Set(ds.map(d=>d.id)).size,3);
    assert.equal(production.db.prepare('SELECT count(*) AS n FROM drafts').get()?.n,0);
  }finally{boxes.forEach(b=>b.close());production.close();}
});
