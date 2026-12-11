// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline root-provisioning candidate. No filesystem writes, DNS, shell,
// network access or systemd operations. Never expose this to MCP or HTTP.
// The caller must independently verify a genuine owner-side capture and
// trusted destination decision, then provision root-only credentials,
// enforce the singleton socket lifecycle and verify the actual OS policy.
import {parseCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
const deny=()=>Error('Commercial PDF worker job unavailable.');
// Exact reviewed static template; a test checks this against the repository
// example. No arbitrary service fragments or executable paths are accepted.
const template="# Disabled candidate: substitute independently reviewed UID and IPv4.\n# Storage identity and separate read-only draft socket must be provisioned first.\n[Service]\nType=exec\nUser=mail-pdf-storage\nGroup=mail-pdf-storage\nWorkingDirectory=/opt/mail-manager-pdf-storage/current\nExecStart=/usr/bin/python3 -I -B /opt/mail-manager-pdf-storage/current/ops/commercial-pdf-storage-broker.py @OWNER_UID@\nEnvironment=MAIL_COMMERCIAL_STORAGE_ENABLED=0\nLoadCredential=permit.json:/run/mail-pdf-storage/permit.json\nLoadCredential=worker.key:/run/mail-pdf-storage/worker.key\nStandardInput=socket\nStandardOutput=journal\nStandardError=journal\nNoNewPrivileges=yes\nProtectSystem=strict\nProtectHome=yes\nPrivateTmp=yes\nPrivateDevices=yes\nProtectKernelTunables=yes\nProtectKernelModules=yes\nProtectControlGroups=yes\nRestrictSUIDSGID=yes\nRestrictAddressFamilies=AF_UNIX AF_INET\nIPAddressDeny=any\nIPAddressAllow=@REVIEWED_IPV4@/32\nCapabilityBoundingSet=\nAmbientCapabilities=\nUMask=0077\nReadWritePaths=/var/lib/mail-manager-pdf-storage /var/lib/mail-manager-pdf-attachments\nInaccessiblePaths=/var/lib/mail-manager /var/lib/mail-manager-owner /etc/mail-manager /etc/mail-manager-owner /etc/mail-manager-oauth /etc/mail-crm\nUnsetEnvironment=NODE_OPTIONS HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy MAIL_MANAGER_CONFIG MAIL_MANAGER_OUTBOX MAIL_MANAGER_SEND_ENABLED MAIL_MANAGER_REVIEWED_SEND_ENABLED\nTasksMax=24\nMemoryMax=160M\nRuntimeMaxSec=20s\nKillMode=control-group\n";
export function renderCommercialPdfWorkerJob(raw:unknown,ownerUid:number,storageUid:number,now=Date.now()){
  const p=parseCommercialStoragePermit(raw,now);
  const uid=(value:number)=>Number.isSafeInteger(value)&&value>0&&value<4294967295;
  if(!uid(ownerUid)||!uid(storageUid)||ownerUid===storageUid)throw deny();
  const directory='/run/mail-pdf-storage/jobs/'+p.binding.reviewId;
  // Only an exact permit can reach here, never a capture-only policy.
  // Keep the existing fixed broker executable, isolated identity, peer
  // checks, resource bounds, read-only draft socket and shared stage lock.
  const replace=(s:string,old:string,value:string)=>{
    if(s.split(old).length!==2)throw deny();
    return s.replace(old,value);
  };
  let unit=replace(template,'@OWNER_UID@',String(ownerUid));
  unit=replace(unit,'@REVIEWED_IPV4@',p.address);
  unit=replace(unit,'LoadCredential=permit.json:/run/mail-pdf-storage/permit.json','LoadCredential=permit.json:'+directory+'/permit.json');
  unit=replace(unit,'LoadCredential=worker.key:/run/mail-pdf-storage/worker.key','LoadCredential=worker.key:'+directory+'/worker.key');
  // Return an inert template with the activation switch still off. The
  // separate provisioner must validate the full unit and OS pin before it
  // explicitly enables the singleton socket for this job. An exact permit
  // deadline is also enforced independently by the existing TS worker.
  return {reviewId:p.binding.reviewId,expiresAt:p.expiresAt,ownerUid,storageUid,
    directory,permitPath:directory+'/permit.json',keyPath:directory+'/worker.key',
    serviceName:'mail-commercial-pdf-storage@.service',socketName:'mail-commercial-pdf-storage.socket',
    permitJson:JSON.stringify(p)+'\n',candidateUnit:unit,
    networkAddress:p.address+'/32',activationRequired:true as const};
}
