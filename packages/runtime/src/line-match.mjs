// Knuth-Morris-Pratt over lines. Unlike a sliding window, repetitive input
// does not multiply the number of comparisons by the pattern length.
export const normalizeMatchLine=line=>line.replace(/[ \t]+/g,' ').trim();
export function lineMatchStarts(lines,target,{normalize=value=>value,start=0,end=lines.length}={}){
  if(!target.length||end-start<target.length)return [];
  const prefix=new Uint32Array(target.length);
  for(let i=1,j=0;i<target.length;i++){
    while(j&&target[i]!==target[j])j=prefix[j-1];
    if(target[i]===target[j])j++;
    prefix[i]=j;
  }
  const starts=[];
  for(let i=start,j=0;i<end;i++){
    const line=normalize(lines[i]);
    while(j&&line!==target[j])j=prefix[j-1];
    if(line===target[j])j++;
    if(j===target.length){starts.push(i-j+1);j=prefix[j-1];}
  }
  return starts;
}
