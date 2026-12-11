const CVE=/^CVE-\d{4}-\d{4,12}$/;
const endpoint='https://cveawg.mitre.org/api/cve/';
const versions=[['cvssV4_0','4.0'],['cvssV3_1','3.1'],['cvssV3_0','3.0']];
const cache=new Map();
const LIMIT=512*1024;
function scores(container,source){
 if(!Array.isArray(container?.metrics))return [];
 const out=[];
 for(const metric of container.metrics.slice(0,100)){
  // Do not collapse scenario-specific scores into a general device severity.
  if(Array.isArray(metric?.scenarios)&&metric.scenarios.some(x=>x?.value!=='GENERAL'))continue;
  for(const [key,version] of versions){
   const value=metric?.[key],score=value?.baseScore;
   if(value?.version!==version||typeof score!=='number'||!Number.isFinite(score)||score<0||score>10)continue;
   out.push({cvss:score,cvssVersion:version,cvssSource:source});
  }
 }
 return out;
}
export function cveRecordScore(record,id){
 if(!CVE.test(id)||record?.cveMetadata?.cveId!==id||record?.cveMetadata?.state!=='PUBLISHED')return null;
 const cna=scores(record.containers?.cna,'cve-record-cna');
 const adp=Array.isArray(record.containers?.adp)?record.containers.adp.slice(0,20).flatMap(c=>scores(c,'cve-record-adp')):[];
 for(const group of [cna,adp]){
  for(const [,version] of versions){
   const matches=group.filter(x=>x.cvssVersion===version);
   if(matches.length)return new Set(matches.map(x=>x.cvss)).size===1?matches[0]:null;
  }
 }
 return null;
}
async function boundedJson(response){
 if(!response.ok||!response.body)return null;
 const size=Number(response.headers.get('content-length'));
 if(Number.isFinite(size)&&size>LIMIT){await response.body.cancel();return null;}
 const reader=response.body.getReader(),chunks=[];let total=0;
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   total+=value.byteLength;if(total>LIMIT){await reader.cancel();return null;}
   chunks.push(Buffer.from(value));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }finally{reader.releaseLock()}
}
async function lookup(id,{signal,fetcher,now,useCache}){
 if(useCache){
  const found=cache.get(id);if(found&&found.expires>now)return found.score;
 }
 try{
  const deadline=AbortSignal.timeout(3500);
  const response=await fetcher(endpoint+id,{method:'GET',redirect:'error',credentials:'omit',
   headers:{accept:'application/json'},signal:signal?AbortSignal.any([signal,deadline]):deadline});
  const score=cveRecordScore(await boundedJson(response),id);
  if(useCache){
   if(cache.size>=256)cache.delete(cache.keys().next().value);
   cache.set(id,{score,expires:now+(score?6:1)*3600000});
  }
  return score;
 }catch{signal?.throwIfAborted();return null}
}
export async function enrichCveReport(report,{enabled=process.env.REMCP_RUNTIME_MAINTENANCE_CVSS==='1',signal,fetcher=fetch,now=Date.now(),useCache=true}={}){
 if(!enabled)return {...report,cvssCoverage:'not_enabled'};
 signal?.throwIfAborted();
 const ids=[...new Set(report.items.map(row=>row.advisoryIds?.[0]).filter(id=>typeof id==='string'&&CVE.test(id)))].slice(0,12);
 const values=new Map();
 for(let offset=0;offset<ids.length;offset+=3){
  signal?.throwIfAborted();
  const chunk=ids.slice(offset,offset+3);
  await Promise.all(chunk.map(async id=>{values.set(id,await lookup(id,{signal,fetcher,now,useCache}))}));
 }
 signal?.throwIfAborted();
 const items=report.items.map(row=>({...row,...(values.get(row.advisoryIds?.[0])??{})}));
 return {...report,items,cvssCoverage:'bounded_public_cve_records',cvssCount:items.filter(row=>typeof row.cvss==='number').length};
}
