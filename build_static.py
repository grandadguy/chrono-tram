#!/usr/bin/env python3
"""Génère tram_polyclinique.json : instantané compact des horaires tram à
l'arrêt Polyclinique (Reims), embarqué dans la page GitHub Pages.

Usage :
  python build_static.py                # utilise data/gtfs.zip en cache
  python build_static.py --download     # télécharge le GTFS à jour d'abord
"""
import csv
import datetime as dt
import io
import json
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

GTFS_URL = "https://transport.data.gouv.fr/resources/80594/download"
HERE = Path(__file__).parent
TRAM_ROUTE_ID = "TRAM"
STOP_IDS = {193, 194}          # quais tram de Polyclinique : 193 sud, 194 nord

HEADSIGN_LABELS = {
    "HOPITAL DEBRE": "Hôpital Debré",
    "GARE CHAMP. TGV": "Gare Champagne TGV",
    "NEUFCHATEL": "Neufchâtel",
    "LEON BLUM": "Léon Blum",
}


def label(h):
    return HEADSIGN_LABELS.get(h.strip().upper(), h.title())


def hms_to_sec(hms):
    h, m, s = (int(x) for x in hms.split(":"))
    return h * 3600 + m * 60 + s


def read_zip(path):
    zf = zipfile.ZipFile(path)
    names = {n.lower(): n for n in zf.namelist()}

    def rows(name):
        with zf.open(names[name]) as f:
            yield from csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig"))

    return rows


def main():
    zip_path = HERE / "data" / "gtfs.zip"
    if "--download" in sys.argv or not zip_path.exists():
        zip_path.parent.mkdir(exist_ok=True)
        print("téléchargement du GTFS…")
        req = urllib.request.Request(GTFS_URL, headers={"User-Agent": "chrono-tram/1.0"})
        zip_path.write_bytes(urllib.request.urlopen(req, timeout=120).read())

    rows = read_zip(zip_path)

    # trips du tram + services utilisés
    trips, used_services = {}, set()
    for r in rows("trips.txt"):
        if r["route_id"] == TRAM_ROUTE_ID:
            trips[r["trip_id"]] = {
                "s": r["service_id"],
                "h": r.get("trip_headsign", ""),
                "d": int(r.get("direction_id") or 0),
            }
            used_services.add(r["service_id"])

    # stop_times aux quais Polyclinique
    stops = {str(s): [] for s in STOP_IDS}
    for r in rows("stop_times.txt"):
        sid = r["stop_id"]
        if sid.isdigit() and int(sid) in STOP_IDS and r["trip_id"] in trips:
            stops[sid].append([hms_to_sec(r["departure_time"]), r["trip_id"], int(r["stop_sequence"])])
    for s in stops:
        stops[s].sort()

    # libellé par quai : direction dominante + headsign dominant
    quays = {}
    for sid, entries in stops.items():
        if not entries:
            continue
        dir_counts, head_counts = {}, {}
        for _, tid, _ in entries:
            t = trips[tid]
            dir_counts[t["d"]] = dir_counts.get(t["d"], 0) + 1
        dom_dir = max(dir_counts, key=dir_counts.get)
        for _, tid, _ in entries:
            t = trips[tid]
            if t["d"] == dom_dir:
                head_counts[t["h"]] = head_counts.get(t["h"], 0) + 1
        quays[sid] = {"dir": dom_dir, "label": label(max(head_counts, key=head_counts.get))}

    # ne garder que les trips qui desservent l'arrêt (allège le JSON)
    used_trips = {tid for entries in stops.values() for _, tid, _ in entries}
    trips = {tid: t for tid, t in trips.items() if tid in used_trips}

    # calendrier (services utilisés seulement) + exceptions
    day_names = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    services = {}
    for r in rows("calendar.txt"):
        if r["service_id"] in used_services:
            services[r["service_id"]] = {
                # jours au format Date.getDay() JS (0 = dimanche … 6 = samedi)
                "days": [0 if i == 6 else i + 1 for i, d in enumerate(day_names)
                         if r.get(d, "0") == "1"],
                "start": r["start_date"],
                "end": r["end_date"],
            }
    exceptions = []
    if "calendar_dates.txt" in {n.lower() for n in zipfile.ZipFile(zip_path).namelist()}:
        for r in rows("calendar_dates.txt"):
            if r["service_id"] in used_services:
                exceptions.append([r["service_id"], r["date"], int(r["exception_type"])])

    validity = None
    rows_info = list(rows("feed_info.txt"))
    if rows_info:
        validity = {"start": rows_info[0].get("feed_start_date", ""),
                    "end": rows_info[0].get("feed_end_date", "")}

    out = {
        "generated": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "validity": validity,
        "services": services,
        "exceptions": exceptions,
        "trips": trips,
        "quays": quays,
        "stops": stops,
    }
    dest = HERE / "tram_polyclinique.json"
    dest.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    n = sum(len(v) for v in stops.values())
    print(f"OK : {dest.name} — {n} passages, {len(services)} services, "
          f"{dest.stat().st_size // 1024} Ko, validité {validity}")


if __name__ == "__main__":
    main()
