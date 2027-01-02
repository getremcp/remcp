// Internal outcome formatting, not a public diagnostics module export.
export function formatPowerActionRequest(action, policy) {
  const warning = policy.warned ? 'Note: this request matches an optional destructive-command guardrail.\n' : '';
  return `${warning}Power action ${action} requested. Completion has not been verified. Do not retry automatically.`;
}
