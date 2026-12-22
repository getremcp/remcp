// Browser-safe schema shared by the private Windows read-only pilot.
export const WINDOWS_FILE_MODE='windows-files-read';
export const WINDOWS_FILE_TOOLS=Object.freeze(['windows_file_list','windows_file_read']);
export const WINDOWS_FILE_MAX=8*1024*1024;
export const WINDOWS_FILE_CHUNK=256*1024;
export const WINDOWS_FILE_LIST_MAX_ENTRIES=512;
export const WINDOWS_FILE_LIST_MAX_SCANNED=2048;
export const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.split(',').sort().join(',');
export const validDigest=value=>typeof value==='string'&&value.length===64&&/^[a-f0-9]{64}$/.test(value);
export const validGrantId=value=>typeof value==='string'&&value.length===36&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const reservedWindowsName=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
// Conservative ASCII single-component names: no ADS syntax, separators,
// control characters, reserved device names, or trailing dot/space ambiguity.
export const validComponent=value=>{
 if(typeof value!=='string'||value.length<1||value.length>120)return false;
 if(/[:\/\\\x00-\x1f\x7f]/.test(value))return false;
 if(!/^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(value))return false;
 if(/[. ]$/.test(value))return false;
 const base=value.split('.')[0].replace(/ +$/,'');
 return !reservedWindowsName.test(base);
};
const caseFoldCollision=parts=>{
 const seen=new Map();
 for(const part of parts){
  const folded=part.toLowerCase();
  if(seen.has(folded)&&seen.get(folded)!==part)return true;
  if(!seen.has(folded))seen.set(folded,part);
 }
 return false;
};
export const relativeValid=(value,empty=false)=>{
 if(typeof value!=='string'||value.length>300)return false;
 if(value==='')return empty===true;
 const parts=value.split('\\');
 return parts.every(validComponent)&&!caseFoldCollision(parts);
};
export const rootValid=value=>{
 if(typeof value!=='string'||value.length>300||!/^[A-Z]:\\/.test(value))return false;
 const parts=value.slice(3).split('\\');
 return parts.length>=2&&parts.every(validComponent)&&!caseFoldCollision(parts);
};
