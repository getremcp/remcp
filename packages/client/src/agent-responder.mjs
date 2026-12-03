import os from 'node:os';
import {callAgentRuntimeTool,privateMaintenanceTool} from './agent-media-ice.mjs';
import { VERSION } from './version.mjs';
import { runAgentNetworkProbe } from './agent-network-probe-client.mjs';
import { sendRelayMessage } from './agent-utilities.mjs';

// A refused request is answered over the same authenticated session. The text is constant on
// purpose: it must not reveal policy internals or echo the rejected call.
export const E2EE_REQUEST_REFUSED = 'This computer requires end-to-end encrypted requests; the plaintext request was refused.';

export function createAgentResponder({ inFlight, onPendingChange, getRuntimeState, serverUrl, deviceToken,
  assertResponseAllowed = () => {}, assertRequestAllowed = () => {}, e2eeEndpoint = null,
}) {
  const progress = new Map();
  const validProgressId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
  async function respond(ws, message) {
    // Admit or refuse the *new* request before it can touch the runtime. Refusal must not go through
    // reply(): reply() re-applies the response policy and terminates the TLS-only socket, so one
    // plaintext request would interrupt unrelated valid encrypted calls on the same WebSocket. A
    // response policy that tightens later, while an already admitted plaintext call is in flight,
    // still terminates through reply() below.
    try {
      assertRequestAllowed(message);
    } catch {
      sendRelayMessage(ws, { type: 'response', id: message.id, error: { message: E2EE_REQUEST_REFUSED } });
      return;
    }
    onPendingChange(1);
    // The relay forwards a cancel when the MCP client goes away. Without it a cancelled tool call
    // kept running on the machine (a delete still deleted), because nothing told the runtime.
    const controller = new AbortController();
    inFlight.set(message.id, controller);
    const reply = payload => {
      try { assertResponseAllowed(message); }
      catch {
        // Policy can tighten while a tool awaits I/O. Do not transmit even
        // an error over the old TLS-only session after local revocation.
        controller.abort();
        ws.terminate();
        return;
      }
      sendRelayMessage(ws, { type: 'response', id: message.id, ...payload });
    };
    const { mcp, runtimeDown, runtimeVersion, runtimeRestarts, callTimeoutMs } = getRuntimeState();
    try {
      let result;
      if (message.method === 'e2ee/identity' && e2eeEndpoint) {
        result = e2eeEndpoint.identity();
      } else if (message.method === 'e2ee/packet' && e2eeEndpoint) {
        try { result = await e2eeEndpoint.handle(message.params?.packet, { signal:controller.signal }); }
        catch { throw new Error('e2ee_request_rejected'); }
      } else if (message.method === 'e2ee/enroll' && e2eeEndpoint) {
        try { result = await e2eeEndpoint.offerEnrollment(message.params?.intent); }
        catch { throw new Error('e2ee_enrollment_rejected'); }
      } else if (message.method === 'e2ee/cancel' && e2eeEndpoint) {
        try { result = await e2eeEndpoint.cancelEnrollment(message.params?.intent); }
        catch { throw new Error('e2ee_enrollment_cancel_rejected'); }
      } else if (message.method === 'ping') {
        result = { ok: true, hostname: os.hostname(), platform: process.platform, arch: process.arch, uptimeSeconds: Math.floor(os.uptime()), agentVersion: VERSION, runtimeVersion, runtimeRestarts };
      } else if (message.method === 'network_probe_status') {
        const id = message.params?.progressId;
        const entry = validProgressId(id) ? progress.get(id) : null;
        result = { progress: entry && !entry.signal.aborted ? entry.reading : null };
      } else if (message.method === 'network_probe') {
        const id = message.params?.progressId;
        // A bounded active-only map. Session IDs are scoped by the authenticated
        // server; do not retain progress after cancellation or completion.
        const entry = validProgressId(id) && !progress.has(id) && progress.size < 4
          ? { reading:null, signal:controller.signal } : null;
        if (entry) progress.set(id,entry);
        try {
          result = await runAgentNetworkProbe({serverUrl,deviceToken,signal:controller.signal,
            onProgress:reading => { if (entry) entry.reading=reading; }});
        } finally {
          if (entry) progress.delete(id);
        }
      } else if (!runtimeDown && mcp) {
        const options = { timeout: callTimeoutMs, signal: controller.signal };
        if (['maintenance/prepare','maintenance/quarantine','maintenance/recovery-list','maintenance/recovery-prepare','maintenance/recovery-apply'].includes(message.method)) {
          // Private authenticated relay method. Never copy caller-provided metadata.
          const name=({'maintenance/prepare':'prepare_maintenance_cleanup','maintenance/quarantine':'quarantine_maintenance_files','maintenance/recovery-list':'list_maintenance_quarantine','maintenance/recovery-prepare':'prepare_maintenance_recovery','maintenance/recovery-apply':'apply_maintenance_recovery'})[message.method];
          result=await mcp.callTool({name,arguments:message.params,_meta:{'remcp/maintenance-approved':true}},options);
        } else if (message.method === 'tools/list') {
          const listed=await mcp.listTools(undefined,options);
          result={...listed,tools:(listed.tools||[]).filter(tool=>!privateMaintenanceTool(tool.name))};
        }
        else if (message.method === 'tools/call') result = await callAgentRuntimeTool({mcp,params:message.params,options,serverUrl,deviceToken});
        else throw new Error(`Unsupported relay method: ${message.method}`);
      } else {
        throw new Error('The ReMCP local runtime is restarting. Retry in a few seconds.');
      }
      reply({ result });
    } catch (error) {
      const cancelled = controller.signal.aborted;
      reply({ error: { message: cancelled ? 'Cancelled: the client stopped waiting for this call.' : error instanceof Error ? error.message : String(error) } });
    } finally {
      inFlight.delete(message.id);
      onPendingChange(-1);
    }
  }
  return respond;
}
