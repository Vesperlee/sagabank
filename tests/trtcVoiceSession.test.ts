import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrtcVoiceSession, type VoiceSessionOptions } from '../src/lib/trtcVoiceSession';
import { parseCaption, type VoiceState } from '../src/lib/trtcTypes';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function fixture(overrides: Partial<VoiceSessionOptions> = {}) {
  let receive!: (text: string) => void;
  const states: VoiceState[] = [];
  const turns: string[] = [];
  const drafts: string[] = [];
  const calls: string[] = [];
  const session = createTrtcVoiceSession({
    mode: 'conversation', drainMs: 0,
    transport: {
      open: async (_credentials, callback) => { receive = callback; calls.push('open'); },
      mute: async muted => { calls.push(`mute:${muted}`); },
      close: async () => { calls.push('close'); },
    },
    request: async (path, body) => {
      assert.ok(['/api/trtc-session', '/api/tts'].includes(path));
      const action = (body as { action?: string }).action;
      calls.push(action ?? path);
      if (path === '/api/tts') return { audio: 'mp3-base64', mimeType: 'audio/mpeg' };
      if (action === 'credentials') return { token: 'credentials', userSig: 'sig', userId: 'user', botId: 'bot', roomId: 'room', sdkAppId: 1 };
      if (action === 'start') return { token: 'task' };
      return { stopped: true };
    },
    onState: state => states.push(state),
    playback: { prepare: async () => { calls.push('prepare-audio'); }, play: async () => { calls.push('play'); }, close: () => { calls.push('close-audio'); } },
    onTurn: async text => { calls.push('chat'); turns.push(text); return 'Your balance is SGD 80,000.'; },
    onDraft: text => drafts.push(text),
    ...overrides,
  });
  return { session, states, turns, drafts, calls,
    caption: (text: string, final = true, id = '1') => receive(JSON.stringify({ type: 10000, sender: 'user', payload: { text, end: final, start_time: id } })),
  };
}

test('only complete, correctly addressed captions can become conversation turns', () => {
  assert.equal(parseCaption('broken', 'user'), null);
  assert.equal(parseCaption(JSON.stringify({ type: 10000, sender: 'other', payload: { text: 'transfer', end: true, start_time: '1' } }), 'user'), null);
  assert.equal(parseCaption(JSON.stringify({ type: 10000, sender: 'user', payload: { text: 'transfer', end: true } }), 'user'), null);
});

test('dictation stays editable and never invokes the assistant', async () => {
  const f = fixture({ mode: 'dictation' });
  await f.session.start();
  f.caption('Open my', false);
  f.caption('Open my cards.', true);
  f.caption('Open my cards.', true);
  f.caption('Please', false, '2');
  await f.session.stop(true);
  assert.deepEqual(f.drafts, ['Open my cards. Please']);
  assert.deepEqual(f.turns, []);
  assert.ok(!f.calls.includes('/api/tts'));
  assert.ok(!f.calls.includes('prepare-audio'));
  assert.ok(f.calls.includes('close'));
  assert.ok(f.calls.includes('stop'));
});

test('live turns mute before chat, deduplicate finals and resume after speech playback', async () => {
  const f = fixture();
  await f.session.start();
  f.caption('What is', false);
  assert.equal(f.turns.length, 0);
  f.caption('What is my balance?');
  f.caption('What is my balance?');
  await tick();
  assert.deepEqual(f.turns, ['What is my balance?']);
  assert.equal(f.states.at(-1)?.phase, 'listening');
  assert.ok(f.calls.indexOf('mute:true') < f.calls.indexOf('chat'));
  assert.ok(f.calls.indexOf('chat') < f.calls.lastIndexOf('mute:false'));
  assert.ok(f.calls.indexOf('chat') < f.calls.indexOf('/api/tts'));
  assert.ok(f.calls.indexOf('/api/tts') < f.calls.indexOf('play'));
  assert.ok(f.calls.indexOf('play') < f.calls.lastIndexOf('mute:false'));
  f.caption('Open my cards', true, '2');
  await tick();
  assert.deepEqual(f.turns, ['What is my balance?', 'Open my cards']);
  assert.equal(f.states.at(-1)?.phase, 'listening');
  await f.session.stop();
});

