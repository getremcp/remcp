import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDiskLinkDetails} from '../src/tools/disk-link-details.mjs';
test('USB uses nearest device speed and storage transport, not upstream controller',()=>{
 const rows=[{driver:'sd'},{driver:'uas'},{usbDevice:true,speed:'5000',version:'3.20'},{usbDevice:true,speed:'10000',version:'3.10'},{driver:'xhci_hcd',current:'8.0 GT/s PCIe',width:'16'}];
 assert.deepEqual(parseDiskLinkDetails('usb',rows),{source:'linux-usb-sysfs',usbSpeedMbps:5000,usbVersion:'3.20',protocol:'UAS',currentLinkGTs:null,currentLinkWidth:null,maxLinkGTs:null,maxLinkWidth:null});
});
test('NVMe uses endpoint link not bridge or USB parent',()=>{
 assert.deepEqual(parseDiskLinkDetails('nvme',[{driver:'nvme',current:'8.0 GT/s PCIe',width:'4',max:'16.0 GT/s PCIe',maxWidth:'4'},{driver:'pcieport',current:'16.0 GT/s PCIe',width:'16'}]),{source:'linux-nvme-pci',usbSpeedMbps:null,usbVersion:null,protocol:'NVMe',currentLinkGTs:8,currentLinkWidth:4,maxLinkGTs:16,maxLinkWidth:4});
 assert.equal(parseDiskLinkDetails('nvme',[{driver:'pcieport',current:'16.0 GT/s PCIe',width:'16'}]),null);
 assert.equal(parseDiskLinkDetails('sata',[]),null);
});
