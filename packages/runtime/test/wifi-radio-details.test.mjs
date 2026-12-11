import test from 'node:test';
import assert from 'node:assert/strict';
import {parseIwRadioDetails} from '../src/tools/wifi-radio-details.mjs';
test('radio fields are direction-specific, station must match association and no identifiers escape',()=>{
 const link='Connected to aa:bb:cc:dd:ee:ff (on wlan0)\n freq: 5180.0\n tx bitrate: 864.8 MBit/s 80MHz HE-MCS 8 HE-NSS 2 HE-GI 0 HE-DCM 0\n rx bitrate: 612.5 MBit/s 80MHz HE-MCS 6 HE-NSS 2 HE-GI 1 HE-DCM 0';
 const station='Station aa:bb:cc:dd:ee:ff (on wlan0)\n tx retries: 22\n tx failed: 1\n rx drop misc: 0\n tx packets: 123';
 const r=parseIwRadioDetails(link,station);
 assert.equal(r.tx.mcs,8);assert.equal(r.rx.mcs,6);assert.equal(r.tx.nss,2);assert.equal(r.tx.widthMHz,80);assert.equal(r.counters.txRetries,22);assert.equal(r.counters.rxDropMisc,0);
 assert.doesNotMatch(JSON.stringify(r),/aa:bb|wlan0/);
 assert.equal(parseIwRadioDetails(link,station.replace('aa:bb','aa:cc')).counters,null);
 assert.equal(parseIwRadioDetails(link,station+'\n'+station).counters,null);
});
test('association-scoped retry rates reject resets, changes and missing generation',async()=>{
 const {createRadioTracker}=await import('../src/tools/wifi-radio-details.mjs');
 const observe=createRadioTracker();
 const link='Connected to aa:bb:cc:dd:ee:ff (on wlan0)\n tx bitrate: 500.0 MBit/s 80MHz HE-MCS 8 HE-NSS 2';
 const station=(n,generation='2832.054')=>'Station aa:bb:cc:dd:ee:ff (on wlan0)\n associated at [boottime]: '+generation+'s\n tx retries: '+n+'\n tx failed: 0\n rx drop misc: 1';
 assert.equal(observe('wlan0',link,station(100),1000).rates,null);
 const r=observe('wlan0',link,station(104),3000);
 assert.equal(r.rates.txRetries,2);assert.equal(r.rates.txFailed,0);
 assert.doesNotMatch(JSON.stringify(r),/aa:bb|2832.054/);
 assert.equal(observe('wlan0',link,station(10,'2838.000'),5000).rates,null);
 assert.equal(observe('wlan0',link,station(1,'2838.000'),7000).rates.txRetries,null);
 assert.equal(observe('wlan0',link,station(9).replace('associated at [boottime]: 2832.054s',''),9000).rates,null);
});
