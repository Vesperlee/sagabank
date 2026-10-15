/**
 * Web face check: the webcam must turn on before a request is signed, a
 * blocked or missing camera signs nothing, and the camera is switched off.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startCamera, stopCamera } from '../src/lib/biometric/webCamera';

function fakeStream(readyState: 'live' | 'ended' = 'live') {
  const tracks = [{ readyState, stopped: false, stop() { this.stopped = true; this.readyState = 'ended'; } }];
  return { tracks, stream: { getVideoTracks: () => tracks, getTracks: () => tracks } as unknown as MediaStream };
}

const namedError = (name: string) => Object.assign(new Error(name), { name });

test('a granted, live camera is returned, video only, front-facing, and stopCamera switches it off', async () => {
  const { stream, tracks } = fakeStream();
  let constraints: MediaStreamConstraints | undefined;
  const result = await startCamera({ isSecureContext: true, mediaDevices: { getUserMedia: async (c) => { constraints = c; return stream; } } });
  assert.equal(result.ok, true);
  assert.deepEqual(constraints, { video: { facingMode: 'user' }, audio: false });
  stopCamera(result.ok ? result.stream : null);
  assert.equal(tracks[0].stopped, true);
});

test('blocked, missing or failing cameras are refused with a clear message', async () => {
  const cases: [string, string, RegExp][] = [
    ['NotAllowedError', 'denied', /Allow the camera/],
    ['SecurityError', 'denied', /Allow the camera/],
    ['NotFoundError', 'no_camera', /No camera was found/],
    ['NotReadableError', 'failed', /could not be turned on/],
  ];
  for (const [error, reason, message] of cases) {
    const result = await startCamera({ isSecureContext: true, mediaDevices: { getUserMedia: async () => { throw namedError(error); } } });
    assert.equal(result.ok, false, error);
    if (!result.ok) {
      assert.equal(result.reason, reason, error);
      assert.match(result.message, message);
      assert.match(result.message, /Nothing was changed/);
    }
  }
});

test('an insecure page, a browser without camera support, or a dead stream are refused', async () => {
  const insecure = await startCamera({ isSecureContext: false, mediaDevices: { getUserMedia: async () => fakeStream().stream } });
  assert.equal(!insecure.ok && insecure.reason, 'insecure');
  const unsupported = await startCamera({ isSecureContext: true, mediaDevices: {} as never });
  assert.equal(!unsupported.ok && unsupported.reason, 'unsupported');
  const dead = fakeStream('ended');
  const notLive = await startCamera({ isSecureContext: true, mediaDevices: { getUserMedia: async () => dead.stream } });
  assert.equal(!notLive.ok && notLive.reason, 'failed');
  assert.equal(dead.tracks[0].stopped, true, 'a stream that never went live is released');
});
