# Food catalog data sources and import

Research checked 2026-12-11. Raw downloads, normalized JSONL and local PostgreSQL data are stored under `%LOCALAPPDATA%/BodyCast/nutrition/`, outside Git. The generated `source-manifest.json` records URL, retrieval time, source bytes and SHA-256 for each downloaded archive. No raw food database or generated catalog index is committed.

## Source decisions

| Source | Access/version/format | Reuse decision | Import status |
| --- | --- | --- | --- |
| [USDA FoodData Central downloads](https://fdc.nal.usda.gov/download-datasets/) | Free direct ZIP downloads; Foundation Foods JSON 10/2026, SR Legacy JSON 04/2018, Branded Foods JSON 10/2026. Downloaded sizes: 696,866 B, 13,456,312 B, and 195,941,393 B. | USDA states the data is public domain under CC0 1.0; source citation retained. Branded is global; `marketCountry` is taken only from the source record. No product is assumed to be available in Slovakia. USDA [GBFPD documentation](https://fdc.nal.usda.gov/GBFPD_Documentation/) says nutrient values are standardized to per 100 g or 100 ml. JSON serving-size codes `GRM`/`MLT` map to `g`/`ml`; nutrients are not rescaled from serving size. Missing/unrecognized basis values are excluded. | All three archives downloaded. Foundation: 424 records, 374 with kcal, 407 protein, 393 fat, 364 carbs; 10 negative carbohydrate values nulled and flagged. SR Legacy: 7,793 records, all four macro fields present. Branded: full release normalized to 428,404 rows from 434,001 records; 5,597 rows with missing/unrecognized basis excluded. 416,533 valid GTINs, 98.7% kcal, 99.1% protein, 99.1% fat, 98.3% carbs. 55,829 rows use ml basis. The whole branded JSON expands to 3,173,476,577 B and the parser is streaming. |
| [Open Food Facts export and reuse information](https://world.openfoodfacts.org/data) | Official daily CSV/JSONL exports. Official CSV is reachable as gzip CSV, 1,563,375,580 B on 2026-12-11; JSONL is 14,032,886,658 B. | ODbL 1.0 database with attribution and share-alike requirements; individual contents have separate terms. [OFF explains the conditions](https://support.openfoodfacts.org/help/en-gb/12-api-data-reuse/94-are-there-conditions-to-use-the-api): public use requires attribution and share-alike for a derived database. Keep this isolated; do not merge or redistribute until attribution and sharing obligations are accepted. Images are not imported. | CSV downloaded outside Git. SHA-256: `9874c41fd7eccf631ee2107f1c3c448e213d0df2334064f8747e3776bf3bf818`. An isolated Slovakia tag-filtered pass found 9,698 source rows; 8,710 normalized, 988 omitted (including 409 beverage rows without a volume package measure and rows without usable names/IDs). Among normalized rows, 8,635 (99.1%) have valid GTIN, 5,777 kcal (66.3%), 5,528 protein (63.5%), 5,722 fat (65.7%), 5,746 carbs (66.0%), and 5,475 complete four-field macros (62.9%); units: 8,301 g and 409 ml. This is a country-tagged database sample, not verified Slovak retail availability. The JSONL stays outside Git and was not loaded into the shared table. |
| [UK CoFID 2021](https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid) | Public 4.63 MB Excel workbook plus 649 KB old-foods workbook; values generally per 100 g, alcoholic beverages per 100 ml. No barcodes. | Open Government Licence v3.0; attribution required. | Both workbooks downloaded. Main workbook normalized to 2,887 foods: kcal 98.8%, protein 98.3%, fat 96.6%, carbs 95.6%. Nutrient cells marked `Tr`/`N` stay nullable and are quality-flagged. Unit is ml only for a reviewed allowlist of actual beverage rows; alcohol-containing foods (e.g. icing, mincemeat, sauces, truffles) remain g. Old-foods workbook is retained but excluded from this import until its age and structure are reviewed. |
| [Czech NutriDatabaze](https://www.nutridatabaze.cz/en/download-data/) | Current export v11.26 requires an account; registration is free and the page lists Czech/English names and macro fields. | Its [terms](https://www.nutridatabaze.cz/en/terms-for-using/) state the database is copyright protected and the data file may not be assigned to any third party, for payment or free; public release needs a specified attribution. | Not downloaded because the file is gated behind registration and its onward transfer restriction conflicts with putting records in a shared app catalog. No account or registered-user data was used. Obtain written reuse permission first. |
| [Slovak PBD](https://www.pbd-online.sk/en), linked from [NPPC](https://www.nppc.sk/verejnost-vyziva/) | Public online reference database; NPPC lists priced food tables, selected data extracts, and database software licenses. | Public viewing is not a reuse license. No free bulk export/API permission was established on NPPC's public page. | Not scraped or imported. Ask NPPC for written reuse/export terms before adding it. |

## Normalization and search contract

`scripts/nutrition/normalize_food_data.py` emits one JSONL record per source record. Records without protein, fat, and carbohydrate values are dropped at normalization, not stored as incomplete. The API DTO is `{id,name,brand,barcode,unit,caloriesKcal,proteinG,fatG,carbsG}` and all nutrient values are per 100 g or 100 ml. The import envelope adds `sourceId`, `sourceRecordId`, `sourceVersion`, `sourceUpdatedAt`, `countries`, `sourceCountryTags`, `sourceBarcode`, `qualityFlags`, and normalized `searchText`. `countries` has only mapped ISO alpha-2 codes; source-native tags remain intact. OFF maps known values such as `en:slovakia` to `SK`; unknown tags are retained and flagged, not treated as coverage. `null` stays unknown and explicit zero stays zero. kJ is converted by 4.184 kcal/kJ. Volume basis is kept as ml and is never equated to grams.

The PostgreSQL table is `food_catalog_products`; source-record uniqueness makes re-import idempotent while distinct sources retain conflicting barcode products as alternatives. Exact barcode uses a B-tree index and preserves leading zeroes; only checksum-valid GTIN-12/13 padding is treated as an alias. Text search uses Unicode/diacritic normalization at import, a prefix B-tree and a GiST `pg_trgm` index with KNN distance ordering. One-character queries return no results; two-to-three character queries are prefix-only with a 50-row cap; fuzzy search starts at four characters. API code calls `searchFoodCatalog(new PrismaFoodCatalogRepository(prisma, profileId), query, limit)`. Custom products use the same table with an integer `profile_id`, remain private to that profile, and are inserted through `createProfileProduct`.

The normalizer generates a `.manifest.json` beside each JSONL file with the archive checksum, byte size, record count, field coverage, and quality flags. Files are reproducible for a fixed source archive and version; current source exports can change between releases. Do not treat the sample import as verified Slovak product coverage. No physical-label sample was provided.

## Open Food Facts unit basis

The official [product schema](https://openfoodfacts.github.io/documentation/docs/Product-Opener/schemas/schemas/product/) distinguishes raw entered values from normalized `<nutrient>_100g` fields; the latter are per 100 g, or per 100 ml for liquids. The official CSV omits `nutrition_data_per`, so its absence is not a reason to discard normalized `*_100g` fields. The importer reads only normalized kcal/protein/fat/carbohydrate fields. It maps a liquid to ml only when the package `quantity` explicitly carries ml/cl/l; beverage-category rows without a volume quantity are excluded rather than mislabeled as g. Other rows default to g. This rule yielded 409 ml rows in the SK-tagged subset; no serving-size conversion is applied.

## Portions

A portion is a named household or piece serving in the product's own unit (g or ml). The normalizer keeps at most 30 per product, drops entries without a label or amount, and never keeps a bare weight as a portion.

- USDA Foundation and SR Legacy: `foodPortions`, labelled from the modifier and measure unit. Entries whose measure is `undetermined` or `RACC` keep the modifier only; an entry with neither is dropped.
- USDA Branded: one `householdServingFullText` with its `servingSize`, when the unit matches the product's g or ml basis.
- Open Food Facts: the last `serving_size` measure (e.g. `1 Tbsp (14 g)`), only when its unit family matches the product unit and the text has a name beside the weight.
- CoFID: none in the source files.

Portions live in `food_catalog_portions` and are replaced per product on every load (`load-food-catalog.ts --portions-only` rewrites them without touching products). A diary entry logged by portion stores the portion label, its amount and the count; its amount is the portion amount times the count.

## Search benchmark

The benchmark ran on PostgreSQL 17.12 in the isolated Docker `food_catalog_test` database over 439,507 distinct rows imported from 439,508 JSONL records (one source-record duplicate). The GIN-only baseline table and indexes occupied 527 MB total (244 MB indexes). A temporary GiST index using `gist_trgm_ops(siglen=64)` occupied 97 MB; with both trigram indexes present the total was 624 MB. The temporary experiment index was dropped after measurement. The follow-up migration switches GIN to GiST because KNN queries use GiST; the prefix B-tree serves prefix requests, and plans did not choose GIN for the tested trigram filter when GiST was available.

`scripts/nutrition/compare-trigram-search.ts` compared GIN filtering plus sorting against trigram word-similarity filtering at 30 sequential repeats after five warmups. At 439,507 rows, p95 values for similarity+substring vs word-similarity were: `chocolate` 1,430 vs 1,229 ms; typo `choclate` 555 vs 1,430 ms; brand-only `kellogg` 92 vs 100 ms; `whole milk` 355 vs 159 ms. The typo matcher returned the intended Chocolate records, but the word query ranked existing misspellings above corrections.

`scripts/nutrition/benchmark-gist-knn.ts` compared filtered GiST KNN queries at the same row count and warm sequential protocol (ms, p50/p95/p99):

| Query | One-token similarity distance | Word distance |
| --- | ---: | ---: |
| `chocolate` | 101/141/152 | 3/3/3 |
| typo `choclate` | 101/113/114 | 111/129/130 |
| brand-only `kellogg` | 79/91/92 | 2/3/3 |
| `whole milk` | 97/107/114 | 4/4/5 |

All top 20 single-token similarity results for `choclate` contained Chocolate; the word-distance list contained only 9 Chocolate corrections because existing misspellings ranked exactly. The adapter therefore uses similarity-distance for one token and word-distance for multiple tokens. The final adapter was then measured with GIN removed, matching the follow-up migration index set. `scripts/nutrition/benchmark-food-search.ts 30` (10 warmups, then 30 sequential repeats; ms p50/p95/p99) reported: prefix `ch`: 61/66/76; prefix `cho`: 34/36/39; one-token `chocolate`: 81/86/90; multi-token `whole milk`: 122/134/137; valid barcode: 0.73/0.83/0.84. Each case returned 20 results (barcode returned 1). The adapter's `EXPLAIN (ANALYZE, BUFFERS)` for one-token similarity `%` plus KNN used `food_catalog_search_gist_idx` (`Index Scan ... Index Cond ... Order By`); multi-token word KNN did likewise. The exact barcode query used `food_catalog_barcode_idx`. Prefix matching uses a small exact-first branch plus a limit-only prefix branch to avoid sorting all candidates; two-letter `ch` stopped after scanning 105 nonmatches. No measured path required a full-result sort or a sequential scan of the full table. GIN was 102 MB and was not selected in KNN plans; GiST was 97 MB and handled fuzzy filters and KNN, so the migration replaces GIN rather than keeping both. The prefix index remains alongside GiST. These are warm-cache, loopback, serial DB latencies, not production or concurrent-load measurements; a physical-label relevance set and parallel load test remain outstanding.

### Update: production search uses GIN (2026-12-12)

The earlier GiST choice assumed the search used distance-ordered KNN. The production query orders by match tier first and distance second, so the KNN path is never used: the planner filters with the trigram index and sorts the matched rows (EXPLAIN on production: `Sort` over `Bitmap Heap Scan`). The benchmarks above used queries without the tier ordering, so they do not describe production.

Measured on a copy of the catalog (3,215,492 products, PostgreSQL 17 with default memory settings) with the production search pipeline over 52 cases: median 1100 ms with GiST and 82 ms with GIN; p95 2808 ms and 310 ms; slowest 3214 ms and 403 ms; common words stay under 310 ms. Results and the top products match. Migration `20261212200000_food_catalog_gin_search` replaces the trigram GiST indexes with GIN and is built CONCURRENTLY. The spelling vocabulary keeps its GiST index, which uses distance ordering.

## Local commands

```powershell
python scripts/nutrition/download_sources.py
python scripts/nutrition/normalize_food_data.py usda-foundation "$env:LOCALAPPDATA/BodyCast/nutrition/raw/FoodData_Central_foundation_food_json_2026-10-29.zip" "$env:LOCALAPPDATA/BodyCast/nutrition/normalized/foundation-2026-10.jsonl" --version 2026-10
python scripts/nutrition/normalize_food_data.py usda-sr-legacy "$env:LOCALAPPDATA/BodyCast/nutrition/raw/FoodData_Central_sr_legacy_food_json_2018-04.zip" "$env:LOCALAPPDATA/BodyCast/nutrition/normalized/sr-legacy-2018-04.jsonl" --version 2018-04
python scripts/nutrition/normalize_food_data.py usda-branded "$env:LOCALAPPDATA/BodyCast/nutrition/raw/FoodData_Central_branded_food_json_2026-10-29.zip" "$env:LOCALAPPDATA/BodyCast/nutrition/normalized/branded-2026-10.jsonl" --version 2026-10
npx tsx scripts/nutrition/load-food-catalog.ts "$env:LOCALAPPDATA/BodyCast/nutrition/normalized/branded-2026-10.jsonl"
npx tsx scripts/nutrition/benchmark-gist-knn.ts 30
```

The loader uses the normal `DATABASE_URL`; point it only at a disposable/local database. A full branded normalization expands roughly 3.17 GB before JSONL output and requires suitable disk space. Keep the LocalAppData directory in the backup plan; it is not in repository backups.
