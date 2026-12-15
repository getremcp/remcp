// Fixed encrypted-terminal tool scope shared by the owner-local policy and
// the agent endpoint. The browser and relay cannot add tools to this list.
export const TERMINAL_E2EE_TOOLS=Object.freeze([
  'get_runtime_info','start_process','read_process_output','interact_with_process','force_terminate',
]);
export const isTerminalTool=name=>typeof name==='string'&&TERMINAL_E2EE_TOOLS.includes(name);
export const exactTerminalTools=tools=>Array.isArray(tools)&&tools.length===TERMINAL_E2EE_TOOLS.length&&
  new Set(tools).size===tools.length&&TERMINAL_E2EE_TOOLS.every(name=>tools.includes(name));
