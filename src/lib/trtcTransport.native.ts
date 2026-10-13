import { NativeModules } from 'react-native';
import { AudioModule } from 'expo-audio';
import type { VoiceTransport } from './trtcTypes';

export function createTransport(): VoiceTransport {
  let cloud: import('trtc-react-native').default | null = null;
  let listener: { remove: () => void } | null = null;
  let closed = false;
  let onExit: (() => void) | null = null;
  return {
    async open(credentials, onMessage, onError) {
      if (!NativeModules.TRTCReactNativeSdk) throw new Error('Install a rebuilt Android/iOS app with Tencent voice support. Expo Go does not include this feature.');
      if (!(await AudioModule.requestRecordingPermissionsAsync()).granted) throw new Error('Allow microphone access in Settings to use voice.');
      if (closed) return;
      const { default: TRTCCloud, TRTCParams, TRTCCloudDef } = await import('trtc-react-native');
      cloud = TRTCCloud.sharedInstance();
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Tencent room connection timed out.')), 15000);
        listener = cloud!.registerListener((type, params) => {
          if (type === 'onExitRoom') { onExit?.(); return; }
          if (closed) return;
          if (type === 'onEnterRoom') {
            clearTimeout(timeout);
            if (params.result >= 0) resolve(); else reject(new Error('Tencent could not join the voice room.'));
          }
          if (type === 'onError') { clearTimeout(timeout); reject(new Error('Tencent microphone or connection failed.')); onError('Tencent microphone or connection failed.'); }
          if (type === 'onRecvCustomCmdMsg' && params.cmdID === 1 && params.userId === credentials.botId && typeof params.message === 'string') onMessage(params.message);
        });
        void cloud!.enterRoom(new TRTCParams({ sdkAppId: credentials.sdkAppId, userId: credentials.userId, userSig: credentials.userSig, roomId: 0, strRoomId: credentials.roomId }), TRTCCloudDef.TRTC_APP_SCENE_AUDIOCALL)
          .catch(() => { clearTimeout(timeout); reject(new Error('Tencent could not join the voice room.')); });
      });
      if (closed) return;
      await cloud.startLocalAudio(TRTCCloudDef.TRTC_AUDIO_QUALITY_SPEECH);
      await cloud.muteLocalAudio(true);
    },
    async mute(muted) { if (cloud && !closed) await cloud.muteLocalAudio(muted); },
    async close() {
      closed = true;
      if (!cloud) return;
      try {
        await cloud.stopLocalAudio();
        await new Promise<void>(resolve => {
          const timeout = setTimeout(resolve, 3000);
          onExit = () => { clearTimeout(timeout); resolve(); };
          void cloud!.exitRoom().catch(() => { clearTimeout(timeout); resolve(); });
        });
      } finally { listener?.remove(); cloud = null; }
    },
  };
}
