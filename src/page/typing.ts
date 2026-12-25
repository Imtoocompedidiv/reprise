/** Values as people type them. */
import type { Locale } from "./protocol.ts";

/**
 * What was typed, with a number written as files write it: "1 234,5" in French and "1,234.5" in English are
 * both 1234.5, "20 %" is 0.2, "vrai" is TRUE. Anything else is left as it is.
 */
export function asInFile(typed: string, locale: Locale): string {
  if (locale === "fr" && /^\s*(vrai|faux)\s*$/i.test(typed)) return /vrai/i.test(typed) ? "true" : "false";
  const bare = typed.trim().replace(/^([+-]?)[€$£]\s*/, "$1").replace(/\s*[€$£]$/, "");
  const number = locale === "fr" ? /^([+-]?)([1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+|\d*)(?:[.,](\d*))?\s*(%?)$/ : /^([+-]?)([1-9]\d{0,2}(?:,\d{3})+|\d*)(?:\.(\d*))?\s*(%?)$/;
  const [, sign, whole = "", decimals = "", percent] = number.exec(bare) ?? [];
  if (!whole && !decimals) return typed;
  const digits = whole.replace(/\D/g, "");
  // The point is moved in the text, so that no digit is lost to a division.
  const text = percent ? `${digits.padStart(3, "0").slice(0, -2)}.${digits.padStart(3, "0").slice(-2)}${decimals}` : `${digits || "0"}.${decimals || "0"}`;
  return sign.replace("+", "") + String(Number(text));
}
