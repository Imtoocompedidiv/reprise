type Decimal = { n: bigint; scale: number };
const pow10 = (n: number) => 10n ** BigInt(n);

function parse(value: string): Decimal {
  const cleaned = value
    .trim()
    .replace(/[\s\u00a0\u202f]/g, "")
    .replace(/€$/u, "")
    .replace(",", ".");
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,2}))?$/.exec(cleaned);
  if (!match) throw new Error("Saisissez un nombre, par exemple 48,50.");
  const exp = Number(match[4] ?? "0");
  let scale = (match[3] ?? "").length - exp;
  let n = BigInt(`${match[1] === "-" ? "-" : ""}${match[2]}${match[3] ?? ""}`);
  if (Math.abs(exp) > 18 || scale > 12 || cleaned.length > 40)
    throw new Error("Précision numérique non prise en charge.");
  if (scale < 0) {
    n *= pow10(-scale);
    scale = 0;
  }
  if (n > 1_000_000_000_000n * pow10(scale) || n < -1_000_000_000_000n * pow10(scale))
    throw new Error("Valeur hors plage (± 1 000 milliards).");
  while (scale > 0 && n % 10n === 0n) {
    n /= 10n;
    scale--;
  }
  return { n, scale };
}
function stringify({ n, scale }: Decimal): string {
  const sign = n < 0 ? "-" : "";
  const digits = (n < 0 ? -n : n).toString().padStart(scale + 1, "0");
  return sign + (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);
}
export function decimal(value: string): string {
  return stringify(parse(value));
}
export function maybeDecimal(value: string): string | undefined {
  try {
    return decimal(value);
  } catch {
    return undefined;
  }
}
export function money(value: string | undefined): string {
  if (value === undefined) return "—";
  const parsed = maybeDecimal(value);
  return parsed === undefined
    ? value
    : new Intl.NumberFormat("fr-FR", {
        style: "currency",
        currency: "EUR",
        maximumFractionDigits: 6,
      }).format(Number(parsed));
}
export function multiply(a: string, b: string): string {
  const x = parse(a);
  const y = parse(b);
  return stringify({ n: x.n * y.n, scale: x.scale + y.scale });
}
export function add(values: string[]): string {
  const items = values.map(parse);
  const scale = Math.max(0, ...items.map((i) => i.scale));
  return stringify({ n: items.reduce((sum, i) => sum + i.n * pow10(scale - i.scale), 0n), scale });
}
export function rounded(value: string, places = 2): string {
  const d = parse(value);
  if (d.scale <= places) return stringify(d);
  const factor = pow10(d.scale - places);
  const sign = d.n < 0n ? -1n : 1n;
  const n = ((d.n * sign + factor / 2n) / factor) * sign;
  return stringify({ n, scale: places });
}
