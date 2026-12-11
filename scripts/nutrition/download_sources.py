#!/usr/bin/env python3
"""Download public USDA FoodData Central datasets to LocalAppData, outside Git."""
import argparse
import hashlib
import json
import os
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SOURCES = {
    "usda-foundation-2026-10": ("https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_foundation_food_json_2026-10-29.zip", "FoodData_Central_foundation_food_json_2026-10-29.zip"),
    "usda-sr-legacy-2018-04": ("https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_json_2018-04.zip", "FoodData_Central_sr_legacy_food_json_2018-04.zip"),
    "usda-branded-2026-10": ("https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_branded_food_json_2026-10-29.zip", "FoodData_Central_branded_food_json_2026-10-29.zip"),
    "uk-cofid-2021": ("https://assets.publishing.service.gov.uk/media/60538b91e90e07527df82ae4/McCance_Widdowsons_Composition_of_Foods_Integrated_Dataset_2021..xlsx", "cofid-2021.xlsx"),
    "uk-cofid-old-foods": ("https://assets.publishing.service.gov.uk/media/60538ba4e90e07527f645f88/CoFID_oldFoods.xlsx", "cofid-old-foods.xlsx"),
    "openfoodfacts-csv-2026-12-11": ("https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz", "openfoodfacts-products-2026-12-11.csv.gz"),
}
DEFAULT_SOURCES = tuple(source for source in SOURCES if not source.startswith("openfoodfacts"))


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", nargs="*", default=None, help=f"Optional source IDs; defaults to {', '.join(DEFAULT_SOURCES)}")
    parser.add_argument("--directory", type=Path, default=Path(os.environ.get("LOCALAPPDATA", Path.home())) / "BodyCast" / "nutrition" / "raw")
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    manifest_path = args.directory / "source-manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"sources": {}}
    for source_id in args.sources or DEFAULT_SOURCES:
        if source_id not in SOURCES:
            parser.error(f"unknown source: {source_id}")
        url, filename = SOURCES[source_id]
        target = args.directory / filename
        if not target.exists():
            request = urllib.request.Request(url, headers={"User-Agent": "BodyCast-nutrition-catalog/1.0"})
            with urllib.request.urlopen(request, timeout=90) as response, target.open("wb") as output:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    output.write(chunk)
        manifest["sources"][source_id] = {
            "url": url, "downloadedAt": datetime.now(timezone.utc).isoformat(),
            "path": str(target.resolve()), "bytes": target.stat().st_size,
            "sha256": sha256(target),
            "license": "Open Database License v1.0 (ODbL)" if source_id.startswith("openfoodfacts") else ("Open Government Licence v3.0 (CoFID)" if source_id.startswith("uk-cofid") else "CC0 1.0 (USDA FoodData Central)")
        }
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(json.dumps(manifest["sources"][source_id], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
