const phonePrefixes = /^(?:010|011|016|017|018|019|050|060|070|080)/;
const separators = /[\s\-‐‑–—−]/g;

export function normalizeLogenTracking(value) {
  const digits = String(value ?? '').normalize('NFKC').trim()
    .replace(/^\[([^\]]+)\]$/, '$1').replace(separators, '');
  return /^\d{11}$/.test(digits) && !phonePrefixes.test(digits) ? digits : '';
}

export function formatLogenTracking(digits) {
  return digits.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3');
}

export function extractLogenTracking(text) {
  const candidates = [];
  for (const line of text.normalize('NFKC').split(/\r?\n/)) {
    const matches = line.match(/\[\s*\d{11}\s*\]|\b\d{3} *[-‐‑–—−] *\d{4} *[-‐‑–—−] *\d{4}\b|\b\d{11}\b/g) || [];
    for (const match of matches) {
      const number = normalizeLogenTracking(match);
      if (number) candidates.push(number);
    }
  }
  return candidates;
}
