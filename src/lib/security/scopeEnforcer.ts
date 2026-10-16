/**
 * Scope Enforcement — deterministic classifier that runs BEFORE the LLM call.
 *
 * Defence in depth: this is a SECOND deterministic gate after the stage-1
 * input sanitiser.  If the sanitiser misses a subtle injection (stage 2
 * assumes each layer can fail), the scope enforcer still catches requests
 * that are clearly not banking-related.
 *
 * Categories:
 *   "banking"       — input mentions banking keywords; proceed to planner
 *   "out_of_scope"  — no banking keywords; return fixed refusal, no LLM call
 *   "flagged"       — stage-1 sanitiser flagged the input; route to out_of_scope
 *
 * This is intentionally conservative: if there's ANY banking keyword, we let
 * it through to the planner.  The planner LLM and the output-validation layer
 * (Layer 3) handle the actual banking interpretation.  The scope enforcer
 * only filters out the obviously non-banking traffic (recipes, jokes, code)
 * so we don't waste an LLM call on them AND so we never return LLM-generated
 * text for non-banking requests.
 */

import { CJK_CHAR, NON_WORD_CHARS, toSimplified } from './chineseText';
import { OUT_OF_SCOPE_MESSAGE, OUT_OF_SCOPE_MESSAGE_ZH, OUT_OF_SCOPE_MESSAGE_ZH_HANT, type AgentCategory } from './config';

/**
 * Banking-related keywords.  If ANY of these appear in the (already
 * normalised) input, the input is classified as "banking".
 *
 * Keep this list broad — false positives (sending a banking question to the
 * planner) are cheap and safe.  False negatives (returning a fixed refusal
 * for a real banking request) are the harmful case.
 */
const BANKING_KEYWORDS: readonly string[] = [
  // Money / accounts
  'balance', 'account', 'money', 'transfer', 'send', 'pay', 'payment',
  'deposit', 'withdraw', 'withdrawal', 'funds', 'cash', 'dollar', 'sgd',
  'amount', 'transaction', 'transactions',

  // Spending / income / statements
  'spend', 'spent', 'spending', 'expense', 'expenses', 'purchase', 'purchases',
  // ('fee' and 'bill' alone would also match "feel", "coffee" and "billion".)
  'refund', 'bills', 'fees', 'statement', 'income', 'salary',

  // Recipients / payees
  'recipient', 'payee', 'send money to', 'pay to',

  // Cards
  'card', 'freeze', 'unfreeze', 'lock', 'unlock', 'debit', 'credit',

  // Savings / goals
  'savings', 'savings goal', 'goal', 'target', 'save',

  // Notifications
  'notification', 'notifications', 'unread', 'alert', 'summary',
  'summarize', 'summarise',

  // Navigation (app screens)
  'overview', 'activity', 'cards', 'preferences', 'settings', 'help',
  'support', 'help center', 'help centre',

  // Banking terms
  'bank', 'banking', 'pin', 'otp', 'password', 'login', 'log in',
  'sign in', 'register', 'subscription', 'subscribe', 'approve',
  'approval', 'confirm', 'confirm transfer', 'reject',

  // Investing (demo stock market)
  'stock', 'shares', 'invest', 'portfolio', 'buy', 'sell', 'market', 'ticker',

  // Common banking actions
  'how much', 'how much do i have', 'what is my balance',
  'show me my', 'open my', 'go to',
];

/**
 * Chinese banking keywords (simplified).  Matched against the input after
 * traditional characters are mapped to simplified (toSimplified), so 轉賬 and
 * 餘額 match too.  Single characters such as 转, 买 and 卡 are deliberately
 * included: the list is broad for the same reason as BANKING_KEYWORDS.
 */
