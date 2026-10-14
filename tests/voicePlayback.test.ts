import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpeechPlayer } from '../src/lib/voicePlayback.web';

test('browser audio is unlocked before playback and cancellation releases playback resources', async () => {
  const calls: string[] = [];
  const source = { buffer: null as AudioBuffer | null, onended: null as (() => void) | null,
    connect: () => calls.push('connect'), disconnect: () => calls.push('disconnect'),
    start: () => calls.push('start'), stop: () => calls.push('stop') };
  class FakeAudioContext {
    state = 'suspended'; destination = {};
    async resume() { calls.push('resume'); this.state = 'running'; }
    async close() { calls.push('close'); this.state = 'closed'; }
    async decodeAudioData() { calls.push('decode'); return {}; }
    createBufferSource() { return source; }
  }
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
  try {
    const player = createSpeechPlayer();
    await player.prepare();
    assert.deepEqual(calls, ['resume']);
    const abort = new AbortController();
    const pending = player.play('AAAA', abort.signal);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(calls.includes('start'));
    const rejected = assert.rejects(pending, /stopped/);
    abort.abort();
    player.close();
    await rejected;
    assert.ok(calls.includes('stop'));
    assert.ok(calls.includes('disconnect'));
    assert.ok(calls.includes('close'));
    await assert.rejects(player.play('AAAA', new AbortController().signal), /stopped/);
  } finally { globalThis.AudioContext = saved; }
});
