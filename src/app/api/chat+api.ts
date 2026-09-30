import { createChatHandler } from '../../server/chat';

// Expo excludes API routes and their server imports from browser/native bundles.
export const POST = createChatHandler();
