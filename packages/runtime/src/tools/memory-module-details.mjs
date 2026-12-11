const forms={9:'DIMM',10:'TSOP',11:'Row of chips',12:'RIMM',13:'SO-DIMM',15:'FB-DIMM',16:'Die'};
export function smbiosModuleDetails(raw,p,length){
 const detail={};
 const total=raw.readUInt16LE(p+8),data=raw.readUInt16LE(p+10),form=forms[raw[p+14]];
 if(form)detail.formFactor=form;
 if(total>0&&total<=1024)detail.totalWidthBits=total;
 if(data>0&&data<=1024&&(detail.totalWidthBits==null||data<=total))detail.dataWidthBits=data;
 const rank=length>=28?raw[p+27]&15:0;
 if(rank)detail.rankCount=rank;
 const voltage=length>=40?raw.readUInt16LE(p+38):0;
 if(voltage>=100&&voltage<=5000)detail.configuredVoltageMv=voltage;
 return detail;
}
export function parseDmiMemoryDetails(block){
 const detail={};
 const form=block.match(/^\s*Form Factor:\s*(DIMM|SODIMM|SO-DIMM|FB-DIMM|RIMM|Die)\s*$/m)?.[1];
 if(form)detail.formFactor=form==='SODIMM'?'SO-DIMM':form;
 const read=(key,suffix,max)=>{const m=block.match(new RegExp('^\\s*'+key+':\\s*(\\d{1,4})'+suffix+'\\s*$','m'));const n=m?Number(m[1]):0;return n>0&&n<=max?n:null;};
 const total=read('Total Width',' bits',1024),data=read('Data Width',' bits',1024),rank=read('Rank','',15);
 if(total)detail.totalWidthBits=total;
 if(data&&(!total||data<=total))detail.dataWidthBits=data;
 if(rank)detail.rankCount=rank;
 const v=block.match(/^\s*Configured Voltage:\s*(\d(?:\.\d{1,3})?) V\s*$/m)?.[1];
 const mv=Math.round(Number(v)*1000);
 if(mv>=100&&mv<=5000)detail.configuredVoltageMv=mv;
 return detail;
}
