import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePciNetwork,parseNmWifi,parseWirelessSignal,parseIwLink,parseWindowsAdapters} from '../src/tools/network-hardware.mjs';
test('PCI names and standard are not instance identifiers',()=>{
 const p=parsePciNetwork('Slot:\t02:00.0\nVendor:\tMEDIATEK Corp. [14c3]\nDevice:\tMT7921 802.11ax Adapter [7961]\nSVendor:\tAzureWave [1a3b]\nSDevice:\tModule [4680]\n');
 assert.equal(p.vendor,'MEDIATEK Corp.');assert.equal(p.model,'MT7921 802.11ax Adapter');assert.equal(p.boardVendor,'AzureWave');assert.equal(p.capabilityStandard,'802.11ax');assert.doesNotMatch(JSON.stringify(p),/02:00/);
});
test('network manager AP rate is not PHY speed and current rows only',()=>{
 assert.deepEqual(parseNmWifi('*:36:5180 MHz:270 Mbit/s:67\n:1:2412 MHz:100 Mbit/s:99'),{frequencyMHz:5180,channel:36,apAdvertisedMbps:270,signalPercent:67});
 assert.equal(parseNmWifi('*:36:5180 MHz:270 Mbit/s:67\n*:1:2412 MHz:100 Mbit/s:99'),null);
 assert.equal(parseWirelessSignal('wlp2s0: 0000 57. -53. -256 0 0 0 0 0 0','wlp2s0'),-53);
});
test('iw link uses named radio data only and no address or network name',()=>{
 const r=parseIwLink('Connected to aa:bb:cc:dd:ee:ff (on wlan0)\n SSID: private\n freq: 5180\n signal: -53 dBm\n tx bitrate: 864.8 MBit/s 80MHz HE-MCS 9 HE-NSS 2\n rx bitrate: 720.6 MBit/s 80MHz HE-MCS 7 HE-NSS 2');
 assert.equal(r.txMbps,864.8);assert.equal(r.rxMbps,720.6);assert.equal(r.standard,'802.11ax');assert.equal(r.widthMHz,80);assert.equal(r.spatialStreams,2);assert.doesNotMatch(JSON.stringify(r),/private|aa:bb/);
 assert.equal(parseIwLink('Not connected.'),null);
});
test('Windows adapters preserve hardware description and link direction, no MAC or GUID',()=>{
 const r=parseWindowsAdapters([{Name:'Ethernet',InterfaceDescription:'Intel Ethernet',NdisPhysicalMedium:14,Status:'Up',ReceiveLinkSpeed:1000000000,TransmitLinkSpeed:1000000000,DriverVersion:'1.2.3',MacAddress:'private',InterfaceGuid:'private'}])[0];
 assert.equal(r.kind,'ethernet');assert.equal(r.rxMbps,1000);assert.equal(r.txMbps,1000);assert.doesNotMatch(JSON.stringify(r),/private/);
});
test('macOS selects real interfaces, current channel, signal and transmit rate without network names',async()=>{
 const {parseDarwinWifi,parseDarwinPorts,parseDarwinMedia}=await import('../src/tools/network-hardware.mjs');
 const rows=parseDarwinWifi({SPAirPortDataType:[{spairport_airport_interfaces:[{_name:'en0',spairport_wireless_card_type:'spairport_wireless_card_type_wifi (0x14E4, 0x4378)',spairport_supported_phymodes:'802.11 a/b/g/n/ac/ax',spairport_status_information:'spairport_status_connected',spairport_current_network_information:{_name:'PRIVATE',spairport_network_channel:'36 (5GHz, 80MHz)',spairport_network_phymode:'802.11ax',spairport_network_rate:1080,spairport_signal_noise:'-57 dBm / -92 dBm'}},{_name:'awdl0'}]}]});
 assert.equal(rows[0].frequencyMHz,5180);assert.equal(rows[0].widthMHz,80);assert.equal(rows[0].txMbps,1080);assert.equal(rows[0].signalDbm,-57);assert.equal(rows[0].noiseDbm,-92);assert.equal(rows[0].vendorId,'14e4');assert.equal(rows[0].capabilityStandard,'802.11ax');assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|awdl0/);
 assert.deepEqual(parseDarwinPorts('Hardware Port: Ethernet Adapter (en3)\nDevice: en3\nEthernet Address: PRIVATE\nHardware Port: Thunderbolt Bridge\nDevice: bridge0'),[{name:'en3',kind:'ethernet',model:'Ethernet Adapter (en3)'}]);
 assert.equal(parseDarwinMedia('en3: flags=123 mtu 1500\n media: autoselect (1000baseT <full-duplex>)\n status: active').linkMbps,1000);
});
test('Ethernet supported modes are separate from advertised or negotiated speed',async()=>{
 const {parseEthtoolModes}=await import('../src/tools/network-hardware.mjs');
 assert.deepEqual(parseEthtoolModes('Settings for eth0:\n Supported link modes: 10baseT/Half 10baseT/Full\n                       100baseT/Full 1000baseT/Full\n                       2500baseT/Full\n Advertised link modes: 1000baseT/Full\n Speed: 1000Mb/s'),{supportedMaxMbps:2500});
 assert.deepEqual(parseEthtoolModes('Supported link modes: Not reported\n Speed: 1000Mb/s'),{supportedMaxMbps:null});
});
