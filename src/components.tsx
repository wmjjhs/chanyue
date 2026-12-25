// 版权所有：波哥
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ambientAudio, AmbientAudio, ambientErrorMessage, ambientNames } from './ambient-audio';
import { trailOpacity } from './trail-fade';
import { createSystemSpeech, speechVoices, emptySpeechAvailability, type SpeechAvailability, type SpeechDriver } from './system-speech';
import { diagnosePronunciationRules, parsePronunciationRules, MAX_PRONUNCIATION_RULES } from './speech-text';
import { BookOpen, X, RotateCcw, Check, CircleAlert, Smartphone, ShieldCheck, MoveHorizontal, Download, HardDrive } from 'lucide-react';
import { defaultSettings, validateSettings, fonts, MAX_READING_SPEED, MAX_CURSOR_WORDS, MAX_CURSOR_THICKNESS, MAX_VISIBLE_LINES, MIN_FONT_SIZE, MIN_CURSOR_ROW, themes, type Book, type Settings } from './model';
import { lineFactorOf } from './reading-layout';
import type { ReadingPreference } from './book-state';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';

export function Brand({ compact = false }: { compact?: boolean }) {
  return <div className={`brand ${compact ? 'compact' : ''}`}>
    <img src="/icon.svg" alt="" width="42" height="42" />
    <div><strong>禅阅</strong>{!compact && <span>让阅读回归宁静</span>}</div>
  </div>;
}

export const SaveStatusContext = createContext<{ messages: string[]; retrying: boolean; retry: () => void } | null>(null);

export function SaveStatus({ global = false }: { global?: boolean }) {
  const status = useContext(SaveStatusContext);
  if (!status?.messages.length) return null;
  return <div className={`save-status${global ? ' save-status-global' : ''}`} role="alert">
    <CircleAlert size={19} aria-hidden="true" />
    <div><strong>还有更改尚未保存</strong><p>{status.messages[0]}{status.messages.length > 1 && `（共${status.messages.length}项）`}</p></div>
    <button type="button" onClick={status.retry} disabled={status.retrying}>{status.retrying ? '正在重试…' : '重试保存'}</button>
  </div>;
}

export function Modal({ title, eyebrow, children, onClose, className = '' }: {
  title: string; eyebrow?: string; children: ReactNode; onClose: () => void; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    (dialog?.querySelector<HTMLElement>('[data-modal-autofocus]') ?? dialog)?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      // 等 React 移除节点后再寻找安全目标；StrictMode 重开同一弹窗时不夺走焦点。
      queueMicrotask(() => {
        if (dialog?.isConnected && dialog.open) return;
        const dialogs = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')];
        const parent = dialogs.at(-1);
        const usable = trigger?.isConnected && trigger !== document.body && !trigger.closest('[hidden], [inert]')
          && (!parent || parent.contains(trigger));
        const fallback = parent ?? document.querySelector<HTMLElement>('.reader-title-button') ?? document.querySelector<HTMLElement>('main, [role="main"]');
        const target = usable ? trigger : fallback;
        if (target) {
          if (!target.hasAttribute('tabindex') && !target.matches('button, input, select, textarea, a[href]')) target.tabIndex = -1;
          target.focus({ preventScroll: true });
        }
      });
    };
  }, []);
  return <dialog ref={ref} tabIndex={-1} className={`modal ${className}`} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}
    onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) {
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
    } }}>
    <div className="modal-heading"><div>{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h2 id={id}>{title}</h2></div>
      <button className="icon-button" aria-label="关闭弹窗" onClick={onClose}><X size={20} /></button>
    </div>
    <SaveStatus />
    {children}
  </dialog>;
}

export function BookCover({ book, small = false }: { book: Book; small?: boolean }) {
  return <div className={`book-cover cover-${book.cover % 6} ${small ? 'small' : ''}`} aria-hidden="true">
    <div className="cover-rule" /><span className="cover-edition">CHAN YUE COLLECTION</span>
    <strong>{book.title}</strong><span className="cover-author">{book.sample ? '禅阅编辑部' : '我的私人藏书'}</span>
    <div className="cover-landscape"><i /><i /><i /></div>
    <span className="cover-seal">阅</span><span className="cover-bottom">一字一句 · 自有天地</span>
  </div>;
}

const SETTING_GROUPS = [
  ['typography', '文字'], ['colors', '配色'], ['layout', '排版'],
  ['guide', '指引线'], ['rhythm', '节奏'], ['ambient', '环境音'], ['speech', '听书'],
] as const;
type SettingGroup = typeof SETTING_GROUPS[number][0];
// 仅当前应用会话内记忆，不写入用户设置或备份。
let lastSettingGroup: SettingGroup = 'typography';
const GROUP_FIELDS: Record<SettingGroup, readonly (keyof Settings)[]> = {
  typography: ['font', 'overrideSourceFont', 'fontSize'], colors: ['textColor', 'lineColor', 'pageColor'],
  layout: ['layoutMode', 'density', 'maxLines'],
  guide: ['cursorMode', 'trailFade', 'cursorTransparent', 'cursorColor', 'cursorThickness', 'cursorWords', 'trailCurrent', 'trailRecent', 'trailMinimum', 'trailFadeLines', 'trailFadeDuration'],
  rhythm: ['speed', 'sentenceMode', 'cursorRow', 'keepAwake', 'motionMode', 'pageTurn', 'restReminder'],
  ambient: ['ambientEnabled', 'ambientSound', 'ambientVolume', 'ambientContinuePaused'],
  speech: ['speechEngine', 'speechVoice', 'speechRules'],
};
/** 界面上的「跟随／留痕／渐隐」仍用 cursorMode + trailFade 存储。 */
type GuideMode = 'follow' | 'trail' | 'fade';
const guideModeOf = (value: Settings): GuideMode => value.cursorMode === 'pointer' ? 'follow' : value.trailFade ? 'fade' : 'trail';
const withGuideMode = (value: Settings, mode: GuideMode): Settings =>
  mode === 'follow' ? { ...value, cursorMode: 'pointer' } : { ...value, cursorMode: 'trail', trailFade: mode === 'fade' };
const GUIDE_MODES = [['follow', '跟随', '走过不留'], ['trail', '留痕', '读过留线'], ['fade', '留痕·渐隐', '越往前越淡']] as const;
/** 复用环境音层导出的 E01–E08 可行动文案；原始错误码与状态码另放在折叠详情里供反馈。 */
const ambientActionMessage = (error: string | null) => ambientErrorMessage(error) || '音频异常';
/** 恢复渐隐默认前的草稿快照，用于撤销且只回滚渐隐字段。 */
type FadeDraft = Pick<Settings, 'cursorMode' | 'trailFade' | 'trailCurrent' | 'trailRecent' | 'trailMinimum' | 'trailFadeLines' | 'trailFadeDuration'>;
const fadeDraftOf = (value: Settings): FadeDraft => ({
  cursorMode: value.cursorMode, trailFade: value.trailFade, trailCurrent: value.trailCurrent,
  trailRecent: value.trailRecent, trailMinimum: value.trailMinimum,
  trailFadeLines: value.trailFadeLines, trailFadeDuration: value.trailFadeDuration,
});

