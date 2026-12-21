/**
 * src/services/audio/chineseKokoroOnnxEngine.ts
 *
 * Compatibility facade re-exporting our upgraded 18.6 MB Fast Chinese Neural VITS ONNX Engine
 * (`src/services/audio/chineseVitsOnnxEngine.ts`, `xiao_ya` BZNSYP studio female & `chaowen` CC0 male).
 */
export {
  CHINESE_VITS_NATIVE_RATE as CHINESE_KOKORO_NATIVE_RATE,
  CHINESE_VITS_SAMPLE_RATE as CHINESE_KOKORO_SAMPLE_RATE,
  HAN_VITS_VOICES as HAN_KOKORO_VOICES,
  getChineseVitsProgress as getChineseKokoroProgress,
  hasCachedChineseVitsModel as hasCachedChineseKokoroModel,
  isChineseVitsReady as isChineseKokoroReady,
  normalizeHanVitsVoiceId,
  resolveHanVitsVoiceOption,
  subscribeChineseVitsProgress as subscribeChineseKokoroProgress,
  synthesizeChineseSutraClauseWithVits as synthesizeChineseSutraClauseWithKokoro,
  terminateChineseVitsWorker as terminateChineseKokoroWorker,
  warmupChineseVitsEngine as warmupChineseKokoroEngine,
  type HanVitsEngineStatus as KokoroEngineStatus,
  type HanVitsLoadProgress as KokoroLoadProgress,
  type HanVitsSynthesisResult as KokoroSynthesisResult,
  type HanVitsVoiceId as HanKokoroVoiceId,
  type HanVitsVoiceOption as HanKokoroVoiceOption,
} from './chineseVitsOnnxEngine';
