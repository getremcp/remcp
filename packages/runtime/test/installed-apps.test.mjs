import test from 'node:test';
import assert from 'node:assert/strict';

import {
  installedAppsPayload,
  normalizeInstalledApp,
  parseInstalledAppsTsv,
  windowsInstalledAppsPowerShell,
} from '../src/extended/diagnostics.mjs';
import { extendedToolDefinitions } from '../src/extended/catalog.mjs';

test('installed app records normalize Windows and macOS native fields', () => {
  assert.deepEqual(normalizeInstalledApp({
    DisplayName:'Visual Studio Code',
    DisplayVersion:'1.99.0',
    Publisher:'Microsoft',
    InstallLocation:'C:\\Apps\\VS Code',
  }), {
    name:'Visual Studio Code',
    version:'1.99.0',
    publisher:'Microsoft',
    path:'C:\\Apps\\VS Code',
  });

  assert.deepEqual(normalizeInstalledApp({
    _name:'Safari',
    version:'26.0',
    path:'/Applications/Safari.app',
    signed_by:['Software Signing', 'Apple Code Signing Certification Authority'],
  }), {
    name:'Safari',
    version:'26.0',
    publisher:null,
    path:'/Applications/Safari.app',
    signed_by:'Software Signing,Apple Code Signing Certification Authority',
  });

  assert.equal(normalizeInstalledApp({ DisplayVersion:'1.0' }), null);
});

