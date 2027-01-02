#!/usr/bin/env node
// Dependency-free validation shared with the public npm/plugin repository.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePngPixels(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'plugin icon must be a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  assert.equal(bitDepth, 8, 'plugin icon PNG must use 8-bit channels');
  assert.ok(colorType === 2 || colorType === 6, 'plugin icon PNG must be RGB or RGBA');
  assert.equal(interlace, 0, 'plugin icon PNG must be non-interlaced for deterministic validation');
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, height * (stride + 1), 'plugin icon PNG has an unexpected decoded size');
  const rows = [];
  let cursor = 0;
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor++];
    const encoded = raw.subarray(cursor, cursor + stride);
    cursor += stride;
    const row = Buffer.alloc(stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x] || 0;
      const upLeft = x >= channels ? previous[x - channels] : 0;
      const source = encoded[x];
      if (filter === 0) row[x] = source;
      else if (filter === 1) row[x] = (source + left) & 0xff;
      else if (filter === 2) row[x] = (source + up) & 0xff;
      else if (filter === 3) row[x] = (source + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4) row[x] = (source + paeth(left, up, upLeft)) & 0xff;
      else assert.fail(`unsupported PNG filter ${filter}`);
    }
    rows.push(row);
    previous = row;
  }
  return { width, height, channels, rows };
}

function assertPluginIconLegible(buffer, brandColor) {
  const decoded = decodePngPixels(buffer);
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(brandColor || ''));
  assert.ok(match, 'brandColor must be available before validating the plugin icon');
  const brand = match.slice(1).map(value => Number.parseInt(value, 16));
  let brandPixels = 0;
  let contrastingPixels = 0;
  // For neutral gray brands, enforce legibility by actual relative luminance,
  // not an arbitrary requirement that the symbol must be almost white.
  const luminance = (rgb) => rgb.map(value => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const bgLuminance = luminance(brand);
  let transparentPixels = 0;
  let total = 0;
  for (const row of decoded.rows) {
    for (let x = 0; x < decoded.width; x += 1) {
      const index = x * decoded.channels;
      const rgb = [row[index], row[index + 1], row[index + 2]];
      const alpha = decoded.channels === 4 ? row[index + 3] : 255;
      total += 1;
      if (alpha < 250) transparentPixels += 1;
      if (rgb.every((value, channel) => Math.abs(value - brand[channel]) <= 4)) brandPixels += 1;
      if (alpha >= 250) {
        const fg = luminance(rgb);
        const contrast = (Math.max(bgLuminance, fg) + 0.05) / (Math.min(bgLuminance, fg) + 0.05);
        if (contrast >= 4.5) contrastingPixels += 1;
      }
    }
  }
  assert.equal(transparentPixels, 0, 'plugin icon must be opaque so a dark transparent mark cannot disappear on dark ChatGPT surfaces');
  assert.ok(brandPixels / total >= 0.45, 'plugin icon must visibly use the declared brandColor as its background');
  assert.ok(contrastingPixels / total >= 0.08, 'plugin icon must contain a substantial legible mark contrasting at least 4.5:1 against the brand background');
}

const COMPACT_HOSTED_TOOLS = Object.freeze([
  'list_devices','manage_account','read_file','manage_files','run_terminal',
  'control_computer','view_image','control_browser','manage_system','manage_documents',
]);
const REVIEW_ACCOUNT_TOOLS = Object.freeze([
  'list_devices','who_am_i','create_pairing_command','get_recent_tool_calls',
  'get_usage_statistics','get_configuration','ping_device','rename_device',
  'enable_device','disable_device','remove_device',
]);

