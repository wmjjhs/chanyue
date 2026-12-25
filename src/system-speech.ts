// 版权所有：波哥
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { applyPronunciation, validatePronunciationRules, type PronunciationRule } from './speech-text';

export interface SpeechDriver {
  prepare(): Promise<void>;
  /** started 在真实发声第一帧触发；神经语音会带回这段音频的实际秒数。next 为后续一个或多个片段，供原生侧提前合成。 */
  speak(text: string, rate: number, started: (seconds?: number) => void, next?: string | string[]): Promise<void>;
  stop(): Promise<void>;
}
export type SpeechOptions = {
  engine: 'system' | 'neural';
  voice: string;
  rules: PronunciationRule[];
};
export type SpeechVoice = { id: string; name: string };
export type SpeechAvailability = { available: boolean; neural: boolean; voices: SpeechVoice[]; error?: string };
export const defaultSpeechOptions: SpeechOptions = { engine: 'system', voice: '', rules: [] };
export const emptySpeechAvailability: SpeechAvailability = { available: false, neural: false, voices: [] };

type SpeechPlugin = {
  prepare(): Promise<Partial<SpeechAvailability> | undefined>;
  speak(options: { text: string; next: string; queue: string[]; rate: number; id: string; engine: 'system' | 'neural'; voice: string }): Promise<void>;
  stop(): Promise<void>;
  addListener(name: 'speechStarted', callback: (event: { id: string; duration?: number }) => void): Promise<PluginListenerHandle>;
};
const plugin = registerPlugin<SpeechPlugin>('SystemSpeech');
let sequence = 0;
const VOICE_ID = /^[\p{L}\p{N}._\- ]{1,120}$/u;
export const SPEECH_START_TIMEOUT = 12_000;
export type SpeechErrorCode = 'web-unavailable' | 'missing-voice' | 'plugin-unavailable' | 'start-timeout' | 'interrupted';
export class SpeechError extends Error {
  constructor(public readonly code: SpeechErrorCode, message: string) { super(message); this.name = 'SpeechError'; }
}
function speechFailure(error: unknown): SpeechError {
  if (error instanceof SpeechError) return error;
  const message = error instanceof Error ? error.message : '';
  if (/not implemented|unavailable|未实现|插件/i.test(message)) return new SpeechError('plugin-unavailable', '设备离线语音入口暂不可用，请重试或检查安装版是否完整。');
  return new SpeechError('interrupted', message ? `语音中断：${message}。请重试当前句。` : '语音中断，请重试当前句。');
}
async function prepareSpeech(): Promise<Partial<SpeechAvailability> | undefined> {
  if (!Capacitor.isNativePlatform()) throw new SpeechError('web-unavailable', '网页版不能使用设备离线语音。请使用 Android 或 iPhone 安装版，阅读与背诵仍可使用。');
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([plugin.prepare(), new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        void plugin.stop().catch(() => {});
        reject(new SpeechError('start-timeout', '语音准备超过 12 秒，已停止。请重试或检查离线中文语音。'));
      }, SPEECH_START_TIMEOUT);
    })]);
  } catch (error) { throw speechFailure(error); }
  finally { clearTimeout(timeout); }
}
/** 只检查离线能力，不启动发声，也不修改本书模式/进度。 */
export async function preflightSpeech(): Promise<SpeechAvailability> {
  const result = await prepareSpeech();
  if (result?.available !== true && result?.neural !== true) throw new SpeechError('missing-voice', '没有可用的离线中文语音。请在系统文字转语音设置中安装中文语音后重试；也可以继续阅读。');
  return { available: result?.available === true, neural: result?.neural === true, voices: safeVoices(result?.voices) };
}

function safeVoices(value: unknown): SpeechVoice[] {
  if (!Array.isArray(value)) return [];
  const result: SpeechVoice[] = [];
  for (const entry of value) {
    if (result.length >= 24) break;
    if (!entry || typeof entry !== 'object') continue;
    const { id, name } = entry as Partial<SpeechVoice>;
    if (typeof id !== 'string' || !VOICE_ID.test(id)) continue;
    if (result.some(voice => voice.id === id)) continue;
    result.push({ id, name: typeof name === 'string' ? name.slice(0, 60) : id });
  }
  return result;
}

