import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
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

test('native gestures preserve vertical page scrolling and explicit horizontal chart navigation', async () => {
  const js = await read('../../public/nautilus-chart.js');
  const sandbox = { window: { matchMedia: () => ({ matches: true }) } };
  vm.runInNewContext(js, sandbox);
  const chart = Object.assign(Object.create(sandbox.window.NautilusChart.prototype), {
    data: { candles: Array.from({ length: 360 }, (_, i) => ({ time: 100000 + i * 60 })) },
    end: 121600, span: 1800, viewportSpan: 1800, follow: true, historyW: 600,
    historyPlotRight: 620, dockLeft: 620, plotRight: 800, divider: 430, left: 20,
    touches: new Map(), pinch: null, drag: null, markers: [],
    canvas: { style: {}, focus() {}, setPointerCapture() {}, releasePointerCapture() {} },
    tooltip: { classList: { add() {} } },
    localPoint: event => ({ x: event.clientX, y: event.clientY }), priceAxisAt: () => null,
    requestDraw() {}, saveSpan() {},
    freezeViewport() { this.follow = false; this.viewportSpan = this.viewSpan(); },
  });
  let prevented = 0;
  const event = (x, y) => ({ clientX: x, clientY: y, pointerType: 'touch', pointerId: 1,
    button: 0, preventDefault() { prevented += 1; } });
  chart.down(event(200, 100));
  chart.move(event(204, 180));
  assert.equal(chart.end, 121600);
  assert.equal(chart.follow, true);
  assert.equal(prevented, 0);
  chart.cancelPointer(event(204, 180));
  assert.equal(chart.drag, null);
  assert.equal(chart.touches.size, 0);

  chart.wheel({ ...event(300, 100), deltaX: 0, deltaY: 80, deltaMode: 0 });
  assert.equal(chart.end, 121600);
  assert.equal(chart.span, 1800);
  assert.equal(prevented, 0);
  chart.wheel({ ...event(300, 100), deltaX: -180, deltaY: 0, deltaMode: 0 });
  assert.ok(chart.end < 121600);
  assert.equal(chart.follow, false);
  assert.equal(prevented, 1);
});
