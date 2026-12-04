#!/usr/bin/env node
// Read-only installed ReMCP inputs; compile *copies* only into a disposable QA directory.
// Hash equality is NOT Authenticode trust. No signing, AV changes, downloads or installs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export const layouts = Object.freeze([
  {name:'@remcp/remcp',dir:'src/cli/native/windows',label:'client',ids:['owned-job']},
  {name:'@remcp/runtime',dir:'src/native/windows',label:'runtime',ids:[
    'audio','cursor','displays','foreground','msaa','pointer','ui-mouse','window-action','window-list',
  ]},
]);
export const references = ['System.dll','System.Core.dll','WPF/UIAutomationClient.dll',
  'WPF/UIAutomationTypes.dll','Accessibility.dll'];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fileHash = filename => sha256(fs.readFileSync(filename));
const validSha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function checkedFile(root, relative) {
  const target=path.resolve(root,relative);
  const canonical=fs.realpathSync(target);
  const packageRoot=fs.realpathSync(root);
  if (!canonical.startsWith(packageRoot+path.sep)) {
    throw new Error('Native input path leaves the selected ReMCP package');
  }
  if (!fs.statSync(canonical).isFile()) throw new Error('Expected a native file');
  return canonical;
}
export function loadPackage(root, layout, version) {
  const meta=JSON.parse(fs.readFileSync(checkedFile(root,'package.json'),'utf8'));
  if (meta.name!==layout.name || meta.version!==version) {
    throw new Error('Unexpected native ReMCP package name or version');
  }
  const raw=fs.readFileSync(checkedFile(root,path.join(layout.dir,'manifest.mjs')),'utf8');
  const match=raw.match(/^export const WINDOWS_INTEROP =\s*(\{[\s\S]*\});\s*$/);
  if (!match) throw new Error('Invalid reviewed Windows native manifest');
  const manifest=JSON.parse(match[1]);
  const ids=Object.keys(manifest).sort();
  if (ids.join('|')!==[...layout.ids].sort().join('|')) {
    throw new Error('Missing or unreviewed native Windows helper');
  }
  return layout.ids.map(id=>{
    const item=manifest[id];
    if (!item || item.file!==id+'.dll' || item.releaseVersion!==version ||
        !validSha(item.sha256) || !validSha(item.sourceSha256)) {
      throw new Error('Invalid Windows helper release metadata');
    }
    const source=checkedFile(root,path.join(layout.dir,id+'.cs'));
    const published=checkedFile(root,path.join(layout.dir,id+'.dll'));
    const sourceHash=fileHash(source);
    const publishedHash=fileHash(published);
    if (sourceHash!==item.sourceSha256 || publishedHash!==item.sha256) {
      throw new Error('Published ReMCP native bytes do not match reviewed manifest');
    }
    if (fs.readFileSync(published).subarray(0,2).toString('ascii')!=='MZ') {
      throw new Error('Published ReMCP native helper is not a PE binary');
    }
    return {package:layout.name,label:layout.label,id,source,
      sourceHash,publishedHash,declaredSigningStatus:item.signatureStatus};
  });
}
export function auditWindowsRebuild({clientRoot,runtimeRoot,version,platform=process.platform,
  windowsRoot=process.env.WINDIR||process.env.SystemRoot,runner=spawnSync,
  tempRoot=os.tmpdir(),requireReproducible=false}={}) {
  if (platform!=='win32') throw new Error('Native ReMCP rebuild evidence requires Windows');
  if (!/^\d+\.\d+\.\d+$/.test(version||'')) throw new Error('Exact ReMCP release version required');
  if (!clientRoot || !runtimeRoot || !windowsRoot) throw new Error('Two ReMCP package roots and Windows system root required');
  const inputs=[
    ...loadPackage(clientRoot,layouts[0],version),
    ...loadPackage(runtimeRoot,layouts[1],version),
  ];
  if (inputs.length!==10) throw new Error('Missing expected ReMCP Windows helpers');
  const framework=path.join(windowsRoot,'Microsoft.NET','Framework64','v4.0.30319');
  const compiler=checkedFile(framework,'csc.exe');
  const refs=references.map(item=>checkedFile(framework,item));
  const compilerSha256=fileHash(compiler);
  const referenceHashes=Object.fromEntries(references.map((name,i)=>[name,fileHash(refs[i])]));
  const stage=fs.mkdtempSync(path.join(tempRoot,'remcp-native-rebuild-qa-'));
  const rows=[];
  try {
    for (const item of inputs) {
      const output=path.join(stage,item.label+'-'+item.id+'.dll');
      const args=['/nologo','/target:library','/platform:anycpu','/optimize+','/debug-',
        '/out:'+output,...refs.map(ref=>'/reference:'+ref),item.source];
      const builds=[];
      for (let run=0;run<2;run++) {
        const result=runner(compiler,args,{encoding:'utf8',windowsHide:true,
          timeout:30000,maxBuffer:256*1024,shell:false});
        if (result.error || result.status!==0 || !fs.existsSync(output)) {
          throw new Error('Native ReMCP C# rebuild failed for '+item.package+'/'+item.id);
        }
        builds.push(fileHash(output));
      }
      rows.push({package:item.package,id:item.id,sourceSha256:item.sourceHash,
        publishedSha256:item.publishedHash,build1Sha256:builds[0],build2Sha256:builds[1],
        consecutiveBuildsMatch:builds[0]===builds[1],
        rebuildMatchesPublished:builds.every(x=>x===item.publishedHash),
        declaredSignatureStatus:item.declaredSigningStatus||'Unverified'});
    }
  } finally {
    // Only this invocation's own new mkdtemp staging area is removed.
    fs.rmSync(stage,{recursive:true,force:true});
  }
  const report={schema:'remcp-windows-native-rebuild-evidence/v1',version,
    osRelease:os.release(),compilerSha256,referenceSha256:referenceHashes,
    helperCount:rows.length,
    allRepeatable:rows.every(row=>row.consecutiveBuildsMatch),
    allMatchPublished:rows.every(row=>row.rebuildMatchesPublished),
    signatureVerified:false, // separate OS Authenticode gate in PR #2576
    records:rows};
  if (requireReproducible && (!report.allRepeatable||!report.allMatchPublished)) {
    const error=new Error('ReMCP native C# rebuild does not match published release bytes');
    error.report=report;
    throw error;
  }
  return report;
}
function parseArgs(argv) {
  const parsed={};
  for (let i=0;i<argv.length;i++) {
    const arg=argv[i];
    if (arg==='--require-reproducible') {parsed.requireReproducible=true;continue;}
    const key={'--client-root':'clientRoot','--runtime-root':'runtimeRoot',
      '--version':'version'}[arg];
    if (!key || !argv[i+1] || parsed[key]) throw new Error('Unknown or missing ReMCP rebuild argument');
    parsed[key]=argv[++i];
  }
  return parsed;
}
if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const report=auditWindowsRebuild(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(report,null,2));
  } catch (error) {
    if (error.report) console.log(JSON.stringify(error.report,null,2));
    console.error('ReMCP native rebuild QA blocked: '+error.message);
    process.exitCode=error.report?3:2;
  }
}
