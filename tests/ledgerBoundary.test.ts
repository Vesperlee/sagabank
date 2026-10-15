/// <reference types="node" />
/**
 * Static checks for the ledger boundary:
 *  (a) exactly one function (BankContext.commitWithReceipt) changes balance,
 *      transaction history or card state, and it refuses without a receipt;
 *  (c) chatbot, planner and validator code has no path to it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

function walk(dir: string): string[] {
  return readdirSync(path.join(root, dir)).flatMap(name => {
    const rel = path.join(dir, name);
    return statSync(path.join(root, rel)).isDirectory() ? walk(rel) : /\.(ts|tsx)$/.test(name) ? [rel] : [];
  });
}

const LEDGER_SETTERS = ['setBalance(', 'setTransactions(', 'setFrozen(', 'setRecentTransfers(', 'balanceRef.current ='];

test('only commitWithReceipt changes balance, history or card state', () => {
  const src = read('src/context/BankContext.tsx');
  const start = src.indexOf('const commitWithReceipt = async');
  assert.ok(start > 0, 'commitWithReceipt exists');
  // The function body ends at the first line that closes it at two-space indentation.
  const end = src.indexOf('\n  };\n', start);
  assert.ok(end > start);
  const outside = src.slice(0, start) + src.slice(end);
  for (const setter of LEDGER_SETTERS) {
    const hits = outside.split('\n').filter(line => line.includes(setter) && !/useState|useRef/.test(line));
    assert.deepEqual(hits, [], `${setter} used outside commitWithReceipt`);
  }
  const body = src.slice(start, end);
  assert.match(body, /if \(!isReceipt\(receipt\)\) return \{ ok: false/, 'refuses without a receipt');
  assert.ok(body.indexOf('redeemReceipt(') < body.indexOf('setBalance('), 'redeems before mutating');
  // Not exported on the read-only bank context used by chat.
  assert.doesNotMatch(src.slice(src.indexOf('<BankContext.Provider value='), src.indexOf('<LedgerContext.Provider')), /commitWithReceipt|approveAction/);
});

test('no other source file can change the ledger directly', () => {
  for (const file of walk('src').filter(f => !f.endsWith(path.join('context', 'BankContext.tsx')))) {
    const text = read(file);
    for (const setter of ['setBalance(', 'setTransactions(', 'setRecentTransfers(']) {
      assert.ok(!text.includes(setter), `${file} calls ${setter}`);
    }
    assert.doesNotMatch(text, /bank\.(transfer|setFrozen)\b/, `${file} uses a removed direct mutation`);
  }
});

test('chatbot, planner and validator code has no path to the ledger', () => {
  const forbidden = /useLedger|commitWithReceipt|approveAction|LedgerContext|redeemReceipt|gatewayClient|biometric\/gateway/;
  const chatSide = [
    'src/server/chat.ts', 'src/server/validate.ts', 'src/server/validatorInterpret.ts', 'src/server/validatorCompare.ts',
    'src/server/validatorSchemas.ts', 'src/lib/chatCommands.ts', 'src/lib/validatorRouting.ts', 'src/lib/validatorClient.tsx',
    'src/components/ChatModal.tsx', 'src/context/ChatContext.tsx', 'src/app/api/chat+api.ts',
  ];
  // Code only: comments may describe the boundary.
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const file of chatSide) assert.doesNotMatch(code(read(file)), forbidden, file);
});

test('only the approval screen, transfer and invest screens and reset action use the ledger', () => {
  const users = walk('src').filter(f => /useLedger\(/.test(read(f)) && !f.endsWith('BankContext.tsx')).map(f => f.split(path.sep).join('/')).sort();
  assert.deepEqual(users, ['src/components/ActionApprovalModal.tsx', 'src/components/BankApp.tsx', 'src/components/InvestModal.tsx', 'src/components/RecurringTransferModal.tsx', 'src/components/TransferModal.tsx']);
});
