import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectLinuxSoftwareUpdates} from '../src/tools/linux-software-updates.mjs';
import {parseBrewUpdates,parseWindowsUpdates,parseWingetUpdates,parseAppleUpdates,parseFirmwareUpdates,parseDebianSecurity,debianSuite,windowsUpdateScript,softwareUpdateAvailable,inspectSoftwareUpdates} from '../src/tools/software-update-providers.mjs';
test('Homebrew uses explicit installed and current versions without declaring complete coverage',()=>{
 const r=parseBrewUpdates(JSON.stringify({formulae:[{name:'example',installed_versions:['1.0'],current_version:'1.1'}],casks:[]}));
 assert.deepEqual(r.items,[{name:'example',installed:'1.0',available:'1.1',kind:'formula'}]);
 assert.equal(r.freshness,'not_verified');assert.equal(r.mutated,false);
 assert.throws(()=>parseBrewUpdates('{}'));
});
test('Windows software and drivers use distinct search types and carry only advisory metadata',()=>{
 for(const category of ['os','drivers']){
  const script=windowsUpdateScript(category);
  assert.match(script,category==='os'?/Type='Software'/:/Type='Driver'/);
  assert.doesNotMatch(script,/CreateUpdateInstaller|CreateUpdateDownloader|\.Install\(|\.Download\(/);
  const r=parseWindowsUpdates(JSON.stringify([{name:'QA update',kb:['123456'],severity:'Important',rebootRequired:null}]),category);
  assert.equal(r.items[0].rebootRequired,null);assert.deepEqual(r.items[0].advisoryIds,['KB123456']);
 }
 assert.throws(()=>windowsUpdateScript('arbitrary'));
 assert.throws(()=>parseWindowsUpdates(JSON.stringify([{name:'bad',kb:['https://example.test']}]),'os'));
});
test('WinGet provider preserves explicit version candidate',()=>{
 const r=parseWingetUpdates(JSON.stringify([{name:'QA app',identifier:'QA.App',installed:'1.0',available:'2.0'}]));
 assert.equal(r.items[0].available,'2.0');assert.equal(r.freshness,'not_verified');
});
test('Apple list distinguishes a valid empty result from an unknown diagnostic response',()=>{
 assert.equal(parseAppleUpdates('Software Update Tool\nFinding available software\nNo new software available.').count,0);
 const r=parseAppleUpdates('Software Update Tool\nFinding available software\nSoftware Update found the following new or updated software:\n* Label: macOS QA\n Title: macOS QA, Version: 26.1, Size: 2048KiB, Recommended: YES, Action: restart,');
 assert.equal(r.items[0].available,'26.1');assert.equal(r.items[0].rebootRequired,true);assert.equal(r.items[0].kind,'apple-software-update');
 const security=parseAppleUpdates('Software Update Tool\nFinding available software\nSoftware Update found the following new or updated software:\n* Label: Security Update 2026-001\n Title: Security Update 2026-001, Version: 1.0, Size: 2048KiB, Recommended: YES, Action: restart,');
 assert.equal(security.items[0].kind,'apple-security-update');assert.equal(security.items[0].security,true);assert.equal(security.items[0].severity,'security');
 for(const invalid of ['','network error','* Label: update','No new software available.\n* Label: unknown'])assert.throws(()=>parseAppleUpdates(invalid));
});
test('firmware drops device IDs and serial numbers and bounds release rows',()=>{
 const r=parseFirmwareUpdates(JSON.stringify({Devices:[{Name:'QA firmware',Version:'1',DeviceId:'private',Serial:'private',Releases:[{Version:'2'}]}]}));
 assert.deepEqual(r.items,[{name:'QA firmware',installed:'1',available:'2',kind:'firmware',advisoryIds:[]}]);
 assert.equal(parseFirmwareUpdates('{"Devices":[]}').count,0);
});
test('Debian advisories require exact distro identity and CVE/package pairs',()=>{
 assert.equal(debianSuite('ID=debian\nVERSION_CODENAME=trixie\n'),'trixie');
 assert.equal(debianSuite('ID=ubuntu\nVERSION_CODENAME=trixie\n'),null);
 const r=parseDebianSecurity('CVE-2026-1234 qa-package\nCVE-2026-1234 qa-package\nTEMP-123-456 qa-package');
 assert.equal(r.count,1);assert.equal(r.otherAdvisories,1);assert.equal(r.items[0].cvss,null);
 assert.throws(()=>parseDebianSecurity('unrecognized status'));
});
test('Linux read-only checks are enabled by default, explicit fixed arguments and cancellation are enforced',async()=>{
 assert.equal(softwareUpdateAvailable({enabled:false,platform:'linux'}),false);
 assert.equal(softwareUpdateAvailable({platform:'linux',env:{}}),true);
 assert.equal(softwareUpdateAvailable({platform:'linux',env:{REMCP_RUNTIME_MAINTENANCE_UPDATES:'0'}}),false);
 assert.equal(softwareUpdateAvailable({platform:'darwin',env:{}}),true);
 assert.equal(softwareUpdateAvailable({platform:'win32',env:{}}),true);
 assert.equal(softwareUpdateAvailable({platform:'darwin',env:{REMCP_RUNTIME_MAINTENANCE_UPDATES:'0'}}),false);
 const calls=[],run=async(file,args,options)=>{calls.push({file,args,options});return {stdout:'{"Devices":[]}',stderr:'',code:0}};
 await assert.rejects(inspectSoftwareUpdates('drivers',{enabled:false,platform:'linux',exists:()=>true,run}));
 assert.equal(calls.length,0);
 const report=await inspectSoftwareUpdates('drivers',{enabled:true,platform:'linux',exists:()=>true,run});
 assert.equal(report.source,'fwupd');assert.equal(report.devicesAssessed,0);assert.deepEqual(calls[0].args,['get-devices','--json']);
 // Keep the Linux provider real but isolate the simulated Ubuntu inventory
 // from the host's actual APT lists and dpkg cache.
 const linux=(category,options)=>inspectLinuxSoftwareUpdates(category,{...options,
  readApt:async()=>({updates:[]}),readDpkg:async()=>new Map()});
 const security=await inspectSoftwareUpdates('security',{enabled:true,platform:'linux',exists:()=>true,read:()=> 'ID=ubuntu\nVERSION_CODENAME=resolute',run,linux});
 assert.equal(security.available,false);assert.equal(security.unavailableReason,'ubuntu_security_metadata_unavailable');
 const controller=new AbortController();controller.abort();
 await assert.rejects(inspectSoftwareUpdates('drivers',{enabled:true,platform:'linux',exists:()=>true,run,signal:controller.signal}));
 assert.equal(calls.length,3);
});

test('WinGet CLI accepts the reconciled native table and refuses unsupported or incomplete results',async()=>{
 const {parseWingetCliUpdates}=await import('../src/tools/software-update-providers.mjs');
 const native='Name            Id              Version              Available            Source\r\n--------------------------------------------------------------------------------\r\nMicrosoft Teams Microsoft.Teams 26288.2004.5269.3420 26304.1215.5447.8183 winget\r\n1 upgrades available.\r\n';
 const report=parseWingetCliUpdates(native);
 assert.equal(report.source,'winget-cli');assert.equal(report.coverage,'winget_community_source');
 assert.deepEqual(report.items,[{name:'Microsoft Teams',installed:'26288.2004.5269.3420',available:'26304.1215.5447.8183',kind:'application',identifier:'Microsoft.Teams'}]);
 const withoutSource='Name            Id              Version              Available\r\n-------------------------------------------------------------------------\r\nMicrosoft Teams Microsoft.Teams 26288.2004.5269.3420 26304.1215.5447.8183\r\n1 upgrades available.\r\n';
 assert.equal(parseWingetCliUpdates(withoutSource).count,1);
 for(const invalid of [native.replace('1 upgrades','2 upgrades'),native.replace('Microsoft.Teams','Microsoft.T... '),native.replace('Microsoft Teams','Microsoft Tęams'),native.replace('Available','Dostępne'),native.replace(' winget\r\n',' msstore\r\n'),'source agreements were not agreed to'])assert.throws(()=>parseWingetCliUpdates(invalid));
 assert.equal(parseWingetCliUpdates('').count,0);assert.equal(parseWingetCliUpdates('\r\n').source,'winget-cli');
 const calls=[];
 const fixed={file:'C:\\Users\\QA\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe',args:['list','--upgrade-available','--source','winget','--disable-interactivity']};
 for(const exists of [()=>true,()=>false]){
  calls.length=0;
  const r=await inspectSoftwareUpdates('apps',{enabled:true,platform:'win32',env:{LOCALAPPDATA:'C:\\Users\\QA\\AppData\\Local'},exists,powershell:async()=>{throw Error('module unavailable')},run:async(file,args,options)=>{calls.push({file,args,options});return {stdout:native,code:0}}});
  assert.equal(r.count,1);assert.deepEqual(calls[0].args,fixed.args);assert.equal(calls[0].file,fixed.file);
 }
});

test('macOS apps use Homebrew without auto-update and OS uses Apple softwareupdate',async()=>{
 const calls=[],brew=JSON.stringify({formulae:[{name:'age',installed_versions:['1.3.2'],current_version:'1.4.0'}],casks:[]});
 const apps=await inspectSoftwareUpdates('apps',{platform:'darwin',enabled:true,exists:path=>path==='/opt/homebrew/bin/brew',run:async(file,args,options)=>{calls.push({file,args,options});return {stdout:brew}}});
 assert.equal(apps.source,'homebrew-outdated');assert.equal(apps.count,1);
 assert.deepEqual(calls[0].args,['outdated','--json=v2']);assert.equal(calls[0].options.env.HOMEBREW_NO_AUTO_UPDATE,'1');
 const os=await inspectSoftwareUpdates('os',{platform:'darwin',enabled:true,exists:path=>path==='/usr/sbin/softwareupdate',run:async()=>({stdout:'No new software available.',stderr:''})});
 assert.equal(os.source,'apple-software-update');assert.equal(os.count,0);
 const missing=await inspectSoftwareUpdates('apps',{platform:'darwin',enabled:true,exists:()=>false,run:async()=>{throw Error('must not run')}});
 assert.equal(missing.available,false);assert.equal(missing.unavailableReason,'homebrew_unavailable');
 const osMissing=await inspectSoftwareUpdates('os',{platform:'darwin',enabled:true,exists:()=>false,run:async()=>{throw Error('must not run')}});
 assert.equal(osMissing.unavailableReason,'apple_software_update_unavailable');
 const drivers=await inspectSoftwareUpdates('drivers',{platform:'darwin',enabled:true,exists:()=>true,run:async()=>{throw Error('must not run')}});
 assert.equal(drivers.unavailableReason,'apple_driver_provider_unavailable');
 const security=await inspectSoftwareUpdates('security',{platform:'darwin',enabled:true,exists:()=>true,run:async()=>{throw Error('must not run')}});
 assert.equal(security.unavailableReason,'macos_security_provider_unavailable');
});
test('Windows WUA and WinGet failures return precise unavailable reports',async()=>{
 const os=await inspectSoftwareUpdates('os',{platform:'win32',enabled:true,powershell:async()=>{throw Error('wua unavailable')}});
 assert.equal(os.available,false);assert.equal(os.unavailableReason,'windows_update_agent_unavailable');
 const security=await inspectSoftwareUpdates('security',{platform:'win32',enabled:true,powershell:async()=>({stdout:JSON.stringify([{name:'Security update',kb:['123'],severity:'Critical',security:true}])})});
 assert.equal(security.count,1);assert.equal(security.items[0].kind,'windows-security-update');
 const apps=await inspectSoftwareUpdates('apps',{platform:'win32',enabled:true,env:{LOCALAPPDATA:'C:\\Users\\QA\\AppData\\Local'},exists:()=>false,powershell:async()=>{throw Error('module unavailable')}});
 assert.equal(apps.available,false);assert.equal(apps.unavailableReason,'winget_query_failed');
 const noLocal=await inspectSoftwareUpdates('apps',{platform:'win32',enabled:true,env:{},exists:()=>false,powershell:async()=>{throw Error('module unavailable')}});
 assert.equal(noLocal.available,false);assert.equal(noLocal.unavailableReason,'winget_unavailable');
});
