// Attest *every* file extracted from a reviewed Microsoft .NET SDK ZIP.
// Hash format is: sorted relative POSIX path, TAB, decimal byte count, TAB,
// lowercase file SHA-256, newline. No symlinks, junctions, or extra files allowed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function sha256File(file) {
  const hash=crypto.createHash('sha256');
  const fd=fs.openSync(file,'r');
  const chunk=Buffer.allocUnsafe(128*1024);
  try {
    while(true){
      const n=fs.readSync(fd,chunk,0,chunk.length,null);
      if(n===0) break;
      hash.update(chunk.subarray(0,n));
    }
  } finally {fs.closeSync(fd);}
  return hash.digest('hex');
}
function cmp(a,b){return a<b?-1:a>b?1:0;}
export function summarizeSdkTree(root){
  const base=fs.realpathSync(root);
  if(!fs.statSync(base).isDirectory()) throw new Error('SDK extraction root is not a directory');
  const rows=[];
  const stack=[{dir:base,rel:''}];
  const seen=new Set();
  while(stack.length){
    const {dir,rel}=stack.pop();
    const items=fs.readdirSync(dir,{withFileTypes:true});
    for(const entry of items){
      const r=rel?rel+'/'+entry.name:entry.name;
      const canonical=r.replaceAll('\\','/');
      if(!canonical||canonical.split('/').some(part=>!part||part==='.'||part==='..')||
         canonical.startsWith('/')||canonical.includes('\0')||canonical!==r||
         seen.has(canonical.toLowerCase()))
        throw new Error('Invalid or duplicate extracted SDK path');
      seen.add(canonical.toLowerCase());
      const f=path.join(dir,entry.name);
      const stat=fs.lstatSync(f);
      if(stat.isSymbolicLink()||!stat.isFile()&&!stat.isDirectory()||entry.isSymbolicLink())
        throw new Error('Untrusted SDK symlink, reparse point or special file');
      // On Windows junctions/reparse points must never be followed.
      if(stat.isDirectory()){
        if(fs.realpathSync(f)!==path.join(base,...canonical.split('/')))
          throw new Error('SDK extraction directory resolves outside owned staging root');
        stack.push({dir:f,rel:canonical});
      }else{
        rows.push({relative:canonical,bytes:stat.size,sha256:sha256File(f)});
      }
    }
  }
  rows.sort((a,b)=>cmp(a.relative,b.relative));
  const hash=crypto.createHash('sha256');
  let bytes=0;
  for(const r of rows){
    bytes+=r.bytes;
    hash.update(r.relative+'\t'+r.bytes+'\t'+r.sha256+'\n','utf8');
  }
  return {fileCount:rows.length,totalBytes:bytes,treeSha256:hash.digest('hex')};
}
export function assertReviewedSdkTree(actual,approved) {
  if(!approved||!Number.isSafeInteger(approved.extractedFileCount)||
     !Number.isSafeInteger(approved.extractedBytes)||
     !/^[0-9a-f]{64}$/.test(approved.extractedTreeSha256||'')) {
    throw new Error('Reviewed Microsoft SDK extraction tree policy is missing');
  }
  if(actual.fileCount!==approved.extractedFileCount||
     actual.totalBytes!==approved.extractedBytes||
     actual.treeSha256!==approved.extractedTreeSha256){
    throw new Error('Extracted SDK files differ from official pinned ZIP bytes');
  }
  return true;
}
