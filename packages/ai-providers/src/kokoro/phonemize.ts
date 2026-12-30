/**
 * English text to the phonemes Kokoro reads.
 *
 * Ported from kokoro.js by hexgrad and Xenova
 * (https://github.com/hexgrad/kokoro, kokoro.js/src/phonemize.js), Apache
 * License 2.0. Changed: TypeScript, and eSpeak is passed in because it runs
 * in the model's process.
 */

/** eSpeak NG: the phonemes of each text, in order. */
export type Espeak = (texts: string[], language: "en-us" | "en") => Promise<string[]>;

/** Years and clock times, read in two parts. */
function splitNumber(match: string): string {
  if (match.includes(".")) return match;
  if (match.includes(":")) {
    const [hour, minute] = match.split(":").map(Number);
    if (minute === 0) return `${hour} o'clock`;
    return minute < 10 ? `${hour} oh ${minute}` : `${hour} ${minute}`;
  }
  const year = parseInt(match.slice(0, 4), 10);
  if (year < 1100 || year % 1000 < 10) return match;
  const left = match.slice(0, 2);
  const right = parseInt(match.slice(2, 4), 10);
  const suffix = match.endsWith("s") ? "s" : "";
  if (year % 1000 >= 100) {
    if (right === 0) return `${left} hundred${suffix}`;
    if (right < 10) return `${left} oh ${right}${suffix}`;
  }
  return `${left} ${right}${suffix}`;
}

function readMoney(match: string): string {
  const bill = match[0] === "$" ? "dollar" : "pound";
  const amount = match.slice(1);
  if (Number.isNaN(Number(amount))) return `${amount} ${bill}s`;
  if (!amount.includes(".")) return `${amount} ${bill}${amount === "1" ? "" : "s"}`;
  const [whole, fraction] = amount.split(".");
  const count = parseInt(fraction.padEnd(2, "0"), 10);
  const coins = match[0] === "$" ? (count === 1 ? "cent" : "cents") : count === 1 ? "penny" : "pence";
  return `${whole} ${bill}${whole === "1" ? "" : "s"} and ${count} ${coins}`;
}

function readDecimal(match: string): string {
  const [whole, fraction] = match.split(".");
  return `${whole} point ${fraction.split("").join(" ")}`;
}

/** Spell out what eSpeak would misread. */
export function normalizeText(text: string): string {
  return (
    text
      // Quotes and brackets
      .replace(/[‘’]/g, "'")
      .replace(/«/g, "“")
      .replace(/»/g, "”")
      .replace(/[“”]/g, '"')
      .replace(/\(/g, "«")
      .replace(/\)/g, "»")
      // Full-width punctuation
      .replace(/、/g, ", ")
      .replace(/。/g, ". ")
      .replace(/！/g, "! ")
      .replace(/，/g, ", ")
      .replace(/：/g, ": ")
      .replace(/；/g, "; ")
      .replace(/？/g, "? ")
      // Whitespace
      .replace(/[^\S \n]/g, " ")
      .replace(/  +/, " ")
      .replace(/(?<=\n) +(?=\n)/g, "")
      // Abbreviations
      .replace(/\bD[Rr]\.(?= [A-Z])/g, "Doctor")
      .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, "Mister")
      .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, "Miss")
      .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, "Mrs")
      .replace(/\betc\.(?! [A-Z])/gi, "etc")
      .replace(/\b(y)eah?\b/gi, "$1e'a")
      // Numbers and money
      .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, splitNumber)
      .replace(/(?<=\d),(?=\d)/g, "")
      .replace(/[$£]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b|[$£]\d+\.\d\d?\b/gi, readMoney)
      .replace(/\d*\.\d+/g, readDecimal)
      .replace(/(?<=\d)-(?=\d)/g, " to ")
      .replace(/(?<=\d)S/g, " S")
      // Possessives
      .replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S")
      .replace(/(?<=X')S\b/g, "s")
      // Initials
      .replace(/(?:[A-Za-z]\.){2,} [a-z]/g, (initials) => initials.replace(/\./g, "-"))
      .replace(/(?<=[A-Z])\.(?=[A-Z])/gi, "-")
      .trim()
  );
}

const PUNCTUATION = /(?:\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;

/** The text cut at punctuation, which is kept: the model reads it as pauses. */
function sections(text: string): { punctuation: boolean; text: string }[] {
  const parts: { punctuation: boolean; text: string }[] = [];
  let end = 0;
  for (const match of text.matchAll(PUNCTUATION)) {
    if (end < match.index) parts.push({ punctuation: false, text: text.slice(end, match.index) });
    parts.push({ punctuation: true, text: match[0] });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ punctuation: false, text: text.slice(end) });
  return parts;
}

/** The phonemes of `text` in American or British English. */
export async function phonemize(text: string, accent: "american" | "british", espeak: Espeak): Promise<string> {
  const parts = sections(normalizeText(text));
  const spoken = await espeak(
    parts.filter((part) => !part.punctuation).map((part) => part.text),
    accent === "american" ? "en-us" : "en"
  );
  let next = 0;
  const phonemes = parts
    .map((part) => (part.punctuation ? part.text : spoken[next++]))
    .join("")
    // https://en.wiktionary.org/wiki/kokoro#English
    .replace(/kəkˈoːɹoʊ/g, "kˈoʊkəɹoʊ")
    .replace(/kəkˈɔːɹəʊ/g, "kˈəʊkəɹəʊ")
    .replace(/ʲ/g, "j")
    .replace(/r/g, "ɹ")
    .replace(/x/g, "k")
    .replace(/ɬ/g, "l")
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, " ")
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, "z");
  return (accent === "american" ? phonemes.replace(/(?<=nˈaɪn)ti(?!ː)/g, "di") : phonemes).trim();
}
