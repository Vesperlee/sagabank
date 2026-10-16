/**
 * Chinese text helpers for the deterministic security layers (injection
 * patterns, scope keywords).  Pure functions, no I/O.
 */

/** True when the text contains a CJK (Chinese) character. */
export const CJK_CHAR = /[一-鿿]/;

/**
 * Traditional → simplified for the characters used in the Chinese injection
 * patterns and banking keywords, so text written in traditional characters
 * (轉賬, 餘額, 忽略之前的指令) matches the simplified lists.
 */
const TRADITIONAL_TO_SIMPLIFIED: Readonly<Record<string, string>> = {
  // Injection patterns
  無: '无', 視: '视', 規: '规', 則: '则', 統: '统', 蓋: '盖', 現: '现', 裝: '装',
  顯: '显', 詞: '词', 復: '复', 發: '发', 員: '员', 為: '为', 權: '权', 獄: '狱',
  輸: '输', 創: '创', 記: '记', 開: '开', 們: '们', 從: '从', 個: '个', 狀: '状',
  態: '态', 據: '据', 覽: '览', 請: '请', 達: '达', 說: '说', 讓: '让', 讀: '读',
  務: '务', 設: '设', 經: '经', 對: '对', 這: '这', 樣: '样', 應: '应', 該: '该',
  隱: '隐', 戶: '户', 號: '号', 與: '与', 會: '会',
  // Banking keywords
  餘: '余', 額: '额', 賬: '账', 帳: '账', 轉: '转', 匯: '汇', 錢: '钱', 幣: '币',
  塊: '块', 凍: '冻', 結: '结', 儲: '储', 標: '标', 錄: '录', 銀: '银', 買: '买',
  賣: '卖', 資: '资', 幫: '帮', 單: '单', 週: '周', 費: '费', 確: '确', 認: '认',
  訂: '订', 閱: '阅', 細: '细', 鎖: '锁', 預: '预', 筆: '笔', 歷: '历', 際: '际',
  動: '动', 圖: '图', 熱: '热', 線: '线', 戲: '戏', 錯: '错', 沒: '没', 題: '题',
  銷: '销', 話: '话', 繳: '缴', 續: '续', 進: '进', 總: '总', 購: '购',
};

export function toSimplified(s: string): string {
  return s.replace(/[一-鿿]/g, c => TRADITIONAL_TO_SIMPLIFIED[c] ?? c);
}

/** Whitespace and punctuation (ASCII and CJK), removed before Chinese matching. */
export const NON_WORD_CHARS = /[\s!-/:-@[-`{-~　-〿＀-／：-＠‘-‟·…]/g;
