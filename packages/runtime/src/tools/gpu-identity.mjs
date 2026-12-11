// Deliberately conservative classification. PCI product IDs are not unique
// identifiers. AMD Renoir 1002:1636 is explicitly AMD_IS_APU in Linux amdgpu_drv.c.
// Linux i915 INTEL_CHV_IDS identifies the Acer's 8086:22b1 as Cherryview:
// https://github.com/torvalds/linux/blob/master/include/drm/intel/pciids.h
const linuxPciModels=new Map([
 ['1002:1636','AMD Radeon Graphics (Renoir)'],
 ['8086:22b1','Intel HD Graphics (Cherryview)'],
]);
export function linuxPciGpuModel(vendorId,deviceId){
 return linuxPciModels.get(vendorId+':'+deviceId);
}
export function gpuIdentity({source,vendorId,deviceId,model,builtIn}={}){
 const id=vendorId+':'+deviceId;
 if(['linux-pci','windows-cim'].includes(source)){
  if(['1002:1636','1002:1638','1002:164c','1002:15e7','1002:15dd','1002:164d','1002:163f','8086:22b1','8086:9a49','8086:46a6'].includes(id))return {kind:'integrated',kindSource:'pci-product-id'};
  if(['1002:7340','1002:7341','1002:7347','1002:734f','1002:7360','1002:7362','1002:73dd','8086:56a0','8086:4905'].includes(id))return {kind:'discrete',kindSource:'pci-product-id'};
  if(['1af4:1050','1234:1111','15ad:0405','80ee:beef'].includes(id))return {kind:'virtual',kindSource:'pci-product-id'};
 }
 if(source==='darwin-profiler'&&builtIn===true&&typeof model==='string'&&/^Apple M\d{1,2}(?: (?:Pro|Max|Ultra))?$/.test(model))return {kind:'integrated',kindSource:'apple-builtin'};
 if(['nvidia-smi','windows-cim','linux-pci'].includes(source)&&typeof model==='string'&&/^(?:NVIDIA )?GeForce (?:RTX|GTX) \d{3,4}(?: [A-Za-z0-9 -]{1,40})?$/.test(model))return {kind:'discrete',kindSource:'product-family'};
 return {kind:'unknown',kindSource:null};
}
