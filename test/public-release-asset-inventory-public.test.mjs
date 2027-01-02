import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assertReleaseAssetInventory } from '../scripts/release-assets-allowlist.mjs';

const payloads = [
  'chatgpt-app-submission.json',
  'remcp-plugin.zip',
  'remcp-openai-existing-plugin.zip',
  'remcp-skills-only.zip',
];
const attestation = 'remcp-release.intoto.jsonl';
const checksum = ['SHA256SUMS', 'SHA256SUMS.sigstore.json'];
const inventory = (...names) => ({ assets: names.map(name => ({ name })) });
const script = fileURLToPath(new URL('../scripts/release-assets-allowlist.mjs', import.meta.url));

test('allow legitimate new and incomplete releases, including verified fully signed assets', () => {
  for (const list of [[], payloads.slice(0, 2), payloads,
    [...payloads, attestation], [...payloads, attestation, ...checksum]]) {
    assert.deepEqual(assertReleaseAssetInventory(inventory(...list)), list);
  }
  assert.deepEqual(
    assertReleaseAssetInventory(inventory(...payloads, attestation), { requireAttestation:true }),
    [...payloads, attestation],
  );
  assert.deepEqual(
    assertReleaseAssetInventory(inventory(...payloads, attestation, ...checksum),
      { requireAttestation:true }), [...payloads, attestation, ...checksum],
  );
});

test('reject unexpected or duplicate release assets before any repair/publication side effect', () => {
  for (const invalid of [
    ['installer.exe'], ['install.sh'], ['README.md'],
    ['remcp-plugin.zip', 'remcp-plugin.zip'],
    ['remcp-plugin.zip', '../remcp-plugin.zip'],
    ['remcp-plugin.zip', 'malicious.sigstore.json'],
    ['SHA256SUMS'], ['SHA256SUMS.sigstore.json'],
    [attestation], [...payloads, ...checksum],
  ]) {
    assert.throws(() => assertReleaseAssetInventory(inventory(...invalid)),
      /asset|signature|attestation/i, invalid.join(', '));
  }
  for (const corrupt of [null, {}, {assets:null}, {assets:'bad'}, {assets:[{}]},
    {assets:[{name:42}]}, {assets:[{name:''}]}]) {
    assert.throws(() => assertReleaseAssetInventory(corrupt), /asset|inventory/i);
  }
});

test('require complete release payloads and original provenance during v0.2.258+ repair', () => {
  for (const names of [[], payloads, [...payloads.slice(0, 3), attestation],
    [...payloads, ...checksum]]) {
    assert.throws(() => assertReleaseAssetInventory(inventory(...names),
      { requireAttestation:true }), /attestation|asset|payload/i);
  }
});

test('safe stdin CLI parses gh release view JSON and rejects unknown, incomplete or malformed data', () => {
  const run = (data, flags=[]) => spawnSync(process.execPath, [script, ...flags], {
    input: data, encoding: 'utf8', timeout: 2000,
  });
  assert.equal(run(JSON.stringify(inventory(...payloads, attestation)),
    ['--require-attestation']).status, 0);
  const malformed = ['not JSON', '{}', JSON.stringify(inventory(...payloads,'unsigned.exe'))];
  for (const data of malformed) assert.notEqual(run(data).status, 0, data);
  assert.notEqual(run(JSON.stringify(inventory(...payloads)),
    ['--require-attestation']).status, 0);
  assert.notEqual(run(JSON.stringify(inventory()), ['--unsafe']).status, 0);
  assert.notEqual(run(' '.repeat(140 * 1024)).status, 0,
    'an unbounded GitHub release JSON response must not exhaust the checker');
});