export function SettingsPanel({ settings: initialSettings, onChange, onClose, bookSpecific = false, onBackup, readingMode }: {
  settings: Settings; onChange: (settings: Settings) => void | Promise<void>; onClose: () => void; bookSpecific?: boolean;
  onBackup?: () => void; readingMode?: ReadingPreference['mode'];
}) {
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [saved, setSaved] = useState<Settings>(initialSettings);
  const [activeGroup, setActiveGroup] = useState<SettingGroup>(lastSettingGroup);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmResetGroup, setConfirmResetGroup] = useState(false);
  const [leaveForBackup, setLeaveForBackup] = useState(false);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [fadeUndo, setFadeUndo] = useState<FadeDraft | null>(null);
  const tabsId = useId();
  const dirty = JSON.stringify(settings) !== JSON.stringify(saved);
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings(current => validateSettings({ ...current, [key]: value }));
  const guideMode = guideModeOf(settings);
  const chooseGuideMode = (mode: GuideMode) => setSettings(current => validateSettings(withGuideMode(current, mode)));
  const selectGroup = (group: SettingGroup) => { lastSettingGroup = group; setActiveGroup(group); setNotice(''); };
  const groupLabel = SETTING_GROUPS.find(([key]) => key === activeGroup)![1];
  const resetGroup = () => {
    setSettings(current => validateSettings({ ...current, ...Object.fromEntries(GROUP_FIELDS[activeGroup].map(key => [key, defaultSettings[key]])) }));
    setNotice(`已恢复「${groupLabel}」默认（仅本分组），尚未保存；其他分组未改变。`);
  };
  const restoreFadeDefaults = () => {
    setFadeUndo(fadeDraftOf(settings));
    setSettings(current => validateSettings({ ...current, cursorMode: 'trail', trailFade: true, trailCurrent: 100, trailRecent: 65, trailMinimum: 25, trailFadeLines: 5, trailFadeDuration: 0.4 }));
  };
  const undoFadeDefaults = () => {
    if (fadeUndo) setSettings(current => validateSettings({ ...current, ...fadeUndo }));
    setFadeUndo(null);
  };
  const finishClose = (backup = false) => { stopPreviews(); onClose(); if (backup) onBackup?.(); };
  const discard = () => { if (saving) return; if (dirty) { stopPreviews(); setLeaveForBackup(false); setConfirmDiscard(true); return; } finishClose(); };
  const openBackup = () => { stopPreviews(); if (dirty) { setLeaveForBackup(true); setConfirmDiscard(true); } else finishClose(true); };
  const save = async (close: boolean) => {
    stopPreviews(); setSaving(true); setNotice(close ? '正在保存设置…' : '正在应用设置…');
    try {
      await onChange(settings);
      setSaved(settings);
      if (close) finishClose(); else setNotice('已应用，可继续调整');
    }
    catch { setNotice('设置未保存，请重试；你的修改仍保留在这里。'); }
    finally { setSaving(false); }
  };
  useEffect(() => {
    const dialog = document.querySelector<HTMLDialogElement>('.settings-modal');
    if (!dialog) return;
    let startX = 0, startY = 0, moved = false, blockedUntil = 0, adjustingRange = false;
    const down = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return;
      startX = event.clientX; startY = event.clientY; moved = false;
      adjustingRange = event.target instanceof HTMLInputElement && event.target.type === 'range';
      if (adjustingRange) blockedUntil = 0;
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || adjustingRange) return;
      if (Math.abs(event.clientX - startX) > 8 || Math.abs(event.clientY - startY) > 8) moved = true;
    };
    const up = (event: PointerEvent) => { if (event.pointerType === 'touch' && moved) blockedUntil = Date.now() + 250; };
    const block = (event: Event) => {
      if (!moved && Date.now() >= blockedUntil) return;
      event.preventDefault(); event.stopPropagation(); moved = false;
      if (event.target instanceof HTMLElement) event.target.blur();
    };
    dialog.addEventListener('pointerdown', down, true); dialog.addEventListener('pointermove', move, true);
    dialog.addEventListener('pointerup', up, true); dialog.addEventListener('pointercancel', up, true);
    for (const name of ['click', 'change', 'input']) dialog.addEventListener(name, block, true);
    return () => {
      dialog.removeEventListener('pointerdown', down, true); dialog.removeEventListener('pointermove', move, true);
      dialog.removeEventListener('pointerup', up, true); dialog.removeEventListener('pointercancel', up, true);
      for (const name of ['click', 'change', 'input']) dialog.removeEventListener(name, block, true);
    };
  }, []);
  const [availability, setAvailability] = useState<SpeechAvailability>(emptySpeechAvailability);
  const [checkingVoices, setCheckingVoices] = useState(false);
  const detectVoices = useCallback(async () => {
    setCheckingVoices(true);
    try { setAvailability(await speechVoices()); }
    catch { setAvailability({ ...emptySpeechAvailability, error: '检测失败，无法确认离线语音状态；这不代表缺少中文语音包，请重新检测或重启应用后重试。' }); }
    finally { setCheckingVoices(false); }
  }, []);
  useEffect(() => { void detectVoices(); }, [detectVoices]);
  const neuralReady = availability.neural;
  // 检测异常时优先读 error（可选字段），不要据此误判成「缺少中文语音包」。
  const availabilityError = availability.error ?? '';
  const missingVoice = Boolean(settings.speechVoice) && !availability.voices.some(voice => voice.id === settings.speechVoice);
  const ruleDiagnosis = diagnosePronunciationRules(settings.speechRules);
  const updateRangeFill = (input: HTMLInputElement | null) => {
    if (!input) return;
    const min = Number(input.min), max = Number(input.max);
    const fill = max > min ? (Number(input.value) - min) / (max - min) * 100 : 0;
    input.style.setProperty('--range-fill', `${Math.max(0, Math.min(100, fill))}%`);
  };
  const audioState = useSyncExternalStore(ambientAudio.subscribe, ambientAudio.getSnapshot);
  const audioError = useSyncExternalStore(ambientAudio.subscribe, ambientAudio.getError);
  const audioMessages = { idle: '开始阅读后按偏好播放', loading: '正在准备本地环境音…', playing: '环境音播放中', paused: '环境音已暂停或静音', interrupted: '声音被系统中断，请重新点击开始阅读', error: `暂时无法播放声音：${ambientActionMessage(audioError)}。可重新点击开始阅读或点「重试环境音」；仍失败请按文案提示处理并反馈错误码，不影响阅读。` };
  const retryAmbient = () => { ambientAudio.stopSession(true); ambientAudio.start(settings); };

  // 试听使用独立实例；不配置阅读会话、不改变草稿开关或阅读进度。
  const [previewAudio] = useState(() => new AmbientAudio());
  const previewState = useSyncExternalStore(previewAudio.subscribe, previewAudio.getSnapshot);
  const previewError = useSyncExternalStore(previewAudio.subscribe, previewAudio.getError);
  const [ambientNotice, setAmbientNotice] = useState('');
  const ambientTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechSession = useRef<{ driver: SpeechDriver; token: number } | null>(null);
  const speechToken = useRef(0);
  const speechTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [speechNotice, setSpeechNotice] = useState('');
  const [speechBusy, setSpeechBusy] = useState(false);
  const [demo, setDemo] = useState(false);
  const previewLine = useRef<HTMLElement>(null);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  const stopAmbient = useCallback(() => {
    if (ambientTimer.current !== null) clearTimeout(ambientTimer.current);
    ambientTimer.current = null; previewAudio.stopSession(true);
  }, [previewAudio]);
  const stopSpeech = useCallback(() => {
    speechToken.current++;
    speechTimers.current.forEach(clearTimeout); speechTimers.current = [];
    const session = speechSession.current; speechSession.current = null;
    if (session) void session.driver.stop().catch(() => {});
    setSpeechBusy(false);
  }, []);
  const stopPreviews = useCallback(() => { stopAmbient(); stopSpeech(); setDemo(false); }, [stopAmbient, stopSpeech]);
  const previewWords = guideMode === 'follow' ? Math.min(settings.cursorWords, 10) : 10;
  const demoMsPerWord = 60000 / Math.max(30, settings.speed);
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const change = () => { setReducedMotion(media?.matches ?? false); if (media?.matches) setDemo(false); };
    media?.addEventListener('change', change);
    return () => media?.removeEventListener('change', change);
  }, []);
  useEffect(() => () => { stopPreviews(); setAmbientNotice(''); setSpeechNotice(''); }, [activeGroup, stopPreviews]);
  useEffect(() => {
    const stop = () => { stopPreviews(); setAmbientNotice('试听已停止'); setSpeechNotice('试听已停止'); };
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', stop);
    let disposed = false, removeNative: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) void NativeApp.addListener('appStateChange', state => { if (!state.isActive) stop(); }).then(handle => {
      if (disposed) void handle.remove(); else removeNative = () => { void handle.remove(); };
    }).catch(() => {});
    return () => { disposed = true; removeNative?.(); document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', stop); stopPreviews(); };
  }, [stopPreviews]);
  useEffect(() => {
    const line = previewLine.current;
    if (!line) return;
    if (!demo || reducedMotion) {
      line.style.left = '0%';
      line.style.width = guideMode === 'follow' ? `${previewWords * 10}%` : '65%';
      return;
    }
    // 与实际阅读一致：每帧连续推进、按阅读速度计时、换行瞬间回到行首不飞行。
    let animation = 0, last: number | null = null, progress = 0;
    const tick = (now: number) => {
      if (last !== null) {
        const next = progress + (now - last) / demoMsPerWord;
        progress = next >= 10 ? next - 10 : next;
      }
      last = now;
      if (guideMode === 'follow') line.style.left = `${Math.min(progress, 10 - previewWords) * 10}%`;
      else line.style.width = `${Math.min(10, progress + 1) * 10}%`;
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    const end = setTimeout(() => setDemo(false), 10000);
    return () => { cancelAnimationFrame(animation); clearTimeout(end); };
  }, [demo, reducedMotion, demoMsPerWord, guideMode, previewWords]);
  const startAmbient = () => {
    stopPreviews(); setSpeechNotice('');
    setAmbientNotice(settings.ambientVolume === 0 ? '当前音量为 0，调高后可试听。' : '试听最多 10 秒，不改变环境音开关。');
    previewAudio.start({ ...settings, ambientEnabled: true, ambientContinuePaused: false });
    ambientTimer.current = setTimeout(() => { stopAmbient(); setAmbientNotice('10 秒试听已结束'); }, 10000);
  };
  const startSpeech = async () => {
    stopPreviews(); setAmbientNotice('');
    if (!Capacitor.isNativePlatform()) { setSpeechNotice('网页版不支持离线听书试听，请使用 Android 或 iPhone 安装版。'); return; }
    const driver = createSystemSpeech(() => ({ engine: settings.speechEngine, voice: settings.speechVoice, rules: parsePronunciationRules(settings.speechRules) }));
    const token = ++speechToken.current;
    speechSession.current = { driver, token }; setSpeechBusy(true); setSpeechNotice('正在准备试听…');
    const current = () => speechSession.current?.token === token;
    const noStart = setTimeout(() => { if (current()) { stopSpeech(); setSpeechNotice('6 秒内未开始发声，已停止试听。请重试或更换音色。'); } }, 6000);
    const deadline = setTimeout(() => { if (current()) { stopSpeech(); setSpeechNotice('12 秒试听已结束'); } }, 12000);
    speechTimers.current = [noStart, deadline];
    try {
      await driver.prepare();
      if (!current()) return;
      await driver.speak('把目光留在此刻，一字一句，从容阅读。', 1, () => {
        if (!current()) return;
        clearTimeout(noStart); setSpeechNotice('正在试听所选音色…');
      });
      if (current()) { stopSpeech(); setSpeechNotice('试听已结束'); }
    } catch (error) {
      if (current()) { stopSpeech(); setSpeechNotice(`试听失败：${error instanceof Error ? error.message : '语音暂不可用，请重试。'}`); }
    }
  };
  const panel = (group: SettingGroup) => ({ role: 'tabpanel', id: `${tabsId}-${group}-panel`, 'aria-labelledby': `${tabsId}-${group}-tab`, hidden: activeGroup !== group, tabIndex: 0 });
  return <Modal title="找到你的阅读节奏" eyebrow="READING PREFERENCES / 阅读设置" onClose={discard} className="settings-modal">
    <div className="settings-preview" style={{ background: settings.pageColor }}>
      <div className="multiline-preview" aria-label="实际字号预览" style={{ color: settings.textColor, background: settings.lineColor, fontFamily: fonts[settings.font], fontSize: settings.fontSize, lineHeight: lineFactorOf(settings) }}>
        <span className="preview-window">{Array.from('把目光留在此刻从容读').map((glyph, i) => <span key={i}>{glyph}</span>)}<i ref={previewLine} className="preview-underline" aria-hidden="true" style={{ height: settings.cursorThickness, left: 0, right: 'auto', width: guideMode === 'follow' ? `${previewWords * 10}%` : '65%', background: settings.cursorTransparent ? 'transparent' : settings.cursorColor }} /></span>
        <span className={settings.layoutMode === 'semantic' ? 'preview-paragraph' : ''}>{settings.layoutMode === 'plain' ? '一字一句从容读下去' : '一字一句，从容读下去。'}</span>
      </div>
      <span style={{ color: settings.textColor }}>{guideMode === 'follow' ? `跟随 · ${settings.cursorWords} 字` : guideMode === 'fade' ? `留痕渐隐 · 跨度 ${settings.trailFadeLines} 行 · 最淡 ${settings.trailMinimum}%` : '留痕 · 读过留线'} · {settings.cursorThickness} px{guideMode === 'follow' && settings.cursorWords > previewWords && ' · 预览仅示意10字'}</span>
    </div>
    <div className="settings-preview-actions"><button type="button" className="text-button" disabled={reducedMotion || settings.cursorTransparent} aria-pressed={demo} onClick={() => setDemo(value => !value)}>{demo ? '停止演示' : '演示指引线'}</button>{reducedMotion && <span className="field-note">已遵循系统减少动态效果，显示静态预览。</span>}</div>
    <p className="field-note">字号与行距为示意，实际阅读按屏幕高度自动适配；预览不缩小字号，宽度不足时可横向滚动查看。</p>
    <p className="settings-scope"><strong>{bookSpecific ? '本书' : '新书默认'}</strong> · 字号、速度、句末暂停　<strong>全部书籍</strong> · 其余设置</p>
    <nav className="settings-groups" role="tablist" aria-label="设置分组">
      {SETTING_GROUPS.map(([key, label], index) => <button type="button" key={key} id={`${tabsId}-${key}-tab`} role="tab" aria-controls={`${tabsId}-${key}-panel`} aria-selected={activeGroup === key} tabIndex={activeGroup === key ? 0 : -1} className={activeGroup === key ? 'active' : ''} onClick={() => selectGroup(key)} onKeyDown={event => {
        let next = index;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % SETTING_GROUPS.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index + SETTING_GROUPS.length - 1) % SETTING_GROUPS.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = SETTING_GROUPS.length - 1;
        else return;
        event.preventDefault(); selectGroup(SETTING_GROUPS[next][0]); document.getElementById(`${tabsId}-${SETTING_GROUPS[next][0]}-tab`)?.focus();
      }}>{label}</button>)}
    </nav>
    <p className={`settings-hint${dirty ? ' dirty' : ''}`} role="status">{notice || (dirty ? '有尚未保存的修改 · 预览已实时更新，保存后才会生效' : '调整后点「保存设置」才会生效；放弃修改不会改变现有设置')}{ruleDiagnosis.errors.length > 0 && ` · ${ruleDiagnosis.errors.length} 行读音规则未启用，请在「听书」查看原因。`}</p>
    <section className="settings-section" {...panel('typography')}><h3>文字样式</h3>
      <label className="range-label" htmlFor="font-size">字体大小 <output>{settings.fontSize} <small>px</small></output></label>
      <input id="font-size" type="range" ref={updateRangeFill} min={MIN_FONT_SIZE} max="64" value={settings.fontSize} onChange={e => set('fontSize', Number(e.target.value))} />
      <div className="range-ends"><span>小</span><span>大</span></div>
      <fieldset className="font-options"><legend className="sr-only">字体类型</legend>
        <div className="font-options-grid">{([['song', '宋体', '温润书卷'], ['sans', '黑体', '清晰简洁'], ['kai', '楷体', '笔墨之间'], ['yahei', '雅黑', '端正清晰']] as const).map(([key, name, description]) =>
          <button type="button" key={key} className={settings.font === key ? 'selected' : ''} aria-pressed={settings.font === key} onClick={() => { set('font', key); set('overrideSourceFont', true); }}><strong style={{ fontFamily: fonts[key] }}>{name}</strong><small>{description}</small></button>)}</div>
      </fieldset>
      <label className="transparent-setting"><input id="override-source-font" type="checkbox" checked={settings.overrideSourceFont} onChange={event => set('overrideSourceFont', event.target.checked)} />用所选字体统一正文</label>
      <p className="field-note">选字体时自动开启，让导入的 Word／PDF 也按所选字体显示；关闭则恢复「原文字体优先」，原文字体与粗体层级仍保留。未安装的字体使用同类字体，字号仍保留原文大小比例。</p>
    </section>
    <section className="settings-section" {...panel('colors')}><h3>阅读配色</h3>
      <div className="theme-options">{themes.map(theme => {
        const matched = settings.pageColor === theme.pageColor && settings.lineColor === theme.lineColor && settings.textColor === theme.textColor;
        return <button key={theme.name} aria-label={theme.name} aria-pressed={matched} onClick={() => setSettings(current => ({ ...current, textColor: theme.textColor, lineColor: theme.lineColor, pageColor: theme.pageColor }))}>
          <span style={{ background: theme.pageColor, color: theme.textColor }}><span style={{ background: theme.lineColor }}>文</span>{matched && <Check size={12} />}</span>{theme.name}
        </button>;
      })}</div>
      {!themes.some(theme => settings.pageColor === theme.pageColor && settings.lineColor === theme.lineColor && settings.textColor === theme.textColor)
        && <p className="field-note">自定义配色：当前三色未与任一主题完全一致，主题按钮不会打勾；点上方主题可一次套用整套配色。</p>}
      <details className="settings-advanced"><summary>高级 · 精细颜色</summary><div className="color-options">{([['textColor', '文字颜色'], ['lineColor', '文字背景'], ['pageColor', '页面背景']] as const).map(([key, label]) =>
        <label key={key}><span>{label}</span><div><input type="color" aria-label={label} value={settings[key]} onChange={e => set(key, e.target.value)} /><code>{settings[key].toUpperCase()}</code></div></label>)}
      </div></details>
    </section>
    <section className="settings-section" {...panel('layout')}><h3>阅读密度</h3>
      <div className="layout-options" role="group" aria-label="阅读密度">{([['relaxed', '宽松'], ['balanced', '适中'], ['compact', '紧凑']] as const).map(([key, label]) => <button type="button" key={key} aria-pressed={settings.density === key} onClick={() => set('density', key)}>{label}</button>)}</div>
      <p className="field-note">密度只改变行距与留白，不缩小所选字号。旧用户保留旧版排版，主动选择后才改变。</p>
      <h3>排版方式</h3><div className="layout-options">
        <button aria-label="保留段落" aria-pressed={settings.layoutMode === 'semantic'} onClick={() => set('layoutMode', 'semantic')}>保留段落<small>保留缩进与单词间隔</small></button>
        <button aria-label="紧凑排列" aria-pressed={settings.layoutMode === 'compact'} onClick={() => set('layoutMode', 'compact')}>紧凑排列<small>保留标点，忽略段落空白</small></button>
        <button aria-label="隐藏标点" aria-pressed={settings.layoutMode === 'plain'} onClick={() => set('layoutMode', 'plain')}>隐藏标点<small>仅隐藏显示，不改原文</small></button>
      </div>
      <details className="settings-advanced"><summary>高级 · 旧版排版与行数</summary>
        <button type="button" className="text-button" aria-pressed={settings.density === 'legacy'} onClick={() => set('density', 'legacy')}>使用旧版排版</button>
        <label className="range-label" htmlFor="max-lines">行数上限（仅旧版） <output>{settings.maxLines} <small>行</small></output></label>
        <input id="max-lines" disabled={settings.density !== 'legacy'} type="range" ref={updateRangeFill} min="2" max={MAX_VISIBLE_LINES} value={settings.maxLines} onChange={e => set('maxLines', Number(e.target.value))} />
        <p className="field-note">默认取最大值，按屏幕高度自动排满、不缩小字号；调低可限制行数。旧版按可用高度分配行距；新密度自动确定可见行数，不使用此上限。调整字号、密度或排版均保留阅读位置；旧版行数参数仍保留。</p>
      </details>
    </section>
    <section className="settings-section" {...panel('guide')}><h3>指引线</h3>
      <label className="transparent-setting"><input id="guide-visible" type="checkbox" checked={!settings.cursorTransparent} onChange={e => set('cursorTransparent', !e.target.checked)} />显示指引线</label>
      <p className="field-note">关闭后隐藏当前线与读过的线，原有颜色和细节仍保留。留痕按当前进度重建，不会存成批注。</p>
      <div className="guide-modes" role="group" aria-label="读过的线留不留">{GUIDE_MODES.map(([key, label, description]) => <button type="button" key={key} className={guideMode === key ? 'selected' : ''} aria-label={label} aria-pressed={guideMode === key} onClick={() => chooseGuideMode(key)}>
        <span className="guide-mode-art" data-mode={key} aria-hidden="true"><i /><i /><i /></span><strong>{label}</strong><small>{description}</small>
      </button>)}</div>
      <details className="settings-advanced"><summary>高级 · 颜色、粗细与跟随细节</summary>
        <div className="guide-appearance"><label className="cursor-setting">指引线颜色<input type="color" aria-label="指引线颜色" disabled={settings.cursorTransparent} value={settings.cursorColor} onChange={e => set('cursorColor', e.target.value)} /></label>
          <label className="range-label" htmlFor="cursor-thickness">指引线粗细 <output>{settings.cursorThickness} <small>px</small></output></label>
          <input id="cursor-thickness" type="range" ref={updateRangeFill} min="1" max={MAX_CURSOR_THICKNESS} step="1" value={settings.cursorThickness} onChange={e => set('cursorThickness', Number(e.target.value))} />
          <p className="field-note">线在文字下方移动，不覆盖文字，不改变文字大小和颜色。</p>
        </div>
        <div className="guide-conditional">{guideMode === 'follow' && <>
          <h4>只对「跟随」生效</h4><label className="range-label" htmlFor="cursor-words">跟随线长度 <output>{settings.cursorWords} <small>字</small></output></label>
          <input id="cursor-words" type="range" ref={updateRangeFill} min="1" max={MAX_CURSOR_WORDS} step="1" value={settings.cursorWords} onChange={e => set('cursorWords', Number(e.target.value))} />
          <p className="field-note">1–50 字，只计算文字；短行不足时覆盖整行。线跟着读的位置走，读过的地方不留线。</p>
        </>}{guideMode === 'trail' && <><h4>只对「留痕」生效</h4><p className="field-note">从行首延伸到已读位置，读过的行保留同一浓度的线；换行直接进入下一行，不飞行。</p></>}
        {guideMode === 'fade' && <>
          <h4>只对「留痕·渐隐」生效</h4>
          <div className="trail-fade-preview" aria-label="渐隐层次预览" style={{ background: settings.lineColor, color: settings.textColor }}>{[settings.trailFadeLines + 1, Math.ceil(settings.trailFadeLines / 2) + 1, 1, 0].map((age, index) => <div key={index}><span>{index === 3 ? '当前行' : index === 2 ? '刚读完' : index === 0 ? '更早前文' : '较近前文'}</span><i data-age={age} style={{ height: settings.cursorThickness, background: settings.cursorColor, opacity: trailOpacity({ ...settings, cursorMode: 'trail', trailFade: true }, age) }} /></div>)}</div>
          <label className="range-label" htmlFor="trail-fade-lines">淡出到多远 <output>{settings.trailFadeLines} <small>行</small></output></label>
          <input id="trail-fade-lines" type="range" ref={updateRangeFill} min="1" max="30" step="1" value={settings.trailFadeLines} onChange={e => set('trailFadeLines', Number(e.target.value))} />
          <label className="range-label" htmlFor="trailMinimum">远处线条清晰度 <output>{settings.trailMinimum}%</output></label>
          <input id="trailMinimum" type="range" ref={updateRangeFill} min="0" max={settings.trailRecent} step="1" value={settings.trailMinimum} onChange={e => set('trailMinimum', Number(e.target.value))} />
          <p className="field-note">从上一行起向前渐淡，设 0% 可让更远的行完全看不见。</p>
          <fieldset className="fade-controls"><legend className="sr-only">渐隐细节</legend>
            <label className="range-label" htmlFor="trailCurrent">当前线浓度<output>{settings.trailCurrent}%</output></label><input id="trailCurrent" type="range" ref={updateRangeFill} min="0" max="100" step="1" value={settings.trailCurrent} onChange={e => set('trailCurrent', Number(e.target.value))} />
            <label className="range-label" htmlFor="trailRecent">刚读完线浓度<output>{settings.trailRecent}%</output></label><input id="trailRecent" type="range" ref={updateRangeFill} min="0" max={settings.trailCurrent} step="1" value={settings.trailRecent} onChange={e => set('trailRecent', Number(e.target.value))} />
            <label className="range-label" htmlFor="trail-fade-duration">换行渐变时间<output>{settings.trailFadeDuration.toFixed(1)} <small>秒</small></output></label><input id="trail-fade-duration" type="range" ref={updateRangeFill} min="0" max="1" step="0.1" value={settings.trailFadeDuration} onChange={e => set('trailFadeDuration', Number(e.target.value))} />
            <p className="field-note">跨到下一行时浓度渐变所用的秒数，不是线消失的时间；暂停时冻结，不改变阅读速度。</p>
            <p className="field-note">浓度依次不增：降低当前线浓度会连带压低刚读完线浓度与远处线条清晰度；跨度=从上一行向前多少行达到最淡。</p>
          </fieldset>
          <button className="text-button" onClick={restoreFadeDefaults}>恢复渐隐默认</button>
          {fadeUndo && <p className="field-note" role="status">已恢复渐隐默认，尚未保存。<button type="button" className="text-button" onClick={undoFadeDefaults}>撤销本次恢复</button></p>}
        </>}</div>
      </details>
    </section>
    <section className="settings-section" {...panel('rhythm')}><h3>阅读节奏</h3>
      <div className="layout-options" role="group" aria-label="阅读节奏预设"><button type="button" aria-pressed={!settings.sentenceMode} disabled={readingMode === 'reciting'} onClick={() => set('sentenceMode', false)}>连续念诵<small>连续推进，不在句末停顿</small></button><button type="button" aria-pressed={settings.sentenceMode} disabled={readingMode === 'reciting'} onClick={() => set('sentenceMode', true)}>逐句停顿<small>每句读完等你继续</small></button></div>
      <p className="field-note">上面两个预设与下方「按句推进，句末暂停」是同一开关，切换任一个都会同步选中状态，不会叠加生效；只调整句末暂停，不切换本书阅读方式，也不自动发声。</p>
      <label className="range-label" htmlFor="reading-speed">阅读速度 <output>{settings.speed} <small>字 / 分钟</small></output></label>
      <input id="reading-speed" type="range" ref={updateRangeFill} min="30" max={MAX_READING_SPEED} step="10" value={settings.speed} onChange={e => set('speed', Number(e.target.value))} />
      <div className="range-ends"><span>30 · 慢读</span><span>{MAX_READING_SPEED} · 快读</span></div>
      <p className="field-note">只按文字数计时，标点与空白不计时，换行不另加时间。建议先用 120–300 字/分钟；不适时请暂停。</p>
      <label className="transparent-setting"><input id="sentence-mode" type="checkbox" checked={settings.sentenceMode} disabled={readingMode === 'reciting'} onChange={event => set('sentenceMode', event.target.checked)} />按句推进，句末暂停</label>
      <p className="field-note">{readingMode === 'reciting' ? '当前为念诵方式，句末暂停暂不生效；原来的偏好已保留，返回阅读后恢复。' : '开启后只读当前句，句末等你继续；前后按钮改为前一句、后一句。分句依据原文标点与换行。'}</p>
      <label className="transparent-setting"><input id="keep-awake" type="checkbox" checked={settings.keepAwake} onChange={event => set('keepAwake', event.target.checked)} />阅读时保持屏幕常亮</label>
      <p className="field-note">默认关闭；设备支持时仅前台阅读保持常亮，离开阅读或进入后台释放。</p>
      <h4 className="low-motion-heading">低运动阅读 · 定页模式</h4>
      <label className="transparent-setting"><input id="motion-paged" type="checkbox" checked={settings.motionMode === 'paged'} onChange={event => set('motionMode', event.target.checked ? 'paged' : 'continuous')} />定页阅读（正文不滑动）</label>
      <p className="field-note">默认开启。一屏内文字完全静止，只有指引线随当前字移动，读完一屏才整体换页；此时「视线停留行」不生效。阅读速度和位置计算不变。取消勾选可回到原来的连续滚动。</p>
      <label className="transparent-setting"><input id="page-turn-manual" type="checkbox" disabled={settings.motionMode !== 'paged'} checked={settings.pageTurn === 'manual'} onChange={event => set('pageTurn', event.target.checked ? 'manual' : 'auto')} />读完一屏等点击再翻页</label>
      <p className="field-note">默认开启。开启后页内仍按速度自动逐字推进，读完一屏停住，点正文、按空格 / →、左右滑动或点「前进一页」继续；关闭则一屏读完自动换到下一屏。与句末暂停同时开启时取更早的边界。仅定页模式生效，不改变阅读位置与备份。</p>
      <details className="settings-advanced"><summary>更多低运动选项 · 久读提醒</summary>
        <label className="transparent-setting"><input id="rest-reminder" type="checkbox" checked={settings.restReminder} onChange={event => set('restReminder', event.target.checked)} />连续阅读 20 分钟后柔和提醒</label>
        <p className="field-note">默认关闭；不打断、不暂停、不打卡，提示 8 秒后自动消失，暂停阅读会重新计时。</p>
      </details>
      <details className="settings-advanced"><summary>高级 · 视线停留行</summary><label className="range-label" htmlFor="cursor-row">视线停留行 <output>第 {settings.cursorRow} <small>行</small></output></label>
        <input id="cursor-row" type="range" ref={updateRangeFill} disabled={settings.motionMode === 'paged'} min={MIN_CURSOR_ROW} max={MAX_VISIBLE_LINES} step="1" value={settings.cursorRow} onChange={e => set('cursorRow', Number(e.target.value))} />
        {settings.motionMode === 'paged'
          ? <p className="field-note">定页阅读下不生效；关闭定页阅读后恢复。原值已保留，不会改变阅读位置。</p>
          : <p className="field-note">从上往下数第2–30行；空间不足时临时适配，恢复后回到所选行，三种指引线都生效。</p>}
      </details>
    </section>
    <section className="settings-section" {...panel('ambient')}><h3>阅读环境音</h3>
      <label className="transparent-setting"><input id="ambient-enabled" type="checkbox" checked={settings.ambientEnabled} onChange={e => set('ambientEnabled', e.target.checked)} />开启自然环境音</label>
      <div className="layout-options" role="group" aria-label="环境音类型">{(['rain', 'wind', 'stream'] as const).map(sound => <button key={sound} aria-label={ambientNames[sound]} aria-pressed={settings.ambientSound === sound} onClick={() => { stopAmbient(); setAmbientNotice(''); set('ambientSound', sound); }}>{ambientNames[sound]}<small>{sound === 'rain' ? '轻柔雨幕 · 实录' : sound === 'wind' ? '风过树叶 · 实录' : '苏格兰浅溪 · 实录'}</small></button>)}</div>
      <label className="range-label" htmlFor="ambient-volume">环境音量<output>{settings.ambientVolume}%</output></label><input id="ambient-volume" type="range" ref={updateRangeFill} min="0" max="100" step="1" value={settings.ambientVolume} onChange={e => set('ambientVolume', Number(e.target.value))} />
      <div className="settings-preview-actions"><button type="button" data-preview="ambient" onClick={startAmbient}>试听环境音（10 秒）</button><button type="button" onClick={() => { stopAmbient(); setAmbientNotice('试听已停止'); }}>停止环境音试听</button></div>
      <p className="field-note" role="status" data-preview-state={previewState}>{previewState === 'error' ? `试听失败：${ambientActionMessage(previewError)}；可重试，不影响阅读。` : previewState === 'playing' ? '环境音试听中 · 10 秒后自动停止' : previewState === 'loading' ? '正在准备本地环境音试听…' : ambientNotice}</p>
      {previewState === 'error' && previewError && <details className="field-note"><summary>试听错误详情（反馈时附上）</summary><p>{previewError}</p></details>}
      <label className="transparent-setting"><input id="ambient-continue" type="checkbox" checked={settings.ambientContinuePaused} onChange={e => set('ambientContinuePaused', e.target.checked)} />阅读暂停时继续播放</label>
      <p className="ambient-status field-note" role="status" data-audio-state={audioState}>{settings.ambientEnabled ? audioMessages[audioState] : '环境音已关闭'}</p>
      {audioState === 'error' && audioError && <details className="field-note"><summary>环境音错误详情（反馈时附上）</summary><p>{audioError}</p></details>}
      {audioState === 'error' && <div className="settings-preview-actions"><button type="button" className="text-button" onClick={retryAmbient}>重试环境音</button></div>}
      <p className="field-note">试听不改变开关或阅读位置；离开设置、切换分组或进入后台即停止。自然录音离线提供，阅读启停柔和过渡。请配合系统音量低音量使用；百分比不代表安全响度。</p>
      <details className="field-note"><summary>录音来源与授权</summary><p>柔雨：soundrecorder7（Freesound 167034）；微风：o_ciz（475448）；流水：BurghRecords（446019）。均为 CC0 1.0。使用作者公开高质量预览，非原始无损录音；保持原双声道，雨声左右相同，未人工扩宽。来源及处理记录随项目保存。</p></details>
    </section>
    <section className="settings-section speech-settings" {...panel('speech')}><h3>听书朗读</h3>
      <label className="speech-field" htmlFor="speech-engine">朗读引擎<select id="speech-engine" value={settings.speechEngine} onChange={event => { stopSpeech(); setSpeechNotice(''); set('speechEngine', event.target.value === 'neural' ? 'neural' : 'system'); }}><option value="system">系统语音 · 轻量、响应快</option><option value="neural" disabled={!neuralReady}>本地神经语音 · 更自然</option></select></label>
      <label className="speech-field" htmlFor="speech-voice">音色<select id="speech-voice" value={settings.speechVoice} onChange={event => { stopSpeech(); setSpeechNotice(''); set('speechVoice', event.target.value); }}><option value="">自动优选高质量中文音色</option>{missingVoice && <option value={settings.speechVoice}>上次使用（此设备不可用）</option>}{availability.voices.map(voice => <option key={voice.id} value={voice.id}>{voice.name}</option>)}</select></label>
      <div className="settings-preview-actions"><button type="button" data-preview="speech" disabled={speechBusy} onClick={() => { void startSpeech(); }}>试听这段文字</button><button type="button" onClick={() => { stopSpeech(); setSpeechNotice('试听已停止'); }}>停止语音试听</button></div>
      <p className="field-note">试听固定短句「把目光留在此刻，一字一句，从容阅读。」不读取正文，不上传；使用当前草稿音色与读音规则，最多 12 秒。</p>
      <p className="field-note" role="status" data-speech-preview>{speechNotice}</p>
      <label className="speech-field" htmlFor="speech-rules">自定义读音 <span className="field-note">每行一条：原词=读法</span></label>
      <textarea id="speech-rules" rows={3} maxLength={4000} spellCheck={false} value={settings.speechRules} aria-invalid={ruleDiagnosis.errors.length > 0} aria-describedby="speech-rule-help speech-rule-errors" onChange={event => set('speechRules', event.target.value)} placeholder={'般若=波惹\n南无=那摩'} />
      <p id="speech-rule-help" className="field-note">保存后启用 {ruleDiagnosis.validCount} / {MAX_PRONUNCIATION_RULES} 条有效规则。只调整朗读用字，两侧字数必须相同；不改原文、显示、排版与阅读进度。内置读音可被自定义规则覆盖。</p>
      <div id="speech-rule-errors" role="status">{ruleDiagnosis.errors.length > 0 && <><p className="field-note">以下规则未启用；保存只保留草稿文字，不会启用无效行：</p><ul className="field-note">{ruleDiagnosis.errors.map(error => <li key={error.line}>第 {error.line} 行：{error.reason}</li>)}</ul></>}</div>
      <p className="field-note">安装版在设备本地合成，正文不上传、不调用云端服务；本地神经语音不可用时回退系统语音。</p>
      {settings.speechEngine === 'neural' && !neuralReady && <p className="field-note">当前安装包未提供本地神经语音模型，听书将自动使用系统语音。</p>}
      {availabilityError && <p className="field-note" role="status">{availabilityError}</p>}
      {!availabilityError && !availability.available && !neuralReady && <p className="field-note">{Capacitor.isNativePlatform()
        ? '此设备确实没有可用的离线中文语音；可检查手机系统「文字转语音」设置中的中文语音包，安装后点「重新检测」。'
        : '网页版不支持离线听书与语音试听；请使用 Android 或 iPhone 安装版。'}</p>}
      {Capacitor.isNativePlatform() && <div className="settings-preview-actions"><button type="button" className="text-button" disabled={checkingVoices} onClick={() => { void detectVoices(); }}>{checkingVoices ? '正在检测…' : '重新检测离线语音'}</button>{checkingVoices && <span className="field-note">正在重新检查设备离线语音…</span>}</div>}
    </section>
    <footer className="modal-footer settings-footer">
      <div><button className="text-button" data-reset="group" onClick={() => { stopPreviews(); setConfirmDiscard(false); setConfirmReset(false); setConfirmResetGroup(true); }}><RotateCcw size={15} />恢复「{groupLabel}」默认（仅本分组）</button><button className="text-button" data-reset="all" onClick={() => { stopPreviews(); setConfirmDiscard(false); setConfirmResetGroup(false); setConfirmReset(true); }}>恢复全部默认</button>{onBackup && <button className="text-button" data-settings-backup onClick={openBackup}><HardDrive size={15} />数据备份</button>}</div>
      <div className="settings-footer-actions"><button className="text-button" disabled={saving} onClick={discard}>放弃修改</button><button className="text-button" disabled={saving} onClick={() => { void save(false); }}>应用并继续调整</button><button className="primary-button" disabled={saving} onClick={() => { void save(true); }}>{saving ? '正在保存…' : ruleDiagnosis.errors.length ? `保存设置（${ruleDiagnosis.errors.length} 行读音未启用）` : '保存设置'} <Check size={16} /></button></div>
    </footer>
    {confirmDiscard && <Modal title="放弃未保存的修改？" onClose={() => setConfirmDiscard(false)} className="settings-confirm"><div className="settings-discard"><p>关闭会放弃本次修改，原有设置不变。</p><button type="button" className="primary-button" data-modal-autofocus onClick={() => setConfirmDiscard(false)}>继续编辑</button><button type="button" className="text-button" onClick={() => finishClose(leaveForBackup)}>{leaveForBackup ? '放弃修改并打开备份' : '放弃并关闭'}</button></div></Modal>}
    {confirmReset && <Modal title="恢复全部默认？" onClose={() => setConfirmReset(false)} className="settings-confirm"><div className="settings-reset-confirm"><p>将重置所有分组的草稿；需要再点「保存设置」或「应用并继续调整」才会生效。</p><button type="button" className="primary-button" data-modal-autofocus onClick={() => setConfirmReset(false)}>继续编辑</button><button type="button" className="text-button" onClick={() => { setSettings({ ...defaultSettings }); setConfirmReset(false); setNotice('全部分组已恢复默认，尚未保存。'); }}>恢复全部草稿</button></div></Modal>}
    {confirmResetGroup && <Modal title={`恢复「${groupLabel}」默认？`} onClose={() => setConfirmResetGroup(false)} className="settings-confirm"><div className="settings-reset-confirm"><p>仅把「{groupLabel}」这一分组的草稿恢复默认，其他分组未保存的调参不会改变；需要再点「保存设置」或「应用并继续调整」才会生效。</p><button type="button" className="primary-button" data-modal-autofocus onClick={() => setConfirmResetGroup(false)}>继续编辑</button><button type="button" className="text-button" onClick={() => { resetGroup(); setConfirmResetGroup(false); }}>恢复本组草稿</button></div></Modal>}
  </Modal>;
}

