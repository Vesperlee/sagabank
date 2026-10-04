import { createValidateHandler } from '../../server/validate';

// Expo excludes API routes and their server imports from browser/native bundles.
export const POST = createValidateHandler();
