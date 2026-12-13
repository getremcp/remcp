import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
 parseDpkgMetadata,classifyAptPackage,aptCategoryReport,aptSecurityReport,parseUbuntuProSecurity,
 parseFirmwareUpdates,parseFirmwareDevices,unavailableReport,inspectLinuxSoftwareUpdates,
} from '../src/tools/linux-software-updates.mjs';

const metadata=parseDpkgMetadata([
 'apt\t3.2.1\tadmin\timportant\tno\tinstalled',
 'gnome-control-center\t1.0\tgnome\toptional\tno\tinstalled',
 'removed-package\t1.0\tadmin\toptional\tno\tconfig-files',
 'libfoo:amd64\t2.0\tlibs\toptional\tno\tinstalled',
 'qa-app\t1.0\tweb\toptional\tno\tinstalled',
].join('\n'));
const updates=[
 {name:'apt',installed:'3.2.0',available:'3.2.1',architecture:'amd64',suites:['resolute-updates'],security:false,cached:false},
 {name:'gnome-control-center',installed:'0.9',available:'1.0',architecture:'amd64',suites:['resolute-updates'],security:false,cached:true},
 {name:'libfoo:amd64',installed:'1.9',available:'2.0',architecture:'amd64',suites:['resolute-security'],security:true,cached:false},
 {name:'unknown-package',installed:'1',available:'2',architecture:'amd64',suites:['resolute'],security:false,cached:false},
];
test('dpkg metadata ignores removed packages and exposes classification inputs',()=>{
 assert.equal(metadata.has('removed-package'),false);assert.equal(metadata.has('libfoo'),true);
 assert.equal(metadata.get('apt').section,'admin');assert.equal(metadata.get('libfoo').essential,false);
 assert.equal(classifyAptPackage(metadata.get('apt')),'os');
 assert.equal(classifyAptPackage(metadata.get('gnome-control-center')),'apps');
 assert.equal(classifyAptPackage({section:'admin',priority:'optional',essential:true}),'os');
 assert.equal(classifyAptPackage({section:'graphics',priority:'optional',essential:false}),'apps');
});
test('APT categories split system and application packages without claiming completeness when metadata is missing',()=>{
 const apps=aptCategoryReport('apps',updates,metadata),os=aptCategoryReport('os',updates,metadata);
 assert.deepEqual(apps.items.map(x=>x.name),['gnome-control-center']);
 assert.deepEqual(os.items.map(x=>x.name),['apt','libfoo:amd64','unknown-package']);
 assert.equal(os.items.find(x=>x.name==='libfoo:amd64').security,true);
 assert.equal(os.coverage,'apt_local_cache_partial_classification');
 assert.equal(apps.items[0].cached,true);assert.equal(apps.limitations.includes('package_metadata_missing_for_some_updates'),true);
 assert.equal(aptCategoryReport('os',updates,new Map([...metadata].filter(([,v])=>v.name!=='unknown-package'))).coverage,'apt_local_cache_partial_classification');
});
test('Ubuntu Pro security status is package-level and preserves attachment state',()=>{
 const report=parseUbuntuProSecurity(JSON.stringify({packages:[
  {package:'qa-app',version:'2.0',status:'pending_attach',service_name:'esm-apps'},
  {package:'qa-app',version:'2.0',status:'pending_attach',service_name:'esm-apps'},
  {package:'apt',version:'3.2.1',status:'pending',service_name:'esm-infra'},
  {package:'installed-only',version:'1',status:'installed',service_name:'esm-apps'},
  {package:'qa-lib',version:'4.0',status:'pending',service_name:'esm-infra'},
 ]}),{metadata});
 assert.equal(report.source,'ubuntu-pro-security-status');assert.equal(report.count,3);
 assert.equal(report.items[0].installed,'1.0');
 const attachment=report.items.find(x=>x.name==='qa-app');assert.equal(attachment.fixStatus,'requires_ubuntu_pro_attachment');
 const infra=report.items.find(x=>x.name==='apt');assert.equal(infra.installed,'3.2.1');assert.equal(infra.fixStatus,'reported_by_ubuntu_pro');
 assert.equal(report.limitations.includes('no_cve_advisory_data'),true);
 assert.throws(()=>parseUbuntuProSecurity('{}'));
});
test('APT security-suite rows are explicit package candidates without invented CVEs',()=>{
 const report=aptSecurityReport(updates,metadata);
 assert.equal(report.count,1);assert.equal(report.items[0].name,'libfoo:amd64');
 assert.equal(report.items[0].advisoryIds.length,0);assert.equal(report.items[0].fixStatus,'reported_by_apt_security_suite');
 assert.equal(report.coverage,'apt_security_suite_package_level');
});
test('firmware parsing drops device identifiers and can report assessed devices',()=>{
 const report=parseFirmwareUpdates(JSON.stringify({Devices:[{Name:'QA firmware',Version:'1',DeviceId:'private',Serial:'private',Releases:[{Version:'2'}]}]}));
 assert.deepEqual(report.items,[{name:'QA firmware',installed:'1',available:'2',kind:'firmware',advisoryIds:[]}]);
 assert.equal(parseFirmwareDevices('{"Devices":[{},{},{}]}'),3);
 assert.equal(unavailableReport('drivers','fwupd_unavailable').available,false);
});
test('Linux app and OS checks use the local APT cache and fail honestly without it',async()=>{
 const readApt=async()=>({updates,cache:{path:'/var/cache/apt/archives',accessible:true,reason:null,cachedCount:0,cachedBytes:0,partialCount:0,partialBytes:0,truncated:false}});
 const readDpkg=async()=>metadata;
 const apps=await inspectLinuxSoftwareUpdates('apps',{platform:'linux',readApt,readDpkg,exists:()=>true,run:async()=>{throw Error('must not run')}});
 assert.equal(apps.source,'apt-local-cache');assert.equal(apps.count,1);
 const missing=await inspectLinuxSoftwareUpdates('apps',{platform:'linux',readApt:async()=>{throw Error('missing')},readDpkg,exists:()=>true,run:async()=>{throw Error('must not run')}});
 assert.equal(missing.available,false);assert.equal(missing.unavailableReason,'apt_unavailable');
});
test('Linux firmware and Ubuntu security providers use fixed read-only commands',async()=>{
 const exists=path=>['/usr/bin/pro','/usr/bin/fwupdmgr'].includes(path);
 const run=async(file,args)=>{
  if(file==='/usr/bin/fwupdmgr'&&args[0]==='get-devices')return {stdout:'{"Devices":[{},{},{}]}'};
  if(file==='/usr/bin/fwupdmgr'&&args[0]==='get-updates')return {stdout:'{"Devices":[{"Name":"QA firmware","Version":"1","Releases":[{"Version":"2"}]}]}'};
  if(file==='/usr/bin/pro'&&args[0]==='security-status')return {stdout:JSON.stringify({packages:[{package:'qa-app',version:'2',status:'pending_attach',service_name:'esm-apps'}]})};
  throw Error('unexpected command');
 };
 const read=()=> 'ID=ubuntu\nVERSION_CODENAME=resolute\n';
 const drivers=await inspectLinuxSoftwareUpdates('drivers',{platform:'linux',exists,run,read});
 assert.equal(drivers.devicesAssessed,3);assert.equal(drivers.count,1);
 const security=await inspectLinuxSoftwareUpdates('security',{platform:'linux',exists,run,read,readApt:async()=>({updates,cache:null}),readDpkg:async()=>metadata});
 assert.equal(security.source,'ubuntu-pro-security-status');assert.equal(security.count,1);
 assert.equal(security.items[0].fixStatus,'requires_ubuntu_pro_attachment');
 const missing=await inspectLinuxSoftwareUpdates('security',{platform:'linux',exists:()=>false,run,read,readApt:async()=>({updates:[{name:'apt',installed:'1',available:'2',architecture:'amd64',suites:['resolute-updates'],security:false,cached:false}],cache:null}),readDpkg:async()=>metadata});
 assert.equal(missing.available,false);assert.equal(missing.unavailableReason,'ubuntu_security_metadata_unavailable');
 const fwupdMissing=await inspectLinuxSoftwareUpdates('drivers',{platform:'linux',exists:()=>false,run,read});
 assert.equal(fwupdMissing.unavailableReason,'fwupd_unavailable');
});
test('Debian security retains CVE records and does not query the network by default',async()=>{
 const exists=path=>path==='/usr/bin/debsecan';
 const run=async(file,args)=>{
  if(file==='/usr/bin/debsecan'&&args.includes('--only-fixed'))return {stdout:'CVE-2026-1234 qa-package\n'};
  if(file==='/usr/bin/debsecan')return {stdout:'CVE-2026-1234 qa-package\n'};
  if(file.endsWith('dpkg-query'))return {stdout:'qa-package\t1.2\tinstalled\n'};
  throw Error('unexpected command');
 };
 const report=await inspectLinuxSoftwareUpdates('security',{platform:'linux',exists,run,read:()=> 'ID=debian\nVERSION_CODENAME=trixie\n',readApt:async()=>({updates,cache:null}),readDpkg:async()=>new Map()});
 assert.equal(report.source,'debian-debsecan');assert.equal(report.items[0].advisoryIds[0],'CVE-2026-1234');
 assert.equal(report.items[0].installed,'1.2');assert.equal(report.cvssCoverage,'not_enabled');
});
test('cancellation is checked before Linux commands run',async()=>{
 const controller=new AbortController();controller.abort();
 await assert.rejects(inspectLinuxSoftwareUpdates('drivers',{platform:'linux',signal:controller.signal,exists:()=>true,run:async()=>{throw Error('must not run')}}));
});
