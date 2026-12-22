'use strict';
// Timed lyrics: LRC parsing, and splitting each line into syllables with a time for each.
//
// Most songs come with a time for every word ("<mm:ss.xx>word"); a word's syllables share its real
// duration. Songs timed by line only get an estimate: the line's syllables spread over its length.

const lrcMs = (m, s) => Math.round((Number(m) * 60 + Number(s.replace(':', '.'))) * 1000);

/** Parses LRC: `[mm:ss.xx]text`, several stamps per line, `<mm:ss.xx>` word stamps, `[offset:ms]`. */
function parseLrc(text) {
  let offset = 0;
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const off = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/i);
    if (off) { offset = Number(off[1]); continue; }
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, '');
    const words = [...body.matchAll(/<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>([^<]*)/g)].map((m) => ({ t: lrcMs(m[1], m[2]) - offset, text: m[3] }));
    const plain = body.replace(/<\d[^>]*>/g, '').trim();
    // Word times are absolute, so they only fit a line that is sung once.
    for (const m of stamps) out.push({ t: lrcMs(m[1], m[2]) - offset, text: plain, words: stamps.length === 1 && words.some((w) => w.text.trim()) ? words : null });
  }
  out.sort((a, b) => a.t - b.t);
  out.forEach((line, i) => { line.syllables = lineSyllables(line, out[i + 1]?.t ?? Infinity); });
  return out;
}

const VOWEL = /[aeiouyæøœаеёиоуыэюяіїєαεηιουω]/i;
const SPLITTABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{M}\p{P}\p{S}\d]+$/u;
const ONE_PER_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Splits one word into syllables by its vowels. Close enough to follow by eye; no dictionary. */
function splitSyllables(word) {
  const [, lead, core, tail] = word.match(/^(\s*)(.*?)(\s*)$/s);
  let parts;
  if (ONE_PER_CHARACTER.test(core)) {
    // One character is one syllable; small kana, long marks and punctuation stay with the one before.
    parts = core.match(/[^\s](?:[ぁぃぅぇぉゃゅょっァィゥェォャュョッー]|[\p{M}\p{P}])*/gu) || [core];
  } else if (!SPLITTABLE.test(core)) {
    parts = [core]; // joined scripts such as Arabic would break apart
  } else {
    const chars = [...core.normalize('NFC')];
    const mask = chars.map((c) => (/\p{L}/u.test(c) ? (VOWEL.test(c.normalize('NFD')[0]) ? 'v' : 'c') : '-')).join('');
    // Consonants, vowels, then the consonants that close the syllable: all but the last before a vowel.
    const cuts = mask.match(/[^v]*v+(?:[^v]+$|[^v]+(?=[^v]v))?/g) || [mask];
    let at = 0;
    parts = cuts.map((c) => chars.slice(at, (at += c.length)).join(''));
    if (at < chars.length) parts[parts.length - 1] += chars.slice(at).join('');
    // A silent e ("love", "times", "called") isn't a syllable; "-le" and "-ted"/"-ded" are.
    const last = parts.at(-1);
    if (parts.length > 1 && /^[^aeiouy]*e[sd]?[^\p{L}]*$/iu.test(last) && !/^([^aeiouy]?le|[td]ed|(?:s|z|x|c|g|ch|sh)es)[^\p{L}]*$/iu.test(last)) {
      parts.splice(-2, 2, parts.at(-2) + last);
    }
  }
  parts[0] = lead + parts[0];
  parts[parts.length - 1] += tail;
  return parts;
}

/** A line as [{ t, end, text }], one per syllable. */
function lineSyllables(line, nextLine) {
  if (!line.text) return [];
  let words = line.words;
  if (!words) {
    const texts = line.text.match(/\S+\s*/g);
    const count = texts.reduce((n, w) => n + splitSyllables(w).length, 0);
    // Singing rarely takes longer than this per syllable; a long gap is a break, not a slow line.
    const span = Math.min((nextLine - line.t) * 0.92, count * 330 + 200);
    let t = line.t;
    words = texts.map((text) => { const w = { t, text }; t += span * (splitSyllables(text).length / count); return w; });
    words.push({ t, text: '' });
  }
  const out = [];
  words.forEach((w, i) => {
    if (!w.text.trim()) { if (out.length) out.at(-1).text += w.text; return; }
    const parts = splitSyllables(w.text);
    const end = Math.max(w.t, words[i + 1]?.t ?? Math.min(nextLine, w.t + parts.length * 330));
    // Longer syllables take a little longer to sing.
    const weight = parts.map((p) => 2 + p.trim().length);
    const total = weight.reduce((a, b) => a + b, 0);
    let t = w.t;
    parts.forEach((text, j) => { const d = (end - w.t) * (weight[j] / total); out.push({ t, end: t + d, text }); t += d; });
  });
  return out;
}
