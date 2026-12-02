#!/usr/bin/env python3
"""One-off exploration: can the rail timetable (GTFS) identify which train a rider is on?

Prints facts only (no files are written): trip fields, calendars, how many trains pass a station at a
given time, how ambiguous "station + time + direction" is, and how big a compact offline timetable is.
"""
import collections, csv, io, json, statistics, sys, urllib.request, zipfile, gzip
from pathlib import Path

URL = "https://gtfs.mot.gov.il/gtfsfiles/israel-public-transportation.zip"
RAIL = ("רכבת ישראל", "israel railways")


def rows(zf, name):
    with zf.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig"))


def secs(t):
    h, m, s = (int(x) for x in t.split(":"))
    return h * 3600 + m * 60 + s


def main():
    path = Path("gtfs.zip")
    if not path.exists():
        urllib.request.urlretrieve(URL, path)
    zf = zipfile.ZipFile(path)
    print("files:", sorted(zf.namelist()))
    agencies = {a["agency_id"] for a in rows(zf, "agency.txt") if a["agency_name"].strip().lower() in RAIL}
    routes = {r["route_id"]: r for r in rows(zf, "routes.txt")
              if r.get("route_type", "").strip() == "2" or r.get("agency_id") in agencies}
    print("rail routes:", len(routes), "columns:", list(next(iter(routes.values()))))
    for r in list(routes.values())[:4]:
        print("  route sample:", {k: r[k] for k in r if k in ("route_id", "route_short_name", "route_long_name", "route_desc")})
    trips = {}
    cols = []
    for t in rows(zf, "trips.txt"):
        cols = list(t)
        if t["route_id"] in routes:
            trips[t["trip_id"]] = t
    print("rail trips:", len(trips), "trips.txt columns:", cols)
    for t in list(trips.values())[:6]:
        print("  trip sample:", {k: t[k] for k in t if k in ("trip_id", "trip_short_name", "direction_id", "service_id", "trip_headsign")})
    heads = collections.Counter(t.get("trip_headsign", "") for t in trips.values())
    print("distinct trip_headsign:", len(heads), "most common:", heads.most_common(6))
    shorts = {t.get("trip_short_name", "") for t in trips.values()}
    print("distinct trip_short_name:", len(shorts), "e.g.", sorted(shorts)[:8])

    # calendars
    cal = {c["service_id"]: c for c in rows(zf, "calendar.txt")} if "calendar.txt" in zf.namelist() else {}
    used = collections.Counter(t["service_id"] for t in trips.values())
    print("service_ids used by rail:", len(used))
    for sid, n in used.most_common(8):
        c = cal.get(sid, {})
        days = "".join(str(c.get(d, "?")) for d in ("sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"))
        print(f"  service {sid}: {n} trips, days(Sun..Sat)={days}, {c.get('start_date')}..{c.get('end_date')}")
    cd = collections.Counter()
    if "calendar_dates.txt" in zf.namelist():
        for r in rows(zf, "calendar_dates.txt"):
            if r["service_id"] in used:
                cd[r["exception_type"]] += 1
    print("calendar_dates exceptions touching rail services (1=added,2=removed):", dict(cd))
    if "feed_info.txt" in zf.namelist():
        print("feed_info:", next(rows(zf, "feed_info.txt")))

    # stop_times for rail trips
    stops = {s["stop_id"]: s for s in rows(zf, "stops.txt")}
    st = collections.defaultdict(list)
    cols_st = []
    for r in rows(zf, "stop_times.txt"):
        if r["trip_id"] in trips:
            cols_st = list(r)
            st[r["trip_id"]].append((int(float(r["stop_sequence"])), r["stop_id"], r["arrival_time"], r["departure_time"]))
    print("stop_times columns:", cols_st, " rail stop_times rows:", sum(len(v) for v in st.values()))
    for tid in list(st)[:1]:
        print("  one trip:", trips[tid].get("trip_short_name"), [(s[1], s[2]) for s in sorted(st[tid])][:6], "...")

    # trips running on a typical Monday = union of every service whose calendar includes Monday
    active = {sid for sid, c in cal.items() if c.get("monday") == "1" and sid in used}
    day_trips = [tid for tid, t in trips.items() if t["service_id"] in active]
    print(f"\nMonday: {len(active)} services, {len(day_trips)} trips")
    pat = collections.Counter()
    seqs = {}
    for tid in day_trips:
        s = sorted(st[tid])
        seqs[tid] = [(stops[x[1]]["stop_name"], secs(x[3] or x[2])) for x in s]
        pat[(seqs[tid][0][0], seqs[tid][-1][0])] += 1
    print("origin->terminus pairs that day:", len(pat))
    for (a, b), n in pat.most_common(10):
        print(f"  {a} -> {b}: {n}")
    print("stops per trip: min/median/max =", min(len(v) for v in seqs.values()), statistics.median(len(v) for v in seqs.values()), max(len(v) for v in seqs.values()))

    by_station = collections.defaultdict(list)
    for tid, seq in seqs.items():
        for i, (name, t) in enumerate(seq):
            nxt = seq[i + 1][0] if i + 1 < len(seq) else None
            by_station[name].append((t, nxt, tid))
    for tol in (2, 4, 8):
        counts = []
        for name, lst in by_station.items():
            for minute in range(6 * 60, 23 * 60, 5):
                c = [x for x in lst if abs(x[0] - minute * 60) <= tol * 60]
                groups = collections.Counter(x[1] for x in c)
                counts.extend(groups.values())
        print(f"\ntrains at a station within +-{tol} min heading to the same next stop: median {statistics.median(counts)}, "
              f"exactly 1: {sum(1 for c in counts if c == 1) / len(counts):.0%}, <=2: {sum(1 for c in counts if c <= 2) / len(counts):.0%}")
    for key in ("אשקלון", "יבנה מערב", "לוד"):
        nm = [n for n in by_station if key in n]
        if nm:
            print(f"\ntrains at {nm[0]} 07:00-09:00 (time, next stop, trip_headsign):")
            for t, nxt, tid in sorted(by_station[nm[0]], key=lambda x: x[0]):
                if 7 * 3600 <= t <= 9 * 3600:
                    print(f"  {t // 3600:02d}:{t % 3600 // 60:02d} -> {nxt}  [{trips[tid].get('trip_headsign')}]")

    # compact offline size: per service day, trips as [short_name, [[stationIdx, minutes],...]]
    names = sorted({stops[x[1]]["stop_name"] for v in st.values() for x in v})
    idx = {n: i for i, n in enumerate(names)}
    compact = {}
    for tid, t in trips.items():
        s = sorted(st[tid])
        compact.setdefault(t["service_id"], []).append(
            [t.get("trip_short_name", ""), [[idx[stops[x[1]]["stop_name"]], secs(x[3] or x[2]) // 60] for x in s]])
    raw = json.dumps(compact, separators=(",", ":")).encode()
    print(f"\ncompact timetable JSON: {len(raw) / 1024:.0f} KB, gzip {len(gzip.compress(raw)) / 1024:.0f} KB, services {len(compact)}")
    only_wk = {sid: v for sid, v in compact.items() if used[sid] >= 20}
    raw2 = json.dumps(only_wk, separators=(",", ":")).encode()
    print(f"  services with >=20 trips only: {len(only_wk)}, {len(raw2) / 1024:.0f} KB, gzip {len(gzip.compress(raw2)) / 1024:.0f} KB")


if __name__ == "__main__":
    main()
