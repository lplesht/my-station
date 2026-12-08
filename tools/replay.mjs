// Replays a trip recording (exported from the app: info › "שלח הקלטה") through the current app in a headless
// browser, with the recorded GPS fixes at their recorded times, and prints what the app shows now next to what
// it showed during the trip. Marks ("● REC" taps) are highlighted.
//
//   node tools/replay.mjs recording.json [--all] [--from HH:MM] [--to HH:MM]
//
// Needs Playwright with Chromium (PLAYWRIGHT=/path/to/playwright/index.mjs if it is not importable as 'playwright').
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && !/^\d\d?:\d\d$/.test(a));
if (!file) { console.error('usage: node tools/replay.mjs recording.json [--all] [--ident] [--from HH:MM] [--to HH:MM]'); process.exit(1); }
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const ALL = args.includes('--all'), IDENT = args.includes('--ident');   // --ident: also the top train candidates and direction
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const log = (data.log || data).slice().sort((a, b) => a.t - b.t);
// the app and these times run on Israel time, as on the phone (the timetable depends on it)
const TZ = 'Asia/Jerusalem';
const il = (t) => new Date(t).toLocaleTimeString('en-GB', { timeZone: TZ, hour12: false });
const hm = (t) => { const [h, m] = il(t).split(':').map(Number); return h * 60 + m; };
const lim = (s) => { if (!s) return null; const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const from = lim(opt('--from')), to = lim(opt('--to'));
const fixes = log.filter((x) => !x.e && x.la != null && (from == null || hm(x.t) >= from) && (to == null || hm(x.t) <= to));
if (!fixes.length) { console.error('no fixes in range'); process.exit(1); }
const marks = log.filter((x) => x.e === 'mark');
// app hidden/shown on the phone: replayed as visibility changes, since coming back resets what the app knew
const vis = log.filter((x) => (x.e === 'stop' || x.e === 'start') && x.t >= fixes[0].t && x.t <= fixes.at(-1).t);
const clock = (t) => il(t).slice(0, 8);
console.log(`recording ${data.app || '?'}  ${fixes.length} fixes  ${clock(fixes[0].t)}–${clock(fixes.at(-1).t)}  marks: ${marks.map((m) => clock(m.t)).join(' ') || 'none'}`);

const b = await chromium.launch();
const ctx = await b.newContext({ timezoneId: TZ, geolocation: { latitude: fixes[0].la, longitude: fixes[0].lo, accuracy: fixes[0].a }, permissions: ['geolocation'] });
await ctx.route('https://open-bus-stride-api.hasadna.org.il/**', (r) => r.abort());   // offline: replay is about position
await ctx.route('https://replay.local/**', (r) => {
  const rel = new URL(r.request().url()).pathname.replace(/^\/+/, '') || 'index.html';
  const f = path.join(root, rel);
  if (!f.startsWith(root) || !fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
  r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: rel.endsWith('.html') ? 'text/html' : rel.endsWith('.js') ? 'text/javascript' : undefined });
});
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await p.addInitScript(() => {
  let hidden = false;
  Object.defineProperty(document, 'hidden', { get: () => hidden });
  window.__vis = (h) => { if (h !== hidden) { hidden = h; document.dispatchEvent(new Event('visibilitychange')); } };
  try { localStorage.setItem('dbg', '1'); localStorage.setItem('recOn', '0'); } catch (e) {} });
await p.clock.install({ time: fixes[0].t - 1000 });
await p.goto('https://replay.local/index.html');

let vi = 0, prevNow = '', prevThen = '', prevStrip = '', mi = 0, diff = 0;
for (let i = 0; i < fixes.length; i++) {
  const x = fixes[i];
  while (vi < vis.length && vis[vi].t <= x.t) { await p.evaluate((h) => window.__vis(h), vis[vi].e === 'stop'); vi++; }
  await ctx.setGeolocation({ latitude: x.la, longitude: x.lo, accuracy: x.a, ...(x.v != null ? { speed: x.v } : {}), ...(x.h != null ? { heading: x.h } : {}) });
  const gap = Math.max(1, (i + 1 < fixes.length ? fixes[i + 1].t : x.t + 1000) - x.t);
  // long gaps (the app was in the background): jump over them instead of running every timer in between
  if (gap > 60000) { await p.clock.runFor(1000); await p.clock.fastForward(gap - 1000); } else await p.clock.runFor(gap);
  const now = ((await p.textContent('#kicker')).trim() + ' ' + (await p.textContent('#name')).trim()).trim();
  const then = ((x.k || '') + ' ' + (x.n || '')).trim();
  const note = (await p.textContent('#note')).split('\n')[0];
  // the route strip, right to left as drawn (behind → ahead), or '-' when hidden
  const strip = await p.evaluate(() => { const el = document.getElementById('strip'); if (el.hasAttribute('hidden')) return '-';
    return [...el.querySelectorAll('circle.node')].sort((a, b) => b.getAttribute('cx') - a.getAttribute('cx'))
      .map((c) => { let t = c.nextElementSibling, s = ''; while (t && t.tagName === 'text') { s += (s ? ' ' : '') + t.textContent; t = t.nextElementSibling; } return s; }).join(' › '); });
  const ident = IDENT ? ' {' + (await p.evaluate(() => document.getElementById('dbg').textContent.split('--\n')[0].split('\n').filter((l) => /^(train|direction|track|station)/.test(l) || / track#/.test(l)).join(' / '))) + '}' : '';
  let mark = '';
  while (mi < marks.length && marks[mi].t <= x.t) { mark += '  ◀◀ MARK ' + clock(marks[mi].t); mi++; }
  if (now !== then) diff++;
  if (ALL || mark || now !== prevNow || then !== prevThen || strip !== prevStrip) {
    console.log(`${clock(x.t)} ±${String(x.a).padStart(4)}m ${x.v == null ? '   -' : String(Math.round(x.v * 3.6)).padStart(4)}km/h  then: ${then.padEnd(38)} now: ${now}${now === then ? '' : '  ≠'}   [${x.g || ''} → ${(await p.evaluate(() => (document.getElementById('dbg').textContent.split('--\n')[1] || '').split('\n')[0].split('  ')[3] || ''))}] ${note}  strip: ${strip}${ident}${mark}`);
  }
  prevNow = now; prevThen = then; prevStrip = strip;
}
while (mi < marks.length) { console.log(`◀◀ MARK ${clock(marks[mi].t)} (after the last fix), shown: ${marks[mi].k || ''} ${marks[mi].n || ''}`); mi++; }
console.log(`\n${diff} of ${fixes.length} fixes show something different now than during the trip`);
await b.close();
