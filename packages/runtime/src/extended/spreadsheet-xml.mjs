import { decodeXmlText } from '../documents.mjs';

const malformed = () => { throw new Error('Malformed OOXML markup or attribute'); };
const namePattern = /^[A-Za-z_][A-Za-z0-9_.:-]*/;

function attributes(source) {
  const values = Object.create(null);
  const pattern = /\s+([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
  let end = 0, match;
  while ((match = pattern.exec(source))) {
    if (Object.hasOwn(values, match[1])) malformed();
    values[match[1]] = decodeXmlText(match[2] ?? match[3]);
    end = pattern.lastIndex;
  }
  if (source.slice(end).trim()) malformed();
  return values;
}

// Streaming, bounded-depth XML scanner for the existing lightweight spreadsheet
// reader. No external entities, no DOM, no regex spanning entire cell bodies.
function* xmlEvents(value) {
  const xml = String(value), stack = [];
  let index = 0;
  while (index < xml.length) {
    if (xml[index] !== '<') {
      let end = xml.indexOf('<', index);
      if (end < 0) end = xml.length;
      yield {kind:'text', text:decodeXmlText(xml.slice(index,end)), parent:stack.at(-1), phonetic:stack.includes('rPh')};
      index = end;
      continue;
    }
    const special = xml.startsWith('<!--',index) ? [4,'-->'] :
      xml.startsWith('<![CDATA[',index) ? [9,']]>'] :
      xml.startsWith('<?',index) ? [2,'?>'] : null;
    if (special) {
      const [skip,close] = special, end = xml.indexOf(close,index+skip);
      if (end < 0) malformed();
      if (skip === 9) yield {kind:'text',text:xml.slice(index+skip,end),parent:stack.at(-1),phonetic:stack.includes('rPh')};
      index = end+close.length;
      continue;
    }
    if (xml.startsWith('<!',index)) malformed();
    let end = index+1, quote = '';
    for (;end<xml.length;end++) {
      const ch=xml[end];
      if (quote) { if(ch===quote) quote=''; }
      else if(ch==='"'||ch==="'") quote=ch;
      else if(ch==='>') break;
      else if(ch==='<') malformed();
    }
    if(end===xml.length) malformed();
    const tag=xml.slice(index+1,end).trim(), closing=tag.startsWith('/');
    const body=closing?tag.slice(1):tag;
    const name=body.match(namePattern)?.[0];
    if(!name) malformed();
    if(closing) {
      if(body.slice(name.length).trim()||stack.pop()!==name) malformed();
      yield {kind:'end',name};
    } else {
      const empty=body.endsWith('/');
      const attrs=attributes(body.slice(name.length,empty?-1:undefined));
      if(stack.length>=256) malformed();
      yield {kind:'start',name,attrs};
      if(empty) yield {kind:'end',name};
      else stack.push(name);
    }
    index=end+1;
  }
  if(stack.length) malformed();
}

export function* openingTags(xml,name) {
  for(const event of xmlEvents(xml)) if(event.kind==='start'&&event.name===name) yield event.attrs;
}

export function* elementRecords(xml,name) {
  let record=null;
  for(const event of xmlEvents(xml)) {
    if(event.kind==='start'&&event.name===name) {
      if(record) malformed();
      record={attrs:event.attrs,parts:Object.create(null)};
    } else if(record&&event.kind==='text'&&!event.phonetic&&['t','v','f'].includes(event.parent)) {
      (record.parts[event.parent]??=[]).push(event.text);
    } else if(record&&event.kind==='end'&&event.name===name) {
      yield {attrs:record.attrs,values:Object.fromEntries(Object.entries(record.parts).map(([key,parts])=>[key,parts.join('')]))};
      record=null;
    }
  }
}