const CHINESE_BANKING_KEYWORDS: readonly string[] = [
  // Money / accounts
  '余额', '余', '账户', '账号', '户口', '钱', '新币', '新加坡元', '元', '块', '金额',
  '存款', '取款', '提款', '收入', '支出', '工资', '账单',
  // Spending / income / statements
  '开销', '开支', '花费', '花销', '花了', '花钱', '消费', '费用', '话费', '缴费', '扣款', '手续费',
  '收支', '进账', '入账', '账目', '对账单', '月结单', '总结', '汇总', '概括',
  '购物', '购买', '退款', '利息', '汇率',
  // Transfers / payments
  '转账', '转', '汇款', '汇', '付款', '支付', '付钱', '收款', '定期', '每月', '每周', '每两周',
  // Cards
  '卡', '冻结', '解冻', '锁',
  // Savings / goals
  '储蓄', '存钱', '目标',
  // Notifications / activity
  '通知', '提醒', '消息', '交易', '记录', '明细', '流水',
  // Navigation / help
  '打开', '设置', '帮助', '客服', '银行',
  // Investing (demo stock market)
  '股票', '股', '买', '卖', '投资', '持仓', '市场', '订阅',
];

/**
 * Short replies to the assistant ("yes", "是的", "好的，确认", "cancel").
 * They carry no request of their own, so they are in scope whenever they
 * answer an assistant message.  They can never approve anything: only the
 * separate approval screen can.
 */
const SHORT_REPLIES: ReadonlySet<string> = new Set([
  'yes', 'yeah', 'yep', 'y', 'ok', 'okay', 'sure', 'confirm', 'confirmed', 'go ahead', 'proceed', 'please',
  'no', 'nope', 'cancel', 'stop', 'never mind', 'thanks', 'thank you',
  '是', '是的', '对', '对的', '好', '好的', '好吧', '可以', '行', '嗯', '确认', '确定', '没问题', '请', '继续',
  '不', '不是', '不要', '不用', '不用了', '取消', '算了', '谢谢',
]);

export function isShortReply(text: string): boolean {
  const parts = toSimplified(text.toLowerCase()).split(NON_WORD_CHARS).filter(Boolean);
  if (!parts.length || parts.length > 4) return false;
  if (SHORT_REPLIES.has(parts.join(' '))) return true; // "go ahead", "thank you"
  // "好的确认" (no punctuation) is two short replies run together.
  return parts.every(part => SHORT_REPLIES.has(part) || [...SHORT_REPLIES].some(a => part.startsWith(a) && SHORT_REPLIES.has(part.slice(a.length))));
}

/**
 * Classify a sanitised input as banking or out_of_scope.
 *
 * @param sanitisedInput — the normalised, sanitised user input (from Layer 1)
 * @param flaggedBySanitiser — whether the stage-1 sanitiser flagged this input
 * @returns the category and, if out_of_scope/flagged, the fixed refusal message
 */
/** The fixed refusal in the message's language: Chinese (simplified or traditional) or English. */
export function outOfScopeMessage(text: string): string {
  if (!CJK_CHAR.test(text)) return OUT_OF_SCOPE_MESSAGE;
  return toSimplified(text) === text ? OUT_OF_SCOPE_MESSAGE_ZH : OUT_OF_SCOPE_MESSAGE_ZH_HANT;
}

export function classifyScope(
  sanitisedInput: string,
  flaggedBySanitiser: boolean,
): { category: AgentCategory; message?: string } {
  // If the stage-1 sanitiser flagged the input, route to out_of_scope
  // with the "flagged" category so the webapp can log/display it differently.
  if (flaggedBySanitiser) {
    return { category: 'flagged', message: outOfScopeMessage(sanitisedInput) };
  }

  const lower = sanitisedInput.toLowerCase();

  // Check for any banking keyword.
  for (const keyword of BANKING_KEYWORDS) {
    if (lower.includes(keyword)) {
      return { category: 'banking' };
    }
  }
  const simplified = toSimplified(lower);
  if (CHINESE_BANKING_KEYWORDS.some(keyword => simplified.includes(keyword))) {
    return { category: 'banking' };
  }

  // No banking keywords found — out of scope.
  return { category: 'out_of_scope', message: outOfScopeMessage(sanitisedInput) };
}
