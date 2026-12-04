#!/usr/bin/env node
// ReMCP-only native build candidate. Run from an independently verified, unpacked Microsoft SDK.
// Never overwrites installed DLLs, signs code, relaxes AV, or claims legacy releases are reproducible.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {layouts,loadPackage,references} from './windows-native-rebuild-evidence.mjs';
import {summarizeSdkTree,assertReviewedSdkTree} from './compliance/windows-sdk-tree.mjs';
import {emitUnsignedCandidate,checkUnsignedCandidateDestination}
  from './compliance/windows-native-unsigned-candidate.mjs';

const pin=JSON.parse(fs.readFileSync(new URL(
  '../docs/compliance/remcp-windows-roslyn-sdk-pin-20261113.json',import.meta.url),'utf8'));
const refPin=JSON.parse(fs.readFileSync(new URL(
  '../docs/compliance/remcp-windows-net48-reference-pin-20261113.json',import.meta.url),'utf8'));
const hex=(s,n)=>typeof s==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(s);
function digest(file,algorithm='sha256') {
  const hash=crypto.createHash(algorithm);
  const descriptor=fs.openSync(file,'r');
  const chunk=Buffer.allocUnsafe(128*1024);
  try {
    let count;
    while ((count=fs.readSync(descriptor,chunk,0,chunk.length,null))>0)
      hash.update(chunk.subarray(0,count));
  } finally {fs.closeSync(descriptor);}
  return hash.digest('hex');
}
function inside(root,relative) {
  const canonicalRoot=fs.realpathSync(root);
  const canonical=fs.realpathSync(path.resolve(canonicalRoot,relative));
  if(!canonical.startsWith(canonicalRoot+path.sep)||!fs.statSync(canonical).isFile())
    throw new Error('Roslyn toolchain reference escapes verified SDK root');
  return canonical;
}
export function assertPinnedHash(actual,expected,label) {
  if(!hex(actual,expected.length)||!hex(expected,expected.length)||actual!==expected)
    throw new Error('Pinned '+label+' hash mismatch');
}
export function assertPinnedSdkArchive(sdkArchive) {
  if(!sdkArchive) throw new Error('Original pinned Microsoft SDK ZIP is mandatory');
  if(pin.sdkVersion!=='10.0.404'||pin.archive.name!=='dotnet-sdk-10.0.404-win-x64.zip')
    throw new Error('Unreviewed pinned SDK release policy');
  if(!hex(pin.archive.sha512,128)||!hex(pin.dotnetExeSha256,64)||
     !hex(pin.roslynCscDllSha256,64)) throw new Error('Incomplete pinned SDK release policy');
  const archive=fs.realpathSync(sdkArchive);
  if(!fs.statSync(archive).isFile()||fs.statSync(archive).size!==pin.archive.sizeBytes)
    throw new Error('Official SDK archive size mismatch');
  assertPinnedHash(digest(archive,'sha512'),pin.archive.sha512,'Microsoft SDK archive SHA-512');
  return archive;
}
export function checkPinnedSdk({sdkRoot,sdkArchive}={}) {
  if(!sdkRoot||!sdkArchive) throw new Error('Pinned SDK root and original ZIP are both mandatory');
  assertPinnedSdkArchive(sdkArchive);
  const dotnet=inside(sdkRoot,'dotnet.exe');
  const csc=inside(sdkRoot,path.join('sdk',pin.sdkVersion,'Roslyn','bincore','csc.dll'));
  assertPinnedHash(digest(dotnet),pin.dotnetExeSha256,'SDK dotnet.exe SHA-256');
  assertPinnedHash(digest(csc),pin.roslynCscDllSha256,'Roslyn compiler SHA-256');
  return {root:fs.realpathSync(sdkRoot),dotnet,csc,version:pin.sdkVersion,
    archiveSha512:pin.archive.sha512,compilerSha256:pin.roslynCscDllSha256,
    dotnetExeSha256:pin.dotnetExeSha256};
}
export function checkPinnedRefs({refRoot,refArchive}={}) {
  if(!refRoot||!refArchive) throw new Error('Pinned .NET Framework reference root and NuGet package are mandatory');
  if(refPin.schema!=='remcp-windows-net48-reference-pin/v1'||
     refPin.packageId!=='Microsoft.NETFramework.ReferenceAssemblies.net48'||
     refPin.version!=='1.0.3') throw new Error('Unreviewed .NET Framework reference policy');
  const archive=fs.realpathSync(refArchive);
  if(!fs.statSync(archive).isFile()||fs.statSync(archive).size!==refPin.archive.sizeBytes)
    throw new Error('Pinned .NET Framework reference archive size mismatch');
  assertPinnedHash(digest(archive,'sha512'),refPin.archive.sha512,
    '.NET Framework reference package SHA-512');
  const files={};
  const names=Object.keys(refPin.files);
  if(names.length!==6) throw new Error('Missing approved .NET Framework reference');
  for(const name of names){
    if(!/^[A-Za-z.]+\.dll$/.test(name)) throw new Error('Invalid reference file name');
    const file=inside(refRoot,path.join('build','.NETFramework','v4.8',name));
    assertPinnedHash(digest(file),refPin.files[name],name+' reference SHA-256');
    files[name]=file;
  }
  return {files,archiveSha512:refPin.archive.sha512,version:refPin.version};
}
export function deterministicCompilerArgs({source,output,refs,label}) {
  if(!source||!output||!Array.isArray(refs)||refs.length!==6||
     !['client','runtime'].includes(label)) throw new Error('Invalid ReMCP native compiler inputs');
  const parent=path.dirname(source);
  return ['/nologo','/target:library','/platform:anycpu','/optimize+',
    '/debug-','/deterministic+','/nostdlib+',
    '/pathmap:'+parent+'=/__remcp__/'+label+'/native/windows',
    '/out:'+output,...refs.map(ref=>'/reference:'+ref),source];
}
export function summarizeCandidate(records,{requireRepeatable=false,requirePublishedMatch=false}={}) {
  if(records.length!==10) throw new Error('Expected all ten reviewed native helper builds');
  const allRepeatable=records.every(row=>row.consecutiveBuildsMatch===true);
  const allMatchPublished=records.every(row=>row.rebuildMatchesPublished===true);
  const summary={allRepeatable,allMatchPublished,
    signatureVerified:false,releaseAuthorized:false};
  if((requireRepeatable&&!allRepeatable)||(requirePublishedMatch&&!allMatchPublished)){
    const e=new Error('ReMCP SDK candidate failed the requested deterministic release gate');
    e.summary=summary;
    throw e;
  }
  return summary;
}
export function auditPinnedRoslyn({sdkRoot,sdkArchive,clientRoot,runtimeRoot,version,
  windowsRoot=process.env.WINDIR||process.env.SystemRoot,
  refRoot,refArchive,requirePortableRefs=false,requireSdkClosure=false,
  unsignedCandidateDir,
  platform=process.platform,runner=spawnSync,extractor=spawnSync,tempRoot=os.tmpdir(),
  requireRepeatable=false,requirePublishedMatch=false}={}) {
  if(platform!=='win32') throw new Error('Windows-only ReMCP native Roslyn QA');
  if(!/^\d+\.\d+\.\d+$/.test(version||'')) throw new Error('Exact ReMCP version required');
  if(!clientRoot||!runtimeRoot||!windowsRoot) throw new Error('ReMCP and Windows roots required');
  if(requireSdkClosure&&sdkRoot) throw new Error('Protected SDK QA forbids pre-extracted SDK roots');
  if(unsignedCandidateDir&&(!requireSdkClosure||!requireRepeatable||
     !requirePortableRefs||requirePublishedMatch))throw new Error(
    'Unsigned staging requires complete protected Roslyn QA and cannot claim published binary equality');
  if(requireSdkClosure&&(!sdkArchive||!refRoot||!refArchive))
    throw new Error('Protected SDK QA requires reviewed SDK and reference archives');
  const sourceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  // Never stage candidates into package, OS, source or pinned reference inputs.
  const protectedRoots=[clientRoot,runtimeRoot,windowsRoot,sourceRoot,refRoot]
    .filter(Boolean);
  if(unsignedCandidateDir)
    checkUnsignedCandidateDestination(unsignedCandidateDir,protectedRoots);
  const stage=fs.mkdtempSync(path.join(tempRoot,'remcp-roslyn-qa-'));
  let extractionEvidence=null;
  try {
    let executionRoot=sdkRoot;
    if(requireSdkClosure){
      // Refuse PATH-based extractors. Use the Windows system tar against a
      // complete SHA-512-pinned ZIP, then attest every extracted file.
      const archive=assertPinnedSdkArchive(sdkArchive);
      const tar=path.join(windowsRoot,'System32','tar.exe');
      if(!fs.statSync(tar).isFile()) throw new Error('Official Windows tar.exe required');
      executionRoot=path.join(stage,'fresh-reviewed-sdk');
      fs.mkdirSync(executionRoot);
      const result=extractor(tar,['-xf',archive,'-C',executionRoot],
        {encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:256*1024,shell:false});
      if(result.error||result.status!==0)
        throw new Error('Fresh pinned Microsoft SDK extraction failed');
      extractionEvidence=summarizeSdkTree(executionRoot);
      assertReviewedSdkTree(extractionEvidence,pin.archive);
    }
    const sdk=checkPinnedSdk({sdkRoot:executionRoot,sdkArchive});
  const items=[...loadPackage(clientRoot,layouts[0],version),
    ...loadPackage(runtimeRoot,layouts[1],version)];
  if(items.length!==10) throw new Error('Missing ReMCP native helper');
  const referenceNames=['mscorlib.dll',...references];
  if((requirePortableRefs||requireRepeatable||requirePublishedMatch)&&
     (!refRoot||!refArchive))
    throw new Error('Strict native release QA requires pin-verified .NET Framework references');
  if(Boolean(refRoot)!==Boolean(refArchive))
    throw new Error('Both pinned reference archive and root must be specified');
  const trustedRefs=refRoot?checkPinnedRefs({refRoot,refArchive}):null;
  const fx=path.join(windowsRoot,'Microsoft.NET','Framework64','v4.0.30319');
  const refs=referenceNames.map(name=>trustedRefs?
    trustedRefs.files[path.basename(name)]:inside(fx,name));
  const referenceSha256=Object.fromEntries(refs.map((ref,i)=>[
    referenceNames[i],digest(ref)]));
  const environment={...process.env,DOTNET_ROOT:sdk.root,DOTNET_MULTILEVEL_LOOKUP:'0',
    DOTNET_CLI_HOME:stage,DOTNET_CLI_TELEMETRY_OPTOUT:'1',
    DOTNET_GENERATE_ASPNET_CERTIFICATE:'false',
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',DOTNET_NOLOGO:'1'};
  const spawnOptions={encoding:'utf8',windowsHide:true,timeout:30000,
    maxBuffer:256*1024,shell:false,env:environment};
  const rows=[];
  const compiled=[];
    const id=runner(sdk.dotnet,['--version'],spawnOptions);
    if(id.error||id.status!==0||id.stdout?.trim()!==pin.sdkVersion)
      throw new Error('Pinned .NET SDK executable reported an unexpected version');
    for(const item of items){
      const hashes=[];
      for(let i=0;i<2;i++){
        const dir=path.join(stage,'pass-'+i,item.label);
        fs.mkdirSync(dir,{recursive:true});
        const out=path.join(dir,item.id+'.dll');
        const compilerArgs=deterministicCompilerArgs({
          source:item.source,output:out,refs,label:item.label});
        const result=runner(sdk.dotnet,['exec',sdk.csc,...compilerArgs],spawnOptions);
        if(result.error||result.status!==0||!fs.existsSync(out))
          throw new Error('Pinned Roslyn failed to build '+item.package+'/'+item.id+
            ': '+(result.stderr||result.stdout||'compiler failure').slice(0,260));
        hashes.push(digest(out));
      }
      compiled.push({label:item.label,id:item.id,
        file:path.join(stage,'pass-0',item.label,item.id+'.dll')});
      rows.push({package:item.package,id:item.id,sourceSha256:item.sourceHash,
        publishedSha256:item.publishedHash,build1Sha256:hashes[0],
        build2Sha256:hashes[1],consecutiveBuildsMatch:hashes[0]===hashes[1],
        rebuildMatchesPublished:hashes.every(h=>h===item.publishedHash),
        publishedSignatureVerified:false});
    }
  const summary=summarizeCandidate(rows);
  const report={schema:'remcp-windows-roslyn-deterministic-evidence/v1',
    product:'ReMCP runtime',version,osRelease:os.release(),
    sdkVersion:pin.sdkVersion,sdkArchiveSha512:sdk.archiveSha512,
    compilerSha256:sdk.compilerSha256,dotnetExeSha256:sdk.dotnetExeSha256,
    referenceSha256,referenceMode:trustedRefs?'pinned-microsoft-net48-nuget':'windows-installed-unpinned',
    referencePackageSha512:trustedRefs?.archiveSha512||null,
    portableReferencesVerified:Boolean(trustedRefs),
    sdkExecutionTreeAttested:Boolean(extractionEvidence),
    sdkExecutionTreeSha256:extractionEvidence?.treeSha256||null,
    sdkExecutionFileCount:extractionEvidence?.fileCount||null,
    helperCount:rows.length,...summary,records:rows};
  if((requireRepeatable&&!report.allRepeatable)||
     (requirePublishedMatch&&!report.allMatchPublished)){
    const error=new Error('Pinned SDK Roslyn candidate did not satisfy requested gate');
    error.report=report;
    throw error;
  }
  if(unsignedCandidateDir){
    report.unsignedCandidate=emitUnsignedCandidate({
      destination:unsignedCandidateDir,protectedRoots,
      records:rows,compiled,report,
    });
  }
  return report;
  } finally {
    // Only this invocation's own fresh SDK/output staging tree is removed.
    fs.rmSync(stage,{recursive:true,force:true});
  }
}
function args(argv){
  const result={};
  const fields={'--sdk-root':'sdkRoot','--sdk-archive':'sdkArchive',
    '--ref-root':'refRoot','--ref-archive':'refArchive',
    '--client-root':'clientRoot','--runtime-root':'runtimeRoot','--version':'version',
    '--unsigned-candidate-dir':'unsignedCandidateDir'};
  for(let i=0;i<argv.length;i++){
    const flag=argv[i];
    if(flag==='--require-repeatable'){result.requireRepeatable=true;continue;}
    if(flag==='--require-published-match'){result.requirePublishedMatch=true;continue;}
    if(flag==='--require-portable-refs'){result.requirePortableRefs=true;continue;}
    if(flag==='--require-sdk-closure'){result.requireSdkClosure=true;continue;}
    const key=fields[flag];
    if(!key||!argv[i+1]||result[key]) throw new Error('Unknown or incomplete Roslyn QA argument');
    result[key]=argv[++i];
  }
  return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(auditPinnedRoslyn(args(process.argv.slice(2))),null,2));}
  catch(error){
    if(error.report) console.log(JSON.stringify(error.report,null,2));
    console.error('ReMCP pinned Roslyn QA blocked: '+error.message);
    process.exitCode=error.report?3:2;
  }
}
