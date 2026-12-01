import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = async relative => readFile(new URL(relative, import.meta.url), 'utf8');

test('student-voted chart and room ticker form the left column; optional dock stays below', async () => {
  const ui = await read('./BotWorkspace.js');
  const from = ui.indexOf('<div className="nw-layout">');
  const end = ui.indexOf('<div className="nw-workspace-foot">', from);
  const layout = ui.slice(from, end);
  assert.ok(from >= 0 && end > from);
  const left = layout.indexOf('<div className="nw-left-column">');
  const chart = layout.indexOf('className="nw-panel nw-chart-panel"');
  const chat = layout.indexOf('<RoomChatDock ');
  const rail = layout.indexOf('<aside className="nw-sidebar"');
  const dock = layout.indexOf('<section className="nw-bottom-dock"');
  const learn = layout.indexOf('<EntryGuide ');
  assert.ok(left < chart && chart < chat && chat < rail && rail < dock && dock < learn);
  assert.equal((layout.match(/<RoomChatDock /g) || []).length, 1);
  assert.equal((layout.match(/<EntryGuide /g) || []).length, 1);
});

test('desktop and landscape tablet use independent side-by-side columns; portrait stacks', async () => {
  const css = await read('./nautilus.css');
  const block = css.slice(css.indexOf('Chart, room chat and learning guide'));
  assert.match(block, /grid-template-areas:\s*"left rail"/);
  assert.match(block, /grid-template-areas:\s*"left" "rail"/);
  assert.match(block, /\.nw-left-column\s*\{\s*grid-area:\s*left/);
  assert.match(block, /\.nw-sidebar[^}]*grid-area:\s*rail/s);
  assert.match(block, /height:\s*clamp\(325px,\s*43svh,\s*510px\)/);
  assert.match(block, /\.nw-left-column\s*>\s*\.nw-chat-strip/);
  assert.match(block, /touch-action:\s*pan-y pinch-zoom/);
});

test('touch pointers do not capture or drag chart, desktop mouse and range controls remain', async () => {
  const js = await read('../../public/nautilus-chart.js');
  const down = js.slice(js.indexOf('down(e){'), js.indexOf('move(e){'));
  assert.match(down, /if\(e\.pointerType==='touch'\)return;/);
  assert.ok(down.indexOf("if(e.pointerType==='touch')return") < down.indexOf('setPointerCapture'));
  const move = js.slice(js.indexOf('move(e){'), js.indexOf('up(e){'));
  assert.match(move, /if\(e\.pointerType==='touch'\)return;/);
  const wheel = js.slice(js.indexOf('wheel(e){'), js.indexOf('x(t){'));
  assert.ok(wheel.indexOf("matchMedia('(pointer: coarse)')") < wheel.indexOf('e.preventDefault()'));
});
