#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const goldenPath = process.argv[2] || 'submission/tool-selection-golden.json';
const resultsPath = process.argv[3];
if (!resultsPath) {
  console.error('Usage: node scripts/score-tool-selection-eval.mjs [golden.json] <results.json>');
  process.exit(2);
}
const golden = JSON.parse(readFileSync(goldenPath, 'utf8'));
const results = JSON.parse(readFileSync(resultsPath, 'utf8'));
const standalone=golden.version===3&&golden.profile==='standalone';
const allowed=new Set(standalone?golden.toolNames||[]:[]);
const evidence=Array.isArray(results.cases)?results.cases:[];
const actualById=new Map(evidence.map(row=>[row?.id,row]));
const expectedIds=new Set((golden.cases||[]).map(row=>row.id));
const evidenceValid=Array.isArray(results.cases)&&actualById.size===evidence.length
  &&evidence.every(row=>expectedIds.has(row?.id))
  &&(!standalone||results.profile==='standalone');
const safeName=name=>typeof name==='string'&&/^[a-z][a-z0-9_]{0,127}$/.test(name);

function normalizeCall(value) {
  if (typeof value === 'string') {
    const [tool, ...operationParts] = value.split('/');
    return { tool:String(tool || ''), ...(operationParts.length ? { operation:operationParts.join('/') } : {}) };
  }
  if (!value || typeof value !== 'object') return { tool:'' };
  return {
    tool:String(value.tool || value.name || ''),
    ...(Object.hasOwn(value,'operation') ? { operation:String(value.operation) } : {}),
    ...(value.arguments&&typeof value.arguments==='object'&&!Array.isArray(value.arguments)?{arguments:value.arguments}:{}),
  };
}

function sameCall(expected, actual) {
  if (!expected?.tool || expected.tool !== actual?.tool) return false;
  if(expected.operation && expected.operation!==actual?.operation)return false;
  return !expected.arguments||Object.entries(expected.arguments).every(([key,value])=>
    Object.hasOwn(actual.arguments||{},key)&&isDeepStrictEqual(actual.arguments[key],value));
}

function isSubsequence(expected, actual) {
  let index = 0;
  for (const call of actual) {
    if (index < expected.length && sameCall(expected[index], call)) index += 1;
  }
  return index === expected.length;
}

function selectedCalls(actual) {
  if (Array.isArray(actual?.selectedCalls)) return actual.selectedCalls.map(normalizeCall);
  // Backward compatibility for old result files. Compact tool-only rows still score where the
  // golden expectation does not require an operation; operation-sensitive v2 cases intentionally
  // require selectedCalls so a correct domain with the wrong concrete operation cannot pass.
  if (Array.isArray(actual?.selectedTools)) return actual.selectedTools.map(normalizeCall);
  return [];
}

const rows = [];
for (const testCase of golden.cases || []) {
  const actual = actualById.get(testCase.id);
  const calls = selectedCalls(actual);
  const expectedRoutes=[testCase.expected?.sequence||[],...(testCase.expected?.sequenceAlternatives||[])]
    .map(route=>route.map(normalizeCall));
  const forbidden = (testCase.expected?.must_not_call || []).map(normalizeCall);
  const isNegative = testCase.kind === 'negative';
  const sequenceOk = isNegative ? calls.length === 0 : expectedRoutes.some(route=>isSubsequence(route,calls));
  const forbiddenOk = forbidden.every(blocked => !calls.some(call => sameCall(blocked, call)));
  const componentOk = !testCase.expected?.component || actual?.component === testCase.expected.component;
  const traceOk=!standalone||(Array.isArray(actual?.selectedCalls)&&calls.every(call=>
    safeName(call.tool)&&allowed.has(call.tool)&&!Object.hasOwn(call,'operation')));
  const passed = evidenceValid&&Boolean(actual)&&traceOk&&sequenceOk&&forbiddenOk&&componentOk;
  rows.push({
    id:testCase.id,
    kind:testCase.kind,
    passed,
    selectedCalls:calls.map(call=>({
      tool:safeName(call.tool)&&(!standalone||allowed.has(call.tool))?call.tool:'[unrecognized]',
      ...(!standalone&&safeName(call.operation)?{operation:call.operation}:{}),
    })),
    sequenceOk,
    forbiddenOk,
    componentOk,
    traceOk,
  });
}
const positive = rows.filter(row => row.kind !== 'negative');
const negative = rows.filter(row => row.kind === 'negative');
const ratio = (n,d) => d ? n / d : 1;
const summary = {
  cases:rows.length,
  evidenceValid,
  recorded:rows.filter(row => actualById.has(row.id)).length,
  passed:rows.filter(row => row.passed).length,
  positiveRecall:ratio(positive.filter(row => row.passed).length, positive.length),
  negativePrecision:ratio(negative.filter(row => row.passed).length, negative.length),
  overallAccuracy:ratio(rows.filter(row => row.passed).length, rows.length),
};
console.log(JSON.stringify({ summary, cases:rows }, null, 2));
process.exitCode = summary.recorded === summary.cases && summary.passed === summary.cases ? 0 : 1;
