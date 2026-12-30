import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openModelProcess, type ModelHost } from "../local-model/model-host.js";
import { normalizeText, phonemize } from "./phonemize.js";

/** What kokoro-js 1.2.1 made of these texts. */
const KOKORO_JS: Array<[text: string, accent: "american" | "british", phonemes: string]> = [
  ["In 1995, Dr. Smith paid $3.50 at 7:05 for 1,200 beads.", "american", "ɪn nˈaɪntiːn nˈaɪndi fˈaɪv, dˈɑːktɚ smˈɪθ pˈeɪd θɹˈiː dˈɑːlɚz ænd fˈɪfti sˈɛnts æt sˈɛvən ˈoʊ fˈaɪv fɔːɹ wˈʌn θˈaʊzənd tˈuː hˈʌndɹɪd bˈiːdz."],
  ["In 1995, Dr. Smith paid $3.50 at 7:05 for 1,200 beads.", "british", "ɪn nˈaɪntiːn nˈaɪnti fˈaɪv, dˈɒktə smˈɪθ pˈeɪd θɹˈiː dˈɒləz and fˈɪfti sˈɛnts at sˈɛvən ˈəʊ fˈaɪv fɔː wˈɒn θˈaʊzənd tˈuː hˈʌndɹɪd bˈiːdz."],
  ["Yeah, it's Kokoro's turn; 3.14 isn't 2-3!", "american", "jˈɛə, ɪts kˈoʊkəɹoʊz tˈɜːn; θɹˈiː pˈɔɪnt wˈʌn fˈoːɹ ˌɪzənt tˈuː tə θɹˈiː!"],
  ["Yeah, it's Kokoro's turn; 3.14 isn't 2-3!", "british", "jˈɛə, ɪts kˈəʊkəɹəʊz tˈɜːn; θɹˈiː pˈɔɪnt wˈɒn fˈɔːɹ ˌɪzənt tˈuː tə θɹˈiː!"],
  ["The '90s, Mrs. Hill (from the U.S.A. team) said: “It costs £1 or $2 million.”", "american", "ðə nˈaɪndiz, mˈɪsɪz hˈɪl «fɹʌmðə jˈuːˈɛsˈeɪ tˈiːm» sˈɛd: \"ɪt kˈɔsts wˈʌn pˈaʊnd ɔːɹ tˈuː mˈɪliən dˈɑːlɚz.\""],
  ["The '90s, Mrs. Hill (from the U.S.A. team) said: “It costs £1 or $2 million.”", "british", "ðə nˈaɪntiz, mˈɪsɪz hˈɪl «fɹʌmðə jˈuːˈɛsˈeɪ tˈiːm» sˈɛd: \"ɪt kˈɒsts wˈɒn pˈaʊnd ɔː tˈuː mˈɪliən dˈɒləz.\""],
  ["Ninety-nine 1900s radios at 12:00, 1805 and 2007.", "american", "nˈaɪndinˈaɪn nˈaɪntiːn hˈʌndɹɪdz ɹˈeɪdɪˌoʊz æt twˈɛlv əklˈɑːk, ˈeɪtiːn ˈoʊ fˈaɪv ænd tˈuː θˈaʊzənd sˈɛvən."],
  ["Ninety-nine 1900s radios at 12:00, 1805 and 2007.", "british", "nˈaɪntinˈaɪn nˈaɪntiːn hˈʌndɹɪdz ɹˈeɪdɪˌəʊz at twˈɛlv əklˈɒk, ˈeɪtiːn ˈəʊ fˈaɪv and tˈuː θˈaʊzənd ən sˈɛvən."],
  ["A.B.C. d, etc. and X's; 5S?", "american", "ˈeɪbˈiːsˈiː dˈiː, ɛtsˈɛtɹə. ænd ˈɛksᵻz; fˈaɪv ˈɛs?"],
  ["A.B.C. d, etc. and X's; 5S?", "british", "ˈeɪbˈiːsˈiː dˈiː, ɛtsˈɛtɹə. and ˈɛksɪz; fˈaɪv ˈɛs?"],
  ["No punctuation here", "american", "nˈoʊ pˌʌŋktʃuːˈeɪʃən hˈɪɹ"],
  ["No punctuation here", "british", "nˈəʊ pˌʌŋktʃuːˈeɪʃən hˈiə"],
];

describe("phonemize", () => {
  // Real eSpeak, in a child because it installs global error handlers.
  const entry = pathToFileURL(createRequire(import.meta.url).resolve("phonemizer")).href;
  const program = `
import { phonemize } from ${JSON.stringify(entry)};
export default () => ({ say: async ({ text, language }) => (await phonemize(text, language)).join(" ") });
`;
  let host: ModelHost;
  beforeAll(() => {
    host = openModelProcess(program, { label: "eSpeak", onClosed: () => {} });
  });
  afterAll(() => host.close(new Error("done")));

  it.each(KOKORO_JS)("reads %j in %s English as kokoro-js did", async (text, accent, phonemes) => {
    const espeak = (texts: string[], language: string) =>
      Promise.all(texts.map((part) => host.call<string>("say", { text: part, language })));
    expect(await phonemize(text, accent, espeak)).toBe(phonemes);
  });
});

describe("normalizeText", () => {
  it.each([
    ["$1 and £1.01", "1 dollar and 1 pound and 1 penny"],
    ["$0.50", "0 dollars and 50 cents"],
    ["1905, 1900 and 1066", "19 oh 5, 19 hundred and 1066"],
    ["at 9:00 or 12:45", "at 9 o'clock or 12 45"],
  ])("spells out %j", (text, spoken) => {
    expect(normalizeText(text)).toBe(spoken);
  });
});
