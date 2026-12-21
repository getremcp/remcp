// Keep the random wrapping key in Keychain and authenticated ciphertext on disk.
// security(1)'s hidden-input prompt reads /dev/tty; use its stdin command mode.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomBytes,randomUUID,createCipheriv,createDecipheriv} from 'node:crypto';
const LIMIT=128*1024,WRITE_LIMIT=48*1024;
const identity=s=>[s.dev,s.ino,s.birthtimeNs,s.uid,s.gid,s.mode].map(String).join(':');
const stamp=s=>[identity(s),s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
const canonical64=(value,length)=>{
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]+$/.test(value))return false;
  const bytes=Buffer.from(value,'base64url');
  return bytes.length>0&&(length===undefined||bytes.length===length)&&bytes.toString('base64url')===value;
};
export function createMacE2eeStore({run,service,account,directory,profile,unavailable}){
  const file=path.join(directory,'e2ee-'+profile+'.keychain');
  const validate=()=>{
    if(!['device','client','device-trust'].includes(profile)||typeof account!=='string'||!/^[0-9a-f]{64}$/.test(account)||
       typeof service!=='string'||service.length>128||!/^[A-Za-z0-9._-]+$/.test(service))throw unavailable();
  };
  const privateDirectory=s=>s.isDirectory()&&!s.isSymbolicLink()&&s.uid===BigInt(process.getuid())&&(s.mode&0o077n)===0n;
  const privateFile=s=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&
    (s.mode&0o077n)===0n&&s.size>0n&&s.size<=BigInt(LIMIT);
  async function directoryIdentity(){
    let first;
    try{first=await fs.lstat(directory,{bigint:true});}
    catch(error){if(error.code==='ENOENT')return null;throw unavailable();}
    if(!privateDirectory(first))throw unavailable();
    const canonical=await fs.realpath(directory);
    const last=await fs.lstat(directory,{bigint:true});
    if(!privateDirectory(last)||identity(first)!==identity(last))throw unavailable();
    return JSON.stringify([canonical,identity(last)]);
  }
  async function readCiphertext(){
    validate();
    const dir=await directoryIdentity();
    const missing={dir,stamp:null,raw:null,value:null};
    if(dir===null)return missing;
    let before;
    try{before=await fs.lstat(file,{bigint:true});}
    catch(error){
      if(error.code==='ENOENT'&&await directoryIdentity()===dir)return missing;
      throw unavailable();
    }
    if(!privateFile(before))throw unavailable();
    // Open the inspected object without following a replacement symlink or
    // blocking on a replacement FIFO; compare descriptor and path snapshots.
    const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const first=await handle.stat({bigint:true});
      if(!privateFile(first)||stamp(first)!==stamp(before))throw unavailable();
      const bytes=Buffer.alloc(Number(first.size)+1);
      let offset=0;
      while(offset<bytes.length){
        const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
        if(!bytesRead)break;
        offset+=bytesRead;
      }
      if(offset!==Number(first.size)||stamp(await handle.stat({bigint:true}))!==stamp(first)||
         stamp(await fs.lstat(file,{bigint:true}))!==stamp(first)||await directoryIdentity()!==dir||
         stamp(await fs.lstat(file,{bigint:true}))!==stamp(first)||
         stamp(await handle.stat({bigint:true}))!==stamp(first))throw unavailable();
      const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,offset));
      const value=JSON.parse(raw);
      if(!value||Object.keys(value).sort().join(',')!=='ciphertext,iv,tag,version'||value.version!==1||
         JSON.stringify(value)!==raw||!canonical64(value.iv,12)||!canonical64(value.tag,16)||!canonical64(value.ciphertext))
        throw unavailable();
      return {dir,stamp:stamp(first),raw,value};
    }finally{await handle.close();}
  }
  const same=(a,b)=>a.dir===b.dir&&a.stamp===b.stamp&&a.raw===b.raw;
  async function key(create=false){
    validate();
    let result=await run('/usr/bin/security',['find-generic-password','-a',account,'-s',service,'-w']);
    if(result.code===44&&create){
      if((await readCiphertext()).value)throw unavailable();
      const secret=randomBytes(32).toString('base64url');
      // One stdin command and EOF: no getpass, key in argv, shell or ACL widening.
      await run('/usr/bin/security',['-i'],
        'add-generic-password -a '+account+' -s '+service+' -w '+secret+'\n');
      // Some security versions exit 1 at EOF. Require a valid OS read-back,
      // including when another initializer won; never overwrite an item.
      result=await run('/usr/bin/security',['find-generic-password','-a',account,'-s',service,'-w']);
    }
    const encoded=result.output.trim();
    if(result.code!==0||!canonical64(encoded,32))throw unavailable();
    return Buffer.from(encoded,'base64url');
  }
  async function read(){
    let wrappingKey;
    try{
      const snapshot=await readCiphertext();
      if(!snapshot.value)return null;
      const saved=snapshot.value;
      wrappingKey=await key();
      const decipher=createDecipheriv('aes-256-gcm',wrappingKey,Buffer.from(saved.iv,'base64url'));
      decipher.setAAD(Buffer.from(account));decipher.setAuthTag(Buffer.from(saved.tag,'base64url'));
      const value=JSON.parse(Buffer.concat([decipher.update(Buffer.from(saved.ciphertext,'base64url')),
        decipher.final()]).toString('utf8'));
      // A revoked record cannot be returned merely because its old ciphertext
      // was read before the asynchronous Keychain lookup completed.
      if(!same(snapshot,await readCiphertext()))throw unavailable();
      return value;
    }catch{throw unavailable();}
    finally{wrappingKey?.fill(0);}
  }
  async function write(value){
    let wrappingKey,temporary,temporaryIdentity,dir;
    try{
      validate();
      const text=JSON.stringify(value);
      if(!text||Buffer.byteLength(text)>WRITE_LIMIT)throw unavailable();
      await fs.mkdir(directory,{recursive:true,mode:0o700});
      const previous=await readCiphertext();
      dir=previous.dir;if(dir===null)throw unavailable();
      wrappingKey=await key(true);
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',wrappingKey,iv);cipher.setAAD(Buffer.from(account));
      const ciphertext=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
      const saved={version:1,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),
        ciphertext:ciphertext.toString('base64url')};
      if(!same(previous,await readCiphertext()))throw unavailable();
      temporary=file+'.'+randomUUID()+'.tmp';
      const encoded=Buffer.from(JSON.stringify(saved));
      const handle=await fs.open(temporary,'wx+',0o600);
      try{
        temporaryIdentity=identity(await handle.stat({bigint:true}));
        await handle.writeFile(encoded);await handle.sync();
        const staged=await handle.stat({bigint:true});
        if(!privateFile(staged)||identity(staged)!==temporaryIdentity||staged.size!==BigInt(encoded.length))throw unavailable();
        const checked=Buffer.alloc(encoded.length+1);let offset=0;
        while(offset<checked.length){
          const {bytesRead}=await handle.read(checked,offset,checked.length-offset,offset);
          if(!bytesRead)break;offset+=bytesRead;
        }
        if(offset!==encoded.length||!checked.subarray(0,offset).equals(encoded)||
           stamp(await handle.stat({bigint:true}))!==stamp(staged))throw unavailable();
        if(!same(previous,await readCiphertext())||
           stamp(await fs.lstat(temporary,{bigint:true}))!==stamp(staged))throw unavailable();
        await fs.rename(temporary,file);
        temporary=null;
        if(identity(await fs.lstat(file,{bigint:true}))!==temporaryIdentity)throw unavailable();
      }finally{await handle.close();}
      if(await directoryIdentity()!==dir||JSON.stringify(await read())!==text)throw unavailable();
    }catch{throw unavailable();}
    finally{
      wrappingKey?.fill(0);
      // A changed directory is not a safe pathname for cleanup.
      if(temporary&&temporaryIdentity){try{
        if(await directoryIdentity()===dir&&identity(await fs.lstat(temporary,{bigint:true}))===temporaryIdentity)
          await fs.rm(temporary,{force:true});
      }catch{}}
    }
  }
  async function removalSnapshot(){
    const dir=await directoryIdentity();
    // Revocation must also work for corrupt ciphertext. Inspect identity
    // without parsing or following the pathname.
    const fileStamp=async()=>{
      try{return stamp(await fs.lstat(file,{bigint:true}));}
      catch(error){if(error.code==='ENOENT')return null;throw unavailable();}
    };
    const first=await fileStamp();
    if(await directoryIdentity()!==dir||await fileStamp()!==first)throw unavailable();
    return {dir,stamp:first};
  }
  async function remove(){
    try{
      validate();
      const before=await removalSnapshot();
      const result=await run('/usr/bin/security',['delete-generic-password','-a',account,'-s',service]);
      if(result.code!==0&&result.code!==44)throw unavailable();
      const after=await removalSnapshot();
      // Keychain deletion cannot be rolled back. If another writer changed
      // the path, preserve its bytes and report the incomplete cleanup.
      if(after.dir!==before.dir||after.stamp!==before.stamp)throw unavailable();
      if(before.stamp!==null)await fs.unlink(file);
    }catch{throw unavailable();}
  }
  return {read,write,remove};
}