// Validate reviewer prompts against the actual public tool profile instead
// of the historical 10-tool private catalog. Review mode needs the checked-in
// runtime catalog, not a hard-coded list of 91 rapidly evolving operation names.
export function hostedToolNamesForProfile(root, profile = 'compact') {
  if (profile === 'compact') return new Set(COMPACT_HOSTED_TOOLS);
  assert.equal(profile, 'review', 'unknown REMCP_PUBLIC_TOOL_PROFILE');
  const raw = JSON.parse(readFileSync(join(root, 'src/tool-catalog.json'), 'utf8'));
  assert.ok(Array.isArray(raw) && raw.length === 95, 'review profile requires the current 95-operation runtime catalog');
  const unreviewable = new Set(['browser_devtools','desktop_webrtc_offer','desktop_webrtc_heartbeat','desktop_webrtc_stop','desktop_webrtc_status','desktop_webrtc_control','inspect_maintenance_scope','inspect_maintenance_logs','inspect_update_availability','inspect_software_updates']);
  const reviewed = raw.filter(tool => !unreviewable.has(tool.name));
  assert.equal(reviewed.length,87,'review profile excludes the explicitly unreviewable and optional runtime operations');
  // The public package is dependency-free: derive the exact standalone names
  // from the checked-in runtime schemas without importing the hosted MCP server.
  const prefixes = {
    computer_action:'computer',window_action:'window',ui_action:'ui',
    pointer:'pointer',clipboard:'clipboard',browser_navigate:'browser',
    browser_action:'browser',service:'service',network:'network',
    audio:'audio',power_action:'power',edit_document:'document',pdf_action:'pdf',
  };
  const names = [...REVIEW_ACCOUNT_TOOLS, ...reviewed.flatMap(tool => {
    if (tool.name === 'app_execute') return ['app_action'];
    const prefix = prefixes[tool.name];
    if (!prefix) return [tool.name];
    const operations = tool.name === 'edit_document'
      ? tool.inputSchema?.properties?.operations?.items?.properties?.action?.enum
      : tool.inputSchema?.properties?.action?.enum;
    assert.ok(Array.isArray(operations) && operations.length, 'missing operation enum: ' + tool.name);
    return operations.map(action => prefix + '_' + (tool.name === 'browser_navigate' && action === 'url' ? 'navigate_url' : action));
  })];
  assert.equal(names.length,178,'review profile must expose 178 operation-specific tools');
  assert.equal(new Set(names).size,178,'standalone review tool names must be unique');
  return new Set(names);
}

