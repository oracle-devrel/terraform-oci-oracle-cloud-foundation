import csv
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

SOURCE = "oracle-devrel/terraform-oci-oracle-cloud-foundation"
FIELDS = (
    "date",
    "views",
    "unique_views",
    "clones",
    "unique_clones",
    "traffic_snapshot_at_utc",
    "views_14d",
    "unique_views_14d",
    "clones_14d",
    "unique_clones_14d",
    "referring_sites_14d_json",
    "popular_content_14d_json",
)


def fetch(endpoint, token):
    url = f"https://api.github.com/repos/{SOURCE}/traffic/{endpoint}"
    request = Request(url, headers={
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": "2026-03-10",
    })
    try:
        with urlopen(request, timeout=30) as response:
            return json.load(response)
    except HTTPError as error:
        raise SystemExit(f"Traffic API {endpoint}: HTTP {error.code}") from None
    except (URLError, TimeoutError):
        raise SystemExit(f"Traffic API {endpoint}: connection failed or timed out") from None


def archive_traffic(output, token):
    captured_at = datetime.now(timezone.utc)
    today = captured_at.date().isoformat()
    snapshot_day = (captured_at.date() - timedelta(days=1)).isoformat()

    views = fetch("views?per=day", token)
    clones = fetch("clones?per=day", token)
    referrers = fetch("popular/referrers", token)
    paths = fetch("popular/paths", token)
    if not isinstance(referrers, list) or not isinstance(paths, list):
        raise SystemExit("Expected lists from the referrers and popular paths APIs")

    rows = {}
    if output.exists():
        with output.open(encoding="utf-8", newline="") as file:
            rows = {row["date"]: row for row in csv.DictReader(file)}

    for records, total, unique in (
        (views["views"], "views", "unique_views"),
        (clones["clones"], "clones", "unique_clones"),
    ):
        for item in records:
            day = item["timestamp"][:10]
            if day < today:
                row = rows.setdefault(day, {"date": day})
                row[total], row[unique] = item["count"], item["uniques"]

    # The rolling figures are captured this run and stored beside the previous
    # UTC day's daily figures. The snapshot timestamp identifies the capture.
    snapshot = rows.setdefault(snapshot_day, {"date": snapshot_day})
    snapshot.update({
        "traffic_snapshot_at_utc": captured_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "views_14d": views["count"],
        "unique_views_14d": views["uniques"],
        "clones_14d": clones["count"],
        "unique_clones_14d": clones["uniques"],
        "referring_sites_14d_json": json.dumps(referrers, separators=(",", ":")),
        "popular_content_14d_json": json.dumps(paths, separators=(",", ":")),
    })

    temp = output.with_suffix(".csv.tmp")
    with temp.open("w", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows[day] for day in sorted(rows))
    temp.replace(output)
    print(
        f"Prepared {output.name} through {snapshot_day} UTC with "
        f"{len(referrers)} referring sites and {len(paths)} popular paths "
        "in the latest 14-day snapshot.",
        flush=True,
    )


if __name__ == "__main__":
    archive_traffic(Path(os.environ["OUT_FILE"]), os.environ["TRAFFIC_READ_TOKEN"])
