// WinRT BatteryReport exposes explicit mWh and mW units. Do not infer watts
// from Win32_Battery percentages or raw relative-capacity ACPI counters.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const bounded=(v,max,min=0)=>Number.isInteger(v)&&v>=min&&v<=max?v:null;
export function parseWindowsBatteryReport(input){
  let raw;try{raw=JSON.parse(input);}catch{return null;}
  // WinRT Idle means zero charge rate, not proof of external power.
  const statuses={Charging:'charging',Discharging:'discharging',Idle:'idle'};
  const status=typeof raw?.status==='string'&&Object.hasOwn(statuses,raw.status)?statuses[raw.status]:null;
  if(!status)return null;
  const full=bounded(raw.full,1e8,1),design=bounded(raw.design,1e8,1),remaining=bounded(raw.remaining,1e8);
  const rate=bounded(raw.rate,2e6,-2e6);
  const percent=full!==null&&remaining!==null&&remaining<=full?Math.round(remaining/full*100):null;
  const health=full!==null&&design!==null?Math.round(full/design*1000)/10:null;
  const healthPercent=health!==null&&health<=200?health:null;
  return {percent,status,healthPercent,cycleCount:bounded(raw.cycleCount,100000),
    watts:status==='discharging'&&rate!==null&&rate<0?-rate/1000:null,
    ...(full!==null&&design!==null?{capacity:{unit:'Wh',full:full/1000,design:design/1000,remaining:remaining!==null&&remaining<=full?remaining/1000:null}}:{})};
}
// Optional cycle count is associated only when there is one active battery.
// No WMI instance names are emitted or sent to the server.
const script=[
  "$ErrorActionPreference='Stop'",
  '$r=([Windows.Devices.Power.Battery, Windows.Devices.Power, ContentType=WindowsRuntime]::AggregateBattery).GetReport()',
  '$cycles=$null',
  "if([string]$r.Status -eq 'NotPresent') { @{status='NotPresent'} | ConvertTo-Json -Compress; exit }",
  "try {$b=@(Get-CimInstance -OperationTimeoutSec 2 -Namespace root/wmi -ClassName BatteryStatus | Where-Object Active); if($b.Count -eq 1){$c=@(Get-CimInstance -OperationTimeoutSec 2 -Namespace root/wmi -ClassName BatteryCycleCount | Where-Object { $_.InstanceName -eq $b[0].InstanceName }); if($c.Count -eq 1){$cycles=$c[0].CycleCount}}} catch {}",
  '@{status=[string]$r.Status;remaining=$r.RemainingCapacityInMilliwattHours;full=$r.FullChargeCapacityInMilliwattHours;design=$r.DesignCapacityInMilliwattHours;rate=$r.ChargeRateInMilliwatts;cycleCount=$cycles} | ConvertTo-Json -Compress',
].join('; ');
let pending=null;
export async function windowsBattery(){
  if(process.platform!=='win32')return null;
  if(!pending)pending=run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:6000,maxBuffer:16384})
    .then(({stdout})=>parseWindowsBatteryReport(stdout)).catch(()=>null).finally(()=>{pending=null;});
  return pending;
}
