"""Haalt de day-ahead prijzen op en schrijft data/prices-<zone>.json.

Draait uurlijks in GitHub Actions (zie .github/workflows/prices.yml), zodat de app
als statische site werkt zonder eigen server (Energy-Charts laat geen browseraanroepen toe).
Het bestand bevat bewust geen tijdstempel: zonder nieuwe prijzen verandert er niets,
dus er komt ook geen nieuwe commit.
"""
import json
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path

ZONES = ["BE", "NL", "DE-LU", "FR"]
UPSTREAM = "https://api.energy-charts.info/price"
OUT = Path(__file__).resolve().parent.parent / "data"


def get(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "EnergyAdvisor/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:  # nosec B310 - vaste https-host
        data = json.loads(resp.read().decode("utf-8"))
    if not data.get("price") or len(data["price"]) != len(data["unix_seconds"]):
        raise ValueError("lege of ongeldige prijsdata")
    return data


def fetch(zone: str) -> dict:
    start = date.today() - timedelta(days=1)
    end = date.today() + timedelta(days=2)
    url = f"{UPSTREAM}?bzn={zone}&start={start}&end={end}"
    last: Exception | None = None
    for attempt in range(3):
        try:
            return get(url)
        except (urllib.error.URLError, TimeoutError, ValueError, OSError) as e:
            last = e
            time.sleep(5 * (attempt + 1))
    raise last or RuntimeError("onbekende fout")


def main() -> int:
    OUT.mkdir(exist_ok=True)
    ok = 0
    for zone in ZONES:
        try:
            d = fetch(zone)
        except (urllib.error.URLError, TimeoutError, ValueError, OSError, RuntimeError) as e:
            print(f"{zone}: mislukt ({e}); vorig bestand blijft staan", file=sys.stderr)
            continue
        slim = {"zone": zone, "unit": d.get("unit"), "unix_seconds": d["unix_seconds"], "price": d["price"]}
        (OUT / f"prices-{zone}.json").write_text(json.dumps(slim, separators=(",", ":")), encoding="utf-8")
        print(f"{zone}: {len(d['price'])} waarden")
        ok += 1
        time.sleep(3)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
