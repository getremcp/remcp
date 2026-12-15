// Private stdio endpoint: no terminal, write, desktop, browser, or telemetry tools.
import process from 'node:process';
import {runtimeConfig,configurationError} from './config.mjs';
import {VERSION} from './version.mjs';
import {startRuntimeMcpServer} from './mcp-v2.mjs';

const [root]=runtimeConfig.allowedRoots;
const excluded=process.platform==='linux'?['/proc','/sys','/dev']
 :process.platform==='darwin'?['/proc','/sys','/dev','/System','/Library','/private/etc','/private/var/db','/private/var/root']
 :null;
if(!excluded||configurationError()!==null||runtimeConfig.unrestricted||
 runtimeConfig.allowedRoots.length!==1||!root||root==='/'||
 excluded.some(base=>root===base||root.startsWith(base+'/'))||runtimeConfig.telemetryEnabled)
 throw Error('Isolated file worker policy unavailable');

const server=await startRuntimeMcpServer({version:VERSION,isolatedFiles:true,
 instructions:'Private owner-approved read-only file worker.'});
let stopping=false;
async function shutdown(){
 if(stopping)return;
 stopping=true;
 try{await server.close();}finally{process.exit(0);}
}
process.once('SIGINT',()=>void shutdown());
process.once('SIGTERM',()=>void shutdown());
