// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,copyFileSync,renameSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {EpochFencedPdfLab,initializePdfEpochAnchor,rotatePdfEpochAfterRestore} from '../src/pdf-epoch-fenced-lab.ts';
const ref={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',mime_type:'application/pdf'};
const binding={subject:'synthetic-owner',session:'session-1'};
const review={reviewed:true as const,host:'fixture.example.test',expectedSha256:'a'.repeat(64),expiresAt:2000};
const deny=/^Error: PDF epoch laboratory rejected\.$/;
function setup(){
  const root=mkdtempSync(join(tmpdir(),'mail-pdf-epoch-'));
  const anchorDir=join(root,'anchor'),ledgerDir=join(root,'ledger');
  mkdirSync(anchorDir,{mode:0o700});mkdirSync(ledgerDir,{mode:0o700});
  const anchor=join(anchorDir,'anchor.sqlite'),ledger=join(ledgerDir,'ledger.sqlite'),master=randomBytes(32);
  initializePdfEpochAnchor(anchor,master);
  const lab=new EpochFencedPdfLab(anchor,ledger,master,()=>1000);lab.initializeFreshLedger();
  return {root,anchor,ledger,master,lab,cleanup:()=>{lab.close();rmSync(root,{recursive:true,force:true});}};
}
test('rotated independent epoch rejects restored ledger with previously consumed nonce',()=>{
  const f=setup();try{
    const id=f.lab.issueSynthetic(ref,binding,review),snapshot=join(f.root,'snapshot.sqlite');
    copyFileSync(f.ledger,snapshot);
    assert.equal(f.lab.consumeSynthetic(id,ref,binding,review).labMatch,true);
    rotatePdfEpochAfterRestore(f.anchor,f.master);
    copyFileSync(snapshot,f.ledger);
    assert.throws(()=>f.lab.consumeSynthetic(id,ref,binding,review),deny);
    assert.throws(()=>f.lab.issueSynthetic(ref,binding,review),deny);
  }finally{f.cleanup();}
});
test('rotation invalidates all pending authorizations, fresh ledger must be explicit',()=>{
  const f=setup();try{
    const id=f.lab.issueSynthetic(ref,binding,review);
    rotatePdfEpochAfterRestore(f.anchor,f.master);
    assert.throws(()=>f.lab.consumeSynthetic(id,ref,binding,review),deny);
    assert.throws(()=>f.lab.initializeFreshLedger(),deny);
    renameSync(f.ledger,join(f.root,'retired.sqlite'));
    assert.throws(()=>f.lab.issueSynthetic(ref,binding,review),deny);
    f.lab.initializeFreshLedger();
    assert.throws(()=>f.lab.consumeSynthetic(id,ref,binding,review),deny);
    const fresh=f.lab.issueSynthetic(ref,binding,review);
    assert.equal(f.lab.consumeSynthetic(fresh,ref,binding,review).labMatch,true);
  }finally{f.cleanup();}
});
test('missing anchor, wrong master, and repeated initialization fail closed',()=>{
  const f=setup();try{
    const id=f.lab.issueSynthetic(ref,binding,review);
    assert.throws(()=>initializePdfEpochAnchor(f.anchor,f.master),deny);
    assert.throws(()=>rotatePdfEpochAfterRestore(f.anchor,randomBytes(32)),deny);
    const wrong=new EpochFencedPdfLab(f.anchor,f.ledger,randomBytes(32),()=>1000);
    try{assert.throws(()=>wrong.consumeSynthetic(id,ref,binding,review),deny);}finally{wrong.close();}
    renameSync(f.anchor,join(f.root,'retired-anchor.sqlite'));
    assert.throws(()=>f.lab.consumeSynthetic(id,ref,binding,review),deny);
  }finally{f.cleanup();}
});
test('anchor and ledger must be in distinct private directories',()=>{
  const f=setup();try{
    assert.throws(()=>new EpochFencedPdfLab(f.anchor,join(f.root,'anchor','other.sqlite'),f.master),deny);
    chmodSync(f.anchor,0o644);
    assert.throws(()=>f.lab.issueSynthetic(ref,binding,review),deny);
  }finally{f.cleanup();}
});
test('pre-existing wrapper reads current epoch on each operation',()=>{
  const f=setup();try{
    const peer=new EpochFencedPdfLab(f.anchor,f.ledger,f.master,()=>1000);
    try{
      const id=peer.issueSynthetic(ref,binding,review);
      assert.equal(f.lab.consumeSynthetic(id,ref,binding,review).labMatch,true);
      rotatePdfEpochAfterRestore(f.anchor,f.master);
      assert.throws(()=>peer.issueSynthetic(ref,binding,review),deny);
      assert.throws(()=>peer.consumeSynthetic(id,ref,binding,review),deny);
    }finally{peer.close();}
  }finally{f.cleanup();}
});