test('Windows installed-app PowerShell only inventories registry rows and leaves filtering/sorting to Node', () => {
  const script = windowsInstalledAppsPowerShell();
  assert.match(script, /HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall/);
  assert.match(script, /WOW6432Node/);
  assert.match(script, /HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall/);
  assert.match(script, /foreach\(\$path in \$paths\).*Get-ItemProperty -Path \$path -ErrorAction SilentlyContinue/);
  assert.match(script, /\[PSCustomObject\]@\{name=/);
  assert.doesNotMatch(script, /Sort-Object|Select-Object|-First|-like/);
});

test('Linux package TSV is normalized into stable app records', () => {
  assert.deepEqual(parseInstalledAppsTsv([
    'bash\t5.2.15-2+b9\tDebian Bash Maintainers <pkg-bash-maint@lists.alioth.debian.org>',
    'curl\t8.10.1-2\tDebian Curl Maintainers',
    '',
  ].join('\n')), [
    {
      name:'bash',
      version:'5.2.15-2+b9',
      publisher:'Debian Bash Maintainers <pkg-bash-maint@lists.alioth.debian.org>',
      path:null,
    },
    {
      name:'curl',
      version:'8.10.1-2',
      publisher:'Debian Curl Maintainers',
      path:null,
    },
  ]);
});

test('installed app payload filters by name, de-duplicates, sorts, and reports truncation', () => {
  const payload = installedAppsPayload([
    { name:'Zulu', version:'2', publisher:'Vendor Z' },
    { name:'Alpha', version:'1', publisher:'Vendor A' },
    { name:'alpha', version:'1', publisher:'duplicate case' },
    { name:'Alpha Tools', version:'3', publisher:'Vendor B' },
    { name:'Hidden', version:'9', publisher:'alpha publisher should not match name filter' },
  ], {
    backend:'fixture',
    filter:'alpha',
    limit:1,
  });

  assert.deepEqual(payload, {
    data:[{
      name:'Alpha',
      version:'1',
      publisher:'Vendor A',
      path:null,
    }],
    backend:'fixture',
    count:2,
    offset:0,
    returned:1,
    truncated:true,
    coverage:'truncated_inventory',
  });
});

test('Linux dpkg rows exclude config-files and support offset paging', () => {
  assert.deepEqual(parseInstalledAppsTsv([
    'bash\t5.2\tMaintainers\tinstalled',
    'old\t1.0\tMaintainers\tconfig-files',
  ].join('\n'), {statusColumn:true}).map(x=>x.name), ['bash']);
  const rows=Array.from({length:1201},(_,i)=>({name:'pkg-'+String(i).padStart(4,'0'),version:'1.0'}));
  const page=installedAppsPayload(rows,{backend:'dpkg-query',limit:1000,offset:1000});
  assert.equal(page.count,1201);assert.equal(page.offset,1000);assert.equal(page.returned,201);assert.equal(page.truncated,false);assert.equal(page.coverage,'partial_inventory');
});
test('installed_apps output schema declares the stable structured inventory fields', () => {
  const tool = extendedToolDefinitions.find(candidate => candidate.name === 'installed_apps');
  assert.ok(tool);
  const properties = tool.outputSchema.properties;
  for (const field of ['data','backend','count','offset','returned','truncated','coverage']) assert.ok(properties[field], field);
  const item = properties.data.items;
  for (const field of ['name','version','publisher','path']) assert.ok(item.properties[field], field);
});

import { readMacInstalledApps } from '../src/extended/macos-installed-apps.mjs';

const manifest=name=>name+'/Contents/Info.plist\0';
const alpha='/Applications/Alpha.app', zulu='/System/Applications/Utilities/Zebra.app';
const indexField='   kMDItemVersion = ';
test('actual standard bundle manifests determine inclusion, never stale or private index rows',async()=>{
  let n=0;
  const got=await readMacInstalledApps(async({kind,root})=>{
    n++;assert.ok(['/Applications','/System/Applications'].includes(root));
    const key=root==='/Applications'?alpha:zulu;
    if(kind==='bundles')return manifest(key)+manifest(key);
    assert.equal(kind,'versions');
    return [key+indexField+'3.1','/Volumes/Share/Missing.app'+indexField+'42',
      '/private/secret.app'+indexField+'8','/Applications/NotInstalled.app'+indexField+'9'].join('\0')+'\0';
  });
  assert.equal(n,4);assert.equal(got.backend,'macos-standard-app-bundles');
  assert.deepEqual(got.rows.map(r=>[r.path,r.version]),[[alpha,'3.1'],[zulu,'3.1']]);
  for(const opt of [{limit:1},{offset:1},{offset:50},{filter:'alpha'},{filter:'absent'}]){
    const p=installedAppsPayload(got.rows,{...got,...opt});
    assert.equal(p.coverage,'partial_inventory');assert.equal(p.inventory_scope,'standard_applications_and_utilities_only');
    assert.equal(p.limitation,'standard_locations_indexed_versions_when_available');
    assert.ok(p.returned<=p.count);assert.equal(p.data.length,p.returned);
  }
});
test('index absence, unsupported version formats and conflicting metadata never invent a version',async()=>{
  for(const output of ['','not metadata\0',alpha+indexField+'(null)\0',
    alpha+indexField+'3'+indexField+'4\0',alpha+indexField+'3\0'+alpha+indexField+'4\0']){
    const got=await readMacInstalledApps(async({kind,root})=>
      root!=='/Applications'?'':kind==='bundles'?manifest(alpha):output);
    assert.equal(got.rows[0].version,null);
  }
  for(const code of ['ENOENT','INVENTORY_DEADLINE','INVENTORY_CAP']){
    const got=await readMacInstalledApps(async({kind,root})=>{
      if(kind==='versions')throw Object.assign(new Error('index unavailable'),{code});
      return root==='/Applications'?manifest(alpha):'';
    });
    assert.equal(got.rows[0].version,null);assert.equal(got.limitation,'standard_locations_index_metadata_unavailable');
  }
});
test('permission denial, unconfirmed cleanup and required query failures are not suppressed',async()=>{
  for(const kind of ['bundles','versions']){
    for(const code of kind==='bundles'?['EPERM','EACCES','INVENTORY_DEADLINE','INVENTORY_CAP']:['EACCES','GROUP_CLEANUP_UNCONFIRMED','WORKER_EXITED_EARLY','NATIVE_EXIT']){
      await assert.rejects(readMacInstalledApps(async j=>{
        if(j.kind===kind)throw Object.assign(new Error('fixture error'),{code});
        return j.root==='/Applications'?manifest(alpha):'';
      }),{code});
    }
  }
});
test('rejects invalid manifest paths, nonterminated records and over-budget listing',async()=>{
  for(const s of ['/foo/Fake.app','/Applications/Fake.app\0',manifest('/x/Test.app'),
    manifest('/Applications/Utilities/../Bad.app'),manifest('/Applications/Nested/X.app'),'\0'.repeat(8193)]){
    await assert.rejects(readMacInstalledApps(async j=>j.root==='/Applications'?s:''),/inventory|manifest|bundle path|record budget/);
  }
  const empty=await readMacInstalledApps(async()=>'');
  assert.equal(installedAppsPayload(empty.rows,{...empty}).coverage,'partial_inventory');
});