export function Guide({ onClose }: { onClose: () => void }) {
  const native = Capacitor.isNativePlatform(), android = Capacitor.getPlatform() === 'android';
  return <Modal title="一行之间，自在阅读" eyebrow="A LITTLE GUIDE / 使用指南" onClose={onClose} className="guide-modal">
    <p className="modal-description">不必追赶文字，让文字慢慢来到你面前。</p>
    <div className="guide-item"><BookOpen /><div><h3>把喜欢的书带进来</h3><p>支持 TXT（UTF-8、GB18030、带 BOM 的 UTF-16）、Word（.docx）和文字型 PDF。每本不超过 20 MB / 200 万字，PDF 不超过 2000 页。旧版 .doc 请另存为 .docx；扫描 PDF 需先做 OCR。只提取正文，不保留图表和原排版。</p></div></div>
    <div className="guide-item"><MoveHorizontal /><div><h3>多行阅读，跟随滑动窗口</h3><p>语义模式保留段落、缩进和单词间隔；紧凑模式保留标点、去掉段落空白；无标点密排再去掉标点，连续排满，原文不变。排版不使用联网 AI；PDF 依提取换行，旧版书籍段落无法完整恢复，建议重新导入。在「指引线」里选跟随、留痕或留痕·渐隐：跟随像笔尖一样前移、走过不留；留痕从行首画到已读位置并保留各行线条；渐隐让越往前的线条越淡。三种方式都在换行时直接进入下一行文字下方，不飞行；正文持续上移，文字不放大、不变色。留痕按当前源阅读进度恢复，重排后重新定位，后退和重读时也随进度回退，不保存为永久批注。总时长只计算非标点文字（含数字、字母等），标点与空白不计时，换行不另加时间。「指引线」可调颜色、1–6px粗细、跟随线1–50字长度和渐隐的淡出行数；「节奏」可调30–1600字/分钟、按句推进和视线停留行第2–30行（不足时临时适配）；字号12–64px、最多2–30行在「文字」「排版」里。短行不足时覆盖全行。阅读顶部仅保留返回、书名和设置；底部居中放置播放与翻页按钮，页码跳转及进度同处一行。旧放大配置会忽略，书库和源阅读进度不变。前后按钮与左右键改为翻页，每页按当前实际显示行数计算，尾部不足一页仍计一页；支持输入页码跳转，翻页后暂停。字号、排版或方向改变会重新统计页数，保留源阅读位置。空格开始或暂停。默认开启定页阅读与「读完一屏等点击再翻页」：读完一屏会停住，点正文、按空格 / →、左右滑动或点「前进一页」继续；在「节奏」里关闭「读完一屏等点击再翻页」可改回一屏读完自动换页。旧版像素速度会重置为舒缓默认值，旧进度从阅读行起点恢复。</p></div></div>
    <div className="guide-item"><Smartphone /><div><h3>{native ? '独立 App，打开就能读' : '在 iPhone 上，像应用一样使用'}</h3><p>{native ? '禅阅已安装在手机中，不需要 Safari 或电脑运行。关闭手机的竖排方向锁定后，转动设备即可切换横竖屏。' : '在 Safari 中打开，点「分享 → 添加到主屏幕」。关闭手机的竖排方向锁定后，转动设备即可切换横竖屏。'}</p></div></div>
    <div className="guide-item"><Download /><div><h3>把宁静留在离线时刻</h3><p>{android ? '阅读引擎、PDF 字库和示例书都随 App 安装，首次启动也无需联网。导入时选择系统「文件」中的本地文档或下载目录，云盘文件需先下载。' : native ? '阅读引擎、PDF 字库和示例书都随 App 安装，首次启动也无需联网。导入时选择「文件 → 我的 iPhone」中的本地文件；尚未下载的 iCloud 文件需要先联网下载。' : '正式部署到 HTTPS 后，首次访问等待资源缓存完成，即可离线打开。开发预览不启用缓存。若系统清理了缓存，再次联网打开即可。'}</p></div></div>
    <div className="guide-item"><ShieldCheck /><div><h3>你的书，留在你的设备上</h3><p>{android ? '书籍解析全部在本地完成，不上传服务器。正文和笔记保存在 App 私有文件夹，设置与进度使用系统持久存储；不主动云同步，已关闭 Android 自动备份。' : native ? '书籍解析全部在本地完成，不上传服务器。正文保存在 App 私有文件夹，设置和进度存入系统持久存储。App 不提供跨设备同步；是否进入系统备份由你的 iPhone 备份设置决定。' : '书籍解析全部在本地完成，不上传服务器。书架与阅读进度保存在当前浏览器，不跨设备同步。'}</p></div></div>
    <div className="notice"><HardDrive size={18} /><span>{native ? '删除 App 会移除本机书架。其他设备和网页版的数据不会自动迁移，请重新导入并保留原始书籍文件。' : '清除网站数据、浏览器自动回收存储或使用无痕模式，可能丢失书架。请保留原始书籍文件。'}</span></div>
    <button className="primary-button full-width" onClick={onClose}>知道了，去读书</button>
  </Modal>;
}
