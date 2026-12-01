import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = async n => readFile(new URL(n, import.meta.url),'utf8');

test('student contract names are distinct for hourly and 15-minute Bitcoin rooms', async () => {
 const src=await read('./BotWorkspace.js');
 assert.match(src,/Bitcoin · 1 Hour Contract/);
 assert.match(src,/Bitcoin · 15 Minute Contract/);
 assert.match(src,/CHART CARTOGRAPHY/);
 assert.match(src,/LOOKING GLASS/);
});
test('sonar positions derive from recorded source entries and completed EMA only', async () => {
 const src=await read('./BotWorkspace.js');
 assert.match(src,/const marker = candidate && \(chart\.markers/);
 assert.match(src,/m\.event === 'entry'/);
 assert.match(src,/marker\.annotation\?' · CANDLE'/);
 assert.match(src,/e\.basis !== 'FORMING_ESTIMATE'/);
 assert.match(src,/const point = v => v \? coord\(chart\.x\(v\.time\),chart\.y\(v\.price\)/);
 assert.doesNotMatch(src,/Math\.random\(/);
});
test('chart view can hide right panel without altering practice or quote gates',async () => {
 const src=await read('./BotWorkspace.js'), css=await read('./nautilus.css');
 assert.match(src,/updateLayout\(old => \(\{ sidebarOpen: !old\.sidebarOpen \}\)\)/);
 assert.match(src,/nw-sidebar-collapsed/);
 assert.match(src,/onBuyPractice=\{onBuyPractice\}/);
 assert.match(css,/\.nw-cockpit\.nw-sidebar-collapsed \.nw-sidebar\s*\{\s*display:\s*none;/);
 assert.match(css,/prefers-reduced-motion:\s*no-preference/);
});
