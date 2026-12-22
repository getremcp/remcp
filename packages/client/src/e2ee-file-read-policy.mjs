import process from 'node:process';
import {createHash} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';

export const FILE_READ_TOOLS=Object.freeze(['list_directory','read_file','read_binary','get_file_info','hash_file']);
export const FILE_READ_MODE='files-read';
export const ISOLATED_FILE_READ_MODE='files-read-isolated';
export const ISOLATED_FILE_MAX_BYTES=8*1024*1024;
export const ISOLATED_FILE_MAX_CHUNK=256*1024;
export const isFileReadMode=mode=>mode===FILE_READ_MODE||mode===ISOLATED_FILE_READ_MODE;
const fail=()=>{throw new Error('encrypted_file_scope_unavailable');};
const unsafeName=/[\p{Cc}\p{Cs}\p{Bidi_Control}\ufffd]/u;
const cleanName=name=>name.length>0&&name.length<=255&&name!=='.'&&name!=='..'&&
  !unsafeName.test(name)&&Buffer.byteLength(name,'utf8')<=255;
const clean=value=>typeof value==='string'&&value.length>1&&value.length<=4096&&value.startsWith('/')&&
  Buffer.byteLength(value,'utf8')<=4096&&value.slice(1).split('/').every(cleanName);
const EXCLUDED_ROOTS=Object.freeze({
  linux:['/proc','/sys','/dev'],
  darwin:['/proc','/sys','/dev','/System','/Library','/private/etc','/private/var/db','/private/var/root'],
});
export function validFileReadRoot(root,platform=process.platform){
  const excluded=EXCLUDED_ROOTS[platform];
  return Boolean(excluded)&&clean(root)&&
    !excluded.some(base=>root===base||root.startsWith(base+'/'));
}
// Bind approval to the existing directory, not a path that can later be
// repointed. The identity remains in the device vault, never in the wire scope.
const rootKey=(root,info)=>createHash('sha256').update(JSON.stringify([
  'remcp-file-root-v1',root,String(info.dev),String(info.ino),String(info.birthtimeNs),
])).digest('hex');
export async function captureFileReadRootIdentity(root){
  if(!validFileReadRoot(root))fail();
  try{
    const before=await lstat(root,{bigint:true});
    if(!before.isDirectory()||before.isSymbolicLink()||await realpath(root)!==root)fail();
    const after=await lstat(root,{bigint:true});
    const identity=rootKey(root,before);
    if(!after.isDirectory()||after.isSymbolicLink()||rootKey(root,after)!==identity||
      await realpath(root)!==root)fail();
    return identity;
  }catch{fail();}
}
export async function assertFileReadRoot(peer){
  if(!validFileReadGrant(peer)||await captureFileReadRootIdentity(peer.fileRoot)!==peer.fileRootIdentity)fail();
}
// Owner-policy grant writes bind the scope to the root identity captured when
// the owner approved it. A replacement between consent and the vault write
// must fail closed; automatic grants also require the exact five tools.
export function assertAutoFileGrant({expectedFileRootIdentity,capturedFileRootIdentity,mode,root,tools}){
  if(!isFileReadMode(mode)||!validFileReadRoot(root)||
      typeof expectedFileRootIdentity!=='string'||!/^[a-f0-9]{64}$/.test(expectedFileRootIdentity)||
      capturedFileRootIdentity!==expectedFileRootIdentity||
      !Array.isArray(tools)||tools.length!==FILE_READ_TOOLS.length||
      new Set(tools).size!==tools.length||!FILE_READ_TOOLS.every(name=>tools.includes(name)))fail();
}
export function validFileReadGrant(peer){
  return isFileReadMode(peer?.mode)&&validFileReadRoot(peer.fileRoot)&&
    typeof peer.fileRootIdentity==='string'&&/^[a-f0-9]{64}$/.test(peer.fileRootIdentity)&&
    typeof peer.fileGrantId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(peer.fileGrantId)&&
    Array.isArray(peer.tools)&&peer.tools.length>0&&peer.tools.length<=FILE_READ_TOOLS.length&&
    new Set(peer.tools).size===peer.tools.length&&peer.tools.every(name=>FILE_READ_TOOLS.includes(name));
}
export function fileReadToolAllowed(tool,peer){
  return validFileReadGrant(peer)&&peer.tools.includes(tool?.name)&&tool.annotations?.readOnlyHint===true;
}
// The paired runtime's root policy is immutable for its process lifetime.
// Do not use a remotely reported device setting or an advisory tool annotation as authority.
export async function assertFileReadRuntime(mcp,peer,options){
  if(!validFileReadGrant(peer))fail();
  const reply=await mcp.callTool({name:'get_runtime_info',arguments:{}},options);
  if(reply?.isError===true||reply?.content?.length!==1||reply.content[0]?.type!=='text'||
    typeof reply.content[0].text!=='string'||reply.content[0].text.length>65536)fail();
  let info;
  try{info=JSON.parse(reply.content[0].text);}catch{fail();}
  const roots=info?.policy?.allowedRoots;
  const platform=info?.runtime?.platform;
  if(!['linux','darwin'].includes(platform)||info.runtime.configError!==null||
    info.policy?.unrestricted!==false||!Array.isArray(roots)||roots.length!==1||
    roots[0]!==peer.fileRoot||info.policy.fileReadRootIdentity!==peer.fileRootIdentity)fail();
}
export function assertFileReadArguments(params,peer){
  if(!validFileReadGrant(peer)||!peer.tools.includes(params?.name))fail();
  const args=params.arguments;
  if(!args||typeof args!=='object'||Array.isArray(args)||!clean(args.path)||
    !(args.path===peer.fileRoot||args.path.startsWith(peer.fileRoot+'/')))fail();
  const names={
    list_directory:peer.mode===ISOLATED_FILE_READ_MODE?['path','depth','format','cursor']:['path','depth'],read_file:['path','offset','length'],
    read_binary:['path','offset_bytes','length_bytes'],get_file_info:['path'],hash_file:['path','algorithm'],
  }[params.name];
  if(Object.keys(args).some(name=>!names.includes(name)))fail();
  if(params.name==='list_directory'&&((args.depth!==undefined&&args.depth!==1)||(args.format!==undefined&&!['json','json-page'].includes(args.format))||(args.cursor!==undefined&&(args.format!=='json-page'||typeof args.cursor!=='string'||!/^[a-f0-9]{64}:(?:0|[1-9][0-9]{0,3})$/.test(args.cursor)))))fail();
  if(params.name==='hash_file'&&args.algorithm!==undefined&&args.algorithm!=='sha256')fail();
  if(params.name==='read_binary'&&(!Number.isSafeInteger(args.offset_bytes)||args.offset_bytes<0||
    args.offset_bytes>ISOLATED_FILE_MAX_BYTES||!Number.isSafeInteger(args.length_bytes)||
    args.length_bytes<1||args.length_bytes>ISOLATED_FILE_MAX_CHUNK))fail();
}

