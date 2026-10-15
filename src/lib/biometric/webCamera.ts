/**
 * Web "face check": turn on the webcam before a transaction is signed.
 *
 * DEMO ONLY: this checks that a camera is switched on; it performs no face
 * recognition, and no frame is captured, stored or sent anywhere.  The real
 * protection is still the signed, draft-bound challenge (see
 * BiometricContext and src/server/biometric/gateway.ts).
 *
 * getUserMedia needs a secure context (HTTPS or localhost).
 */

export type CameraFailure = 'insecure' | 'unsupported' | 'denied' | 'no_camera' | 'failed';

export type CameraResult =
  | { ok: true; stream: MediaStream }
  | { ok: false; reason: CameraFailure; message: string };

type CameraEnv = {
  isSecureContext?: boolean;
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
};

const MESSAGES: Record<CameraFailure, string> = {
  insecure: 'Face verification needs a secure (HTTPS) page. Nothing was changed.',
  unsupported: 'This browser cannot use a camera, so face verification is unavailable. Nothing was changed.',
  denied: 'Camera access is needed for face verification. Allow the camera in your browser and try again. Nothing was changed.',
  no_camera: 'No camera was found. Connect a webcam to verify your face. Nothing was changed.',
  failed: 'The camera could not be turned on. Close other apps using it and try again. Nothing was changed.',
};

const fail = (reason: CameraFailure): CameraResult => ({ ok: false, reason, message: MESSAGES[reason] });

/** Turn on the front camera (video only).  Resolves once the browser has granted a live stream. */
export async function startCamera(env: CameraEnv = globalThis as unknown as CameraEnv): Promise<CameraResult> {
  const mediaDevices = env.mediaDevices ?? (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);
  if (env.isSecureContext === false) return fail('insecure');
  if (!mediaDevices?.getUserMedia) return fail('unsupported');
  try {
    const stream = await mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
    if (!stream.getVideoTracks().some(track => track.readyState === 'live')) {
      stopCamera(stream);
      return fail('failed');
    }
    return { ok: true, stream };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') return fail('denied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return fail('no_camera');
    return fail('failed');
  }
}

/** Switch the camera off (stops every track, which turns off the camera light). */
export function stopCamera(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach(track => track.stop());
}
