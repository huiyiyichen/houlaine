// 哪里算一句话的开头和结尾。规则照 docs/13 4.2，从后端 server/verify.js 的 boundaryAt 照搬过来
// （服务器只下发 web/，前端引不到那个文件）。改规则要两边一起改。
const STOP = /[。！？!?…；;~～]/u;
const CLAUSE = /[。！？!?…；;~～，,：:]/u;
const SPACE = /\s/u;
const WORD = /[\p{L}\p{N}]/u;
const LATIN_OR_NUMBER = /[\p{Script=Latin}\p{N}]/u;
const NEGATION = /[不没未别无非勿莫]/u;
const SEPARATOR = /([-=_*·—－])\1{2,}/u;

const separatorEndsAt = (text, index) => index >= 2 && SEPARATOR.test(text.slice(index - 2, index + 1));
const insideSeparator = (text, index) =>
  separatorEndsAt(text, index) || separatorEndsAt(text, index + 1) || separatorEndsAt(text, index + 2);

function separatorStartAt(text, index) {
  if (!insideSeparator(text, index)) return -1;
  while (index > 0 && text[index - 1] === text[index]) index--;
  return index;
}

function skipSpaceLeft(text, index) {
  while (index > 0 && SPACE.test(text[index - 1])) index--;
  return index;
}

function skipSpaceRight(text, index) {
  while (index < text.length && SPACE.test(text[index])) index++;
  return index;
}

const charBefore = (text, end) => [...text.slice(Math.max(0, end - 2), end)].at(-1) ?? "";

// 否定检查：往前 3 个汉字、字母或数字，加当前这一小句，两处看一处中就算有
function hasNegationBefore(text, end) {
  let words = 0;
  let inClause = true;
  while (end > 0 && (inClause || words < 3)) {
    const char = charBefore(text, end);
    end -= char.length;
    if (CLAUSE.test(char)) inClause = false;
    if (!WORD.test(char)) continue;
    if (NEGATION.test(char)) return true;
    words++;
  }
  return false;
}

function separatorIsBoundary(text, start) {
  const left = skipSpaceLeft(text, start);
  return left === 0 || STOP.test(text[left - 1]) || !hasNegationBefore(text, left);
}

// index 这个字符算不算句界
function boundaryAt(text, index) {
  const char = text[index] ?? "";
  if (STOP.test(char)) return true;
  const separator = separatorStartAt(text, index);
  if (separator !== -1) return separatorIsBoundary(text, separator);
  if (!SPACE.test(char)) return false;

  const left = skipSpaceLeft(text, index);
  const right = skipSpaceRight(text, index);
  const previous = charBefore(text, left);
  if (STOP.test(previous)) return true;
  const before = separatorStartAt(text, left - 1);
  const after = separatorStartAt(text, right);
  if (before !== -1 || after !== -1) {
    return (before !== -1 && separatorIsBoundary(text, before)) || (after !== -1 && separatorIsBoundary(text, after));
  }
  const next = String.fromCodePoint(text.codePointAt(right) ?? 0);
  return /[\p{Script=Han}”’」』）)】》]/u.test(previous) && !hasNegationBefore(text, left) && !LATIN_OR_NUMBER.test(next);
}

export const startsSentence = (text, start) => !insideSeparator(text, start) && (start === 0 || boundaryAt(text, start - 1));

export const endsSentence = (text, end) =>
  !insideSeparator(text, end - 1) && (end === text.length || boundaryAt(text, end - 1) || boundaryAt(text, end));