// Accept only the deterministic, single-disk, UTF-8 stored ZIP profile used by
// skill-archive.mjs. Local and central headers must describe the very same bytes.
export function parseStoredPluginArchive(zip) {
  const valid=(condition,message)=>assert.ok(condition,'ZIP '+message);
  valid(Buffer.isBuffer(zip)&&zip.length>=22,'end record missing');
  const end=zip.length-22;
  valid(zip.readUInt32LE(end)===0x06054b50&&zip.readUInt16LE(end+20)===0,'end record or trailing data');
  const count=zip.readUInt16LE(end+10),centralStart=zip.readUInt32LE(end+16);
  valid(zip.readUInt16LE(end+4)===0&&zip.readUInt16LE(end+6)===0&&
    zip.readUInt16LE(end+8)===count&&count>0,'multi-disk or invalid entry count');
  valid(centralStart<=end&&zip.readUInt32LE(end+12)===end-centralStart,'central directory bounds');
  const entries=new Map(),locals=[];
  let offset=0;
  while(offset<centralStart){
    valid(locals.length<count&&offset+30<=centralStart&&zip.readUInt32LE(offset)===0x04034b50,'local header');
    valid(zip.readUInt16LE(offset+4)===20&&zip.readUInt16LE(offset+6)===0x0800&&
      zip.readUInt16LE(offset+8)===0&&zip.readUInt16LE(offset+10)===0&&
      zip.readUInt16LE(offset+12)===0x0021&&zip.readUInt16LE(offset+28)===0,'unsupported local metadata');
    const crc=zip.readUInt32LE(offset+14),size=zip.readUInt32LE(offset+18),length=zip.readUInt16LE(offset+26);
    const start=offset+30+length;
    valid(length>0&&zip.readUInt32LE(offset+22)===size&&start+size<=centralStart,'local entry bounds');
    const nameBytes=zip.subarray(offset+30,start),name=nameBytes.toString('utf8');
    valid(Buffer.from(name,'utf8').equals(nameBytes)&&!name.includes('\\')&&!name.includes('\0')&&
      !name.includes(':')&&name.split('/').every(part=>part&&part!=='.'&&part!=='..')&&!entries.has(name),'invalid or duplicate entry name');
    const data=zip.subarray(start,start+size);
    valid((crc32(data)>>>0)===crc,'local CRC mismatch');
    entries.set(name,data);locals.push({offset,nameBytes,crc,size});offset=start+size;
  }
  valid(offset===centralStart&&locals.length===count,'local entry count mismatch');
  for(const entry of locals){
    valid(offset+46<=end&&zip.readUInt32LE(offset)===0x02014b50,'central header');
    const length=zip.readUInt16LE(offset+28);
    valid(zip.readUInt16LE(offset+4)===20&&zip.readUInt16LE(offset+6)===20&&
      zip.readUInt16LE(offset+8)===0x0800&&zip.readUInt16LE(offset+10)===0&&
      zip.readUInt16LE(offset+12)===0&&zip.readUInt16LE(offset+14)===0x0021&&
      zip.readUInt16LE(offset+30)===0&&zip.readUInt16LE(offset+32)===0&&
      zip.readUInt16LE(offset+34)===0&&zip.readUInt16LE(offset+36)===0&&
      zip.readUInt32LE(offset+38)===0,'unsupported central attributes');
    valid(zip.readUInt32LE(offset+16)===entry.crc&&zip.readUInt32LE(offset+20)===entry.size&&
      zip.readUInt32LE(offset+24)===entry.size&&zip.readUInt32LE(offset+42)===entry.offset,'central CRC, size or offset mismatch');
    valid(length===entry.nameBytes.length&&offset+46+length<=end&&
      zip.subarray(offset+46,offset+46+length).equals(entry.nameBytes),'central entry name mismatch');
    offset+=46+length;
  }
  valid(offset===end,'central directory trailing data');
  return entries;
}

