// 한글 초성 검색 지원 (예: "ㅈㅇㄴ" → "좋은날")

const CHO = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

export function toChoseong(str) {
  let out = '';
  for (const ch of String(str || '')) {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code >= 0 && code <= 11171) out += CHO[Math.floor(code / 588)];
    else out += ch;
  }
  return out;
}

const isChoseongOnly = (s) => /^[ㄱ-ㅎ\s]+$/.test(s);

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');

/** 검색어가 대상 문자열과 일치하는지 (일반 포함 검색 + 초성 검색) */
export function matches(target, query) {
  const q = norm(query);
  if (!q) return true;
  const t = norm(target);
  if (t.includes(q)) return true;
  if (isChoseongOnly(q)) return toChoseong(t).includes(q);
  return false;
}
