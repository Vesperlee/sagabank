import assert from 'node:assert/strict';
import { createChatHandler } from '../src/server/chat';
import { reviewPlannerDraft } from '../src/server/validatorInterpret';

// Synthetic demo data only. Neither check can approve or execute a transfer.
async function main() {
  const messages = [{ role: 'user' as const, content: 'Transfer 10 dollars to Alex Tan.' }];
  const expected = { recipient: 'Alex Tan', account: '025183746', amountCents: 1000, note: '' };
  const response = await createChatHandler()(new Request('http://localhost/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, balanceCents: 8_000_000 }),
  }));
  const body = await response.json();
  assert.equal(response.status, 200, 'Chat request failed');
  assert.equal(body.validation?.verdict, 'pass', 'Draft was not verified');
  assert.deepEqual(body.action, { type: 'prepare_transfer', transfer: expected });
  console.log('Main model -> draft review -> approval draft: passed.');

  const corrected = await reviewPlannerDraft({
    messages,
    draft: { intentType: 'prepare_transfer', transfer: { ...expected, amountCents: 100000 } },
  }, { signal: AbortSignal.timeout(45_000), debug: false });
  assert.equal(corrected.length, 1);
  assert.deepEqual(corrected[0].transfer, expected);
  assert.notEqual(corrected[0].injectionDetected, true);
  console.log('The DeepSeek V4.1 Flash reviewer corrected a deliberately wrong draft amount: passed.');
}

void main().catch(() => { console.error('Transaction review check failed; inspect server diagnostics.'); process.exitCode = 1; });
