import path from 'node:path';
import process from 'node:process';
import {createHash} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';

export const FILE_READ_TOOLS=Object.freeze(['list_directory','read_file','read_binary','get_file_info','hash_file']);
export const FILE_READ_MODE='files-read';
const fail=()=>{throw new Error('encrypted_file_scope_unavailable');};
const clean=value=>typeof value==='string'&&value.length<=4096&&value.startsWith('/')&&
  !/[\x00-\x1f\x7f]/.test(value)&&path.posix.normalize(value)===value&&!value.endsWith('/');
export function validFileReadRoot(root){
  return process.platform==='linux'&&clean(root)&&
    !['/proc','/sys','/dev'].some(base=>root===base||root.startsWith(base+'/'));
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
export function validFileReadGrant(peer){
  return peer?.mode===FILE_READ_MODE&&validFileReadRoot(peer.fileRoot)&&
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
  if(info?.runtime?.platform!=='linux'||info.runtime.configError!==null||
    info.policy?.unrestricted!==false||!Array.isArray(roots)||roots.length!==1||
    roots[0]!==peer.fileRoot||info.policy.fileReadRootIdentity!==peer.fileRootIdentity)fail();
}
export function assertFileReadArguments(params,peer){
  if(!validFileReadGrant(peer)||!peer.tools.includes(params?.name))fail();
  const args=params.arguments;
  if(!args||typeof args!=='object'||Array.isArray(args)||!clean(args.path)||
    !(args.path===peer.fileRoot||args.path.startsWith(peer.fileRoot+'/')))fail();
  const names={
    list_directory:['path','depth'],read_file:['path','offset','length'],
    read_binary:['path','offset_bytes','length_bytes'],get_file_info:['path'],hash_file:['path','algorithm'],
  }[params.name];
  if(Object.keys(args).some(name=>!names.includes(name)))fail();
  if(params.name==='list_directory'&&args.depth!==undefined&&args.depth!==1)fail();
  if(params.name==='hash_file'&&args.algorithm!==undefined&&args.algorithm!=='sha256')fail();
  if(params.name==='read_binary'&&(!Number.isSafeInteger(args.offset_bytes)||args.offset_bytes<0||
    !Number.isSafeInteger(args.length_bytes)||args.length_bytes<1||args.length_bytes>256*1024))fail();
}