/** 读取设备实际可用的离线音色；网页版或插件未实现时返回空结果，检测异常时带 error 说明，不联网、不发声。 */
export async function speechVoices(): Promise<SpeechAvailability> {
  if (!Capacitor.isNativePlatform()) return emptySpeechAvailability;
  try {
    const result = await plugin.prepare();
    return {
      available: result?.available === true,
      neural: result?.neural === true,
      voices: safeVoices(result?.voices),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    // 插件明确未实现是「确实不可用」，返回空结果；其它异常只是检测失败，不能说成缺中文语音包。
    if (/not implemented|unavailable|未实现|插件/i.test(message)) return emptySpeechAvailability;
    return { ...emptySpeechAvailability, error: '检测失败，无法确认离线语音状态；这不代表缺少中文语音包，请重新检测或重启应用后重试。' };
  }
}

// getOptions 在每次朗读时读取最新设置，切换音色或读音规则无需重建控制器。
export function createSystemSpeech(getOptions: () => SpeechOptions = () => defaultSpeechOptions): SpeechDriver {
  let generation = 0;
  let neuralAvailable = false, systemAvailable = true;
  const cancelPending = new Set<() => void>();
  return {
    async prepare() {
      const result = await preflightSpeech();
      neuralAvailable = result.neural; systemAvailable = result.available;
    },
    async speak(text, rate, started, next: string | string[] = []) {
      if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) throw new Error('听书倍速须为 0.5–2 倍。');
      const options = getOptions();
      const engine = (options.engine === 'neural' || !systemAvailable) && neuralAvailable ? 'neural' : 'system';
      const rules = validatePronunciationRules(options.rules);
      const spoken = applyPronunciation(text, rules);
      const upcoming = typeof next === 'string' ? (next ? [next] : []) : next;
      // 多段后续文本交给原生侧排队预合成，连续短句时音频已提前备好。
      const queue = engine === 'neural'
        ? upcoming.map(value => applyPronunciation(value, rules)).filter(value => value.length > 0 && value.length <= 1000).slice(0, 4)
        : [];
      const spokenNext = queue[0] ?? '';
      const id = `speech-${Date.now()}-${++sequence}`, token = generation;
      let startTimeout: ReturnType<typeof setTimeout> | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
      let handle: PluginListenerHandle | undefined, finished = false;
      let cancel!: () => void;
      const cancelled = new Promise<never>((_, reject) => { cancel = () => { clearTimeout(startTimeout); clearTimeout(timeout); reject(new SpeechError('interrupted', '听书已暂停。')); }; });
      cancelPending.add(cancel);
      const startedInTime = new Promise<never>((_, reject) => {
        startTimeout = setTimeout(() => {
          generation++;
          void plugin.stop().catch(() => {});
          reject(new SpeechError('start-timeout', '语音超过 12 秒仍未发声，已停止。请重试当前句或改用其他离线语音。'));
        }, SPEECH_START_TIMEOUT);
      });
      const register = plugin.addListener('speechStarted', event => {
        if (finished || event.id !== id || token !== generation) return;
        clearTimeout(startTimeout);
        const seconds = event.duration;
        started(typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds <= 600 ? seconds : undefined);
      }).then(value => {
        if (finished) { void value.remove().catch(() => {}); return; }
        handle = value;
      });
      try {
        await Promise.race([register, startedInTime, cancelled]);
        if (token !== generation) throw new Error('听书已暂停。');
        await Promise.race([
          plugin.speak({ text: spoken, next: spokenNext, queue, rate, id, engine, voice: options.voice }),
          startedInTime, cancelled,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              generation++; void plugin.stop().catch(() => {});
              reject(new SpeechError('interrupted', '朗读响应超时，已停止，请重试当前句。'));
            }, 15 * 60 * 1000);
          }),
        ]);
      } catch (error) { throw speechFailure(error); }
      finally {
        finished = true; cancelPending.delete(cancel); clearTimeout(startTimeout); clearTimeout(timeout);
        await handle?.remove().catch(() => {});
      }
    },
    async stop() { generation++; for (const cancel of cancelPending) cancel(); if (Capacitor.isNativePlatform()) await plugin.stop(); },
  };
}
