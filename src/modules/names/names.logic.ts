/**
 * Traditional naming syllables (namakshara) per nakshatra pada, used only to filter baby
 * names by nakshatra/rashi as the brief asks. Each pada lists its accepted Latin spellings.
 */
export const NAKSHATRA_SYLLABLES: string[][][] = [
  [['chu'], ['che'], ['cho'], ['la']], // 1 Ashwini
  [['li'], ['lu'], ['le'], ['lo']], // 2 Bharani
  [['a'], ['i'], ['u'], ['e']], // 3 Krittika
  [['o'], ['va', 'ba'], ['vi', 'bi'], ['vu', 'bu']], // 4 Rohini
  [['ve', 'be'], ['vo', 'bo'], ['ka'], ['ki']], // 5 Mrigashira
  [['ku'], ['gha'], ['ng'], ['chha']], // 6 Ardra
  [['ke'], ['ko'], ['ha'], ['hi']], // 7 Punarvasu
  [['hu'], ['he'], ['ho'], ['da']], // 8 Pushya
  [['di'], ['du'], ['de'], ['do']], // 9 Ashlesha
  [['ma'], ['mi'], ['mu'], ['me']], // 10 Magha
  [['mo'], ['ta'], ['ti'], ['tu']], // 11 Purva Phalguni
  [['te'], ['to'], ['pa'], ['pi']], // 12 Uttara Phalguni
  [['pu'], ['sha'], ['na'], ['tha']], // 13 Hasta
  [['pe'], ['po'], ['ra'], ['ri']], // 14 Chitra
  [['ru'], ['re'], ['ro'], ['ta']], // 15 Swati
  [['ti'], ['tu'], ['te'], ['to']], // 16 Vishakha
  [['na'], ['ni'], ['nu'], ['ne']], // 17 Anuradha
  [['no'], ['ya'], ['yi'], ['yu']], // 18 Jyeshtha
  [['ye'], ['yo'], ['bha'], ['bhi']], // 19 Mula
  [['bhu'], ['dha'], ['pha', 'fa'], ['dha']], // 20 Purva Ashadha
  [['bhe'], ['bho'], ['ja'], ['ji']], // 21 Uttara Ashadha
  [['ju', 'khi'], ['je', 'khu'], ['jo', 'khe'], ['kho']], // 22 Shravana
  [['ga'], ['gi'], ['gu'], ['ge']], // 23 Dhanishta
  [['go'], ['sa'], ['si'], ['su']], // 24 Shatabhisha
  [['se'], ['so'], ['da'], ['di']], // 25 Purva Bhadrapada
  [['du'], ['tha'], ['jha'], ['tra']], // 26 Uttara Bhadrapada
  [['de'], ['do'], ['cha'], ['chi']], // 27 Revati
];

/** Lowercase ASCII without diacritics ("Ānanda" → "ananda"). */
export function normalizeLatin(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

/** Rashi (1..12) of a nakshatra pada: each rashi spans nine padas. */
export const rashiOfPada = (nakshatra: number, pada: number) => Math.floor(((nakshatra - 1) * 4 + (pada - 1)) / 9) + 1;

/** Nakshatras and rashis whose syllables start the name (longest matching syllable wins). */
export function suggestFromName(latin: string): { nakshatras: number[]; rashis: number[] } {
  const name = normalizeLatin(latin);
  let best = 0;
  let hits: { n: number; pada: number }[] = [];
  NAKSHATRA_SYLLABLES.forEach((padas, i) =>
    padas.forEach((spellings, p) => {
      for (const syl of spellings) {
        if (!name.startsWith(syl)) continue;
        if (syl.length > best) {
          best = syl.length;
          hits = [];
        }
        if (syl.length === best) hits.push({ n: i + 1, pada: p + 1 });
      }
    }),
  );
  return {
    nakshatras: [...new Set(hits.map((h) => h.n))].sort((a, b) => a - b),
    rashis: [...new Set(hits.map((h) => rashiOfPada(h.n, h.pada)))].sort((a, b) => a - b),
  };
}
