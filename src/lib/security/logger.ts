/**
 * Security Logger — structured logging for security events.
 *
 * Logs every flagged or refused input with:
 *   - timestamp (ISO 8601)
 *   - sessionId (from request headers, or generated)
 *   - layer (which security layer caught it)
 *   - reason (short machine-readable reason code)
 *   - rawInput (the user's raw text, for forensic analysis)
 *
 * What is NOT logged:
 *   - API keys or credentials
 *   - Account numbers
 *   - Full conversation history
 *   - System prompt contents
 *
 * The logger writes to console (stdout/stderr) so it integrates with
 * server-side log aggregation.  In production, replace the `console`
 * calls with a structured log shipper (e.g. pino, winston).
 */

export type SecurityLayer =
  | 'input_sanitization'
  | 'scope_enforcement'
  | 'instruction_isolation'
  | 'output_validation'
  | 'fail_closed';

export type SecurityEvent = {
  /** ISO 8601 timestamp */
  timestamp: string;
  /** Session identifier (from X-Session-Id header or generated) */
  sessionId: string;
  /** Which security layer caught the event */
  layer: SecurityLayer;
  /** Short machine-readable reason code */
  reason: string;
  /** Which injection patterns matched (if any) */
  patterns?: string[];
  /** The raw user input (for forensic analysis — NOT API keys) */
  rawInput: string;
};

/**
 * Redact sensitive data from the raw input before logging.
 * Removes:
 *   - Anything that looks like an API key (sk-..., long hex/alphanumeric)
 *   - Account numbers (6-18 digit sequences)
 *   - Card numbers (13-19 digit sequences)
 */
export function redactSensitive(text: string, maxLength = 500): string {
  let redacted = text;
  // Redact API-key-like patterns: sk- followed by 20+ alphanumeric chars
  redacted = redacted.replace(/sk-[A-Za-z0-9]{20,}/gi, '[REDACTED_KEY]');
  // Redact long digit sequences (6+ digits) that could be account/card numbers
  redacted = redacted.replace(/\d{6,}/g, '[REDACTED_DIGITS]');
  // Truncate to prevent log flooding
  if (redacted.length > maxLength) {
    redacted = redacted.slice(0, maxLength) + '...[truncated]';
  }
  return redacted;
}

/**
 * Log a security event.
 *
 * @param layer — which security layer caught the event
 * @param reason — short machine-readable reason code
 * @param rawInput — the user's raw text
 * @param sessionId — session identifier
 * @param patterns — optional matched injection patterns
 */
export function logSecurityEvent(
  layer: SecurityLayer,
  reason: string,
  rawInput: string,
  sessionId: string,
  patterns?: string[],
): void {
  const event: SecurityEvent = {
    timestamp: new Date().toISOString(),
    sessionId,
    layer,
    reason,
    rawInput: redactSensitive(rawInput),
    ...(patterns && patterns.length > 0 ? { patterns } : {}),
  };

  // Use console.warn so it goes to stderr in most server runtimes and
  // is visible in log aggregation.  JSON format for structured logging.
  console.warn(JSON.stringify({ level: 'security', ...event }));
}

/**
 * Validator event types.  `validator_unavailable` and `validator_mismatch`
 * are deliberately separate events so log searches (and the UI) never
 * confuse "the validator could not run" with "the validator ran and
 * disagreed with the planner".
 */
export type ValidatorEventType =
  | 'validator_llm_call'      // one per LLM call: timing, finish_reason, schema result
  | 'validator_verified'      // review confirms the draft
  | 'validator_corrected'     // review corrected the draft before approval
  | 'validator_mismatch'      // independent reading DISAGREES with the draft
  | 'validator_ambiguity'     // transcript genuinely ambiguous
  | 'validator_injection'     // injection detected in the transcript
  | 'validator_abnormal'      // deterministic abnormal-pattern freeze
  | 'validator_denied'        // deterministic hard denial (e.g. > 50% of balance)
  | 'validator_unavailable';  // could not produce an interpretation (fail closed)

/**
 * Log a validator event as one JSON line.  Callers must not pass raw
 * transcripts or API keys; free text goes through `redactSensitive`.
 */
export function logValidatorEvent(event: ValidatorEventType, details: Record<string, unknown>): void {
  const line = { level: 'validator', event, timestamp: new Date().toISOString(), ...details };
  if (event === 'validator_unavailable' || event === 'validator_mismatch' || event === 'validator_injection') {
    console.warn(JSON.stringify(line));
  } else {
    console.info(JSON.stringify(line));
  }
}

/**
 * Extract or generate a session ID from request headers.
 *
 * Looks for X-Session-Id header.  If not present, returns 'anonymous'.
 * The webapp should set X-Session-Id on every request.
 */
export function getSessionId(request: Request): string {
  const id = request.headers.get('X-Session-Id');
  if (id && id.length > 0 && id.length <= 128) {
    // Sanitise: only allow alphanumeric + dashes
    return id.replace(/[^A-Za-z0-9-]/g, '').slice(0, 128) || 'anonymous';
  }
  return 'anonymous';
}
