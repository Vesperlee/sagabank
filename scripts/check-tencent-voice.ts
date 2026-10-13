import { randomBytes } from 'node:crypto';
import { getTencentConfig, genUserSig } from '../src/server/tencentSig';
import { callTencent, TencentApiError } from '../src/server/tencentApi';
import { synthesizeSpeech } from '../src/server/tencentTts';

// Loads .env.local via Node's --env-file flag. Never prints credentials or signatures.
async function main() {
  const config = getTencentConfig();
  if (!config?.secretId || !config.cloudSecretKey) throw new Error('Missing Tencent configuration.');
  const api = { service: 'trtc' as const, version: '2019-07-22', secretId: config.secretId, secretKey: config.cloudSecretKey, region: config.region };
  let failed = false;
  try {
    const result = await synthesizeSpeech('Hello.', { ...config, secretKey: config.cloudSecretKey, voiceType: config.ttsVoiceType });
    console.log(`Tencent TTS: passed (${Buffer.from(result.audioBase64, 'base64').length} audio bytes).`);
  } catch (error) {
    console.log(`Tencent TTS: ${error instanceof TencentApiError ? error.code : 'connection failed'}`);
    failed = true;
  }
  let taskId = '';
  try {
    const id = randomBytes(8).toString('hex');
    const result = await callTencent<{ TaskId: string }>({
      SdkAppId: Number(config.sdkAppId), RoomId: `check_${id}`, RoomIdType: 1, SessionId: `check_${id}`,
      TranscriptionParams: { UserId: `b_${id}`, UserSig: genUserSig(config.sdkAppId, config.secretKey, `b_${id}`).userSig, TargetUserId: `u_${id}`, TranscriptionMode: 1, MaxIdleTime: 60 },
      RecognizeConfig: { Language: process.env.TENCENT_STT_LANGUAGE?.trim() || 'en', VadSilenceTime: 1000 },
    }, { ...api, action: 'StartAITranscription' });
    taskId = result.TaskId;
    console.log('Tencent TRTC: transcription task created successfully.');
  } catch (error) {
    console.log(`Tencent TRTC: ${error instanceof TencentApiError ? error.code : 'connection failed'}`);
    failed = true;
  } finally {
    if (taskId) {
      await callTencent({ TaskId: taskId }, { ...api, action: 'StopAITranscription' });
      console.log('Tencent TRTC: test task stopped.');
    }
  }
  if (failed) process.exitCode = 1;
}
void main().catch(error => { console.log(error instanceof TencentApiError ? error.code : 'Tencent check failed.'); process.exitCode = 1; });
