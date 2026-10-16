/**
 * Security layers barrel export.
 *
 * Defence-in-depth layers for the banking conversational agent pipeline:
 *
 *   Layer 1: Input Sanitization   — runs before any LLM call
 *   Layer 2: Instruction Isolation — applied to every LLM call
 *   Layer 3: Output Validation     — runs after every LLM call
 *   Layer 4: Fail Closed           — wraps all layers; never lets through
 *
 * Stage 2 additions:
 *   Scope Enforcement — deterministic out_of_scope classifier
 *   Security Logger    — structured logging for security events
 *
 * Each module is modular and independently testable.
 */

export * from './config';
export * from './inputSanitizer';
export * from './instructionIsolation';
export * from './outputValidator';
export * from './failClosed';
export * from './scopeEnforcer';
export * from './chineseText';
export * from './logger';
