import test from 'node:test';
import assert from 'node:assert/strict';
import {cveRecordScore,enrichCveReport} from '../src/tools/software-cvss.mjs';
import {annotateDebianSecurity,parseDebianSecurity} from '../src/tools/software-update-providers.mjs';
const id='CVE-2026-1234';
const record={cveMetadata:{cveId:id,state:'PUBLISHED'},containers:{cna:{metrics:[{cvssV3_1:{version:'3.1',baseScore:7.5}}]}}};
test('scores are matched to the exact published CVE and source, not a local risk estimate',()=>{
 assert.deepEqual(cveRecordScore(record,id),{cvss:7.5,cvssVersion:'3.1',cvssSource:'cve-record-cna'});
 assert.equal(cveRecordScore(record,'CVE-2026-9999'),null);
 assert.equal(cveRecordScore({...record,cveMetadata:{cveId:id,state:'REJECTED'}},id),null);
 assert.equal(cveRecordScore({...record,containers:{cna:{metrics:[{cvssV3_1:{version:'3.1',baseScore:11}}]}}},id),null);
});
test('conflicting or scenario-specific base scores are not fabricated',()=>{
 assert.equal(cveRecordScore({...record,containers:{cna:{metrics:[{cvssV3_1:{version:'3.1',baseScore:7.5}},{cvssV3_1:{version:'3.1',baseScore:8}}]}}},id),null);
 assert.equal(cveRecordScore({...record,containers:{cna:{metrics:[{scenarios:[{value:'specific'}],cvssV3_1:{version:'3.1',baseScore:7.5}}]}}},id),null);
});
test('optional score lookup sends only the validated public CVE ID and respects opt-in',async()=>{
 const report=parseDebianSecurity(id+' qa-package');
 const calls=[],fetcher=async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify(record))};
 const disabled=await enrichCveReport(report,{enabled:false,fetcher,useCache:false});assert.equal(disabled.cvssCoverage,'not_enabled');assert.equal(calls.length,0);
 const enabled=await enrichCveReport(report,{enabled:true,fetcher,useCache:false});
 assert.equal(enabled.cvssCount,1);assert.equal(enabled.items[0].cvss,7.5);
 assert.equal(calls[0].url,'https://cveawg.mitre.org/api/cve/'+id);
 assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.credentials,'omit');
});
test('Debian fix evidence is conservative and installed versions require exact unambiguous records',()=>{
 const report=parseDebianSecurity(id+' qa-package\nCVE-2026-1235 another');
 const result=annotateDebianSecurity(report,{fixedOutput:id+' qa-package',installedOutput:'qa-package:amd64\t1.2\tinstalled\nanother:amd64\t1.0\tinstalled\nanother:arm64\t2.0\tinstalled'});
 assert.equal(result.items[0].installed,'1.2');assert.equal(result.items[0].fixStatus,'reported_by_debian');
 assert.equal(result.items[1].installed,null);assert.equal(result.items[1].fixStatus,'not_verified');
});
