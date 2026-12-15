import { describe, expect, it } from "vitest";
import { hasCyrillic, storedTranslations, translationKey, ukrainianVocabulary } from "@/modules/food-catalog/food-word-translation";

describe("food word translation", () => {
  it("detects Cyrillic tokens and leaves Latin ones alone", () => {
    expect(hasCyrillic("шоколад")).toBe(true);
    expect(hasCyrillic("chocolate")).toBe(false);
    expect(hasCyrillic("")).toBe(false);
  });

  it("stores keys the way the catalog normalizes text, so a typed word and a stored word compare equal", () => {
    expect(translationKey("Épices")).toBe("epices");
    expect(translationKey("ЙОГУРТ")).toBe("иогурт");
    // The catalog normalization also drops ї to і and turns an apostrophe into a space; both sides match this way.
    expect(translationKey("спеції")).toBe("спеціі");
    expect(translationKey("з'їсти")).toBe("з істи");
    expect(translationKey("з'їсти")).toBe(translationKey("З’ЇСТИ"));
  });

  it("keeps the most frequent source word for one key and stores no Ukrainian for a non-ok row", () => {
    const stored = storedTranslations([
      { word: "Épice", lang: "fr", ua: "спеція", status: "ok", freq: 3 },
      { word: "epice", lang: "fr", ua: "спеціі", status: "ok", freq: 9 },
      { word: "fromage", lang: "fr", ua: "сир", status: "check", freq: 5 },
      { word: "x", lang: "-", ua: "", status: "skip", freq: 1 },
    ]);
    expect(stored).toEqual(expect.arrayContaining([
      { word: "epice", lang: "fr", ua: "спеціі", status: "ok", freq: 9 },
      { word: "fromage", lang: "fr", ua: "", status: "check", freq: 5 },
      { word: "x", lang: "-", ua: "", status: "skip", freq: 1 },
    ]));
    expect(stored).toHaveLength(3);
  });

  it("drops an ok row whose Ukrainian is empty after normalization", () => {
    expect(storedTranslations([{ word: "x", lang: "de", ua: "   ", status: "ok", freq: 1 }])).toEqual([]);
  });

  it("builds the Ukrainian vocabulary from single words of ok phrases, summing source frequencies", () => {
    const vocab = ukrainianVocabulary([
      { ua: "цільні продукти", status: "ok", freq: 10 },
      { ua: "цільні", status: "ok", freq: 5 },
      { ua: "сир", status: "check", freq: 100 },
      { ua: "шоколад шоколад", status: "ok", freq: 7 },
    ]);
    expect(vocab.get("цільні")).toBe(15);
    expect(vocab.get("продукти")).toBe(10);
    expect(vocab.get("шоколад")).toBe(7);
    expect(vocab.has("сир")).toBe(false);
  });
});
