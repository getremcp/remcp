// Opt-in ReMCP *unsigned QA candidate*, not an installer or distributable.
// Exports validated temporary Roslyn outputs only to a new, protected directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {layouts} from '../windows-native-rebuild-evidence.mjs';

const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const validSha=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const inside=(file,root)=>file===root||file.startsWith(root+path.sep);
export function assertPortableExecutable(file) {
  const fd=fs.openSync(file,'r');
  try {
    const size=fs.fstatSync(fd).size;
    if(size<0x84) throw new Error('Native QA candidate has invalid PE structure');
    const mz=Buffer.alloc(64);
    if(fs.readSync(fd,mz,0,mz.length,0)!==mz.length ||
       mz.toString('ascii',0,2)!=='MZ')
      throw new Error('Native QA candidate has invalid PE structure');
    const offset=mz.readUInt32LE(0x3c);
    if(offset<64||offset>size-24)
      throw new Error('Native QA candidate has invalid PE structure');
    const coff=Buffer.alloc(24);
    if(fs.readSync(fd,coff,0,coff.length,offset)!==coff.length ||
       !coff.subarray(0,4).equals(Buffer.from([80,69,0,0])) ||
       coff.readUInt16LE(4)===0||coff.readUInt16LE(6)===0 ||
       coff.readUInt16LE(20)<2 ||
       offset+24+coff.readUInt16LE(20)>size)
      throw new Error('Native QA candidate has invalid PE structure');
    const optional=Buffer.alloc(2);
    if(fs.readSync(fd,optional,0,2,offset+24)!==2||
       ![0x10b,0x20b].includes(optional.readUInt16LE(0)))
      throw new Error('Native QA candidate has invalid PE structure');
    return true;
  } finally {fs.closeSync(fd);}
}
export function checkUnsignedCandidateDestination(destination,protectedRoots=[]) {
  if(typeof destination!=='string'||!path.isAbsolute(destination)||
     !/^remcp-unsigned-candidate-[a-z0-9-]{4,64}$/.test(path.basename(destination)))
    throw new Error('Unsigned candidate requires an absolute new remcp-unsigned-candidate-* directory');
  const parent=path.dirname(destination);
  if(fs.lstatSync(parent).isSymbolicLink())
    throw new Error('Candidate parent cannot be a symlink');
  const root=fs.realpathSync(parent);
  if(!fs.statSync(root).isDirectory()) throw new Error('Candidate parent must be a directory');
  const target=path.join(root,path.basename(destination));
  // lstat catches even a dangling symlink; never replace or follow existing targets.
  try {fs.lstatSync(target);throw new Error('Candidate output exists and cannot be overwritten');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  for(const protectedRoot of protectedRoots){
    const trusted=fs.realpathSync(protectedRoot);
    if(inside(target,trusted)||inside(trusted,target))
      throw new Error('Candidate output overlaps ReMCP packages or verified inputs');
  }
  return target;
}
export function emitUnsignedCandidate({destination,protectedRoots,records,compiled,report}={}) {
  const target=checkUnsignedCandidateDestination(destination,protectedRoots);
  const expected=layouts.flatMap(layout=>layout.ids.map(id=>layout.label+'/'+id));
  if(!Array.isArray(records)||!Array.isArray(compiled)||records.length!==10||
     compiled.length!==10||!report||report.sdkExecutionTreeAttested!==true||
     report.portableReferencesVerified!==true||report.allRepeatable!==true||
     report.signatureVerified!==false||report.releaseAuthorized!==false)
    throw new Error('Unsigned candidate requires complete protected, reproducible QA');
  const compiledById=new Map(compiled.map(x=>[x.label+'/'+x.id,x]));
  if(records.some(x=>!layouts.some(l=>l.name===x.package&&l.ids.includes(x.id))))
    throw new Error('Unrecognized signed package or native helper identity');
  const rowsById=new Map(records.map(x=>[
    layouts.find(l=>l.name===x.package).label+'/'+x.id,x]));
  if(compiledById.size!==10||rowsById.size!==10||
     expected.some(k=>!compiledById.has(k)||!rowsById.has(k)))
    throw new Error('Missing or unreviewed native candidate input');
  const plan=[];
  for(const key of expected){
    const item=compiledById.get(key),row=rowsById.get(key);
    if(!validSha(row.build1Sha256)||row.build1Sha256!==row.build2Sha256||
       !validSha(row.sourceSha256)||!validSha(row.publishedSha256)||
       !item||!fs.statSync(item.file).isFile()||
       digest(item.file)!==row.build1Sha256)
      throw new Error('Compiled candidate hash differs from protected QA record');
    assertPortableExecutable(item.file);
    plan.push({label:item.label,id:item.id,file:item.file,
      sourceSha256:row.sourceSha256,preSignSha256:row.build1Sha256,
      previousPublishedSha256:row.publishedSha256});
  }
  let created=false;
  try{
    fs.mkdirSync(target,{mode:0o700});
    created=true;
    for(const layout of layouts)
      fs.mkdirSync(path.join(target,layout.label),{mode:0o700});
    for(const item of plan){
      const dest=path.join(target,item.label,item.id+'.dll');
      fs.copyFileSync(item.file,dest,fs.constants.COPYFILE_EXCL);
      if(digest(dest)!==item.preSignSha256)
        throw new Error('Unsigned candidate copy hash mismatch');
    }
    const inventory={
      schema:'remcp-windows-unsigned-native-candidate/v1',
      product:'ReMCP native only',version:report.version,
      status:'QA_ONLY_UNSIGNED_NOT_DISTRIBUTABLE',
      sdkArchiveSha512:report.sdkArchiveSha512,
      sdkExecutionTreeSha256:report.sdkExecutionTreeSha256,
      referencePackageSha512:report.referencePackageSha512,
      protectedSdkClosure:true,portableReferencesVerified:true,
      nativeHelperCount:10,preSignReproducible:true,
      signed:false,installable:false,releaseAuthorized:false,
      helpers:plan.map(({label,id,sourceSha256,preSignSha256,previousPublishedSha256})=>
        ({label,id,file:label+'/'+id+'.dll',sourceSha256,preSignSha256,previousPublishedSha256})),
    };
    fs.writeFileSync(path.join(target,'UNSIGNED-QA-CANDIDATE.json'),
      JSON.stringify(inventory,null,2)+'\n',{flag:'wx',mode:0o600});
    const inventorySha256=digest(path.join(target,'UNSIGNED-QA-CANDIDATE.json'));
    return {nativeHelperCount:10,inventorySha256,
      signed:false,installable:false,releaseAuthorized:false};
  }catch(error){
    // Safe only for the newly created output; no pre-existing directory is touched.
    if(created)fs.rmSync(target,{recursive:true,force:true});
    throw error;
  }
}
