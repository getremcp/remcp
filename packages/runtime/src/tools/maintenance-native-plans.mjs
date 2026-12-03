import {randomUUID} from 'node:crypto';
const ttl=300000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const name=/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,119}\.(?:tmp|temp)$/iu;
const protectedName=/(?:password|credential|secret|token|id_rsa|\.env|\.\.)/i;
const reject=()=>{throw Error('maintenance_native_refused');};
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===k;
const int=v=>Number.isSafeInteger(v)&&v>=0;
function validateActions(actions,normalizeName){
 if(!Array.isArray(actions)||actions.length>20)reject();
 const ids=new Set(),paths=new Set();
 for(const a of actions){
  if(!exact(a,'ageDays,bytes,id,path,snapshot')||typeof a.id!=='string'||!uuid.test(a.id)||
   typeof a.path!=='string'||!name.test(a.path)||protectedName.test(a.path)||!int(a.bytes)||a.bytes>64*1024**2||
   !int(a.ageDays)||a.ageDays<7||typeof a.snapshot!=='string'||!(/^[a-f0-9]{64}$/).test(a.snapshot)||ids.has(a.id)||paths.has(normalizeName(a.path)))reject();
  ids.add(a.id);paths.add(normalizeName(a.path));
 }
 return actions;
}
export function createNativeMaintenancePlans(config,{available,rootValid,inside,invoke,normalizeName=name=>name}){
 const plans=new Map(),roots=config.localRoots,allowed=config.allowedRoots,purgeEnabled=config.purgeEnabled===true;
 const check=root=>{if(!available(config)||!rootValid(root)||!roots.includes(root)||!allowed.some(b=>inside(root,b)))reject();};
 const sweep=()=>{for(const [id,p] of plans)if(p.expiresAt<=Date.now())plans.delete(id);};
 const validRecovery=args=>typeof args.quarantineId==='string'&&uuid.test(args.quarantineId)&&
  (args.operation==='restore'||args.operation==='purge'&&purgeEnabled);
 async function prepareInternal(args,options={},recovery=false){
  if(!exact(args,recovery?'operation,quarantineId,root':'root')||recovery&&!validRecovery(args))reject();
  check(args.root);sweep();if(plans.size>=8)reject();
  const {root,...rest}=args,result=await invoke(root,recovery?'prepareRecovery':'scan',rest,purgeEnabled,options.signal);
  if(!exact(result,'actions,truncated')||typeof result.truncated!=='boolean')reject();
  validateActions(result.actions,normalizeName);
  const planId=randomUUID(),expiresAt=Date.now()+ttl;
  if(result.actions.length){sweep();if(plans.size>=8)reject();plans.set(planId,{...args,expiresAt,actions:structuredClone(result.actions)});}
  return {...result,planId,expiresAt,mutated:false};
 }
 async function applyInternal(args,options={},recovery=false){
  if(!exact(args,recovery?'actions,operation,planId,quarantineId,root':'actions,planId,root')||recovery&&!validRecovery(args)||
   typeof args.planId!=='string'||!uuid.test(args.planId)||!Array.isArray(args.actions)||!args.actions.length)reject();
  validateActions(args.actions,normalizeName);check(args.root);sweep();const p=plans.get(args.planId);
  if(!p||p.root!==args.root||p.operation!==args.operation||p.quarantineId!==args.quarantineId)reject();
  const selected=args.actions.map(a=>{
   const original=p.actions.find(x=>x.id===a.id);if(!original||Object.keys(original).some(k=>a[k]!==original[k]))reject();return original;
  });
  plans.delete(args.planId);
  const {root,...rest}=args,receipt=await invoke(root,recovery?'applyRecovery':'apply',{...rest,actions:selected,expiresAt:p.expiresAt},purgeEnabled,options.signal);
  const status=recovery?args.operation==='restore'?'restored':'purged':'quarantined';
  if(!exact(receipt,'actions,planId,status')||receipt.planId!==args.planId||receipt.status!==status||
   !Array.isArray(receipt.actions)||receipt.actions.length!==selected.length||new Set(receipt.actions.map(a=>a?.id)).size!==selected.length||
   receipt.actions.some(a=>!exact(a,'id,status')||a.status!==status||!selected.some(s=>s.id===a.id)))reject();
  return receipt;
 }
 return {
  prepare:(args,options)=>prepareInternal(args,options),
  apply:(args,options)=>applyInternal(args,options),
  prepareRecovery:(args,options)=>prepareInternal(args,options,true),
  applyRecovery:(args,options)=>applyInternal(args,options,true),
  async listRecovery(args,{signal}={}){
   if(!exact(args,'root'))reject();check(args.root);
   const v=await invoke(args.root,'list',{},purgeEnabled,signal);
   if(!exact(v,'batches,purgeEnabled,truncated,unverified')||v.purgeEnabled!==purgeEnabled||typeof v.truncated!=='boolean'||!int(v.unverified)||
    !Array.isArray(v.batches)||v.batches.length>20||new Set(v.batches.map(b=>b?.quarantineId)).size!==v.batches.length||
    v.batches.some(b=>!exact(b,'bytes,count,createdAt,quarantineId')||typeof b.quarantineId!=='string'||!uuid.test(b.quarantineId)||!int(b.bytes)||!int(b.createdAt)||!int(b.count)||b.count<1||b.count>20))reject();
   return v;
  }
 };
}
