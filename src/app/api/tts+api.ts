import { voiceJson } from '../../server/tencentApi';

/** Keep old clients from invoking the removed speech-playback service. */
export function POST(): Response {
  return voiceJson({ error: 'Spoken replies are currently disabled. Read the reply in chat.' }, 410);
}
