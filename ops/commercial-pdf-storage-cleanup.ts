// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Internal child of the retention executor holding the shared exclusive lock.
import {cleanupCommercialPdfStage,COMMERCIAL_PDF_STAGE} from '../src/commercial-pdf-stage.ts';
try{
  const uid=process.getuid?.();
  if(!uid||process.argv.length!==2||process.env.MAIL_COMMERCIAL_CLEANUP_ENABLED!=='1')throw Error('disabled');
  const r=cleanupCommercialPdfStage(COMMERCIAL_PDF_STAGE,uid);
  console.log('COMMERCIAL_PDF_CLEANUP removed='+r.removed+' retained='+r.retained+' requiresReview='+r.requiresReview);
  if(r.requiresReview)process.exitCode=1;
}catch{console.error('COMMERCIAL_PDF_CLEANUP_REJECTED');process.exitCode=1;}
