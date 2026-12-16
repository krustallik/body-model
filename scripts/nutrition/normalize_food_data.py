#!/usr/bin/env python3
"""Stream supported nutrition exports to provenance-preserving JSONL.

Supports Open Food Facts tab-delimited CSV exports and USDA FoodData Central
JSON archives. Raw and normalized files belong outside the repository.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import json
import re
import sys
import io
import xml.etree.ElementTree as ET
from datetime import datetime
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
import unicodedata

KJ_TO_KCAL = 1 / 4.184
COFID_ALCOHOLIC_BEVERAGE_CODES = {
    # Manually reviewed from CoFID 2021 (17-series names + source Alcohol field).
    # Includes beverage rows like Irish coffee, egg nog, and shandy; excludes
    # alcohol-containing foods such as icing, mincemeat, sauces, and truffles.
    "17-506", "17-208", "17-748", "17-222", "17-223", "17-822", "17-224",
    "17-594", "17-793", "17-212", "17-676", "17-750", "17-751", "17-749",
    "17-768", "17-244", "17-245", "17-234", "17-758", "17-760", "17-821",
    "17-236", "17-247", "17-767", "17-239", "17-812", "17-752", "17-754",
    "17-755", "17-756", "17-757", "17-233",
}
COUNTRY_ALIASES = {
    "sk": "SK", "slovakia": "SK", "slovak-republic": "SK",
    "cz": "CZ", "czechia": "CZ", "czech-republic": "CZ",
    "pl": "PL", "poland": "PL",
    "us": "US", "usa": "US", "united-states": "US", "united-states-of-america": "US",
    "ua": "UA", "ukraine": "UA", "gb": "GB", "uk": "GB", "united-kingdom": "GB",
    "nz": "NZ", "new-zealand": "NZ", "ca": "CA", "canada": "CA",
}


def number(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        parsed = float(str(value).replace(",", "."))
    except (TypeError, ValueError):
        return None
    return parsed if parsed == parsed and abs(parsed) != float("inf") else None


def normalize_text(value: str) -> str:
    value = unicodedata.normalize("NFD", value).lower()
    parts = []
    for char in value:
        if unicodedata.combining(char):
            continue
        parts.append(char if char.isalnum() else " ")
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def valid_gtin(value: str | None) -> bool:
    if not value or not re.fullmatch(r"\d{8}|\d{12,14}", value) or not value.strip("0"):
        return False
    body, check = value[:-1], int(value[-1])
    total = sum(int(digit) * (3 if offset % 2 == 0 else 1) for offset, digit in enumerate(reversed(body)))
    return (10 - total % 10) % 10 == check


def country_metadata(value: str | None) -> tuple[list[str], list[str], list[str]]:
    raw_tags = sorted({tag.strip() for tag in (value or "").split(",") if tag.strip()})
    codes: set[str] = set()
    unknown: list[str] = []
    for raw in raw_tags:
        normalized = raw.casefold().replace("_", "-")
        if ":" in normalized:
            normalized = normalized.split(":", 1)[1]
        normalized = normalized.strip().replace(" ", "-")
        code = COUNTRY_ALIASES.get(normalized)
        if code:
            codes.add(code)
        else:
            unknown.append(raw)
    return sorted(codes), raw_tags, [f"unmapped-country:{tag}" for tag in unknown]


def normalized_date(value: Any, version: str) -> str:
    raw = str(value or "").strip()
    if raw.isdigit() and len(raw) >= 9:
        try:
            return datetime.fromtimestamp(int(raw), timezone.utc).isoformat()
        except (OverflowError, OSError, ValueError):
            pass
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).isoformat()
    except ValueError:
        pass
    for pattern in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d", "%m/%d/%Y"):
        try:
            parsed = datetime.strptime(raw, pattern)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return parsed.astimezone(timezone.utc).isoformat()
        except ValueError:
            continue
    match = re.match(r"^(\d{4})-(\d{2})$", version)
    if match:
        raw = f"{match.group(1)}-{match.group(2)}-01T00:00:00+00:00"
        return raw
    match = re.match(r"^(\d{4}-\d{2}-\d{2})$", version)
    if match:
        return f"{match.group(1)}T00:00:00+00:00"
    return f"{version}-01-01T00:00:00+00:00"


def flags_for(product: dict[str, Any]) -> list[str]:
    flags: list[str] = []
    for key, maximum in (("caloriesKcal", 1000), ("proteinG", 100), ("fatG", 100), ("carbsG", 100)):
        value = product[key]
        if value is not None and (value < 0 or value > maximum):
            flags.append(f"out-of-range:{key}")
    if all(product[key] is None for key in ("caloriesKcal", "proteinG", "fatG", "carbsG")):
        flags.append("no-macros")
    if product["barcode"] and not re.fullmatch(r"\d{8}|\d{12,14}", product["barcode"]):
        flags.append("invalid-barcode-shape")
    if product["unit"] == "ml":
        flags.append("volume-basis")
    return flags


MACRO_KCAL_TOLERANCE = 0.25
PORTION_LIMIT = 30
# Measure suffix -> (unit family, factor to that family's base unit).
MEASURE_TO_UNIT = {"ml": ("ml", 1.0), "cl": ("ml", 10.0), "l": ("ml", 1000.0), "g": ("g", 1.0), "kg": ("g", 1000.0)}
SERVING_MEASURE_RE = re.compile(r"(?i)(\d+(?:[.,]\d+)?)\s*(ml|cl|l|g|kg)\b")


def tidy_name(name: str) -> str:
    """Drop repeated comma segments ("Granola, raisin, raisin") and turn ALL-CAPS labels into sentence case."""
    seen: set[str] = set()
    kept: list[str] = []
    for segment in (part.strip() for part in name.split(",")):
        key = segment.casefold()
        if segment and key not in seen:
            seen.add(key)
            kept.append(segment)
    text = ", ".join(kept) or name
    letters = [char for char in text if char.isalpha()]
    if len(letters) >= 4 and not any(char.islower() for char in letters):
        text = text.lower()
        text = text[:1].upper() + text[1:]
    return text


def clip(value: Any, limit: int) -> str | None:
    """Single-line text capped at `limit` characters; blank becomes None."""
    text = " ".join(str(value or "").replace("\x00", " ").split())
    return text[:limit].rstrip() or None


def off_descriptors(row: dict[str, Any], name: str) -> dict[str, Any]:
    """Facts that tell similar Open Food Facts products apart: category, generic name, package size, labels."""
    categories = [item.strip() for item in (row.get("categories_en") or "").split(",")
                  if item.strip() and not re.match(r"^[a-z]{2,3}:", item.strip())]
    main = (row.get("main_category_en") or "").strip()
    category = main if main and ":" not in main else (categories[-1] if categories else None)
    group = (row.get("pnns_groups_1") or "").strip()
    group2 = (row.get("pnns_groups_2") or "").strip()
    if category is None and group2.casefold() not in ("", "unknown"):
        category = group2
    description = clip(row.get("generic_name"), 200)
    if description and description.casefold() == name.strip().casefold():
        description = None
    labels: list[str] = []
    for label in (row.get("labels_en") or "").split(","):
        label = clip(label, 40)
        if label and label not in labels and not re.match(r"^[a-z]{2,3}:", label):
            labels.append(label)
    nutriscore = (row.get("nutriscore_grade") or "").strip().lower()
    nova = number(row.get("nova_group"))
    popularity = number(row.get("unique_scans_n"))
    return {
        "category": clip(category, 80),
        "foodGroup": clip(group, 60) if group.casefold() not in ("", "unknown") else None,
        "description": description,
        "packageQuantity": clip(row.get("quantity"), 40),
        "labels": labels[:6],
        "ingredients": clip(row.get("ingredients_text"), 240),
        "nutriscore": nutriscore if nutriscore in ("a", "b", "c", "d", "e") else None,
        "novaGroup": int(nova) if nova is not None and int(nova) in (1, 2, 3, 4) else None,
        "popularity": int(popularity) if popularity is not None and popularity > 0 else 0,
    }


def usda_descriptors(item: dict[str, Any]) -> dict[str, Any]:
    food_category = item.get("foodCategory")
    category = item.get("brandedFoodCategory") or (food_category.get("description") if isinstance(food_category, dict) else food_category)
    return {
        "category": clip(category, 80),
        "foodGroup": None,
        "description": None,
        "packageQuantity": clip(item.get("packageWeight"), 40),
        "labels": [],
        "ingredients": clip(item.get("ingredients"), 240),
        "nutriscore": None,
        "novaGroup": None,
        "popularity": 0,
    }


def format_amount(value: float) -> str:
    return f"{value:g}"


# Same rule as US_ONLY_MEASURE in src/modules/food-catalog/portion-units.ts. USDA writes fluid ounces as OZA, fl, FL OZ;
# ounces as ONZ, OZS, OZZ; open-food-facts entries add misspellings such as OZI, ozes, ozzie. Any word starting with
# oz/onz is an ounce here. Pints are PT, gallons GAL. Whole words only, so gyoza and mozzarella are kept.
US_ONLY_MEASURE_RE = re.compile(r"\b(?:fl\.?\s*oz[a-z]*|fluid\s+(?:oz[a-z]*|ounces?)|oz[a-z]*|ounces?|onz[a-z]*|lbs?|pounds?|gallons?|gal|quarts?|qts?|pints?|pts?|fl)\b", re.IGNORECASE)


def clean_portions(raw: list[dict[str, Any]], unit: str) -> list[dict[str, Any]]:
    """Named household or piece portions in the product's own unit; unusable entries are dropped.

    American-only measures (oz, lb, fl oz, pint, quart, gallon) are never kept. They match
    src/modules/food-catalog/portion-units.ts, which filters the same labels when a catalog is read."""
    kept: list[dict[str, Any]] = []
    seen: set[tuple[str, float]] = set()
    for item in raw:
        label = " ".join(str(item.get("label") or "").split())[:120]
        amount = number(item.get("amount"))
        if not label or amount is None or not 0 < amount <= 100_000:
            continue
        if US_ONLY_MEASURE_RE.search(label):
            continue
        key = (label.casefold(), round(amount, 3))
        if key in seen:
            continue
        seen.add(key)
        kept.append({"label": label, "amount": round(amount, 3)})
        if len(kept) == PORTION_LIMIT:
            break
    return kept


def off_serving_portion(serving_size: str | None, unit: str) -> list[dict[str, Any]]:
    """OFF serving text such as '1 cup (240 ml)': keep the last measure only when it matches the product unit."""
    text = " ".join((serving_size or "").split())
    matches = list(SERVING_MEASURE_RE.finditer(text))
    if not matches:
        return []
    # A bare weight such as "30.05047g" names no portion; the gram amount alone is not a named portion.
    if not re.search(r"[A-Za-z]{2,}", SERVING_MEASURE_RE.sub("", text)):
        return []
    match = matches[-1]
    family, factor = MEASURE_TO_UNIT[match.group(2).lower()]
    if family != unit:
        return []
    return [{"label": text, "amount": float(match.group(1).replace(",", ".")) * factor}]


def usda_portions(item: dict[str, Any], source: str) -> list[dict[str, Any]]:
    """Branded gives one household serving; Foundation and SR Legacy give foodPortions with a gram weight."""
    if source == "usda-branded":
        household = " ".join(str(item.get("householdServingFullText") or "").split())
        size = number(item.get("servingSize"))
        return [{"label": household, "amount": size}] if household and size else []
    portions: list[dict[str, Any]] = []
    for portion in item.get("foodPortions") or []:
        grams = number(portion.get("gramWeight"))
        if grams is None or grams <= 0:
            continue
        measure = str((portion.get("measureUnit") or {}).get("name") or "").strip()
        if measure.casefold() in ("", "undetermined", "racc"):
            measure = ""
        modifier = str(portion.get("modifier") or "").strip()
        base = " ".join(part for part in (modifier, measure) if part) or str(portion.get("portionDescription") or "").strip()
        if not base:
            continue
        count = number(portion.get("amount")) or 1
        label = base if base[0].isdigit() else f"{format_amount(count)} {base}"
        portions.append({"label": label, "amount": grams})
    return portions


def envelope(source: str, record_id: Any, version: str, updated_at: str,
             name: str, brand: str | None, barcode: str | None, unit: str,
             energy_kcal: Any = None, energy_kj: Any = None, protein: Any = None,
             fat: Any = None, carbs: Any = None, countries: str | None = None, portions: list[dict[str, Any]] | None = None,
             alcohol: Any = None, fibre: Any = None, descriptors: dict[str, Any] | None = None) -> dict[str, Any] | None:
    name = tidy_name(name.strip())
    if not name or record_id is None:
        return None
    raw_barcode = barcode.strip() if barcode and barcode.strip() else None
    product = {
        "id": f"{source}:{record_id}",
        "name": name,
        "brand": brand.strip() if brand and brand.strip() else None,
        "barcode": raw_barcode if valid_gtin(raw_barcode) else None,
        "unit": unit,
        "caloriesKcal": number(energy_kcal),
        "proteinG": number(protein),
        "fatG": number(fat),
        "carbsG": number(carbs),
        # Fibre is optional. A stated 0 stays 0; a missing or unparseable value stays None (unknown), never 0.
        "fibreG": number(fibre),
    }
    negative_flags: list[str] = []
    maximums = {"caloriesKcal": 1000, "proteinG": 100, "fatG": 100, "carbsG": 100, "fibreG": 100}
    for nutrient_key, maximum in maximums.items():
        value = product[nutrient_key]
        if value is not None and value < 0:
            negative_flags.append(f"negative-value:{nutrient_key}")
            product[nutrient_key] = None
        elif value is not None and value > maximum:
            negative_flags.append(f"out-of-range:{nutrient_key}")
            product[nutrient_key] = None
    if product["caloriesKcal"] is None:
        energy_kj_number = number(energy_kj)
        if energy_kj_number is not None:
            product["caloriesKcal"] = energy_kj_number * KJ_TO_KCAL
    # A record without all three macros is incomplete for the catalog and is dropped, not stored.
    if any(product[key] is None for key in ("proteinG", "fatG", "carbsG")):
        return None
    # Calories must be positive and agree with the macros, within MACRO_KCAL_TOLERANCE of the stated calories.
    # Atwater 4/4/9 kcal per gram, plus alcohol at 7 kcal/g, minus fibre at 2 kcal/g: carbohydrate by difference
    # already counts fibre at 4 kcal/g, so fibre is corrected here. Missing alcohol or fibre counts as zero in
    # this check only; the stored fibre value stays unknown.
    kcal = product["caloriesKcal"]
    if kcal is None or kcal <= 0:
        return None
    alcohol_g = number(alcohol) or 0.0
    fibre_g = product["fibreG"] if product["fibreG"] is not None else 0.0
    macro_kcal = max(0.0, 4 * product["proteinG"] + 4 * product["carbsG"] + 9 * product["fatG"]
                     + 7 * max(alcohol_g, 0.0) - 2 * max(fibre_g, 0.0))
    if abs(kcal - macro_kcal) > MACRO_KCAL_TOLERANCE * kcal:
        return None
    country_list, source_country_tags, country_flags = country_metadata(countries)
    search_text = normalize_text(" ".join(part for part in (name, product["brand"] or "") if part))
    flags = flags_for(product) + country_flags + negative_flags
    if not str(updated_at or "").strip():
        flags.append("source-date-missing")
    if raw_barcode and not valid_gtin(raw_barcode):
        flags.append("invalid-gtin")
    return {
        **product,
        "sourceId": source,
        "sourceRecordId": str(record_id),
        "sourceVersion": version,
        "sourceUpdatedAt": normalized_date(updated_at, version),
        "countries": country_list,
        "sourceCountryTags": source_country_tags,
        "sourceBarcode": raw_barcode,
        "qualityFlags": flags,
        "searchText": search_text,
        "portions": clean_portions(portions or [], unit),
        **{**{"category": None, "foodGroup": None, "description": None, "packageQuantity": None, "labels": [],
              "ingredients": None, "nutriscore": None, "novaGroup": None, "popularity": 0}, **(descriptors or {})},
    }


def off_rows(path: Path, version: str, country_filter: str | None = None) -> Iterator[dict[str, Any]]:
    opener = gzip.open if path.suffix.lower() == ".gz" else open
    with opener(path, "rt", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        for row in reader:
            nutr = row
            country_codes, _, _ = country_metadata(row.get("countries_tags"))
            if country_filter and country_filter.upper() not in country_codes:
                continue
            name = row.get("product_name") or row.get("product_name_en") or row.get("generic_name") or ""
            # OFF's *_100g columns are already normalized per 100 g, or per 100 ml
            # for liquids. The public CSV omits nutrition_data_per, which describes
            # raw entered values and must not gate use of these normalized columns.
            quantity = row.get("quantity") or ""
            quantity_match = re.search(r"(?i)(?:^|\s)(?:\d+(?:[.,]\d+)?\s*)?(ml|cl|l|g|kg)\s*$", quantity.strip())
            measure = quantity_match.group(1).lower() if quantity_match else None
            is_beverage = any(tag in (row.get("categories_tags") or "").split(",") for tag in ("en:beverages", "en:drinks"))
            if measure in ("ml", "cl", "l"):
                unit = "ml"
            elif measure in ("g", "kg"):
                unit = "g"
            elif is_beverage:
                # Do not silently label a liquid's per-100-ml values as per-100-g.
                yield None  # type: ignore[misc]  # volume basis not evidenced by package quantity
                continue
            else:
                unit = "g"
            yield envelope(
                "openfoodfacts", row.get("code"), version,
                row.get("last_modified_datetime"),
                name, row.get("brands"), row.get("code"), unit,
                energy_kcal=nutr.get("energy-kcal_100g"), energy_kj=nutr.get("energy_100g"),
                protein=nutr.get("proteins_100g"), fat=nutr.get("fat_100g"),
                carbs=nutr.get("carbohydrates_100g"), countries=row.get("countries_tags"),
                portions=off_serving_portion(row.get("serving_size"), unit),
                alcohol=nutr.get("alcohol_100g"), fibre=nutr.get("fiber_100g"),
                descriptors=off_descriptors(row, name),
            )  # type: ignore[misc]


def _usda_foods(data: Any) -> list[dict[str, Any]]:
    if isinstance(data, dict):
        foods = data.get("FoundationFoods") or data.get("SRLegacyFoods") or data.get("BrandedFoods") or data.get("SurveyFoods")
        if isinstance(foods, list):
            return foods
        if isinstance(data.get("foods"), list):
            return data["foods"]
    if isinstance(data, list):
        return data
    return []


def _usda_food_stream(handle: Any) -> Iterator[dict[str, Any]]:
    """Decode the large top-level USDA food array incrementally (Branded is >3 GB expanded)."""
    marker = None
    buffer = ""
    while marker is None:
        chunk = handle.read(1024 * 1024)
        if not chunk:
            raise ValueError("Could not find a USDA food array in JSON archive")
        buffer += chunk
        for key in ("FoundationFoods", "SRLegacyFoods", "BrandedFoods", "SurveyFoods", "foods"):
            position = buffer.find(f'"{key}"')
            if position >= 0:
                marker = key
                buffer = buffer[position + len(key) + 2:]
                break
        if marker is None:
            buffer = buffer[-128:]
    while ":" not in buffer:
        buffer += handle.read(1024 * 1024)
    buffer = buffer[buffer.index(":") + 1:]
    while "[" not in buffer:
        buffer += handle.read(1024 * 1024)
    buffer = buffer[buffer.index("[") + 1:]
    decoder = json.JSONDecoder()
    while True:
        buffer = buffer.lstrip()
        if buffer.startswith(","):
            buffer = buffer[1:]
            continue
        if buffer.startswith("]"):
            return
        if not buffer:
            buffer = handle.read(1024 * 1024)
            if not buffer:
                raise ValueError("Unexpected end of USDA JSON food array")
            continue
        try:
            item, offset = decoder.raw_decode(buffer)
        except json.JSONDecodeError:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                raise
            buffer += chunk
            continue
        if isinstance(item, dict):
            yield item
        buffer = buffer[offset:]
        if len(buffer) > 1024 * 1024:
            buffer = buffer[-1024 * 1024:]


def _usda_items(path: Path) -> Iterator[dict[str, Any]]:
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as archive:
            candidates = [name for name in archive.namelist() if name.lower().endswith(".json") and not name.endswith("/")]
            # USDA archives include one main food JSON; avoid unrelated metadata.
            candidates = [name for name in candidates if "food" in Path(name).name.lower()]
            if not candidates:
                raise ValueError(f"No USDA food JSON found in {path}")
            # There is one payload per archive. Stream it so branded exports do not
            # require several GB of RAM after decompression.
            with archive.open(candidates[0]) as zipped:
                with io.TextIOWrapper(zipped, encoding="utf-8") as stream:
                    yield from _usda_food_stream(stream)
    else:
        with path.open(encoding="utf-8") as handle:
            yield from _usda_food_stream(handle)


def usda_rows(path: Path, source: str, version: str) -> Iterator[dict[str, Any]]:
    for item in _usda_items(path):
        nutrients = item.get("foodNutrients") or []
        mapped: dict[str, Any] = {}
        for entry in nutrients:
            nutrient = entry.get("nutrient") or {}
            name = str(nutrient.get("name") or entry.get("name") or "").casefold()
            value = entry.get("amount", entry.get("value"))
            if name in ("energy", "energy (atwater general factors)"):
                unit = str(nutrient.get("unitName") or entry.get("unitName") or "").casefold()
                if unit == "kcal" and mapped.get("kcal") is None:
                    mapped["kcal"] = value
                elif unit == "kj" and mapped.get("kj") is None:
                    mapped["kj"] = value
            elif name == "protein" and mapped.get("protein") is None:
                mapped["protein"] = value
            elif name in ("total lipid (fat)", "fat") and mapped.get("fat") is None:
                mapped["fat"] = value
            elif name in ("carbohydrate, by difference", "carbohydrate") and mapped.get("carbs") is None:
                mapped["carbs"] = value
            elif name == "alcohol, ethyl" and mapped.get("alcohol") is None:
                mapped["alcohol"] = value
            elif name == "fiber, total dietary" and mapped.get("fibre") is None:
                mapped["fibre"] = value
        record_id = item.get("fdcId") or item.get("fdc_id") or item.get("id")
        unit = "g"
        if source == "usda-branded":
            serving_unit = str(item.get("servingSizeUnit") or "").strip().casefold()
            if serving_unit in ("ml", "mlt", "milliliter", "milliliters", "millilitre", "millilitres"):
                unit = "ml"
            elif serving_unit in ("g", "grm", "gram", "grams"):
                unit = "g"
            else:
                yield None  # type: ignore[misc]  # basis cannot be proven from this record
                continue
        yield envelope(
            source, record_id, version,
            str(item.get("publishedDate") or item.get("modifiedDate") or f"{version}-01-01T00:00:00+00:00"),
            str(item.get("description") or item.get("foodDescription") or ""),
            item.get("brandOwner") or item.get("brandName"),
            item.get("gtinUpc") or item.get("gtin_upc"), unit,
            energy_kcal=mapped.get("kcal"), energy_kj=mapped.get("kj"),
            protein=mapped.get("protein"), fat=mapped.get("fat"), carbs=mapped.get("carbs"),
            countries=item.get("marketCountry"),
            portions=usda_portions(item, source),
            alcohol=mapped.get("alcohol"), fibre=mapped.get("fibre"),
            descriptors=usda_descriptors(item),
        )  # type: ignore[misc]


def _column(cell_ref: str) -> str:
    return re.sub(r"\d", "", cell_ref)


def cofid_rows(path: Path, source: str, version: str) -> Iterator[dict[str, Any]]:
    ns = {
        "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
        "rel": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "pkg": "http://schemas.openxmlformats.org/package/2006/relationships",
    }
    with zipfile.ZipFile(path) as archive:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            for _, item in ET.iterparse(archive.open("xl/sharedStrings.xml"), events=("end",)):
                if item.tag.endswith("}si"):
                    shared.append("".join(text.text or "" for text in item.findall(".//main:t", ns)))
                    item.clear()
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        sheet = next((node for node in workbook.findall(".//main:sheet", ns) if node.attrib.get("name") == "1.3 Proximates"), None)
        if sheet is None:
            raise ValueError("CoFID workbook is missing the 1.3 Proximates worksheet")
        relations = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        targets = {node.attrib["Id"]: node.attrib["Target"] for node in relations.findall("pkg:Relationship", ns)}
        target = targets[sheet.attrib[f"{{{ns['rel']}}}id"]]
        sheet_path = target.lstrip("/") if target.startswith("/xl/") else "xl/" + target.lstrip("/")
        with archive.open(sheet_path) as xml:
            for _, row in ET.iterparse(xml, events=("end",)):
                if not row.tag.endswith("}row"):
                    continue
                row_number = int(row.attrib.get("r", "0"))
                if row_number < 4:
                    row.clear()
                    continue
                values: dict[str, str] = {}
                for cell in row.findall("main:c", ns):
                    value_node = cell.find("main:v", ns)
                    value = value_node.text if value_node is not None else ""
                    if cell.attrib.get("t") == "s" and value:
                        value = shared[int(value)]
                    inline = cell.find("main:is/main:t", ns)
                    if inline is not None:
                        value = inline.text or ""
                    values[_column(cell.attrib.get("r", ""))] = value
                row.clear()
                code, name = values.get("A", "").strip(), values.get("B", "").strip()
                if not code or not name:
                    continue
                # CoFID documents alcoholic beverages as per 100 ml. Use the
                # source-reviewed 2021 code allowlist; alcohol also occurs in foods.
                unit = "ml" if code in COFID_ALCOHOLIC_BEVERAGE_CODES else "g"
                record = envelope(
                    source, code, version, f"{version}-01-01T00:00:00+00:00", name,
                    None, None, unit, energy_kcal=values.get("M"), energy_kj=values.get("N"),
                    protein=values.get("J"), fat=values.get("K"), carbs=values.get("L"),
                    countries="GB", alcohol=values.get("X"), fibre=values.get("Z"),
                )
                if record:
                    if unit == "ml":
                        record["qualityFlags"].append("volume-basis-from-reviewed-cofid-code")
                    for column, field in (("M", "caloriesKcal"), ("J", "proteinG"), ("K", "fatG"), ("L", "carbsG"), ("Z", "fibreG")):
                        if values.get(column) == "Tr":
                            record["qualityFlags"].append(f"trace:{field}")
                        elif values.get(column) == "N":
                            record["qualityFlags"].append(f"not-quantified:{field}")
                    yield record


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", choices=("openfoodfacts", "usda-foundation", "usda-sr-legacy", "usda-branded", "uk-cofid-2021", "uk-cofid-old-foods"))
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--version", required=True, help="Upstream release/date, e.g. 2026-10 or 2018-04")
    parser.add_argument("--country", help="Optional ISO alpha-2 country filter for OFF, e.g. SK")
    parser.add_argument("--limit", type=int, default=0, help="Optional for a repeatable smoke sample; 0 means no limit")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.source == "openfoodfacts":
        rows = off_rows(args.input, args.version, args.country.upper() if args.country else None)
    elif args.source.startswith("uk-cofid"):
        rows = cofid_rows(args.input, args.source, args.version)
    else:
        rows = usda_rows(args.input, args.source, args.version)
    counts = {"inputPath": str(args.input.resolve()), "source": args.source, "version": args.version,
              "sourceBytes": args.input.stat().st_size, "sha256": sha256(args.input),
              "written": 0, "skipped": 0, "withBarcode": 0, "withKcal": 0,
              "withProtein": 0, "withFat": 0, "withCarbs": 0, "withFibre": 0, "withFibreZero": 0, "withPortions": 0, "withCategory": 0, "withDescription": 0, "withIngredients": 0, "withNova": 0, "portionCount": 0, "qualityFlags": {},
              "createdAt": datetime.now(timezone.utc).isoformat()}
    if args.country:
        counts["countryFilter"] = args.country.upper()
    with args.output.open("w", encoding="utf-8", newline="\n") as output:
        for row in rows:
            if not row:
                counts["skipped"] += 1
                continue
            if args.limit and counts["written"] >= args.limit:
                break
            output.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
            counts["written"] += 1
            counts["withBarcode"] += row["barcode"] is not None
            counts["withPortions"] += 1 if row["portions"] else 0
            counts["withCategory"] += row["category"] is not None
            counts["withDescription"] += row["description"] is not None
            counts["withIngredients"] += row["ingredients"] is not None
            counts["withNova"] += row["novaGroup"] is not None
            counts["portionCount"] += len(row["portions"])
            counts["withFibre"] += row["fibreG"] is not None
            counts["withFibreZero"] += row["fibreG"] == 0
            for key in ("caloriesKcal", "proteinG", "fatG", "carbsG"):
                counts[{"caloriesKcal": "withKcal", "proteinG": "withProtein", "fatG": "withFat", "carbsG": "withCarbs"}[key]] += row[key] is not None
            for flag in row["qualityFlags"]:
                counts["qualityFlags"][flag] = counts["qualityFlags"].get(flag, 0) + 1
    report = args.output.with_suffix(args.output.suffix + ".manifest.json")
    report.write_text(json.dumps(counts, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(counts, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
