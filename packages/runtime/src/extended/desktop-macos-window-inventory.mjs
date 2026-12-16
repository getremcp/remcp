// Use System Events' own ordered window list, not CGWindowList indices:
// window_action resolves the same PID and accessibility window index.
export const MAC_WINDOW_INVENTORY_SOURCE = [
  '(function(){',
  'const se=Application("System Events"),rows=[];let failures=0;',
  'const processes=se.applicationProcesses.whose({backgroundOnly:false})();',
  'function validPair(v){return Array.isArray(v)&&v.length===2&&v.every(n=>typeof n==="number"&&isFinite(n))}',
  'for(let i=0;i<processes.length;i++){',
  ' const p=processes[i];let app,pid,windows,front=false;',
  ' try{app=String(p.name());pid=Number(p.unixId());windows=p.windows();if(!Array.isArray(windows)||!Number.isInteger(pid)||pid<=0)throw Error("Invalid process");}',
  ' catch(_){failures++;continue}',
  ' try{front=p.frontmost()===true}catch(_){}',
  ' for(let j=0;j<windows.length;j++){',
  '  const w=windows[j];try{',
  '   let props={};try{props=w.properties()||{}}catch(_){}',
  '   const pos=validPair(props.position)?props.position:w.position();',
  '   const size=validPair(props.size)?props.size:w.size();',
  '   const title=typeof props.name==="string"?props.name:String(w.name()||"");',
  '   if(!validPair(pos)||!validPair(size))throw Error("Invalid bounds");',
  '   rows.push({pid,window_index:j,app,title,active:front&&j===0,x:pos[0],y:pos[1],width:size[0],height:size[1]});',
  '  }catch(_){failures++}',
  ' }',
  '}',
  'return JSON.stringify({rows,failures});',
  '})()',
].join('\n');

export function parseMacWindowInventory(stdout){
  let parsed;
  try{parsed=JSON.parse(stdout);}catch{throw new Error('Could not normalize macOS window inventory');}
  const validRow=row=>row&&Number.isSafeInteger(row.pid)&&row.pid>0&&
    Number.isSafeInteger(row.window_index)&&row.window_index>=0&&
    typeof row.app==='string'&&typeof row.title==='string'&&typeof row.active==='boolean'&&
    ['x','y','width','height'].every(key=>Number.isFinite(row[key]))&&row.width>=0&&row.height>=0;
  if(!Array.isArray(parsed?.rows)||!Number.isSafeInteger(parsed.failures)||parsed.failures<0||
     !parsed.rows.every(validRow))throw new Error('Could not normalize macOS window inventory');
  if(!parsed.rows.length&&parsed.failures)throw new Error('macOS window inventory unavailable: native enumeration failed');
  const seen=new Set();
  for(const row of parsed.rows){
    const key=row.pid+':'+row.window_index;
    if(seen.has(key))throw new Error('Could not normalize macOS window inventory: duplicate window index');
    seen.add(key);
  }
  return parsed.rows;
}
