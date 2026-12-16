import {fail,throwIfCancelled} from '../util.mjs';
import {openRegularFileAtPath,overwriteOpenFile,READWRITE_NOFOLLOW,NONBLOCK} from './files-secure-paths.mjs';

// Text mutations must preserve the format observed during the read.
export function encodedTextSize(value,encoding='utf8'){
  return Buffer.byteLength(value,encoding.startsWith('utf16')?'utf16le':'utf8')+
    (encoding==='utf8bom'?3:encoding.startsWith('utf16')?2:0);
}
export function encodeEditedText(value,encoding='utf8'){
  if(encoding==='utf8bom')return Buffer.concat([Buffer.from([239,187,191]),Buffer.from(value)]);
  if(encoding==='utf16le'||encoding==='utf16be'){
    const buffer=Buffer.from(value,'utf16le');
    return encoding==='utf16le'?Buffer.concat([Buffer.from([255,254]),buffer]):
      Buffer.concat([Buffer.from([254,255]),buffer.swap16()]);
  }
  return Buffer.from(value,'utf8');
}
export async function writeEditedSnapshot(absolute,buffer,info,signal){
  throwIfCancelled(signal);
  const opened=await openRegularFileAtPath(absolute,READWRITE_NOFOLLOW|NONBLOCK);
  try{
    if(['dev','ino','size','mtimeMs','ctimeMs'].some(key=>opened.info[key]!==info[key]))
      fail('File changed since the edit was prepared; read it again');
    throwIfCancelled(signal);
    // Write only to the admitted descriptor; never truncate a replacement
    // path. This is not a transaction against concurrent in-place writers.
    await overwriteOpenFile(opened.handle,buffer);
  }finally{await opened.close();}
}
