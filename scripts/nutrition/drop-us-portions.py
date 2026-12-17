#!/usr/bin/env python3
"""Copy normalized catalog JSONL files with American-only portion labels removed.

The normalizer (normalize_food_data.py, clean_portions) already drops these labels for new runs. This script brings
files normalized before that rule into line without re-reading the raw downloads. Each record keeps every other field;
only its portions list loses the entries whose label matches US_ONLY_MEASURE_RE. The input files are never changed.

Usage:
  python scripts/nutrition/drop-us-portions.py --out-dir <dir> <file.jsonl> [more.jsonl ...]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from normalize_food_data import US_ONLY_MEASURE_RE  # noqa: E402  (the one rule, shared with the normalizer)


def drop_file(source: Path, target: Path) -> tuple[int, int, int]:
    """Return (records, portions kept, portions dropped)."""
    records = kept_total = dropped_total = 0
    target.parent.mkdir(parents=True, exist_ok=True)
    with source.open("r", encoding="utf-8") as reader, target.open("w", encoding="utf-8", newline="\n") as writer:
        for line in reader:
            if not line.strip():
                continue
            record = json.loads(line)
            portions = record.get("portions")
            if portions:
                kept = [portion for portion in portions if not US_ONLY_MEASURE_RE.search(str(portion.get("label") or ""))]
                dropped_total += len(portions) - len(kept)
                kept_total += len(kept)
                record["portions"] = kept
            records += 1
            writer.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
    return records, kept_total, dropped_total


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("files", nargs="+", type=Path)
    args = parser.parse_args()
    for source in args.files:
        target = args.out_dir / source.name
        records, kept, dropped = drop_file(source, target)
        print(f"{source.name}: records={records} portions_kept={kept} portions_dropped={dropped}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
