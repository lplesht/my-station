// One-off probe (run on a GitHub runner): which Stride queries return live rail data fast enough for a phone.
const fs = require('fs');
const B = 'https://open-bus-stride-api.hasadna.org.il';
global.eval(fs.readFileSync('timetable.js', 'utf8').replace('const TIMETABLE', 'global.TIMETABLE'));
global.eval(fs.readFileSync('stations.js', 'utf8').replace('const STATIONS', 'global.STATIONS'));
async function get(url) {
  const t = Date.now();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const body = await r.text();
    console.log(`${r.status} ${Date.now() - t} ms  ${url.slice(B.length)}\n  ${body.slice(0, 700)}\n`);
    return JSON.parse(body);
  } catch (e) { console.log(`FAIL ${Date.now() - t} ms  ${url.slice(B.length)}  ${e.message}\n`); return null; }
}
(async () => {
  const spec = await (await fetch(B + '/openapi.json')).json();
  for (const p of ['/siri_rides/list', '/siri_vehicle_locations/list', '/siri_ride_stops/list'])
    console.log(p, (spec.paths[p]?.get?.parameters || []).map(x => x.name).join(' '), '\n');
  // trains running now (Israel time)
  const il = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jerusalem' }));
  const k = il.getFullYear() * 10000 + (il.getMonth() + 1) * 100 + il.getDate(), wd = il.getDay(), m = il.getHours() * 60 + il.getMinutes();
  const now = [];
  TIMETABLE.forEach(s => { if (s.f <= k && k <= s.u && s.d[wd] === '1') s.t.forEach(t => { const a = t[1][0][1], z = t[1].at(-1)[1]; if (a + 15 < m && m < z - 10) now.push(t[0]); }); });
  console.log('running now:', now.length, now.slice(0, 8).join(' '));
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z/, 'Z');
  const from = iso(Date.now() - 15 * 60000), dayStart = iso(Date.now() - 4 * 3600000);
  for (const n of now.slice(0, 3)) {
    await get(`${B}/siri_rides/list?vehicle_refs=${n}&scheduled_start_time_from=${dayStart}&limit=3`);
    await get(`${B}/siri_rides/list?siri_route__operator_refs=2&vehicle_refs=${n}&scheduled_start_time_from=${dayStart}&limit=3`);
    await get(`${B}/siri_vehicle_locations/list?siri_rides__vehicle_ref=${n}&recorded_at_time_from=${from}&limit=3&order_by=recorded_at_time%20desc`);
    await get(`${B}/siri_vehicle_locations/list?siri_ride__vehicle_refs=${n}&recorded_at_time_from=${from}&limit=3&order_by=recorded_at_time%20desc`);
  }
})();
