import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {freshWorkspace} from './helpers.mjs';

const root=freshWorkspace('literal-stdin');
const shell='/bin/bash';
const supported=['linux','darwin'].includes(process.platform)&&existsSync(shell);
const trustedSystemBinary=()=>{
  try{
    const stat=statSync(process.platform==='darwin'?'/bin/cat':'/usr/bin/cat');
    return stat.isFile()&&stat.uid===0&&!(stat.mode&0o022)&&!!(stat.mode&0o111);
  }catch{return false;}
};
test('native fixed cat receives text while arbitrary sessions retain policy', {skip:!supported,timeout:20000},()=>{
  const terminalURL=new URL('../src/tools/terminal.mjs',import.meta.url).href;
  const runner=[
    "import assert from 'node:assert/strict';",
    "const {startProcessTool,interactWithProcessTool,forceTerminateTool}=await import(process.argv[1]);",
    "const cat=(await startProcessTool({command:'cat',timeout_ms:30})).structuredContent;",
    "try {",
    // In a user namespace, system ownership can be unmapped. Verify the
    // conservative fallback instead of weakening the runtime's trust check.
    ...(trustedSystemBinary()?[
      " const result=(await interactWithProcessTool({pid:cat.pid,input:'a|format|b',timeout_ms:2000})).structuredContent;",
      " assert.equal(result.output,'a|format|b');",
    ]:[" await assert.rejects(interactWithProcessTool({pid:cat.pid,input:'a|format|b',timeout_ms:0}), /device policy/);"]),
    " await assert.rejects(interactWithProcessTool({pid:cat.pid,input:'private-fixture-marker',timeout_ms:0}), /device policy/);",
    "} finally {await forceTerminateTool({pid:cat.pid});}",
    "const other=(await startProcessTool({command:'cat -',timeout_ms:30})).structuredContent;",
    "try {await assert.rejects(interactWithProcessTool({pid:other.pid,input:'a|format|b',timeout_ms:0}), /device policy/);}",
    "finally {await forceTerminateTool({pid:other.pid});}"
  ].join('\n');
  const result=spawnSync(process.execPath,['--input-type=module','-e',runner,terminalURL],{
    cwd:root,env:{...process.env,REMCP_RUNTIME_CONFIG_DIR:join(root,'config'),REMCP_RUNTIME_SHELL:shell,
      REMCP_RUNTIME_UNRESTRICTED:'false',REMCP_RUNTIME_DANGEROUS_COMMANDS:'block',
      REMCP_RUNTIME_BLOCKED_COMMANDS:'private-fixture-marker',REMCP_RUNTIME_DISABLE_TELEMETRY:'1'},
    encoding:'utf8',timeout:15000
  });
  assert.equal(result.error,undefined,result.error?.message);
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});
