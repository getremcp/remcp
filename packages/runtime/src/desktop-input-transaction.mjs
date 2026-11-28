// A transport failure can happen after the event was delivered. Release
// every attempted press, in reverse order, even when a release itself fails.
export async function withPressedInput(codes, notify, run = async () => {}) {
  const attempted = [];
  let failure;
  let failed = false;
  let result;
  try {
    for (const code of codes) {
      attempted.push(code);
      await notify(code, 1);
    }
    result = await run();
  } catch (error) { failed = true; failure = error; }
  for (const code of attempted.reverse()) {
    try { await notify(code, 0); }
    catch (error) { if (!failed) { failed = true; failure = error; } }
  }
  if (failed) throw failure;
  return result;
}

export function normalizePointerButton(value = 'left') {
  if(typeof value!=='string')throw new Error('Unsupported pointer button');
  const button = value.toLowerCase();
  if (!['left','middle','right'].includes(button)) throw new Error('Unsupported pointer button');
  return button;
}

const modifierAliases = new Map(Object.entries({
  ctrl:'ctrl', control:'ctrl', alt:'alt', option:'alt', shift:'shift',
  super:'super', meta:'super', cmd:'super', command:'super',
}));

export function parseKeyboardShortcut(value) {
  if(typeof value !== 'string' || value.length > 256)
    throw new Error('Invalid keyboard shortcut');
  const tokens=value.split('+').map(token=>token.trim());
  if(!tokens.length || tokens.some(token=>!token) || tokens.length>5)
    throw new Error('Invalid keyboard shortcut components');
  const modifiers=[];
  for(const token of tokens.slice(0,-1)){
    const mod=modifierAliases.get(token.toLowerCase());
    if(!mod)throw new Error('Unsupported keyboard modifier: '+token);
    if(modifiers.includes(mod))throw new Error('Duplicate keyboard modifier: '+token);
    modifiers.push(mod);
  }
  const key=tokens.at(-1);
  if(modifierAliases.has(key.toLowerCase()))throw new Error('Keyboard shortcut requires a non-modifier final key');
  if(!isLiteralKey(key)&&!xKeys.has(key.toLowerCase())&&!/^f(?:[1-9]|[12][0-9]|3[0-5])$/i.test(key))throw new Error('Unsupported keyboard key');
  return {modifiers,key};
}
export function keyboardShortcutFromArgs(args) {
  if(args.shortcut!==undefined && args.shortcut!==null)return args.shortcut;
  const value=args.keys??args.key;
  if(Array.isArray(value) && args.keys!==undefined){
    if(value.some(token=>typeof token!=='string'||token.includes('+')))throw new Error('Invalid keyboard shortcut array');
    return value.join('+');
  }
  return value;
}

const macKeys = new Map(Object.entries({
  enter:36,return:36,esc:53,escape:53,tab:48,backspace:51,delete:117,
  up:126,down:125,left:123,right:124,home:115,end:119,pageup:116,pagedown:121,space:49,
  f1:122,f2:120,f3:99,f4:118,f5:96,f6:97,f7:98,f8:100,f9:101,f10:109,
  f11:103,f12:111,f13:105,f14:107,f15:113,f16:106,f17:64,f18:79,f19:80,f20:90,
}));
const windowsKeys = new Map(Object.entries({
  enter:'ENTER',return:'ENTER',esc:'ESC',escape:'ESC',tab:'TAB',backspace:'BACKSPACE',delete:'DELETE',
  up:'UP',down:'DOWN',left:'LEFT',right:'RIGHT',home:'HOME',end:'END',pageup:'PGUP',pagedown:'PGDN',
  insert:'INSERT',pause:'BREAK',capslock:'CAPSLOCK',numlock:'NUMLOCK',scrolllock:'SCROLLLOCK',
}));
const isLiteralKey = key => [...key].length===1 && !/[\p{Cc}\p{Cs}]/u.test(key);

export function macKeyboardPlan(shortcut) {
  const {modifiers,key}=parseKeyboardShortcut(shortcut);
  const code=macKeys.get(key.toLowerCase());
  if(code===undefined&&!isLiteralKey(key))throw new Error('Unsupported macOS keyboard key');
  return {code,key:modifiers.length&&/^[A-Z]$/.test(key)?key.toLowerCase():key,mods:modifiers.map(value=>({ctrl:'control down',alt:'option down',shift:'shift down',super:'command down'}[value]))};
}

export function windowsKeyboardSequence(shortcut) {
  const {modifiers,key}=parseKeyboardShortcut(shortcut);
  if(modifiers.includes('super'))throw new Error('Unsupported Windows keyboard modifier: super');
  const normalized=key.toLowerCase();
  const named=windowsKeys.get(normalized);
  let stroke;
  if(named)stroke='{'+named+'}';
  else if(normalized==='space')stroke=' ';
  else if(/^f(?:[1-9]|1[0-6])$/.test(normalized))stroke='{'+normalized.toUpperCase()+'}';
  else if(isLiteralKey(key)&&key.length===1)stroke=(modifiers.length&&/^[A-Z]$/.test(key)?normalized:key).replace(/[+^%~(){}\[\]]/g,'{$&}');
  else throw new Error('Unsupported Windows keyboard key');
  return modifiers.map(v=>({ctrl:'^',alt:'%',shift:'+'}[v])).join('')+stroke;
}
const xKeys = new Map(Object.entries({
  enter:'Return',return:'Return',esc:'Escape',escape:'Escape',tab:'Tab',backspace:'BackSpace',
  delete:'Delete',up:'Up',down:'Down',left:'Left',right:'Right',home:'Home',end:'End',
  pageup:'Page_Up',pagedown:'Page_Down',page_up:'Page_Up',page_down:'Page_Down',
  space:'space',insert:'Insert',pause:'Pause',capslock:'Caps_Lock',numlock:'Num_Lock',scrolllock:'Scroll_Lock',
  minus:'minus',equal:'equal',plus:'plus',grave:'grave',backtick:'grave',
  '-':'minus','=':'equal','[':'bracketleft',']':'bracketright',';':'semicolon',"'":'apostrophe',
  '`':'grave','\\':'backslash',',':'comma','.':'period','/':'slash',
  '!':'exclam','@':'at','#':'numbersign','$':'dollar','%':'percent','^':'asciicircum','&':'ampersand','*':'asterisk',
  '(':'parenleft',')':'parenright','_':'underscore','{':'braceleft','}':'braceright',':':'colon',
  '"':'quotedbl','~':'asciitilde','|':'bar','<':'less','>':'greater','?':'question',
}));
export function xKeyboardPlan(shortcut) {
  const {modifiers,key}=parseKeyboardShortcut(shortcut);
  const lower=key.toLowerCase();
  const mapped=xKeys.get(lower)??(/^f(?:[1-9]|[12][0-9]|3[0-5])$/.test(lower)?lower.toUpperCase():null);
  if(mapped)return {modifiers,key:mapped};
  if(/^[a-z0-9]$/i.test(key))return {modifiers,key:lower};
  throw new Error('Unsupported X11 keyboard key');
}
