import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLinuxLinkQuality,parseDarwinLinkQuality,parseWindowsLinkQuality,linkQualityRates} from '../src/tools/network-link-quality.mjs';
test('Linux receives packet/error/drop counters separately; resets do not become spikes',()=>{
 const a=parseLinuxLinkQuality('header\nheader\n wlan0: 1000 100 2 3 0 0 0 0 2000 200 4 5 0 0 0 0')[0];
 const b=parseLinuxLinkQuality('header\nheader\n wlan0: 1000 110 2 5 0 0 0 0 2000 220 6 5 0 0 0 0')[0];
 assert.equal(a.counters.rxPackets,100);assert.equal(a.counters.txDrops,5);
 assert.equal(linkQualityRates(b,a,2).rxPackets,5);assert.equal(linkQualityRates(b,a,2).rxDrops,1);assert.equal(linkQualityRates(b,a,2).txErrors,1);
 assert.equal(linkQualityRates(a,b,2).rxPackets,null);assert.equal(linkQualityRates(b,a,.1),null);
});
test('macOS uses link rows only; Drop is not assumed to be receive drops',()=>{
 const a=parseDarwinLinkQuality('Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll Drop\nen0 1500 <Link#11> private 100 0 123 200 2 456 0 5\nen0 1500 10.0.0.0 private 100 0 123 200 2 456 0 5')[0];
 assert.equal(a.counters.rxPackets,100);assert.equal(a.counters.txErrors,2);assert.equal(a.counters.outputDrops,5);assert.equal(a.counters.rxDrops,null);assert.doesNotMatch(JSON.stringify(a),/private|Link#/);
});
test('Windows packet totals require all three packet classes; discard and errors are independent',()=>{
 const a=parseWindowsLinkQuality([{Name:'Ethernet',ReceivedUnicastPackets:100,ReceivedMulticastPackets:20,ReceivedBroadcastPackets:2,SentUnicastPackets:10,ReceivedDiscardedPackets:3,OutboundPacketErrors:0}])[0];
 assert.equal(a.counters.rxPackets,122);assert.equal(a.counters.txPackets,null);assert.equal(a.counters.rxDrops,3);assert.equal(a.counters.txErrors,0);
});
test('Windows native .NET counters match exact interface alias and description',async()=>{
 const {parseWindowsDotnetQuality}=await import('../src/tools/network-link-quality.mjs');
 const rows=[{name:'Ethernet',model:'Intel adapter',kind:'ethernet'}];
 const native={Name:'Ethernet',Description:'Intel adapter',Id:'private-id',RxUnicast:100,RxNonUnicast:5,TxUnicast:200,TxNonUnicast:1,RxErrors:0,RxDrops:2,TxErrors:0,TxDrops:0};
 const [r]=parseWindowsDotnetQuality([native],rows);
 assert.equal(r.source,'windows-dotnet-ipstats');assert.equal(r.counters.rxPackets,105);assert.equal(r.counters.txPackets,201);assert.equal(r.counters.rxDrops,2);
 assert.equal(parseWindowsDotnetQuality([{...native,Description:'Different'}],rows).length,0);
 assert.equal(parseWindowsDotnetQuality([native,native],rows).length,0);
});

test('Windows native IP statistics fill missing driver counters only for matching physical adapters',async()=>{
 const {selectWindowsLinkQuality}=await import('../src/tools/network-link-quality.mjs');
 const adapters=[{name:'Ethernet',model:'Intel(R) PRO/1000 MT Network Connection'},{name:'Wi-Fi',model:'Wireless Adapter'}];
 const ip=[{Name:'Ethernet',Description:adapters[0].model,UnicastPacketsReceived:100,NonUnicastPacketsReceived:20,UnicastPacketsSent:50,NonUnicastPacketsSent:5,IncomingPacketsWithErrors:0,OutgoingPacketsDiscarded:2,Id:'PRIVATE'},
 {Name:'Wi-Fi',Description:'Different hardware',UnicastPacketsReceived:900,NonUnicastPacketsReceived:0},
 {Name:'Loopback',Description:'Software Loopback',UnicastPacketsReceived:999,NonUnicastPacketsReceived:0}];
 const fallback=selectWindowsLinkQuality(adapters,[],ip);
 assert.equal(fallback.length,1);assert.equal(fallback[0].source,'windows-ipinterface-statistics');assert.equal(fallback[0].counters.rxPackets,120);assert.equal(fallback[0].counters.txPackets,55);assert.equal(fallback[0].counters.rxErrors,0);assert.equal(fallback[0].counters.txDrops,2);assert.equal(fallback[0].counters.rxDrops,null);assert.doesNotMatch(JSON.stringify(fallback),/PRIVATE|Loopback|Different hardware|Description/);
 const preferred=[{Name:'Ethernet',ReceivedUnicastPackets:5,ReceivedMulticastPackets:2,ReceivedBroadcastPackets:1,SentUnicastPackets:3,SentMulticastPackets:2,SentBroadcastPackets:1}];
 const primary=selectWindowsLinkQuality(adapters,preferred,ip);
 assert.equal(primary[0].source,'windows-adapter-statistics');assert.equal(primary[0].counters.rxPackets,8);assert.equal(linkQualityRates(fallback[0],primary[0],30),null);
 assert.deepEqual(selectWindowsLinkQuality(adapters,[],[ip[0],ip[0]]),[]);
 assert.deepEqual(selectWindowsLinkQuality(adapters,[],[{...ip[0],Name:'Wrong'}]),[]);
 assert.equal(selectWindowsLinkQuality(adapters,[],[{...ip[0],UnicastPacketsReceived:-1}])[0].counters.rxPackets,null);
});

test('Native generation is recognized, but invalid identifiers are discarded',async()=>{
 const {parseWindowsDotnetQuality,selectWindowsLinkQuality}=await import('../src/tools/network-link-quality.mjs');
 const adapters=[{name:'Ethernet',model:'Intel adapter'}],id='{12345678-1234-1234-1234-123456789abc}';
 const r={Name:'Ethernet',Description:'Intel adapter',Id:id,RxUnicast:1,RxNonUnicast:2};
 assert.equal(parseWindowsDotnetQuality([r],adapters)[0].generation,id);
 const fallback={Name:'Ethernet',Description:'Intel adapter',Id:id,UnicastPacketsReceived:1,NonUnicastPacketsReceived:2};
 assert.equal(selectWindowsLinkQuality(adapters,[],[fallback])[0].generation,id);
 assert.equal(selectWindowsLinkQuality(adapters,[],[{...fallback,Id:'bad'}])[0].generation,null);
});
