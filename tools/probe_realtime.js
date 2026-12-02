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
  const to = iso(Date.now() + 60000);
  for (const n of now.slice(0, 4)) {
    const rides = await get(`${B}/siri_rides/list?siri_route__operator_refs=2&vehicle_refs=${n}&scheduled_start_time_from=${dayStart}&limit=3`);
    if (!rides || !rides.length) continue;
    const id = rides[0].id;
    const a = await get(`${B}/siri_vehicle_locations/list?siri_rides__ids=${id}&recorded_at_time_from=${from}&recorded_at_time_to=${to}&order_by=recorded_at_time%20desc&limit=3`);
    if (a && a.length) console.log(`  train ${n}: newest location is ${Math.round((Date.now() - Date.parse(a[0].recorded_at_time)) / 1000)} s old, lat ${a[0].lat} lon ${a[0].lon} v ${a[0].velocity}\n`);
    await get(`${B}/siri_vehicle_locations/list?siri_ride__vehicle_ref=${n}&siri_routes__operator_ref=2&recorded_at_time_from=${from}&recorded_at_time_to=${to}&order_by=recorded_at_time%20desc&limit=2`);
    await get(`${B}/siri_ride_stops/list?siri_ride_ids=${id}&limit=40`);
  }
})();
