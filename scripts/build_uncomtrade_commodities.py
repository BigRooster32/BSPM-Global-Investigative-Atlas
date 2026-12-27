#!/usr/bin/env python3
"""Build a bounded UN Comtrade strategic-commodity partner snapshot.

Uses the keyless public preview endpoint. One HS chapter and one year per
request, with both imports and exports. This is selected partner-level data,
not a complete customs manifest or shipment tracker.
"""
import json, time, urllib.parse, urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE = "https://comtradeapi.un.org/public/v1/preview/C/A/HS"
REPORTERS = [
    ("842", "United States"), ("156", "China"), ("276", "Germany"),
    ("392", "Japan"), ("826", "United Kingdom"), ("699", "India"),
]
YEAR = 2024
COMMODITIES = [
    ("27", "Mineral fuels, oils and related products"),
    ("26", "Ores, slag and ash"),
    ("72", "Iron and steel"),
    ("84", "Machinery and mechanical appliances"),
    ("85", "Electrical machinery and equipment"),
    ("30", "Pharmaceutical products"),
]
rows, failures = [], []
retrieved = datetime.now(timezone.utc).isoformat()

def fetch(reporter, commodity):
    params = urllib.parse.urlencode({
        "reportercode": reporter, "period": str(YEAR),
        "cmdCode": commodity, "flowCode": "M,X", "maxRecords": "500",
        "includeDesc": "true",
    })
    url = BASE + "?" + params
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": "Black Sheep Patriot Media Global Investigative Atlas contact @Bigrooster32",
                "Accept": "application/json",
            })
            with urllib.request.urlopen(req, timeout=20) as response:
                payload = json.load(response)
            if payload.get("data") is None:
                raise RuntimeError("Provider response has no data array")
            return url, payload
        except Exception as exc:
            last = str(exc)
            if attempt < 2:
                time.sleep(2 ** attempt)
    raise RuntimeError(last or "unknown request error")

for reporter, reporter_name in REPORTERS:
    for code, commodity_name in COMMODITIES:
        try:
            url, payload = fetch(reporter, code)
            for item in payload["data"]:
                item["_queryUrl"] = url
                item["_reporterLabel"] = reporter_name
                item["_commodityLabel"] = commodity_name
                rows.append(item)
            print(f"{reporter_name} · {commodity_name}: {len(payload['data'])} rows")
        except Exception as exc:
            failures.append({
                "reporterCode": reporter, "reporter": reporter_name,
                "commodityCode": code, "commodity": commodity_name,
                "year": YEAR, "error": str(exc),
            })
            print(f"FAILED {reporter_name} · {commodity_name}: {exc}")
        time.sleep(1.35)

snapshot = {
    "schemaVersion": 1,
    "source": "UN Comtrade public preview API",
    "sourceUrl": "https://comtrade.un.org/en/api-docs",
    "endpoint": BASE,
    "retrievedAt": retrieved,
    "coverage": {
        "reporters": [{"code": c, "name": n} for c, n in REPORTERS],
        "years": [YEAR],
        "classification": "HS chapter-level aggregates",
        "commodities": [{"code": c, "name": n} for c, n in COMMODITIES],
        "partners": "Partner-level rows returned by UN Comtrade; partnerCode omitted to request all partners",
        "flows": ["M", "X"],
        "limit": "Public preview is capped at 500 records per reporter/chapter query. Missing partners beyond the preview cap may not appear; this is not a complete global trade census.",
    },
    "recordCount": len(rows),
    "failedQueries": failures,
    "data": rows,
}
Path("data").mkdir(exist_ok=True)
Path("data/uncomtrade-commodity-snapshot.json").write_text(json.dumps(snapshot, separators=(",", ":")) + "\n")
print(f"Saved {len(rows)} commodity records; {len(failures)} failed queries")
if not rows:
    raise SystemExit("No UN Comtrade commodity records returned; refusing to publish an empty snapshot")