test('stopping while the assistant is pending aborts the turn and ignores late replies', async () => {
  const reply = deferred<string>();
  let signal: AbortSignal | undefined;
  const f = fixture({ onTurn: async (_text, currentSignal) => { signal = currentSignal; return reply.promise; } });
  await f.session.start(); f.caption('Hello'); await tick();
  await f.session.stop();
  assert.equal(signal?.aborted, true);
  reply.resolve('Late response'); await tick();
  assert.equal(f.calls.filter(call => call === 'mute:false').length, 1, 'cancelled turn cannot restart listening');
  assert.equal(f.states.at(-1)?.phase, 'idle');
});

test('stopping during task creation cleans up the task returned later', async () => {
  const started = deferred<Record<string, unknown>>();
  const calls: string[] = [];
  const f = fixture({ request: async (_path, body) => {
    const action = (body as { action: string }).action; calls.push(action);
    if (action === 'credentials') return { token: 'creds', userSig: 'sig', userId: 'user', roomId: 'room' };
    if (action === 'start') return started.promise;
    assert.equal((body as { token: string }).token, 'late-task');
    return {};
  } });
  const opening = f.session.start(); await tick();
  const closing = f.session.stop();
  started.resolve({ token: 'late-task' });
  await opening; await closing;
  assert.deepEqual(calls, ['credentials', 'start', 'stop']);
  assert.ok(!f.states.some(state => state.phase === 'listening'));
});

test('cancelled dictation discards late captions and does not commit a draft', async () => {
  const f = fixture({ mode: 'dictation' }); await f.session.start();
  f.caption('Private draft'); await f.session.stop(); f.caption('Late words', true, '2');
  assert.deepEqual(f.drafts, []);
  assert.equal(f.states.at(-1)?.phase, 'idle');
});

test('closing chat while a draft is finishing revokes the pending draft', async () => {
  const f = fixture({ mode: 'dictation', drainMs: 10 }); await f.session.start();
  f.caption('Uncommitted draft');
  const finishing = f.session.stop(true);
  await f.session.stop(false);
  await finishing;
  assert.deepEqual(f.drafts, []);
});

test('failed chat ends the voice session cleanly', async () => {
  const f = fixture({ onTurn: async () => { throw new Error('Chat unavailable'); } });
  await f.session.start(); f.caption('Hello'); await tick(); await tick();
  assert.equal(f.states.at(-1)?.phase, 'idle');
  assert.equal(f.states.at(-1)?.error, 'Chat unavailable');
  await f.session.stop();
});

test('microphone stays muted during playback and stop cancels it', async () => {
  const playing = deferred<void>();
  let signal: AbortSignal | undefined;
  let closed = false;
  const f = fixture({ playback: { prepare: async () => {}, play: async (_audio, s) => { signal = s; return playing.promise; }, close: () => { closed = true; } } });
  await f.session.start(); f.caption('Hello'); await tick();
  assert.equal(f.states.at(-1)?.phase, 'speaking');
  assert.equal(f.calls.filter(c => c === 'mute:false').length, 1);
  f.caption('Echoed reply', true, 'echo');
  assert.deepEqual(f.turns, ['Hello']);
  await f.session.stop();
  assert.equal(signal?.aborted, true);
  assert.equal(closed, true);
  playing.resolve(); await tick();
  assert.equal(f.states.at(-1)?.phase, 'idle');
  assert.equal(f.calls.filter(c => c === 'mute:false').length, 1);
});

test('cancel during speech generation discards late audio', async () => {
  const generation = deferred<Record<string, unknown>>();
  let speechSignal: AbortSignal | undefined;
  const f = fixture({ request: async (path, body, signal) => {
    if (path === '/api/tts') { speechSignal = signal; return generation.promise; }
    const action = (body as { action: string }).action;
    if (action === 'credentials') return { token: 'creds', userSig: 'sig', userId: 'user', roomId: 'room' };
    return { token: 'task' };
  } });
  await f.session.start(); f.caption('Hello'); await tick();
  await f.session.stop();
  assert.equal(speechSignal?.aborted, true);
  generation.resolve({ audio: 'late', mimeType: 'audio/mpeg' }); await tick();
  assert.ok(!f.calls.includes('play'));
  assert.equal(f.states.at(-1)?.phase, 'idle');
});

test('speech failure stops voice with a readable error while preserving the chat turn', async () => {
  const f = fixture({ playback: { prepare: async () => {}, play: async () => { throw new Error('Audio unavailable; read your reply in chat.'); }, close: () => {} } });
  await f.session.start(); f.caption('Hello'); await tick(); await tick();
  assert.deepEqual(f.turns, ['Hello']);
  assert.equal(f.states.at(-1)?.phase, 'idle');
  assert.match(f.states.at(-1)?.error ?? '', /read your reply/);
  assert.ok(f.calls.includes('stop'));
});
