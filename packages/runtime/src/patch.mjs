import { fail, splitLines } from './util.mjs';
import { lineMatchStarts, normalizeMatchLine } from './line-match.mjs';

// Minimal unified-diff applier. Models produce `--- a/file` / `+++ b/file` patches with
// `@@ -start,count +start,count @@` hunks; applying them directly is far more reliable
// than asking a model to re-send whole files or exact blocks.

const HUNK_HEADER = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/;

// `diff -u` writes `--- a/file<TAB>2026-09-17 12:00:00` and a model may paste that verbatim. The
// tab-separated timestamp is not part of the path, and keeping it made apply_patch create a file
// whose name contained the date while the real target was never touched.
function patchPath(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const [path] = raw.split('\t');
  return path.trim();
}

export function parseUnifiedDiff(patch) {
  const lines = String(patch).replace(/\r\n/g, '\n').split('\n');
  // The final split sentinel is not an empty context line.
  if (lines.at(-1) === '') lines.pop();
  const files = [];
  let current = null;
  let hunk = null;
  let oldRemaining = 0;
  let newRemaining = 0;
  let gitHeader = null;
  for (const line of lines) {
    const outsideBody=!hunk||(oldRemaining===0&&newRemaining===0);
    if(outsideBody&&/^(?:rename (?:from|to) |copy (?:from|to) |deleted file mode |GIT binary patch|Binary files )/.test(line))
      fail('Patch rename or unsupported Git headers; use an explicit file operation');
    if (line.startsWith('diff --git ') && outsideBody) {
      if(gitHeader)fail('Patch rename or unsupported Git headers; use an explicit file operation');
      gitHeader=line;current=null;hunk=null;continue;
    }
    // Unified diff body lines may themselves start with --- or +++.
    // Only interpret them as file headers outside the declared hunk body.
    if (line.startsWith('--- ') && (!hunk || (oldRemaining <= 0 && newRemaining <= 0))) {
      current = { oldPath: patchPath(line.slice(4)), newPath: null, hunks: [], gitHeader };
      gitHeader=null;
      files.push(current);
      hunk = null;
      continue;
    }
    if (line.startsWith('+++ ') && !hunk) {
      if (current) current.newPath = patchPath(line.slice(4));
      continue;
    }
    const header = line.match(HUNK_HEADER);
    if (header) {
      if (!current) { current = { oldPath: null, newPath: null, hunks: [], gitHeader }; gitHeader=null;files.push(current); }
      hunk = {
        oldStart: Number(header[1]),
        oldCount: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newCount: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      };
      current.hunks.push(hunk);
      oldRemaining = hunk.oldCount;
      newRemaining = hunk.newCount;
      continue;
    }
    if (!hunk) continue;
    if (line === '\\ No newline at end of file') {
      const last=hunk.lines.at(-1);
      if(!last||last.noNewline)hunk.invalid=true;else last.noNewline=true;
      continue;
    }
    if (line === '') {
      // A blank line inside a hunk is an empty context line (" " with its trailing space stripped by
      // an editor or a chat client), not a separator. Dropping it shifted every following line and
      // applied the hunk in the wrong place while still reporting success.
      if (oldRemaining > 0 && newRemaining > 0) {
        hunk.lines.push({ type: ' ', text: '' });
        oldRemaining -= 1;
        newRemaining -= 1;
      }
      continue;
    }
    const marker = line[0];
    if (marker === ' ' || marker === '+' || marker === '-') {
      hunk.lines.push({ type: marker, text: line.slice(1) });
      if (marker !== '+') oldRemaining -= 1;
      if (marker !== '-') newRemaining -= 1;
    }
  }
  if(gitHeader||files.some(file=>file.gitHeader&&!file.hunks.length))fail('Patch rename or unsupported Git headers; use an explicit file operation');
  return files.filter(file => file.hunks.length);
}

// A matching a/<path> and b/<path> pair is the standard Git diff convention,
// not a request to modify a real b/ directory. Other headers keep their
// literal meaning; an explicit path always takes precedence in the caller.
export function patchTarget(file, explicitPath = null) {
  if(file.newPath==='/dev/null')fail('Patch deletion is unsupported; use delete_path explicitly');
  const paired=file.oldPath?.startsWith('a/')&&file.newPath?.startsWith('b/');
  const creation=file.oldPath==='/dev/null'&&file.newPath?.startsWith('b/')&&file.gitHeader;
  if(file.gitHeader){
    const target=file.newPath?.slice(2);
    if(!file.newPath?.startsWith('b/')||file.gitHeader!=='diff --git a/'+target+' b/'+target||
        (!creation&&file.oldPath!=='a/'+target))fail('Patch rename or unsupported Git headers; use an explicit file operation');
  }
  if(paired&&file.oldPath.slice(2)!==file.newPath.slice(2)&&!explicitPath)
    fail('Patch rename or unsupported Git headers; use an explicit file operation');
  if(explicitPath)return explicitPath;
  if(paired||creation){
    const relative=file.newPath.slice(2);
    if(!relative||/[\\\\:\\0]/.test(relative)||relative.split('/').some(part=>!part||part==='.'||part==='..'))
      fail('Unsafe relative path in paired Git diff headers; pass an explicit path');
    return relative;
  }
  return file.newPath || file.oldPath;
}

