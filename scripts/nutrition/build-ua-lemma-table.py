"""Builds src/modules/food-catalog/data/food-lemma-ua-v1.json: Ukrainian word form -> lemma.

The vocabulary is the words of the Ukrainian catalog names, plus any words in --extra (a text or a list of words, for
example a food list to test against). For each lemma that vocabulary reaches, every inflected form of its paradigm is
added, so a query form of a food word maps to the same lemma as the catalog name. Only forms whose lemma differs from
the form itself are written; a word without an entry keeps its own form.

Source: pymorphy3 (MIT) with the pymorphy3-dicts-uk dictionary. That dictionary package declares GPLv3 and is built from
LanguageTool data, so the generated table is derived from it. The output is NOT committed (it is gitignored). The search
reads it from BODYCAST_FOOD_LEMMA_TABLE, or from the default generated path, and falls back to the endings rules without it.

Usage (Python 3.10+):
  pip install pymorphy3 pymorphy3-dicts-uk
  python scripts/nutrition/build-ua-lemma-table.py [--extra words.txt] [--out path.json]
"""

import argparse
import json
import pathlib
import re

import pymorphy3

ROOT = pathlib.Path(__file__).resolve().parents[2]
DEFAULT_NAMES = ROOT / "src/modules/food-catalog/data/food-name-ua-v1.json"
DEFAULT_OUT = ROOT / "src/modules/food-catalog/data/food-lemma-ua-v1.json"
WORD = re.compile(r"[а-яіїєґ'’ʼ`]+")


def clean(word: str) -> str:
    """Lowercase, apostrophes removed; ї and й kept, because the dictionary needs the real spelling."""
    return word.lower().replace("'", "").replace("’", "").replace("ʼ", "").replace("`", "")


def norm(word: str) -> str:
    """Same normalization as normalizeUaWord in food-name-ua-match.ts; applied to keys and lemmas only."""
    return clean(word).replace("ї", "і").replace("й", "и")


def words_of(text: str):
    for raw in WORD.findall(text.lower()):
        word = clean(raw)
        if len(word) >= 3:
            yield word


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--names", type=pathlib.Path, default=DEFAULT_NAMES)
    parser.add_argument("--extra", type=pathlib.Path, action="append", default=[])
    parser.add_argument("--out", type=pathlib.Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    vocabulary = set()
    for name in json.loads(args.names.read_text(encoding="utf-8"))["names"].values():
        vocabulary.update(words_of(name))
    for extra in args.extra:
        vocabulary.update(words_of(extra.read_text(encoding="utf-8")))

    morph = pymorphy3.MorphAnalyzer(lang="uk")

    def best_lemma(word: str) -> str:
        """The dictionary's most likely lemma for a real (not normalized) word, returned normalized."""
        return norm(morph.parse(word)[0].normal_form)

    forms: dict[str, str] = {}
    lemma_words = set()
    for word in sorted(vocabulary):
        key, lemma = norm(word), best_lemma(word)
        lemma_words.add(morph.parse(word)[0].normal_form)
        if lemma != key:
            forms[key] = lemma

    for lemma_word in sorted(lemma_words):
        parses = [p for p in morph.parse(lemma_word) if p.normal_form == lemma_word]
        if not parses:
            continue
        for form in parses[0].lexeme:
            key = norm(form.word)
            if len(key) < 2 or key in forms:
                continue
            lemma = best_lemma(form.word)
            if lemma != key:
                forms[key] = lemma

    lemmas = {norm(w) for w in lemma_words}

    table = {
        "version": 1,
        "source": "pymorphy3 2.0.6 with pymorphy3-dicts-uk 2.4.1.1.1663094765 (GPLv3); paradigms of catalog food lemmas",
        "license_note": "Derived from a GPLv3 dictionary. Confirm the license before committing this file.",
        "forms": dict(sorted(forms.items())),
    }
    args.out.write_text(json.dumps(table, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"vocabulary {len(vocabulary)} words, lemmas {len(lemmas)}, entries {len(forms)} -> {args.out}")


if __name__ == "__main__":
    main()
