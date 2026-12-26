#!/usr/bin/env python3
"""Build a bounded, source-attributed UN Comtrade public-preview snapshot.

The public preview endpoint is free and keyless, but capped at 500 rows per
request. This is a strategic trade overview, not a complete customs manifest.
"""
import json, os, time, urllib.parse, urllib.request, urllib.error
from datetime import datetime, timezone
from pathlib import Path

BASE = "https://comtradeapi.un.org/public/v1/preview/C/A/HS"
REPORTERS = [
    ("842", "United States"), ("156", "China"), ("276", "Germany"),
    ("392", "Japan"), ("826", "United Kingdom"), ("124", "Canada"),
    ("356", "India"), ("410", "Republic of Korea"), ("36", "Australia"),
    ("76", "Brazil"),
]
YEARS = [2023, 2024, 2025]
rows, failures = [], []
retrieved = datetime.now(timezone.utc).isoformat()

def fetch(reporter, year):
    params = urllib.parse.urlencode({
        "reporterCode": reporter, "period": str(year),
        "partnerCode": "all", "cmdCode": "TOTAL",
        "flowCode": "M,X", "includeDesc": "true",
    })
    url = BASE + "?" + params
    last = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": "Black Sheep Patriot Media Global Investigative Atlas contact @Bigrooster32",
                "Accept": "application/json",
            })
            with urllib.request.urlopen(req, timeout=45) as response:
                payload = json.load(response)
            return url, payload
        except Exception as exc:
            last = str(exc)
            if attempt < 3:
                time.sleep(2 ** attempt)
    raise RuntimeError(last or "unknown request error")

for reporter, label in REPORTERS:
    for year in YEARS:
        try:
            url, payload = fetch(reporter, year)
            if payload.get("data") is None:
                raise RuntimeError("Provider response has no data array")
            for item in payload["data"]:
                item["_queryUrl"] = url
                item["_reporterLabel"] = label
                rows.append(item)
            print(f"{label} {year}: {len(payload['data'])} rows")
        except Exception as exc:
            failures.append({"reporterCode": reporter, "reporter": label, "year": year, "error": str(exc)})
            print(f"FAILED {label} {year}: {exc}")
        time.sleep(1.15)

snapshot = {
    "schemaVersion": 1,
    "source": "UN Comtrade public preview API",
    "sourceUrl": "https://comtrade.un.org/en/api-docs",
    "endpoint": BASE,
    "retrievedAt": retrieved,
    "coverage": {
        "reporters": [{"code": c, "name": n} for c, n in REPORTERS],
        "years": YEARS,
        "classification": "HS",
        "commodity": "TOTAL (all goods)",
        "partners": "Partner-level preview rows, up to 500 per reporter-year query",
        "flows": ["M", "X"],
        "limit": "Public preview is limited to 500 records per request; this is a selected-country sample, not a complete global trade census.",
    },
    "recordCount": len(rows),
    "failedQueries": failures,
    "data": rows,
}
Path("data").mkdir(exist_ok=True)
Path("data/uncomtrade-trade-snapshot.json").write_text(json.dumps(snapshot, separators=(",", ":")) + "\n")
print(f"Saved {len(rows)} records; {len(failures)} failed queries")
if not rows:
    raise SystemExit("No UN Comtrade records returned; refusing to publish an empty snapshot")
