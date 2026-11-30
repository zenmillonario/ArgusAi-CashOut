import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = async relative => readFile(new URL(relative, import.meta.url),'utf8');

test('hourly bot study cards live beneath chart; practice history stays in rail', async () => {
  const source=await read('./BotWorkspace.js');
  const start=source.indexOf('<div className="nw-layout">');
  const end=source.indexOf('<div className="nw-workspace-foot">',start);
  assert.ok(start!==-1 && end>start);
  const layout=source.slice(start,end);
  const left=layout.indexOf('<div className="nw-left-column">');
  const chart=layout.indexOf('nw-panel nw-chart-panel');
  const ticker=layout.indexOf('<RoomChatDock');
  const studies=layout.indexOf('<div className={`nw-bottom-studies');
  const learn=layout.indexOf('<EntryGuide');
  const parent=layout.indexOf('<LargerParentInsight');
  const botTrades=layout.indexOf('<BotTrades');
  const sidebar=layout.indexOf('<aside className="nw-sidebar"');
  const practice=layout.indexOf('<PracticeBox');
  const practiceHistory=layout.indexOf('<PracticeHistory');
  assert.ok(left<chart && chart<ticker && ticker<studies && studies<learn &&
    learn<parent && parent<botTrades && botTrades<sidebar && sidebar<practice &&
    practice<practiceHistory,'visual order matches the five-room layout');
  for(const x of ['<EntryGuide','<LargerParentInsight','<BotTrades','<PracticeBox','<PracticeHistory'])
    assert.equal(layout.split(x).length-1,1,x);
  const rail=layout.slice(sidebar);
  assert.ok(!rail.includes('<LargerParentInsight') && !rail.includes('<BotTrades'));
});

test('chart height and compact responsive studies leave room for personal practice', async () => {
  const css=await read('./nautilus.css');
  const start=css.indexOf('01133 display-only layout refinement');
  assert.ok(start>0);
  const patch=css.slice(start);
  assert.match(patch,/grid-template-columns:\s*minmax\(0,1\.12fr\) minmax\(0,\.85fr\) minmax\(0,1\.12fr\)/);
  assert.match(patch,/height:\s*clamp\(265px,\s*32svh,\s*390px\)/);
  assert.match(patch,/height:\s*clamp\(292px,\s*39svh,\s*455px\)/);
  assert.match(patch,/\.nw-hourly-ladder-rows\s*\{[^}]*max-height:/s);
  assert.match(patch,/\.nw-bottom-studies\.nw-bottom-hourly\s*>\s*\.nw-entry-guide/);
  assert.match(patch,/\.nw-sidebar\s*>\s*\.nw-practice-panel/);
});

test('learn card surfaces actual recorded entry reason and retains inspect/practice interactions', async () => {
  const ui=await read('./BotWorkspace.js');
  assert.match(ui,/entry\.reason \? String\(entry\.reason\)\.replaceAll/);
  assert.match(ui,/onClick=\{\(\) => onInspect\(entry\.native\)\}/);
  assert.match(ui,/onClick=\{\(\) => onPracticeSide\(entry\.side\)\}/);
});