// ZIP member names are portable slash-separated paths, independent of the
// host filesystem's separator. Keep the existing exact membership check.
export function assertBundledSkillReferences(files, read) {
  for (const file of files.filter(file => file.endsWith('.md'))) {
    for (const match of read(file).toString().matchAll(/\]\((references\/[^)#]*)(?:#[^)]*)?\)/g)) {
      const reference = match[1];
      assert.ok(
        !/[:\\\p{Cc}]/u.test(reference) &&
        reference.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..'),
        `noncanonical reference in ${file}`,
      );
      assert.ok(files.includes(posix.join(posix.dirname(file), reference)), `missing reference in ${file}: ${reference}`);
    }
  }
}

export function checkPlugin(root = fileURLToPath(new URL('..', import.meta.url))) {
  const read = file => readFileSync(join(root, file));
  const plugin = JSON.parse(read('plugin.json'));
  const pkg = JSON.parse(read('package.json'));
  const mcp = JSON.parse(read('mcp.json'));
  assert.equal(plugin.version, pkg.version, 'plugin and package versions must match');
  assert.equal(mcp.mcpServers.remcp.type, 'streamable-http');
  assert.equal(mcp.mcpServers.remcp.url, 'https://remcp.site/mcp');
  const files = ['plugin.json', 'mcp.json'];
  const iface = plugin.extensions['com.openai'].interface;
  assert.deepEqual(iface.capabilities, ['Read', 'Write'], 'OpenAI interface declares the read/write capability shown by the actual tool surface');
  const openAi = plugin.extensions['com.openai'];
  const review = openAi.review;
  const publication = openAi.publication;
  const hostedTools = hostedToolNamesForProfile(root, String(process.env.REMCP_PUBLIC_TOOL_PROFILE || 'compact').trim());
  assert.equal(iface.supportURL, 'https://remcp.site/support', 'MCP directory submissions need the public HTTPS support page');
  assert.equal(review?.test_cases?.positive?.length, 5, 'initial MCP review needs exactly five positive cases');
  assert.equal(review?.test_cases?.negative?.length, 3, 'initial MCP review needs exactly three negative cases');
  for (const testCase of review.test_cases.positive) {
    assert.ok(testCase.description?.trim(), 'positive review cases need a description');
    assert.ok(testCase.prompt?.trim(), 'positive review cases need a prompt');
    assert.ok(testCase.expected_behavior?.trim(), 'positive review cases need expected_behavior');
    const expectedTools = String(testCase.tools_triggered || '').split(',').map(value => value.trim()).filter(Boolean);
    assert.ok(expectedTools.length > 0, 'positive review cases need tools_triggered');
    for (const tool of expectedTools) assert.ok(hostedTools.has(tool), `review case references non-hosted tool: ${tool}`);
  }
  for (const testCase of review.test_cases.negative) {
    assert.ok(testCase.description?.trim(), 'negative review cases need a description');
    assert.ok(testCase.prompt?.trim(), 'negative review cases need a prompt');
  }
  assert.match(review.demo_recording_url, /^https:\/\//, 'MCP review needs an HTTPS demo recording URL');
  assert.equal(review.commerce, false, 'ReMCP does not declare commerce');
  assert.deepEqual(publication?.countries, [], 'an empty country allowlist means unrestricted publication');
  assert.ok(String(publication?.release_notes || '').includes(`Plugin version: ${plugin.version}`), 'publication release notes must describe the exact plugin version');
  for (const asset of new Set([iface.logo, iface.composerIcon])) {
    assert.match(asset, /^\.\/assets\/[\w.-]+$/, 'icons must be bundled assets');
    files.push(asset.slice(2));
  }
  assertPluginIconLegible(read(iface.logo.slice(2)), iface.brandColor);
  if (iface.screenshots !== undefined) {
    assert.ok(Array.isArray(iface.screenshots) && iface.screenshots.length > 0, 'screenshots must be a non-empty array when supplied');
    assert.equal(iface.screenshots.length, iface.defaultPrompt?.length || 0, 'OpenAI requires exactly one screenshot for each starter prompt when screenshots are supplied');
    const dimensions = buffer => {
      const isPng = buffer.length >= 24 && buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
      if (isPng) return { type:'png', width:buffer.readUInt32BE(16), height:buffer.readUInt32BE(20) };
      if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
        let offset = 2;
        while (offset + 8 < buffer.length) {
          if (buffer[offset] !== 0xff) { offset += 1; continue; }
          const marker = buffer[offset + 1];
          offset += 2;
          if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
          if (offset + 2 > buffer.length) break;
          const length = buffer.readUInt16BE(offset);
          if (length < 2 || offset + length > buffer.length) break;
          if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
            return { type:'jpeg', height:buffer.readUInt16BE(offset + 3), width:buffer.readUInt16BE(offset + 5) };
          }
          offset += length;
        }
      }
      return null;
    };
    for (const asset of iface.screenshots) {
      assert.match(asset, /^\.\/assets\/[\w.-]+\.(?:png|jpe?g)$/i, 'screenshots must be bundled PNG or JPEG assets');
      const relative = asset.slice(2);
      const image = read(relative);
      const size = dimensions(image);
      assert.ok(size, `${relative} is a valid PNG or JPEG`);
      assert.equal(size.width, 706, `${relative} must be exactly 706 px wide`);
      assert.ok(size.height >= 400 && size.height <= 860, `${relative} height must be 400–860 px`);
      files.push(relative);
    }
  }
  const walk = relative => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const file = `${relative}/${entry.name}`;
      assert.ok(!entry.isSymbolicLink(), `symlink cannot be bundled: ${file}`);
      if (entry.isDirectory()) walk(file);
      else files.push(file);
    }
  };
  const skills = readdirSync(join(root, 'skills'), { withFileTypes: true }).filter(entry => entry.isDirectory());
  assert.equal(skills.length, 5, 'the repository keeps all five cross-client ReMCP workflows');
  const openAiExcludedSkills = new Set(['run-and-watch-processes']);
  const publishedSkills = [];
  for (const { name } of skills) {
    const skillPath = `skills/${name}`;
    const md = read(`${skillPath}/SKILL.md`).toString();
    assert.ok(md.startsWith(`---\nname: ${name}\ndescription: `), `${name} front matter`);
    assert.match(md, /\ndescription: .+\n---\n/);
    const metadata = read(`${skillPath}/agents/openai.yaml`).toString();
    assert.match(metadata, /display_name: ".+"/);
    assert.match(metadata, /short_description: ".+"/);
    assert.match(metadata, /value: "remcp"/);
    assert.match(metadata, /transport: "streamable_http"/);
    assert.match(metadata, /url: "https:\/\/remcp.site\/mcp"/);
    if (openAiExcludedSkills.has(name)) continue;
    publishedSkills.push(name);
    walk(skillPath);
  }
  assert.deepEqual(
    publishedSkills.sort(),
    ['change-code-and-verify','remcp-operator','safe-destructive-operations','transfer-files-between-machines'],
    'the OpenAI archive contains only the four reviewed skills',
  );
  assertBundledSkillReferences(files, read);
  // Validate the actual uploads, not just the source tree. Our ZIP writer stores entries without
  // compression so this check runs in a bare checkout without installing an unzip dependency.


  const entries = parseStoredPluginArchive(read('submission/remcp-plugin.zip'));
  assert.deepEqual([...entries.keys()].sort(), files.sort(), 'archive must contain the entire portable plugin');
  for (const file of files) assert.deepEqual(entries.get(file), read(file), `stale archive entry: ${file}`);

  // OpenAI migrated the original Apps-form submission to a Plugin Directory package whose stable
  // name is app-6aaaba1295a4819195a4987e18e43428. Updates to that existing listing must carry
  // the migrated package name, while every other byte stays identical to the canonical archive.
  const migratedEntries = parseStoredPluginArchive(read('submission/remcp-openai-existing-plugin.zip'));
  assert.deepEqual([...migratedEntries.keys()].sort(), files.sort(), 'migrated OpenAI archive must contain the same portable plugin files');
  for (const file of files.filter(file => file !== 'plugin.json')) {
    assert.deepEqual(migratedEntries.get(file), entries.get(file), `migrated OpenAI archive drift: ${file}`);
  }
  const canonicalManifest = JSON.parse(entries.get('plugin.json').toString('utf8'));
  const migratedManifest = JSON.parse(migratedEntries.get('plugin.json').toString('utf8'));
  assert.equal(migratedManifest.name, 'app-6aaaba1295a4819195a4987e18e43428', 'migrated OpenAI archive must keep the existing portal package name');
  assert.deepEqual({ ...migratedManifest, name:canonicalManifest.name }, canonicalManifest, 'migrated OpenAI archive may differ only by manifest name');
  const skillsOnly=parseStoredPluginArchive(read('submission/remcp-skills-only.zip'));
  const skillFiles=files.filter(file=>file.startsWith('skills/'));
  assert.deepEqual([...skillsOnly.keys()].sort(),['plugin.json',...skillFiles].sort(),
    'skills-only ZIP must exclude MCP configuration and presentation assets');
  for(const file of skillFiles)assert.deepEqual(skillsOnly.get(file),entries.get(file),`skills-only ZIP drift: ${file}`);
  const skillsManifest=structuredClone(canonicalManifest);
  const skillsInterface=skillsManifest.extensions['com.openai'].interface;
  for(const field of ['logo','composerIcon','screenshots'])delete skillsInterface[field];
  assert.deepEqual(JSON.parse(skillsOnly.get('plugin.json').toString('utf8')),skillsManifest,
    'skills-only ZIP manifest must differ only by omitted presentation paths');
  return { skills: publishedSkills.length, repositorySkills: skills.length, files: files.length, version: plugin.version };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkPlugin();
  console.log(`Plugin ${result.version}: ${result.skills} OpenAI skills (${result.repositorySkills} repository skills), ${result.files} archived files; archive matches the reviewed allowlist.`);
}
