/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoiceCapture, VoiceInputError, type VoiceState } from '../src/lib/voiceCapture';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(overrides: Partial<Parameters<typeof createVoiceCapture>[0]> = {}) {
  const states: VoiceState[] = [];
  const transcripts: string[] = [];
  const deadlines = new Map<number, () => void>();
  let records = 0;
  let uploads = 0;
  let releases = 0;
  let accessRequests = 0;
  const capture = createVoiceCapture({
    requestPermission: async () => true,
    setRecordingMode: async () => {},
    prepare: async () => {},
    record: () => { records++; },
    stop: async () => {},
    getUri: () => 'blob:demo',
    discard: () => { releases++; },
    transcribe: async () => { uploads++; return 'Open my cards'; },
    onState: state => { states.push(state); },
    schedule: (callback, delay) => { deadlines.set(delay, callback); return () => { deadlines.delete(delay); }; },
    every: () => () => {},
    ...overrides,
  });
  const options = { active: true, disabled: false, accessCode: '', onTranscript: (text: string) => { transcripts.push(text); }, onAccessRequired: () => { accessRequests++; } };
  capture.configure(options);
  return { capture, options, states, transcripts, deadlines, get records() { return records; }, get uploads() { return uploads; }, get releases() { return releases; }, get accessRequests() { return accessRequests; } };
}

test('double start and stop clicks produce one recording and one editable transcript', async () => {
  const demo = fixture();
  await Promise.all([demo.capture.start(), demo.capture.start()]);
  assert.equal(demo.records, 1);
  await Promise.all([demo.capture.finish(), demo.capture.finish()]);
  assert.equal(demo.uploads, 1);
  assert.deepEqual(demo.transcripts, ['Open my cards']);
  assert.equal(demo.states.at(-1)?.phase, 'idle');
  assert.ok(demo.releases > 0);
});

test('closing during the permission prompt never starts recording after a late grant', async () => {
  const permission = deferred<boolean>();
  const demo = fixture({ requestPermission: () => permission.promise });
  const starting = demo.capture.start();
  demo.capture.configure({ ...demo.options, active: false });
  permission.resolve(true);
  await starting;
  await demo.capture.cancel();
  assert.equal(demo.records, 0);
  assert.equal(demo.uploads, 0);
  assert.equal(demo.states.at(-1)?.phase, 'idle');
  assert.ok(demo.releases > 0);
});

test('cancel during preparation releases the microphone without recording or upload', async () => {
  const prepared = deferred<void>();
  const preparing = deferred<void>();
  const demo = fixture({ prepare: () => { preparing.resolve(); return prepared.promise; } });
  const starting = demo.capture.start();
  await preparing.promise;
  const cancelling = demo.capture.cancel();
  prepared.resolve();
  await Promise.all([starting, cancelling]);
  assert.equal(demo.records, 0);
  assert.equal(demo.uploads, 0);
  assert.ok(demo.releases > 0);
});

test('cancel aborts transcription and ignores even a provider response that arrives late', async () => {
  const reply = deferred<string>();
  const uploading = deferred<void>();
  let signal: AbortSignal | undefined;
  const demo = fixture({ transcribe: async (_uri, _code, requestSignal) => { signal = requestSignal; uploading.resolve(); return reply.promise; } });
  await demo.capture.start();
  const finishing = demo.capture.finish();
  await uploading.promise;
  const cancelling = demo.capture.cancel();
  assert.equal(signal?.aborted, true);
  reply.resolve('Transfer money');
  await Promise.all([finishing, cancelling]);
  assert.deepEqual(demo.transcripts, []);
  assert.equal(demo.states.at(-1)?.phase, 'idle');
});

test('recording stops automatically at 60 seconds and transcribes only once', async () => {
  const demo = fixture();
  await demo.capture.start();
  assert.ok(demo.deadlines.has(60_000));
  demo.deadlines.get(60_000)!();
  await demo.capture.finish();
  assert.equal(demo.uploads, 1);
  assert.deepEqual(demo.transcripts, ['Open my cards']);
});

test('access errors request the access input and permission denial produces no upload', async () => {
  const blocked = fixture({ requestPermission: async () => false });
  await blocked.capture.start();
  assert.equal(blocked.records, 0);
  assert.match(blocked.states.at(-1)!.error, /Microphone access/);
  const gated = fixture({ transcribe: async () => { throw new VoiceInputError('Enter the demo access code.', true); } });
  await gated.capture.start();
  await gated.capture.finish();
  assert.equal(gated.accessRequests, 1);
  assert.deepEqual(gated.transcripts, []);
  assert.match(gated.states.at(-1)!.error, /access code/);
});
