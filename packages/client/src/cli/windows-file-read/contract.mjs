// Browser-safe schema shared by the private Windows read-only pilot.
export const WINDOWS_FILE_MODE='windows-files-read';
export const WINDOWS_FILE_TOOLS=Object.freeze(['windows_file_list','windows_file_read']);
export const WINDOWS_FILE_MAX=8*1024*1024;
export const WINDOWS_FILE_CHUNK=256*1024;
export const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.split(',').sort().join(',');
export const validDigest=value=>typeof value==='string'&&value.length===64&&/^[a-f0-9]{64}$/.test(value);
export const validGrantId=value=>typeof value==='string'&&value.length===36&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export const validComponent=value=>typeof value==='string'&&value.length<=120&&!/[^\x20-\x7e]/.test(value)&&/^[A-Za-z0-9_][A-Za-z0-9_. -]{0,119}$/.test(value)&&!/[. ]$/.test(value)&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value);
export const relativeValid=(value,empty=false)=>typeof value==='string'&&value.length<=300&&(value===''?empty:value.split('\\').every(validComponent));
export const rootValid=value=>typeof value==='string'&&value.length<=300&&/^[A-Z]:\\/.test(value)&&relativeValid(value.slice(3))&&value.slice(3).split('\\').length>=2;
