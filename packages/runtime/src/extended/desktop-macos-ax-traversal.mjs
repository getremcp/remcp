// Trusted JXA fragment. The pending stack retains only the DFS prefix that
// can fit the remaining node budget; native AX may still return a full array.
export const MAC_AX_BOUNDED_TRAVERSAL_SOURCE=String.raw`
const stack=[];
let truncated=false,partial=false;
function children(e){
  try{const rows=e.uiElements();if(!Array.isArray(rows))throw Error('Invalid AX children');return rows;}
  catch(_){partial=true;truncated=true;return []}
}
function props(e){
  try{const p=e.properties();if(!p||typeof p!=='object')throw Error('Invalid AX properties');return p;}
  catch(_){partial=true;truncated=true;return {}}
}
function queueChildren(e,depth,parentPath,parentId){
  if(depth>maxDepth)return;
  const remaining=maxNodes-out.length;
  if(remaining<=0){truncated=true;return;}
  const rows=children(e),take=Math.min(rows.length,remaining);
  const excess=Math.max(0,stack.length+take-remaining);
  if(rows.length>take||excess>0)truncated=true;
  if(excess>0)stack.splice(0,excess);
  for(let i=take-1;i>=0;i--)
    stack.push({e:rows[i],depth,path:parentPath+'.'+i,parent:parentId});
}
`;
