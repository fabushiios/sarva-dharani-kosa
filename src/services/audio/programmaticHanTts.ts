/**
 * src/services/audio/programmaticHanTts.ts
 *
 * Full text-to-48kHz entry point for Native Programmatic Chinese Buddhist TTS
 * (hydrates Unihan G2P -> delegates to worker-safe `programmaticHanSynthCore.ts`).
 */

import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
} from '../../core/chinese/buddhistG2p';
import {
  PROGRAMMATIC_HAN_NATIVE_SR,
  PROGRAMMATIC_HAN_TARGET_SR,
  isProgrammaticHanReady,
  synthesizeProgrammaticHanFromG2pLoaded,
  upsample16kTo48kPolyphase,
  warmupProgrammaticHanModelOnlyAsync,
  type ProgrammaticHanAudioStyle,
  type ProgrammaticHanSynthesisOptions,
  type ProgrammaticHanSynthesisResult,
} from './programmaticHanSynthCore';

export {
  PROGRAMMATIC_HAN_NATIVE_SR,
  PROGRAMMATIC_HAN_TARGET_SR,
  isProgrammaticHanReady,
  synthesizeProgrammaticHanFromG2pLoaded,
  upsample16kTo48kPolyphase,
  type ProgrammaticHanAudioStyle,
  type ProgrammaticHanSynthesisOptions,
  type ProgrammaticHanSynthesisResult,
};

export async function warmupProgrammaticHanTtsAsync(
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<boolean> {
  try {
    await ensureUnihanPinyinLoaded();
    return await warmupProgrammaticHanModelOnlyAsync(onProgress);
  } catch {
    return false;
  }
}

export async function synthesizeProgrammaticHanLoaded(
  text: string,
  options: ProgrammaticHanSynthesisOptions = {},
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<ProgrammaticHanSynthesisResult> {
  await ensureUnihanPinyinLoaded();
  const g2p = analyzeBuddhistChineseG2p(
    text,
    options.isMantraContext !== undefined ? { isMantraContext: options.isMantraContext } : undefined
  );
  return synthesizeProgrammaticHanFromG2pLoaded(g2p, options, onProgress);
}
