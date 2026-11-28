import test from 'node:test';
import assert from 'node:assert/strict';
import { matchActiveDesktopWindow } from '../src/extended/desktop-window-match.mjs';

const win = (id, pid, title) => ({ id,pid,title });
test('active window picks matching title, not first sibling owned by the same PID', () => {
  const wrong=win('wrong',42,'Notes');
  const right=win('right',42,'Report');
  assert.equal(matchActiveDesktopWindow([wrong,right],{pid:42,window:'Report'}),right);
});
test('known active title never falls back to another window of the same process', () => {
  assert.equal(matchActiveDesktopWindow([win('wrong',42,'Notes')],{pid:42,window:'Report'}),null);
});
test('a different known PID cannot claim the active window by title', () => {
  assert.equal(matchActiveDesktopWindow([win('wrong',43,'Report')],{pid:42,window:'Report'}),null);
});
test('exact title with unavailable window PID supports XWayland inventory', () => {
  const right=win('right',0,'Report');
  assert.equal(matchActiveDesktopWindow([right],{pid:42,window:'Report'}),right);
});
test('ambiguous windows with the same exact PID and title are not guessed', () => {
  assert.equal(matchActiveDesktopWindow([win('a',42,'Report'),win('b',42,'Report')],{pid:42,window:'Report'}),null);
});
test('PID-only resolution requires one candidate, and control names are not window titles', () => {
  const right=win('right',42,'Report');
  assert.equal(matchActiveDesktopWindow([right],{pid:42,name:'Save',role:'button'}),right);
  assert.equal(matchActiveDesktopWindow([right,win('other',42,'Notes')],{pid:42,name:'Save',role:'button'}),null);
});


test('unknown XWayland PID does not override a conflicting known exact title',()=>{
 assert.equal(matchActiveDesktopWindow([win('foreign',43,'Report'),win('unknown',0,'Report')],{pid:42,window:'Report'}),null);
});

test('desktop active identity requires explicit active or focused evidence, never inventory order',async()=>{
 const {selectActiveDesktopNode}=await import('../src/extended/desktop-window-match.mjs');
 const background={pid:42,app:'Chrome',window:'Background',role:'frame'};
 const foreground={pid:43,app:'Notes',window:'Foreground',role:'frame',active:true};
 assert.equal(selectActiveDesktopNode([background]),null);
 assert.equal(selectActiveDesktopNode([background,foreground]),foreground);
 assert.equal(selectActiveDesktopNode([{...background,active:true},foreground]),null);
 const focused={pid:43,app:'Notes',window:'Foreground',role:'button',focused:true};
 assert.equal(selectActiveDesktopNode([background,focused]),focused);
 assert.equal(selectActiveDesktopNode([focused,{...background,focused:true}]),null);
});
