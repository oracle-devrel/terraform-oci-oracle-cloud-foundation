import csv
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
 
SOURCE = "oracle-devrel/terraform-oci-oracle-cloud-foundation"
OUTPUT = Path(os.environ["OUT_FILE"])
FIELDS = ("date", "views", "unique_views", "clones", "unique_clones")
 
 
def fetch(metric):
    url = f"https://api.github.com/repos/{SOURCE}/traffic/{metric}?per=day"
    request = Request(url, headers={
        "Accept": "application/vnd.github+json",
        "Authorization": f'Bearer {os.environ["TRAFFIC_READ_TOKEN"]}',
        "X-GitHub-Api-Version": "2026-03-10",
    })
    try:
        with urlopen(request, timeout=30) as response:
            return json.load(response)[metric]
    except HTTPError as error:
        raise SystemExit(f"Traffic API {metric}: HTTP {error.code}") from None
 
 
views, clones = fetch("views"), fetch("clones")
today = datetime.now(timezone.utc).date().isoformat()
rows = {}
if OUTPUT.exists():
    with OUTPUT.open(encoding="utf-8", newline="") as file:
        rows = {row["date"]: row for row in csv.DictReader(file)}
 
for records, total, unique in (
    (views, "views", "unique_views"),
    (clones, "clones", "unique_clones"),
):
    for item in records:
        day = item["timestamp"][:10]
        if day < today:
            row = rows.setdefault(day, {"date": day})
            row[total], row[unique] = item["count"], item["uniques"]
 
temp = OUTPUT.with_suffix(".csv.tmp")
with temp.open("w", encoding="utf-8", newline="") as file:
    writer = csv.DictWriter(file, fieldnames=FIELDS)
    writer.writeheader()
    writer.writerows(rows[day] for day in sorted(rows))
temp.replace(OUTPUT)
