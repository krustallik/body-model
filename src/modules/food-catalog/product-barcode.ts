export function isValidGtin(value: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(value)) return false;
  const expected = Number(value.at(-1));
  let sum = 0;
  let weight = 3;
  for (let index = value.length - 2; index >= 0; index -= 1) {
    sum += Number(value[index]) * weight;
    weight = weight === 3 ? 1 : 3;
  }
  return (10 - (sum % 10)) % 10 === expected;
}

/** Expand a UPC-E value to its checksum-equivalent UPC-A form for catalog lookup. */
export function expandUpcE(value: string): string | null {
  if (!/^\d{8}$/.test(value) || !/^[01]$/.test(value[0] ?? "")) return null;
  const [numberSystem, d1, d2, d3, d4, d5, d6, checkDigit] = value;
  if (!numberSystem || !d1 || !d2 || !d3 || !d4 || !d5 || !d6 || !checkDigit) return null;
  let manufacturer: string;
  let product: string;
  if (d6 <= "2") {
    manufacturer = `${d1}${d2}${d6}00`;
    product = `00${d3}${d4}${d5}`;
  } else if (d6 === "3") {
    manufacturer = `${d1}${d2}${d3}00`;
    product = `000${d4}${d5}`;
  } else if (d6 === "4") {
    manufacturer = `${d1}${d2}${d3}${d4}0`;
    product = `0000${d5}`;
  } else {
    manufacturer = `${d1}${d2}${d3}${d4}${d5}`;
    product = `0000${d6}`;
  }
  const upcA = `${numberSystem}${manufacturer}${product}${checkDigit}`;
  return isValidGtin(upcA) ? upcA : null;
}

/** Extract a GTIN from common GS1 QR payloads without opening or fetching their URL. */
export function productBarcodeFromQr(payload: string): string | null {
  const value = payload.trim();
  if (/^\d{8,14}$/.test(value)) {
    if (isValidGtin(value)) return value;
    return value.length === 8 ? expandUpcE(value) : null;
  }

  const candidates: string[] = [];
  try {
    const url = new URL(value);
    for (const [key, candidate] of url.searchParams) {
      if (/^(01|gtin|barcode|upc)$/i.test(key) && /^\d{8,14}$/.test(candidate)) candidates.push(candidate);
    }
    const segments = url.pathname.split("/").filter(Boolean);
    for (let index = 0; index < segments.length - 1; index += 1) {
      const current = decodeURIComponent(segments[index] ?? "");
      const next = decodeURIComponent(segments[index + 1] ?? "");
      if ((current === "01" || current.toLowerCase() === "product") && /^\d{8,14}$/.test(next)) candidates.push(next);
    }
  } catch {
    // GS1 element strings are not URLs.
  }

  const elementString = value.replace(/^\][A-Z]\d/, "");
  const ai01 = elementString.match(/(?:^|\x1d)01(\d{14})(?=$|\x1d|\()/)
    ?? elementString.match(/\(01\)(\d{14})/);
  if (ai01?.[1]) candidates.push(ai01[1]);
  for (const candidate of candidates) {
    if (isValidGtin(candidate)) return candidate;
    if (candidate.length === 8) {
      const upcA = expandUpcE(candidate);
      if (upcA) return upcA;
    }
  }
  return null;
}
