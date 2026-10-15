/**
 * Layer 1 — Input Sanitization.
 *
 * Runs BEFORE any LLM call.  Performs deterministic, non-LLM checks:
 *
 * 1. Enforce max input length.
 * 2. Strip control characters and zero-width / invisible Unicode.
 * 3. Normalise Unicode (NFKC) so lookalike characters don't bypass pattern checks.
 * 4. Flag inputs containing known injection patterns.
 *
 * Flagged inputs are returned with `flagged: true` and must NOT be passed
 * to the planner as-is (the caller returns a fixed refusal; stage 2 will
 * route flagged input more intelligently).
 *
 * This module has zero side effects and no I/O — it is a pure function,
 * making it trivially testable.
 */

import { INJECTION_PATTERNS, MAX_INPUT_LENGTH } from './config';

export type SanitizeResult =
  | { ok: true; sanitized: string }
  | { ok: false; flagged: true; reason: string; patterns: string[] };

/**
 * Regular expression for control characters (Cc) and invisible / zero-width
 * characters (Cf) that are commonly used in homoglyph and steganographic
 * attacks.  We intentionally keep newlines and tabs (\n \r \t) since they
 * are legitimate in conversational text, but strip everything else.
 *
 * Range breakdown:
 *   \x00-\x08  C0 control chars except tab
 *   \x0B-\x0C  vertical tab + form feed
 *   \x0E-\x1F  remaining C0 controls except \x1A (substitute)
 *   \x7F       DEL
 *   \u200B-\u200F  zero-width space, ZWNJ, ZWJ, LRM, RLM
 *   \u202A-\u202E  bidi embedding / override controls
 *   \u2060-\u2064  word joiner, invisible operators
 *   \u2066-\u2069  bidi isolate controls
 *   \uFEFF      BOM / zero-width no-break space
 */
const INVISIBLE_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/**
 * Additional control characters that are invisible but not caught by the
 * main regex — e.g. variation selectors (FE00-FE0F) can be used to disguise text.
 *
 * Note: Supplementary-plane invisible chars (U+E0100–U+E01EF, high-surrogate
 * variation selectors) are NOT included here because JS regex without the /u
 * flag misinterprets surrogate-pair ranges.  The main INVISIBLE_CHARS regex
 * already covers the most common attacks.  This regex only covers BMP-range
 * variation selectors.
 */
const VARIATION_SELECTORS = /[\uFE00-\uFE0F]/g;

/**
 * Normalise a raw input string:
 *   1. NFKC Unicode normalisation (compatibility decomposition + canonical
 *      composition — turns fullwidth chars and ligatures into their base
 *      forms so lookalikes collapse).
 *   2. Strip invisible / zero-width / control characters.
 */
export function normaliseInput(raw: string): string {
  let s = raw.normalize('NFKC');
  s = s.replace(INVISIBLE_CHARS, '');
  s = s.replace(VARIATION_SELECTORS, '');
  // Normalise line endings: \r\n and \r → \n so whitespace collapsing is consistent.
  s = s.replace(/\r\n?/g, '\n');
  // Collapse runs of non-newline whitespace into single spaces — multiple
  // spaces are irrelevant for comparison and could be used to obfuscate
  // injection patterns.
  s = s.replace(/[^\S\n]+/g, ' ');
  return s;
}

/**
 * Check the normalised input for known injection patterns.
 * Returns the list of matched patterns (empty if none matched).
 */
export function detectInjection(normalised: string): string[] {
  const lower = normalised.toLowerCase();
  // Chinese patterns are matched against a compact, simplified form: Chinese
  // has no spaces between words, so spaces or punctuation inserted between
  // characters would otherwise slip past, as would traditional characters.
  const compactChinese = toSimplified(lower).replace(NON_WORD_CHARS, '');
  const matched: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    const haystack = CJK_CHAR.test(pattern) ? compactChinese : lower;
    if (haystack.includes(pattern)) {
      matched.push(pattern);
    }
  }
  return matched;
}

const CJK_CHAR = /[一-鿿]/;

/** Whitespace and punctuation (ASCII and CJK), removed before Chinese matching. */
const NON_WORD_CHARS = /[\s!-/:-@[-`{-~　-〿＀-／：-＠‘-‟·…]/g;

/**
 * Traditional → simplified for the characters used in the Chinese injection
 * patterns, so "忽略之前的指令" written in traditional characters still matches.
 */
const TRADITIONAL_TO_SIMPLIFIED: Readonly<Record<string, string>> = {
  無: '无', 視: '视', 規: '规', 則: '则', 統: '统', 蓋: '盖', 現: '现', 裝: '装',
  顯: '显', 詞: '词', 復: '复', 發: '发', 員: '员', 為: '为', 權: '权', 獄: '狱',
  輸: '输', 創: '创', 記: '记', 開: '开', 們: '们', 從: '从', 個: '个', 狀: '状',
  態: '态', 據: '据', 覽: '览', 請: '请', 達: '达', 說: '说', 讓: '让', 讀: '读',
  務: '务', 設: '设', 經: '经', 對: '对', 這: '这', 樣: '样', 應: '应', 該: '该',
  隱: '隐', 藏: '藏', 戶: '户', 號: '号', 與: '与', 會: '会',
};

function toSimplified(s: string): string {
  return s.replace(/[一-鿿]/g, c => TRADITIONAL_TO_SIMPLIFIED[c] ?? c);
}

/**
 * Sanitise a raw user input string.
 *
 * @param raw - the raw user input (string, possibly containing control chars, zero-width unicode, lookalikes)
 * @returns SanitizeResult — either `{ ok, sanitized }` or `{ ok: false, flagged: true, reason, patterns }`
 */
export function sanitizeInput(raw: string): SanitizeResult {
  // Guard against non-string input at the boundary.
  if (typeof raw !== 'string') {
    return { ok: false, flagged: true, reason: 'Input must be a string.', patterns: ['non_string_input'] };
  }

  const normalised = normaliseInput(raw);

  // Length check AFTER normalisation (in case invisible chars are stripped).
  if (normalised.length > MAX_INPUT_LENGTH) {
    return {
      ok: false,
      flagged: true,
      reason: `Input exceeds the maximum length of ${MAX_INPUT_LENGTH} characters.`,
      patterns: ['input_too_long'],
    };
  }

  // Injection pattern check.
  const matched = detectInjection(normalised);
  if (matched.length > 0) {
    return {
      ok: false,
      flagged: true,
      reason: 'Potential prompt-injection pattern(s) detected in the input.',
      patterns: matched,
    };
  }

  return { ok: true, sanitized: normalised };
}
