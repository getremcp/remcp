// Inventory only standard application bundles actually present on this Mac.
// Spotlight augments versions, never determines existence or enlarges scope.
import path from 'node:path';
import { ToolError } from '../util.mjs';
import { runMacInventoryJob } from './macos-inventory-runner.mjs';
const roots=['/Applications','/System/Applications'];
const split='   kMDItemVersion = ';
const maxRows=8192;

function records(output){
  if(typeof output!=='string'||(output&&!output.endsWith('\0')))throw new ToolError('Incomplete native macOS inventory output');
  const found=output.split('\0');found.pop();
  if(found.length>maxRows)throw Object.assign(new ToolError('Native macOS inventory exceeds its record budget'),{code:'INVENTORY_CAP'});
  return found;
}

export async function readMacInstalledApps(run=runMacInventoryJob){
  const found=await Promise.allSettled(roots.map(async root=>{
    const names=records(await run({kind:'bundles',root})), rows=new Map();
    for(const info of names){
      const suffix='/Contents/Info.plist';
      if(!info.endsWith(suffix))throw new ToolError('Missing regular app manifest');
      const file=info.slice(0,-suffix.length);
      const parent=path.posix.dirname(file);
      if((parent!==root&&parent!==root+'/Utilities')||!/^.+\.app$/iu.test(path.posix.basename(file))||
        path.posix.normalize(file)!==file)throw new ToolError('Invalid native macOS bundle path');
      rows.set(file,{name:path.posix.basename(file).slice(0,-4),path:file,version:null});
    }
    let missing=false;
    if(rows.size){
      try{
        const seen=new Set();
        for(const entry of records(await run({kind:'versions',root}))){
          const cut=entry.indexOf(split);
          if(cut<0||cut!==entry.lastIndexOf(split))continue;
          const file=entry.slice(0,cut),row=rows.get(file);
          if(!row)continue; // stale index entry, symlink, nested or outside queried roots
          const v=entry.slice(cut+split.length);
          // Ambiguous repeated records never manufacture a version.
          row.version=!seen.has(file)&&/^[A-Za-z0-9][A-Za-z0-9 ._+:()-]{0,95}$/u.test(v)&&v!=='null'?v:null;
          seen.add(file);
        }
      }catch(e){
        // No version is preferable to guessed metadata if the optional index
        // is absent or capacity-limited. Never hide access or cleanup errors.
        if(!['ENOENT','INVENTORY_DEADLINE','INVENTORY_CAP'].includes(e.code))throw e;
        missing=true;
      }
    }
    return {rows:[...rows.values()],missing};
  }));
  for(const item of found)if(item.status==='rejected')throw item.reason;
  const rows=found.flatMap(item=>item.value.rows);
  return {rows,backend:'macos-standard-app-bundles',limitation:found.some(x=>x.value.missing)
    ?'standard_locations_index_metadata_unavailable':'standard_locations_indexed_versions_when_available'};
}
