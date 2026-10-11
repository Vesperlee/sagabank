/**
 * Validator diagnostic: sends the validator's REAL request (built by the
 * same function the server uses) to NanoGPT and prints the raw response,
 * finish_reason, token usage and the strict-schema result.
 *
 * Usage (PowerShell, from the project folder):
 *   $env:NANOGPT_API_KEY = "sk-..."      # your key; it is never printed
 *   npx.cmd tsx scripts/diagnose-validator.mts
 *   npx.cmd tsx scripts/diagnose-validator.mts "send 5 to mum"   # custom transcript
 *
 * Default run = 5 paid calls: four transcripts with the current request,
 * plus the old json_schema request once for comparison.
 */
import { buildValidatorRequestBody } from '../src/server/validatorInterpret';
import { interpretationJsonSchema, multiInterpretationSchema } from '../src/server/validatorSchemas';

const apiKey = process.env.NANOGPT_API_KEY;
if (!apiKey) {
  console.error('Set NANOGPT_API_KEY first (see the header of this file).');
  process.exit(1);
}

const transcripts = process.argv[2]
  ? [process.argv[2]]
  : ['transfer 10 to alex', 'send $25 to Sarah Lim for dinner', 'please freeze my card because I lost it', "What's the interest rate on a fixed deposit?"];

const runs: [string, Record<string, unknown>][] = transcripts.map(t => [`CURRENT  "${t}"`, buildValidatorRequestBody(t)]);
const old = buildValidatorRequestBody(transcripts[0]);
runs.push([`OLD json_schema  "${transcripts[0]}"`, {
  ...old,
  response_format: { type: 'json_schema', json_schema: { name: interpretationJsonSchema.name, schema: interpretationJsonSchema.schema, strict: true } },
}]);

for (const [label, body] of runs) {
  const started = Date.now();
  console.log(`\n══ ${label} ══`);
  try {
    const res = await fetch('https://nano-gpt.com/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    const text = await res.text();
    console.log(`HTTP ${res.status} in ${Date.now() - started} ms`);
    if (!res.ok) { console.log(text.replace(/sk-[A-Za-z0-9]+/g, 'sk-…').slice(0, 800)); continue; }
    const data = JSON.parse(text);
    const choice = data.choices?.[0];
    const content: string = choice?.message?.content ?? '';
    console.log('finish_reason :', choice?.finish_reason);
    console.log('tokens        :', `completion ${data.usage?.completion_tokens}, reasoning ${data.usage?.reasoning_tokens ?? data.usage?.completion_tokens_details?.reasoning_tokens}`);
    console.log('raw content   :', content || '(empty)');
    let parsed: unknown;
    try { parsed = JSON.parse(content); } catch (e) { console.log('JSON.parse    : FAILED', (e as Error).message); continue; }
    const result = multiInterpretationSchema.safeParse(parsed);
    console.log('strict schema :', result.success ? 'PASS' : `FAIL ${JSON.stringify(result.error.issues)}`);
  } catch (e) {
    console.log(`ERROR after ${Date.now() - started} ms:`, (e as Error).message);
  }
}
