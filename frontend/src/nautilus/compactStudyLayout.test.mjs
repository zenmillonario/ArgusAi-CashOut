import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = async relative => readFile(new URL(relative, import.meta.url),'utf8');

test('approved layout: chart + ticker left, collapsible bot rail right, utility panels below', async () => {
  const ui=await read('./BotWorkspace.js');
  const start=ui.indexOf('<div className="nw-layout">');
  const end=ui.indexOf('<div className="nw-workspace-foot">',start);
  assert.ok(start!==-1 && end>start);
  const layout=ui.slice(start,end);
  const left=layout.indexOf('<div className="nw-left-column">');
  const chart=layout.indexOf('className="nw-panel nw-chart-panel"');
  const chat=layout.indexOf('<RoomChatDock');
  const rail=layout.indexOf('<aside className="nw-sidebar"');
  const position=layout.indexOf('<CurrentPosition');
  const botTrades=layout.indexOf('<BotTrades');
  const dock=layout.indexOf('className="nw-bottom-dock"');
  const practice=layout.indexOf('<PracticeBox');
  const practiceHistory=layout.indexOf('<PracticeHistory');
  const learn=layout.indexOf('<EntryGuide');
  const parent=layout.indexOf('<LargerParentInsight');
  assert.ok(left<chart && chart<chat && chat<rail && rail<position &&
    position<botTrades && botTrades<dock && dock<practice &&
    practice<practiceHistory && practiceHistory<learn && learn<parent);
  assert.equal(layout.split('<EntryGuide').length-1,1);
  assert.equal(layout.split('<LargerParentInsight').length-1,1);
  assert.equal(layout.split('<BotTrades').length-1,1);
  assert.equal(layout.split('<PracticeBox').length-1,1);
  assert.equal(layout.split('<PracticeHistory').length-1,1);
  assert.match(layout,/nw-dock-panel" hidden=\{!layout\.dock\.practice\}/);
  assert.match(layout,/nw-dock-panel" hidden=\{!layout\.dock\.history\}/);
  assert.match(layout,/nw-dock-panel" hidden=\{!layout\.dock\.learn\}/);
});

test('chart keeps wide tablet parity with compact net header and retractable right rail', async () => {
  const css=await read('./nautilus.css'), ui=await read('./BotWorkspace.js');
  const patch=css.slice(css.indexOf('STUDENT-VOTED CHART CARTOGRAPHY'));
  assert.ok(patch.length>1000);
  assert.match(patch,/grid-template-areas:\s*"left rail"/);
  assert.match(patch,/grid-template-areas:\s*"left"/);
  assert.match(patch,/height:\s*clamp\(375px,\s*52svh,\s*690px\)/);
  assert.match(patch,/\.nw-dock-panel\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(patch,/\.nw-position-popout/);
  assert.match(ui,/Realized \/ PAPER Net/);
  assert.match(ui,/Hourly Strike Ladder/);
  assert.match(ui,/onClick=\{\(\) => toggleDock\('practice'\)\}/);
});

test('learning card retains recorded entry reason and inspect/practice interactions', async () => {
  const ui=await read('./BotWorkspace.js');
  assert.match(ui,/entry\.reason \? String\(entry\.reason\)\.replaceAll/);
  assert.match(ui,/onClick=\{\(\) => onInspect\(entry\.native\)\}/);
  assert.match(ui,/onClick=\{\(\) => onPracticeSide\(entry\.side\)\}/);
});
