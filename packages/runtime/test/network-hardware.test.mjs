import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {windowsJsonArgs,parsePciNetwork,parseNmWifi,parseWirelessSignal,parseIwLink,parseWindowsAdapters} from '../src/tools/network-hardware.mjs';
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
test('Windows uses bounded driver basename only; never forwards a driver path or private IDs',()=>{
 const fixture={Name:'Wi-Fi',InterfaceDescription:'Realtek 8922AE WiFi 7 PCI-E NIC',NdisPhysicalMedium:9,InterfaceOperationalStatus:1,ReceiveLinkSpeed:2882000000,TransmitLinkSpeed:2882000000,DriverVersion:'6102.24.143.0',DriverName:'C:\\private\\driver.sys',MacAddress:'private',InterfaceGuid:'private'};
 const row=parseWindowsAdapters([{...fixture,DriverFileName:'rtwlane711.sys'}])[0];
 assert.equal(row.driver,'rtwlane711.sys');assert.equal(row.driverVersion,'6102.24.143.0');assert.equal(row.rxMbps,2882);
 assert.doesNotMatch(JSON.stringify(row),/private|DriverName|MacAddress|InterfaceGuid/);
 for(const value of [undefined,null,'C:\\private\\driver.sys','/private/driver.sys','../driver.sys','driver.sys:private','driver.inf','a'.repeat(122)+'.sys','foo.sys\n','foo.sys\r\n','foo.sys\u2028','foo.sys\nprivate']){
  assert.equal(parseWindowsAdapters([{...fixture,DriverFileName:value}])[0].driver,null);
 }
 assert.equal(parseWindowsAdapters([{...fixture,Name:'Ethernet',DriverFileName:'rt25cx21x64.sys'}])[0].driver,'rt25cx21x64.sys');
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

test('Windows localized aliases stay distinct and IF_OPER_STATUS takes priority over display text',()=>{
 const rows=parseWindowsAdapters([
  {Name:'Беспроводная сеть',InterfaceDescription:'Realtek 8922AE Wi-Fi 7',NdisPhysicalMedium:9,InterfaceOperationalStatus:1,Status:'Подключено',ReceiveLinkSpeed:2882000000},
  {Name:'Połączenie lokalne',NdisPhysicalMedium:14,InterfaceOperationalStatus:2,Status:'Up'},
  {Name:'Ethernet',NdisPhysicalMedium:14,InterfaceOperationalStatus:5,Status:'Up'},
 ]);
 assert.deepEqual(rows.map(r=>[r.name,r.kind,r.state]),[['Беспроводная сеть','wifi','up'],['Połączenie lokalne','ethernet','down'],['Ethernet','ethernet',null]]);
 assert.equal(rows[0].rxMbps,2882);
 assert.doesNotMatch(JSON.stringify(rows),/SSID|MAC|GUID/);
});
test('native Windows PowerShell Unicode JSON round trip through a pipe',{skip:process.platform!=='win32'},()=>{
 // Do not depend on the machine locale, physical adapters, or actual Wi-Fi.
 const label='Беспроводная сеть',codepoints=Array.from(label,c=>c.codePointAt(0)).join(',');
 const script=`$s=-join ((${codepoints}) | ForEach-Object {[char]$_}); @{Name=$s} | ConvertTo-Json -Compress`;
 const raw=execFileSync('powershell.exe',windowsJsonArgs(script),{encoding:'utf8',timeout:8500,windowsHide:true});
 assert.equal(JSON.parse(raw).Name,label);
});
