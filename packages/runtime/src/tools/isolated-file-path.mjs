// Security-sensitive, display-safe POSIX path contract. Preserve literal
// ordinary Unicode and backslashes; never normalize names to a different file.
const unsafe=/[\p{Cc}\p{Cs}\p{Bidi_Control}\ufffd]/u;
export function validIsolatedName(name){
 return typeof name==='string'&&name.length>0&&name.length<=255&&name!=='.'&&name!=='..'&&
  !name.includes('/')&&!unsafe.test(name)&&Buffer.byteLength(name,'utf8')<=255;
}
export function validIsolatedPath(path){
 return typeof path==='string'&&path.length>1&&path.length<=4096&&path.startsWith('/')&&
  Buffer.byteLength(path,'utf8')<=4096&&path.slice(1).split('/').every(validIsolatedName);
}
