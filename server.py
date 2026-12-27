"""Statische server voor de Energie Adviseur, met een proxy voor de day-ahead prijzen.

Energy-Charts staat geen aanroepen vanuit andere websites toe (CORS), dus de browser
vraagt de prijzen aan deze server (/api/price) en die haalt ze server-side op.
"""
import argparse
import json
import re
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

UPSTREAM = "https://api.energy-charts.info/price"
ZONES = {"BE", "NL", "DE-LU", "FR"}
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
CACHE_SECONDS = 600
ATTEMPT_TIMEOUT = 6
CACHE_FILE = Path(__file__).with_name("price_cache.json")
_cache: dict[str, tuple[float, str]] = {}


def _load_disk_cache() -> None:
    try:
        for k, (t, body) in json.loads(CACHE_FILE.read_text(encoding="utf-8")).items():
            _cache[k] = (t, body)
    except (OSError, ValueError):
        pass


def _save_disk_cache() -> None:
    try:
        CACHE_FILE.write_text(json.dumps(_cache), encoding="utf-8")
    except OSError:
        pass


def _get(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "EnergyAdvisor/1.0"})
    with urllib.request.urlopen(req, timeout=ATTEMPT_TIMEOUT) as resp:  # nosec B310 - vaste https-host
        body = resp.read().decode("utf-8")
    if not json.loads(body).get("price"):
        raise ValueError("lege prijsdata")
    return body


def fetch_prices(zone: str, start: str, end: str) -> str:
    key = f"{zone}|{start}|{end}"
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < CACHE_SECONDS:
        return hit[1]

    # Vol bereik (ook morgen), dan nog eens, dan enkel vandaag (zonder datums).
    urls = [f"{UPSTREAM}?bzn={zone}&start={start}&end={end}"] * 2 + [f"{UPSTREAM}?bzn={zone}"]
    last: Exception | None = None
    for i, url in enumerate(urls):
        try:
            body = _get(url)
            _cache[key] = (time.time(), body)
            _save_disk_cache()
            return body
        except (urllib.error.URLError, TimeoutError, ValueError, OSError) as e:
            last = e
            if i == 0:
                time.sleep(1)
    if hit:  # liever oudere prijzen dan niets
        return hit[1]
    raise last or RuntimeError("geen prijsdata")


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self) -> None:
        url = urlparse(self.path)
        if url.path == "/api/price":
            self.proxy_price(parse_qs(url.query))
        else:
            super().do_GET()

    def proxy_price(self, q: dict[str, list[str]]) -> None:
        zone = q.get("bzn", ["BE"])[0]
        start = q.get("start", [""])[0]
        end = q.get("end", [""])[0]
        if zone not in ZONES or not DATE.match(start) or not DATE.match(end):
            return self.reply(400, json.dumps({"error": "ongeldige parameters"}).encode())
        try:
            self.reply(200, fetch_prices(zone, start, end).encode("utf-8"))
        except (urllib.error.URLError, TimeoutError, ValueError, OSError, RuntimeError) as e:
            self.reply(502, json.dumps({"error": str(e)}).encode())

    def reply(self, code: int, body: bytes) -> None:
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--bind", default="0.0.0.0")  # nosec B104 - bewust bereikbaar voor tablet in lokaal netwerk
    a = ap.parse_args()
    _load_disk_cache()
    print(f"Energie Adviseur: http://localhost:{a.port}  (Ctrl+C om te stoppen)")
    ThreadingHTTPServer((a.bind, a.port), Handler).serve_forever()