// Find the block a hunk expects, allowing for a few lines of drift and for whitespace
// differences, the same way patch(1) does with fuzz.
function locate(lines, hunk) {
  const expected = hunk.lines.filter(entry => entry.type !== '+').map(entry => entry.text);
  // A hunk with no context and no removals is a pure insertion: `@@ -N,0 +M,K @@` inserts after
  // line N, so the zero-based insertion point is N (and the end of file when N is the last line).
  // Using N-1 here inserted every such hunk one line too early while still reporting success.
  if (!expected.length) {
    // A stale or malformed insertion offset must fail instead of silently
    // appending to EOF (which can corrupt an unrelated section of a file).
    if (!Number.isSafeInteger(hunk.oldStart) || hunk.oldStart < 0 || hunk.oldStart > lines.length) return null;
    return { index: hunk.oldStart, fuzz: 0 };
  }
  const anchor = Math.max(0, hunk.oldStart - 1);
  // Prefer an exact match anywhere in the drift window before fuzzy
  // whitespace matching. Ties at equal distance are ambiguous, not guesses.
  const first=Math.max(0,anchor-200),last=Math.min(lines.length-expected.length,anchor+200);
  if(last<first)return null;
  if(anchor>=first&&anchor<=last&&expected.every((value,i)=>lines[anchor+i]===value))
    return {index:anchor,fuzz:0};
  for(const fuzzy of [false,true]){
    const target=fuzzy?expected.map(normalizeMatchLine):expected;
    const matches=lineMatchStarts(lines,target,{start:first,end:last+target.length,
      ...(fuzzy?{normalize:normalizeMatchLine}:{})});
    let closest=null,distance=Infinity,ambiguous=false;
    for(const index of matches){
      const offset=Math.abs(index-anchor);
      if(offset<distance){closest=index;distance=offset;ambiguous=false;}
      else if(offset===distance)ambiguous=true;
    }
    if(ambiguous)return null;
    if(closest!==null)return {index:closest,fuzz:distance+(fuzzy?1000:0)};
  }
  return null;
}

export function validHunkCounts(hunk) {
  return !hunk.invalid && [hunk.oldStart,hunk.newStart,hunk.oldCount,hunk.newCount].every(n=>Number.isSafeInteger(n)&&n>=0) &&
    (!hunk.oldCount||hunk.oldStart>0)&&(!hunk.newCount||hunk.newStart>0)&&
    hunk.lines.filter(entry => entry.type !== '+').length === hunk.oldCount &&
    hunk.lines.filter(entry => entry.type !== '-').length === hunk.newCount;
}

export function applyHunks(content, hunks) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  let endsWithNewline = /[\r\n]$/.test(content);
  let lines = splitLines(content);
  const applied = [];
  const failed = [];
  // Apply from the bottom of the file upwards so earlier hunks keep their line numbers.
  const ordered = [...hunks].sort((a, b) => b.oldStart - a.oldStart);
  let nextBoundary=lines.length+1;
  for (const hunk of ordered) {
    // Refuse malformed/truncated hunks instead of reporting a partial change.
    if (!validHunkCounts(hunk)) {
      failed.push(hunk);
      continue;
    }
    const found = locate(lines, hunk);
    if (!found) { failed.push(hunk); continue; }
    const oldRows=hunk.lines.filter(row=>row.type!=='+'),newRows=hunk.lines.filter(row=>row.type!=='-');
    if(found.index+oldRows.length>nextBoundary||(!oldRows.length&&found.index===nextBoundary)){failed.push(hunk);continue;}
    const touchesEof=found.index+oldRows.length===lines.length;
    if(oldRows.some((row,i)=>row.noNewline&&(!touchesEof||i!==oldRows.length-1||endsWithNewline))||
       newRows.some((row,i)=>row.noNewline&&(!touchesEof||i!==newRows.length-1))){
      failed.push(hunk);continue;
    }
    let cursor = found.index;
    const replacement = [];
    for (const entry of hunk.lines) {
      if (entry.type === ' ') { replacement.push(lines[cursor]); cursor += 1; continue; }
      if (entry.type === '-') { cursor += 1; continue; }
      replacement.push(entry.text);
    }
    lines = lines.slice(0,found.index).concat(replacement,lines.slice(cursor));
    if(touchesEof)endsWithNewline=lines.length>0&&!newRows.at(-1)?.noNewline;
    nextBoundary=found.index;
    applied.push({ hunk, fuzz: found.fuzz });
  }
  const updated = `${lines.join(eol)}${endsWithNewline && lines.length ? eol : ''}`;
  return { updated, applied, failed };
}