// Separate Windows admission. Never infer authority from a runtime catalog.
export {WINDOWS_FILE_MODE as WINDOWS_FILE_READ_MODE,WINDOWS_FILE_TOOLS as WINDOWS_FILE_READ_TOOLS} from './cli/windows-file-read/contract.mjs';
import {WINDOWS_FILE_MODE as WINDOWS_FILE_READ_MODE,WINDOWS_FILE_TOOLS as WINDOWS_FILE_READ_TOOLS,WINDOWS_FILE_MAX as WINDOWS_FILE_READ_MAX,WINDOWS_FILE_CHUNK as WINDOWS_FILE_READ_CHUNK,rootValid as windowsRoot,relativeValid as windowsRelative,validDigest as windowsDigest,validGrantId,exact} from './cli/windows-file-read/contract.mjs';
export function validWindowsFileReadGrant(peer){
  return peer?.mode===WINDOWS_FILE_READ_MODE&&windowsRoot(peer.fileRoot)&&windowsDigest(peer.fileRootIdentity)&&
    validGrantId(peer.fileGrantId)&&
    Array.isArray(peer.tools)&&peer.tools.length===WINDOWS_FILE_READ_TOOLS.length&&WINDOWS_FILE_READ_TOOLS.every(name=>peer.tools.includes(name));
}
export function assertWindowsFileReadArguments(params,peer){
  if(!validWindowsFileReadGrant(peer)||!peer.tools.includes(params?.name))fail();
  const a=params.arguments;
  if(params.name==='windows_file_list'){
    if(!exact(a,'relative')||!windowsRelative(a.relative,true))fail();
  }else if(!exact(a,'relative,offset,length,expectedSha256')||!windowsRelative(a.relative)||!Number.isSafeInteger(a.offset)||a.offset<0||a.offset>WINDOWS_FILE_READ_MAX||!Number.isSafeInteger(a.length)||a.length<1||a.length>WINDOWS_FILE_READ_CHUNK||!(a.offset===0&&a.expectedSha256===null||windowsDigest(a.expectedSha256)))fail();
}
