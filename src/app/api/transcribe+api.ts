import { createTranscriptionHandler } from '../../server/transcribe';

// Expo excludes API routes and their server imports from browser/native bundles.
export const POST = createTranscriptionHandler();
