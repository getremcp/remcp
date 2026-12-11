// Local interactive consent for the distinct read-only Windows capability.
import {createInterface} from 'node:readline/promises';
import {localWindowsFileStorage} from './local-storage.mjs';
import {rootValid,validDigest} from './contract.mjs';
import {e2eeFingerprint} from '../../agent-e2ee-crypto.mjs';
const deny=()=>{throw Error('Windows E2EE file approval refused');};
export async function manageWindowsFileConsent(config,action,flags={},options={}){
 const {interactive=Boolean(process.stdin.isTTY&&process.stdout.isTTY),ask:prompt,storage=localWindowsFileStorage,platform=process.platform,arch=process.arch}=options;
 if(platform!=='win32'||arch!=='x64'||config?.e2eeIdentity!==true||!interactive)deny();
 let reader,ask=prompt,local;
 if(!ask){reader=createInterface({input:process.stdin,output:process.stdout,terminal:true});ask=q=>reader.question(q);}
 try{
  if(action==='windows-files-revoke'){
   if(Object.keys(flags).length)deny();
   if(await ask('Revoke ALL dedicated Windows E2EE file grants (other peers unchanged)? Type REVOKE: ')!=='REVOKE')deny();
   local=await storage(config,{create:true});await local.revokeAll();return {revoked:true,mode:'windows-files-read'};
  }
  if(action!=='windows-files-trust'||Object.keys(flags).some(k=>!['root','public-key','fingerprint'].includes(k)))deny();
  const root=flags.root,clientPublicKey=flags['public-key'],clientFingerprint=flags.fingerprint;
  if(!rootValid(root)||!validDigest(clientFingerprint)||typeof clientPublicKey!=='string'||await e2eeFingerprint(clientPublicKey)!==clientFingerprint)deny();
  if(await ask('Independently verify and enter the full client fingerprint: ')!==clientFingerprint)deny();
  if(await ask('Allow read-only encrypted access to '+root+' and its descendants for up to 24 hours? No write/terminal access. Type APPROVE: ')!=='APPROVE')deny();
  local=await storage(config,{create:true});const grant=await local.approve({root,clientPublicKey,clientFingerprint});
  return {approved:true,mode:'windows-files-read',root:grant.root,fingerprint:clientFingerprint,expiresAt:grant.expiresAt,restartRequired:true};
 }finally{try{local?.close?.();}finally{reader?.close();}}
}
