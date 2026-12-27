// Fixed built-in macOS queries only. Keep a disposable group leader alive
// until its parent closes the job, so no signal targets a recycled process group.
import { fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here=fileURLToPath(import.meta.url);
const roots=['/Applications','/System/Applications'];
const env={PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'};
const fail=code=>Object.assign(new Error('macOS inventory '+code),{code});

// No external caller controls the runtime roots. Regex-escape literal paths so
// the same query can also be exercised on a disposable directory in native CI.
export function standardBundleFindArgs(root){
  const literal=root.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const app=literal+'/(Utilities/)?[^/]+\\.[aA][pP][pP]';
  return ['-P','-E','-x',root,'-mindepth','1','-maxdepth','4',
    '(','-type','d','(','-regex',literal+'/Utilities','-o','-regex',app+'(/Contents)?',')',')',
    '-o','(','-type','f','-regex',app+'/Contents/Info\\.plist','-print0',')','-o','-prune'];
}

function argvFor({kind,root}={}){
  if(!roots.includes(root))throw fail('INVALID_JOB');
  if(kind==='bundles')return ['/usr/bin/find',standardBundleFindArgs(root)];
  if(kind==='versions')return ['/usr/bin/mdfind',['-0','-onlyin',root,'-attr','kMDItemVersion',
    'kMDItemContentType == "com.apple.application-bundle"']];
  throw fail('INVALID_JOB');
}

// Native commands have fixed arguments, no shell, and cannot ask find to exec.
// The index client reads an existing OS database; it never starts a profiler.
if(process.send && process.argv[1]===here){
  process.once('disconnect',()=>{try{process.kill(-process.pid,'SIGKILL')}catch{process.exit(1)}});
  let started=false;
  process.on('message',job=>{
    if(started)return;started=true;
    let cmd;
    try{cmd=argvFor(job)}catch{process.send({error:'INVALID_JOB'});return}
    const p=spawn(cmd[0],cmd[1],{env,stdio:['ignore','inherit','ignore']});
    let sent=false;
    const finish=message=>{if(!sent && process.connected){sent=true;process.send(message)}};
    p.once('error',e=>finish({error:['EPERM','EACCES','ENOENT'].includes(e.code)?e.code:'NATIVE_ERROR'}));
    p.once('close',(code,signal)=>finish(code===0&&!signal?{done:true}:{error:'NATIVE_EXIT'}));
  });
}

export function runMacInventoryJob(job,{timeout=2300,maxBytes=1024*1024}={}){
  argvFor(job);
  return runIsolatedInventoryWorker(here,job,{timeout,maxBytes});
}

// Worker path is internal, never supplied by a tool call. Tests can substitute
// a fixture worker that leaves a grandchild holding its pipe.
export function runIsolatedInventoryWorker(worker,job,{timeout,maxBytes}){
  return new Promise((resolve,reject)=>{
    const child=fork(worker,[],{detached:true,execArgv:[],env,stdio:['ignore','pipe','ignore','ipc']});
    let settled=false,stopping=false,result=null,reason=null,size=0,grace,probe;
    const chunks=[];
    const finish=error=>{
      if(settled)return;settled=true;clearTimeout(deadline);clearTimeout(grace);clearTimeout(probe);
      if(error)reject(error);else resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const stop=error=>{
      if(stopping || settled)return;
      stopping=true;reason=error;
      if(!child.pid || child.exitCode!==null || child.signalCode!==null){child.stdout.destroy();finish(fail('GROUP_IDENTITY_LOST'));return}
      // The anchor never exits voluntarily. Signal the private group once,
      // only while the direct child still owns it; after exit only observe.
      try{process.kill(-child.pid,'SIGKILL')}catch{finish(fail('GROUP_TERMINATION_FAILED'));return}
      grace=setTimeout(()=>{child.stdout.destroy();finish(fail('GROUP_CLEANUP_UNCONFIRMED'))},850);
    };
    const deadline=setTimeout(()=>stop(fail('INVENTORY_DEADLINE')),timeout);
    child.once('error',e=>{if(!child.pid)finish(fail('WORKER_START_FAILED'));else stop(fail('WORKER_ERROR'))});
    child.once('spawn',()=>child.send(job,e=>{if(e&&!stopping)stop(fail('WORKER_SEND_FAILED'))}));
    child.stdout.on('data',chunk=>{
      size+=chunk.length;
      if(size>maxBytes){const e=fail('INVENTORY_CAP');if(stopping && !reason)reason=e;else stop(e);return}
      chunks.push(chunk);
    });
    child.on('message',m=>{
      if(stopping)return;
      if(m?.done===true){result=true;stop(null);return}
      stop(fail(['EPERM','EACCES','ENOENT','NATIVE_EXIT'].includes(m?.error)?m.error:'INVALID_JOB_RESPONSE'));
    });
    child.once('close',()=>{
      if(settled)return;
      if(!stopping){finish(fail('WORKER_EXITED_EARLY'));return}
      function verify(){
        if(settled)return;
        try{process.kill(-child.pid,0)}
        catch(e){finish(e.code==='ESRCH'?(reason || (result?null:fail('NO_RESULT'))):fail('GROUP_CHECK_FAILED'));return}
        probe=setTimeout(verify,12);
      }
      verify();
    });
  });
}
