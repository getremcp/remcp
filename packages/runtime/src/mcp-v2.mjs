import process from 'node:process';
import { toolDefinitions, TEXT_OUTPUT_SCHEMA } from './catalog.mjs';
import { extendedToolDefinitions } from './extended/catalog.mjs';
import { supportedRuntimeToolDefinitions } from './tool-availability.mjs';
import { invokeTool } from './invoke.mjs';

const DEFAULT_CAPABILITY_POLL_MS = 3000;

function pollIntervalMs() {
  const requested = Number(process.env.REMCP_CAPABILITY_POLL_MS);
  return Math.min(60_000, Math.max(250, Number.isFinite(requested) && requested > 0 ? requested : DEFAULT_CAPABILITY_POLL_MS));
}

function toolConfig(definition, fromJsonSchema) {
  return {
    title: definition.title,
    description: definition.description,
    inputSchema: fromJsonSchema(definition.inputSchema || { type: 'object' }),
    outputSchema: fromJsonSchema(definition.outputSchema || TEXT_OUTPUT_SCHEMA),
    annotations: definition.annotations,
  };
}

const isolatedNames=new Set(['get_runtime_info','list_directory','read_file','read_binary','get_file_info','hash_file']);
export async function startRuntimeMcpServer({ version, instructions, onError = () => {}, isolatedFiles = false } = {}) {
  const [{ McpServer, fromJsonSchema }, { serveStdio }] = await Promise.all([
    import('@modelcontextprotocol/server'),
    import('@modelcontextprotocol/server/stdio'),
  ]);

  const definitions=isolatedFiles?toolDefinitions.filter(tool=>isolatedNames.has(tool.name)).map(tool=>
    tool.name==='list_directory'?{...tool,inputSchema:{...tool.inputSchema,properties:{...tool.inputSchema.properties,
      format:{type:'string',enum:['json','json-page'],description:'Typed one-level listing, optionally snapshot-bound pages.'},
      cursor:{type:'string',description:'Cursor returned by a previous json-page result for this directory.'}}}}:tool
  ):[...toolDefinitions,...extendedToolDefinitions];
  if(isolatedFiles&&(definitions.length!==isolatedNames.size||definitions.some(tool=>tool.annotations?.readOnlyHint!==true)))throw Error('Invalid isolated file worker catalog');
  const initial = isolatedFiles?{core:definitions,extended:[]}:await supportedRuntimeToolDefinitions();
  const initiallySupported = new Set([...initial.core, ...initial.extended].map(tool => tool.name));
  let activeServer = null;
  let capabilityTimer = null;
  let capabilityPollRunning = false;
  let closed = false;

  const serverHandle = serveStdio(() => {
    const server = new McpServer(
      { name: 'remcp-runtime', version },
      {
        capabilities: {
          tools: { listChanged: true },
          experimental: isolatedFiles?{'remcp/isolated-file-read':{version:1}}:{ 'remcp/telemetry': { version: 1, optOut: true }, 'remcp/native-control-peer': { version: 1 }, 'remcp/native-direct-video': { version: 1 }, 'remcp/windows-target': { version: 1 } },
        },
        instructions,
        cacheHints: {
          'tools/list': { ttlMs: 1500, cacheScope: 'private' },
          'server/discover': { ttlMs: 3000, cacheScope: 'private' },
        },
      },
    );
    activeServer = server;

    const registrations = new Map();
    for (const definition of definitions) {
      const registered = server.registerTool(
        definition.name,
        toolConfig(definition, fromJsonSchema),
        async (args, context) => invokeTool(definition.name, args || {}, { signal: context?.mcpReq?.signal, nativeIce:context?.mcpReq?._meta?.['remcp/native-ice'], nativeControlPeer:context?.mcpReq?._meta?.['remcp/native-control-peer'], maintenanceApproval:context?.mcpReq?._meta?.['remcp/maintenance-approved']===true,isolatedFiles }),
      );
      registrations.set(definition.name, registered);
       if (!initiallySupported.has(definition.name)) registered.disable();

    }

    let lastSupported = initiallySupported;
    if(!isolatedFiles)capabilityTimer = setInterval(async () => {
      if (closed || capabilityPollRunning) return;
      capabilityPollRunning = true;
      try {
        const updated = await supportedRuntimeToolDefinitions();
        const next = new Set([...updated.core, ...updated.extended].map(tool => tool.name));
        let changed = false;
        for (const definition of definitions) {
          const before = lastSupported.has(definition.name);
          const after = next.has(definition.name);
          if (before === after) continue;
          const registered = registrations.get(definition.name);
          if (!registered) continue;
          // The SDK's enable()/disable() helper emits tools/list_changed immediately. Browser CDP
          // appears as a seven-tool capability group, so calling those helpers in a loop creates
          // seven concurrent stdio writes and can exceed Node's listener limit. Mutating the
          // registration handle is otherwise identical to update({enabled}), then one notification
          // below publishes the complete new toolset atomically.
          registered.enabled = after;
          changed = true;
        }
        lastSupported = next;
        if (changed) server.sendToolListChanged();
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      } finally {
        capabilityPollRunning = false;
      }
    }, pollIntervalMs());
    capabilityTimer?.unref?.();

    return server;
  }, {
    legacy: 'serve',
    onerror(error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    },
  });

  return {
    async notification(notification) {
      if (!activeServer) return;
      await activeServer.server.notification(notification);
    },
    async close() {
      if (closed) return;
      closed = true;
      if (capabilityTimer) clearInterval(capabilityTimer);
      capabilityTimer = null;
      await serverHandle.close();
      activeServer = null;
    },
  };
}
