/** /api/deepgram and /api/deepgram/ask — retired server-managed STT key endpoints.
 *
 *  Server-paid Deepgram key minting has been retired in favor of client-side
 *  BYOK. Both routes return HTTP 410 Gone with code BYOK_REQUIRED and never
 *  call Deepgram with admin secrets. */

import { handleCompletion } from "./completion";

export const handleDeepgram = handleCompletion;
export const handleDeepgramAsk = handleCompletion;
