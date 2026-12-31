/** make user-supplied names safe to draw on a card: fancy unicode letters -> plain, emoji out, control chars out */
exports.clean = (s, fallback = '') => {
  const t = String(s ?? '')
    .normalize('NFKC') // 𝘕𝘰𝘸 -> Now, ＫＩＡＮ -> KIAN
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f\u20e3]/gu, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t || fallback;
};
