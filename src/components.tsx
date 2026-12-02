// 版权所有：波哥
import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ambientAudio, ambientNames } from './ambient-audio';
import { trailOpacity } from './trail-fade';
import { speechVoices, emptySpeechAvailability, type SpeechAvailability } from './system-speech';
import { parsePronunciationRules, MAX_PRONUNCIATION_RULES } from './speech-text';
import { BookOpen, X, RotateCcw, Check, CircleAlert, Smartphone, ShieldCheck, MoveHorizontal, Download, HardDrive } from 'lucide-react';
import { defaultSettings, validateSettings, fonts, MAX_READING_SPEED, MAX_CURSOR_WORDS, MAX_CURSOR_THICKNESS, MAX_VISIBLE_LINES, MIN_FONT_SIZE, MIN_CURSOR_ROW, themes, type Book, type Settings } from './model';
import { Capacitor } from '@capacitor/core';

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
    dialog?.showModal();
    dialog?.focus({ preventScroll: true });
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} tabIndex={-1} className={`modal ${className}`} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) {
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

/** 界面上的「跟随／留痕／渐隐」是同一个视觉元素的三种行为，底层仍用 cursorMode + trailFade 存储。 */
type GuideMode = 'follow' | 'trail' | 'fade';
const guideModeOf = (value: Settings): GuideMode =>
  value.cursorMode === 'pointer' ? 'follow' : value.trailFade ? 'fade' : 'trail';
const withGuideMode = (value: Settings, mode: GuideMode): Settings =>
  mode === 'follow' ? { ...value, cursorMode: 'pointer' } : { ...value, cursorMode: 'trail', trailFade: mode === 'fade' };
const GUIDE_MODES = [
  ['follow', '跟随', '走过不留'],
  ['trail', '留痕', '读过留线'],
  ['fade', '留痕·渐隐', '越往前越淡'],
] as const;

export function SettingsPanel({ settings: initialSettings, onChange, onClose, bookSpecific = false }: {
  settings: Settings; onChange: (settings: Settings) => void; onClose: () => void; bookSpecific?: boolean;
}) {
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [activeGroup, setActiveGroup] = useState<SettingGroup>('typography');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = JSON.stringify(settings) !== JSON.stringify(initialSettings);
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings(validateSettings({ ...settings, [key]: value }));
  const guideMode = guideModeOf(settings);
  const chooseGuideMode = (mode: GuideMode) => setSettings(validateSettings(withGuideMode(settings, mode)));
  const discard = () => { if (dirty) { setConfirmDiscard(true); return; } onClose(); };
  const save = () => { onChange(settings); onClose(); };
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
    const up = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return;
      if (moved) blockedUntil = Date.now() + 250;
    };
    const block = (event: Event) => {
      if (!moved && Date.now() >= blockedUntil) return;
      event.preventDefault(); event.stopPropagation(); moved = false;
      const target = event.target;
      if (target instanceof HTMLElement) target.blur();
    };
    dialog.addEventListener('pointerdown', down, true);
    dialog.addEventListener('pointermove', move, true);
    dialog.addEventListener('pointerup', up, true);
    dialog.addEventListener('pointercancel', up, true);
    for (const name of ['click', 'change', 'input']) dialog.addEventListener(name, block, true);
    return () => {
      dialog.removeEventListener('pointerdown', down, true);
      dialog.removeEventListener('pointermove', move, true);
      dialog.removeEventListener('pointerup', up, true);
      dialog.removeEventListener('pointercancel', up, true);
      for (const name of ['click', 'change', 'input']) dialog.removeEventListener(name, block, true);
    };
  }, []);
  const [availability, setAvailability] = useState<SpeechAvailability>(emptySpeechAvailability);
  useEffect(() => {
    let alive = true;
    void speechVoices().then(value => { if (alive) setAvailability(value); });
    return () => { alive = false; };
  }, []);
  const neuralReady = availability.neural;
  const missingVoice = Boolean(settings.speechVoice) && !availability.voices.some(voice => voice.id === settings.speechVoice);
  const ruleCount = parsePronunciationRules(settings.speechRules).length;
  const updateRangeFill = (input: HTMLInputElement | null) => {
    if (!input) return;
    const min = Number(input.min), max = Number(input.max);
    const fill = max > min ? (Number(input.value) - min) / (max - min) * 100 : 0;
    input.style.setProperty('--range-fill', `${Math.max(0, Math.min(100, fill))}%`);
  };
  const audioState = useSyncExternalStore(ambientAudio.subscribe, ambientAudio.getSnapshot);
  const audioError = useSyncExternalStore(ambientAudio.subscribe, ambientAudio.getError);
  const audioMessages = { idle: '开始阅读后按偏好播放', loading: '正在准备本地环境音…', playing: '环境音播放中', paused: '环境音已暂停或静音', interrupted: '声音被系统中断，请重新点击开始阅读', error: `暂时无法播放声音：${audioError ?? '音频异常'}。可重新点击开始阅读；若仍失败，请反馈此错误码。不影响阅读。` };
  const previewWords = guideMode === 'follow' ? Math.min(settings.cursorWords, 10) : 10;
  return <Modal title="找到你的阅读节奏" eyebrow="READING PREFERENCES / 阅读设置" onClose={discard} className="settings-modal">
    <div className="settings-preview" style={{ background: settings.pageColor }}>
      <div className="multiline-preview" aria-label="实际字号预览" style={{ color: settings.textColor, background: settings.lineColor, fontFamily: fonts[settings.font], fontSize: settings.fontSize, lineHeight: 1.65 }}>
        <span className="preview-window">{Array.from('把目光留在此刻从容读').slice(0, previewWords).map((glyph, i) => <span key={i}>{glyph}</span>)}<i className="preview-underline" aria-hidden="true" style={{ height: settings.cursorThickness, right: settings.cursorMode === 'trail' ? '35%' : 0, background: settings.cursorTransparent ? 'transparent' : settings.cursorColor }} /></span>
        <span className={settings.layoutMode === 'semantic' ? 'preview-paragraph' : ''}>{settings.layoutMode === 'plain' ? '一字一句从容读下去' : '一字一句，从容读下去。'}</span>
      </div>
      <span style={{ color: settings.textColor }}>{guideMode === 'follow' ? `跟随 · ${settings.cursorWords} 字` : guideMode === 'fade' ? '留痕渐隐 · 越往前越淡' : '留痕 · 读过留线'} · {settings.cursorThickness} px{guideMode === 'follow' && settings.cursorWords > previewWords && ' · 预览仅示意10字'}</span>
    </div>
    <p className="field-note">预览按实际字号显示，空间不足时只展示部分文字，不缩小字号。{bookSpecific ? '字号、速度和句末暂停只为本书记住；配色、字体等其他设置仍为共用。' : '这里的字号、速度和句末暂停用于尚未打开过的书；已有书籍保留各自偏好。'}</p>
    <nav className="settings-groups" role="tablist" aria-label="设置分组">
      {SETTING_GROUPS.map(([key, label]) => <button type="button" key={key} role="tab" aria-selected={activeGroup === key} className={activeGroup === key ? 'active' : ''} onClick={() => setActiveGroup(key)}>{label}</button>)}
    </nav>
    <p className={`settings-hint${dirty ? ' dirty' : ''}`} role="status">{dirty ? '有尚未保存的修改 · 预览已实时更新，保存后才会生效' : '调整后点「保存设置」才会生效；点 × 或「放弃修改」不会改变现有设置'}</p>
    <section className="settings-section" hidden={activeGroup !== 'typography'}><h3>文字样式</h3>
      <p className="field-note">Word 中已指定的字体与粗体优先保留；下方字体用于未指定原字体的文字。手机未安装的原字体会按同类字体回退，字号调整仍保留原文大小比例。</p>
      <fieldset className="font-options"><legend className="sr-only">字体类型</legend>
        <div className="font-options-grid">{([['song', '宋体', '温润书卷'], ['sans', '黑体', '清晰简洁'], ['kai', '楷体', '笔墨之间']] as const).map(([key, name, description]) =>
          <button type="button" key={key} className={settings.font === key ? 'selected' : ''} aria-pressed={settings.font === key} onClick={() => set('font', key)}>
            <strong style={{ fontFamily: fonts[key] }}>{name}</strong><small>{description}</small>
          </button>)}</div>
      </fieldset>
      <label className="range-label" htmlFor="font-size">字体大小 <output>{settings.fontSize} <small>px</small></output></label>
      <input id="font-size" type="range" ref={updateRangeFill} min={MIN_FONT_SIZE} max="64" value={settings.fontSize} onChange={e => set('fontSize', Number(e.target.value))} />
      <div className="range-ends"><span>小</span><span>大</span></div>
      <p className="field-note">使用设备自带字体；未安装时自动使用同类字体。</p>
    </section>
    <section className="settings-section" hidden={activeGroup !== 'colors'}><h3>阅读配色</h3>
      <div className="theme-options">{themes.map(theme => <button key={theme.name} aria-label={theme.name} aria-pressed={settings.pageColor === theme.pageColor && settings.lineColor === theme.lineColor && settings.textColor === theme.textColor}
        onClick={() => setSettings({ ...settings, ...theme } as Settings)}>
        <span style={{ background: theme.pageColor, color: theme.textColor }}><span style={{ background: theme.lineColor }}>文</span>{settings.pageColor === theme.pageColor && <Check size={12} />}</span>{theme.name}
      </button>)}</div>
      <div className="color-options">{([['textColor', '文字颜色'], ['lineColor', '文字背景'], ['pageColor', '页面背景']] as const).map(([key, label]) =>
        <label key={key}><span>{label}</span><div><input type="color" aria-label={label} value={settings[key]} onChange={e => set(key, e.target.value)} /><code>{settings[key].toUpperCase()}</code></div></label>)}
      </div>
    </section>
    <section className="settings-section" hidden={activeGroup !== 'layout'}><h3>排版方式</h3><div className="layout-options">
      <button aria-label="语义段落" aria-pressed={settings.layoutMode === 'semantic'} onClick={() => set('layoutMode', 'semantic')}>语义段落<small>保留段落、缩进与单词间隔</small></button>
      <button aria-label="紧凑排列" aria-pressed={settings.layoutMode === 'compact'} onClick={() => set('layoutMode', 'compact')}>紧凑排列<small>保留标点，忽略段落空白</small></button>
      <button aria-label="无标点密排" aria-pressed={settings.layoutMode === 'plain'} onClick={() => set('layoutMode', 'plain')}>无标点密排<small>去标点、去空白，连续排满</small></button>
    </div><label className="range-label" htmlFor="max-lines">最多显示行数 <output>{settings.maxLines} <small>行</small></output></label>
      <input id="max-lines" type="range" ref={updateRangeFill} min="2" max={MAX_VISIBLE_LINES} value={settings.maxLines} onChange={e => set('maxLines', Number(e.target.value))} />
      <p className="field-note">最多30行，空间不足时自动减少，不会为凑行数把字号缩到12px以下。行距随可用高度均匀分配，阅读区延伸至按钮上方。每页按实际显示行数计算；字号、排版或方向改变时保留阅读位置。</p>
    </section>
    <section className="settings-section" hidden={activeGroup !== 'guide'}><h3>指引线</h3>
      <p className="field-note">只有一条线跟着你读。先选它读过之后留不留，再调它的样子；读多快、停在第几行在「节奏」里。留痕只是屏幕上的痕迹，会按当前进度重建，不会存成批注。</p>
      <div className="guide-modes" role="group" aria-label="读过的线留不留">
        {GUIDE_MODES.map(([key, label, description]) => <button type="button" key={key} className={guideMode === key ? 'selected' : ''} aria-label={label} aria-pressed={guideMode === key} onClick={() => chooseGuideMode(key)}>
          <span className="guide-mode-art" data-mode={key} aria-hidden="true"><i /><i /><i /></span>
          <strong>{label}</strong><small>{description}</small>
        </button>)}
      </div>
      <div className="guide-appearance">
        <label className="transparent-setting"><input id="cursor-transparent" type="checkbox" checked={settings.cursorTransparent} onChange={e => set('cursorTransparent', e.target.checked)} />隐藏指引线</label>
        <p className="field-note">勾选后当前线和读过的线都会隐藏；颜色仍保留，取消勾选即可恢复。</p>
        <label className="cursor-setting">指引线颜色<input type="color" aria-label="指引线颜色" disabled={settings.cursorTransparent} value={settings.cursorColor} onChange={e => set('cursorColor', e.target.value)} /></label>
        <label className="range-label" htmlFor="cursor-thickness">指引线粗细 <output>{settings.cursorThickness} <small>px</small></output></label>
        <input id="cursor-thickness" type="range" ref={updateRangeFill} min="1" max={MAX_CURSOR_THICKNESS} step="1" value={settings.cursorThickness} onChange={e => set('cursorThickness', Number(e.target.value))} />
        <p className="field-note">线在文字下方移动，不覆盖文字，不改变文字大小和颜色。</p>
      </div>
      <div className="guide-conditional">
        {guideMode === 'follow' && <>
          <h4>只对「跟随」生效</h4>
          <label className="range-label" htmlFor="cursor-words">跟随线长度 <output>{settings.cursorWords} <small>字</small></output></label>
          <input id="cursor-words" type="range" ref={updateRangeFill} min="1" max={MAX_CURSOR_WORDS} step="1" value={settings.cursorWords} onChange={e => set('cursorWords', Number(e.target.value))} />
          <p className="field-note">1–50 字，只计算文字；短行不足时覆盖整行。线跟着读的位置走，读过的地方不留线。</p>
        </>}
        {guideMode === 'trail' && <>
          <h4>只对「留痕」生效</h4>
          <p className="field-note">从每行行首自动延伸到当前读到的位置，读过的行保留同一浓度的线，不设字数。换行直接进入下一行，不飞行。</p>
        </>}
        {guideMode === 'fade' && <>
          <h4>只对「留痕·渐隐」生效</h4>
          <div className="trail-fade-preview" aria-label="渐隐层次预览" style={{ background: settings.lineColor, color: settings.textColor }}>
            {[settings.trailFadeLines + 1, Math.ceil(settings.trailFadeLines / 2) + 1, 1, 0].map((age, index) => <div key={index}><span>{index === 3 ? '当前行' : index === 2 ? '刚读完' : index === 0 ? '更早前文' : '较近前文'}</span><i data-age={age} style={{ height: settings.cursorThickness, background: settings.cursorColor, opacity: trailOpacity({ ...settings, cursorMode: 'trail', trailFade: true }, age) }} /></div>)}
          </div>
          <label className="range-label" htmlFor="trail-fade-lines">淡出到多远 <output>{settings.trailFadeLines} <small>行</small></output></label>
          <input id="trail-fade-lines" type="range" ref={updateRangeFill} min="1" max="30" step="1" value={settings.trailFadeLines} onChange={e => set('trailFadeLines', Number(e.target.value))} />
          <label className="range-label" htmlFor="trailMinimum">最淡处多淡 <output>{settings.trailMinimum}%</output></label>
          <input id="trailMinimum" type="range" ref={updateRangeFill} min="0" max={settings.trailRecent} step="1" value={settings.trailMinimum} onChange={e => set('trailMinimum', Number(e.target.value))} />
          <p className="field-note">从刚读完的上一行起，往前经过设定行数淡到最淡。设 0% 可让更远的行完全看不见。</p>
          <details className="fade-advanced">
            <summary>高级设置</summary>
            <fieldset className="fade-controls">
              <legend className="sr-only">渐隐细节</legend>
              <label className="range-label" htmlFor="trailCurrent">当前线浓度<output>{settings.trailCurrent}%</output></label>
              <input id="trailCurrent" type="range" ref={updateRangeFill} min="0" max="100" step="1" value={settings.trailCurrent} onChange={e => set('trailCurrent', Number(e.target.value))} />
              <label className="range-label" htmlFor="trailRecent">刚读完线浓度<output>{settings.trailRecent}%</output></label>
              <input id="trailRecent" type="range" ref={updateRangeFill} min="0" max={settings.trailCurrent} step="1" value={settings.trailRecent} onChange={e => set('trailRecent', Number(e.target.value))} />
              <label className="range-label" htmlFor="trail-fade-duration">淡出的柔和度<output>{settings.trailFadeDuration.toFixed(1)} <small>秒</small></output></label>
              <input id="trail-fade-duration" type="range" ref={updateRangeFill} min="0" max="1" step="0.1" value={settings.trailFadeDuration} onChange={e => set('trailFadeDuration', Number(e.target.value))} />
              <p className="field-note">柔和度是跨到下一行时浓度渐变所用的秒数，不是这条线消失的时间；暂停时冻结，不改变阅读速度。</p>
            </fieldset>
          </details>
          <button className="text-button" onClick={() => setSettings(validateSettings({ ...settings, cursorMode: 'trail', trailFade: true, trailCurrent: 100, trailRecent: 65, trailMinimum: 25, trailFadeLines: 5, trailFadeDuration: 0.4 }))}>恢复渐隐默认</button>
        </>}
      </div>
    </section>
    <section className="settings-section" hidden={activeGroup !== 'rhythm'}><h3>阅读节奏</h3>
      <label className="range-label" htmlFor="reading-speed">阅读速度 <output>{settings.speed} <small>字 / 分钟</small></output></label>
      <input id="reading-speed" type="range" ref={updateRangeFill} min="30" max={MAX_READING_SPEED} step="10" value={settings.speed} onChange={e => set('speed', Number(e.target.value))} />
      <div className="range-ends"><span>30 · 慢读</span><span>{MAX_READING_SPEED} · 快读</span></div>
      <p className="field-note">总时长只按文字数计算，标点与空白不计时；正文上移与指引线共用一个时钟，换行直接切到下一行，不另加时间。建议先用 120–300 字/分钟；不适时请暂停。</p>
      <label className="transparent-setting"><input type="checkbox" checked={settings.sentenceMode} onChange={event => set('sentenceMode', event.target.checked)} />按句推进，句末暂停</label>
      <p className="field-note">开启后底部翻页按钮改为前一句、后一句；开始只读当前句，句末停住等待你。分句依据原文句号、问号、感叹号、分号和换行；关闭后恢复连续阅读，仍可用页码跳转。</p>
      <label className="range-label" htmlFor="cursor-row">视线停留行 <output>第 {settings.cursorRow} <small>行</small></output></label>
      <input id="cursor-row" type="range" ref={updateRangeFill} min={MIN_CURSOR_ROW} max={MAX_VISIBLE_LINES} step="1" value={settings.cursorRow} onChange={e => set('cursorRow', Number(e.target.value))} />
      <p className="field-note">正文滚动时把当前行停在第几行，从上往下数，可选第2–30行。屏幕空间不足时临时使用最后可见行，恢复后回到所选行；三种指引线方式都生效。</p>
    </section>
    <section className="settings-section" hidden={activeGroup !== 'ambient'}>
      <h3>阅读环境音</h3>
      <label className="transparent-setting"><input id="ambient-enabled" type="checkbox" checked={settings.ambientEnabled} onChange={e => set('ambientEnabled', e.target.checked)} />开启自然环境音</label>
      <div className="layout-options" role="group" aria-label="环境音类型">
        {(['rain', 'wind', 'stream'] as const).map(sound => <button key={sound} aria-label={ambientNames[sound]} aria-pressed={settings.ambientSound === sound} onClick={() => set('ambientSound', sound)}>{ambientNames[sound]}<small>{sound === 'rain' ? '轻柔雨幕 · 实录' : sound === 'wind' ? '风过树叶 · 实录' : '苏格兰浅溪 · 实录'}</small></button>)}
      </div>
      <label className="range-label" htmlFor="ambient-volume">环境音量<output>{settings.ambientVolume}%</output></label>
      <input id="ambient-volume" type="range" ref={updateRangeFill} min="0" max="100" step="1" value={settings.ambientVolume} onChange={e => set('ambientVolume', Number(e.target.value))} />
      <label className="transparent-setting"><input id="ambient-continue" type="checkbox" checked={settings.ambientContinuePaused} onChange={e => set('ambientContinuePaused', e.target.checked)} />阅读暂停时继续播放</label>
      <p className="ambient-status field-note" role="status" data-audio-state={audioState}>{settings.ambientEnabled ? audioMessages[audioState] : '环境音已关闭'}</p>
      <p className="field-note">已选真实自然录音，随应用离线提供并平滑循环。开始阅读后才播放，设置与翻页暂停也遵循上方选项；返回书架、锁屏或进入后台停止。启停柔和过渡，不随字速变化。请配合手机系统音量低音量使用；百分比不代表安全响度。</p>
      <details className="field-note"><summary>录音来源与授权</summary><p>柔雨：soundrecorder7（Freesound 167034）；微风：o_ciz（475448）；流水：BurghRecords（446019）。均为 CC0 1.0。使用作者公开高质量预览，非原始无损录音；保持原双声道，雨声左右相同，未人工扩宽。来源及处理记录随项目保存。</p></details>
    </section>
    <section className="settings-section speech-settings" hidden={activeGroup !== 'speech'}>
      <h3>听书朗读</h3>
      <label className="speech-field" htmlFor="speech-engine">朗读引擎
        <select id="speech-engine" value={settings.speechEngine} onChange={event => set('speechEngine', event.target.value === 'neural' ? 'neural' : 'system')}>
          <option value="system">系统语音 · 轻量、响应快</option>
          <option value="neural" disabled={!neuralReady}>本地神经语音 · 更自然</option>
        </select>
      </label>
      <label className="speech-field" htmlFor="speech-voice">音色
        <select id="speech-voice" value={settings.speechVoice} onChange={event => set('speechVoice', event.target.value)}>
          <option value="">自动优选高质量中文音色</option>
          {missingVoice && <option value={settings.speechVoice}>上次使用（此设备不可用）</option>}
          {availability.voices.map(voice => <option key={voice.id} value={voice.id}>{voice.name}</option>)}
        </select>
      </label>
      <label className="speech-field" htmlFor="speech-rules">自定义读音 <span className="field-note">每行一条：原词=读法</span></label>
      <textarea id="speech-rules" rows={3} maxLength={4000} spellCheck={false} value={settings.speechRules} onChange={event => set('speechRules', event.target.value)} placeholder={'般若=波惹\n南无=那摩'} />
      <p className="field-note">已启用 {ruleCount} / {MAX_PRONUNCIATION_RULES} 条自定义规则。只调整朗读用字，前后字数必须相同；不改原文、显示、排版和阅读进度。禅宗术语与常见多音词已有内置读音，自定义规则可覆盖。</p>
      <p className="field-note">系统语音优先选设备已下载的高质量中文音色；本地神经语音随安装包内置，首次朗读需要加载模型，长句合成可能等待数秒。两种引擎都在手机本地合成，正文不上传、不调用云端服务；神经语音不可用时自动回退系统语音。</p>
      {settings.speechEngine === 'neural' && !neuralReady && <p className="field-note">当前安装包未提供本地神经语音模型，听书将自动使用系统语音。</p>}
      {!availability.available && !neuralReady && <p className="field-note">当前设备尚未检测到离线中文语音，可在手机系统「文字转语音」设置中下载中文语音包。</p>}
    </section>
    {confirmDiscard && <div className="settings-discard" role="alertdialog" aria-label="放弃未保存的修改"><span>有未保存的修改，确定放弃吗？</span><button className="text-button" onClick={() => setConfirmDiscard(false)}>继续编辑</button><button className="text-button" onClick={onClose}>放弃并关闭</button></div>}
    <footer className="modal-footer settings-footer">
      <button className="text-button" onClick={() => setSettings({ ...defaultSettings })}><RotateCcw size={15} />恢复默认</button>
      <div className="settings-footer-actions">
        <button className="text-button" onClick={discard}>放弃修改</button>
        <button className="primary-button" onClick={save}>保存设置 <Check size={16} /></button>
      </div>
    </footer>
  </Modal>;
}

export function Guide({ onClose }: { onClose: () => void }) {
  const native = Capacitor.isNativePlatform(), android = Capacitor.getPlatform() === 'android';
  return <Modal title="一行之间，自在阅读" eyebrow="A LITTLE GUIDE / 使用指南" onClose={onClose} className="guide-modal">
    <p className="modal-description">不必追赶文字，让文字慢慢来到你面前。</p>
    <div className="guide-item"><BookOpen /><div><h3>把喜欢的书带进来</h3><p>支持 TXT（UTF-8、GB18030、带 BOM 的 UTF-16）、Word（.docx）和文字型 PDF。每本不超过 20 MB / 200 万字，PDF 不超过 2000 页。旧版 .doc 请另存为 .docx；扫描 PDF 需先做 OCR。只提取正文，不保留图表和原排版。</p></div></div>
    <div className="guide-item"><MoveHorizontal /><div><h3>多行阅读，跟随滑动窗口</h3><p>语义模式保留段落、缩进和单词间隔；紧凑模式保留标点、去掉段落空白；无标点密排再去掉标点，连续排满，原文不变。排版不使用联网 AI；PDF 依提取换行，旧版书籍段落无法完整恢复，建议重新导入。在「指引线」里选跟随、留痕或留痕·渐隐：跟随像笔尖一样前移、走过不留；留痕从行首画到已读位置并保留各行线条；渐隐让越往前的线条越淡。三种方式都在换行时直接进入下一行文字下方，不飞行；正文持续上移，文字不放大、不变色。留痕按当前源阅读进度恢复，重排后重新定位，后退和重读时也随进度回退，不保存为永久批注。总时长只计算非标点文字（含数字、字母等），标点与空白不计时，换行不另加时间。「指引线」可调颜色、1–6px粗细、跟随线1–50字长度和渐隐的淡出行数；「节奏」可调30–1600字/分钟、按句推进和视线停留行第2–30行（不足时临时适配）；字号12–64px、最多2–30行在「文字」「排版」里。短行不足时覆盖全行。阅读顶部仅保留返回、书名和设置；底部居中放置播放与翻页按钮，页码跳转及进度同处一行。旧放大配置会忽略，书库和源阅读进度不变。前后按钮与左右键改为翻页，每页按当前实际显示行数计算，尾部不足一页仍计一页；支持输入页码跳转，翻页后暂停。字号、排版或方向改变会重新统计页数，保留源阅读位置。空格开始或暂停。旧版像素速度会重置为舒缓默认值，旧进度从阅读行起点恢复。</p></div></div>
    <div className="guide-item"><Smartphone /><div><h3>{native ? '独立 App，打开就能读' : '在 iPhone 上，像应用一样使用'}</h3><p>{native ? '禅阅已安装在手机中，不需要 Safari 或电脑运行。关闭手机的竖排方向锁定后，转动设备即可切换横竖屏。' : '在 Safari 中打开，点「分享 → 添加到主屏幕」。关闭手机的竖排方向锁定后，转动设备即可切换横竖屏。'}</p></div></div>
    <div className="guide-item"><Download /><div><h3>把宁静留在离线时刻</h3><p>{android ? '阅读引擎、PDF 字库和示例书都随 App 安装，首次启动也无需联网。导入时选择系统「文件」中的本地文档或下载目录，云盘文件需先下载。' : native ? '阅读引擎、PDF 字库和示例书都随 App 安装，首次启动也无需联网。导入时选择「文件 → 我的 iPhone」中的本地文件；尚未下载的 iCloud 文件需要先联网下载。' : '正式部署到 HTTPS 后，首次访问等待资源缓存完成，即可离线打开。开发预览不启用离线缓存。若系统清理了缓存，再次联网打开即可。'}</p></div></div>
    <div className="guide-item"><ShieldCheck /><div><h3>你的书，留在你的设备上</h3><p>{android ? '书籍解析全部在本地完成，不上传服务器。正文和笔记保存在 App 私有文件夹，设置与进度使用系统持久存储；不主动云同步，已关闭 Android 自动备份。' : native ? '书籍解析全部在本地完成，不上传服务器。正文保存在 App 私有文件夹，设置和进度存入系统持久存储。App 不提供跨设备同步；是否进入系统备份由你的 iPhone 备份设置决定。' : '书籍解析全部在本地完成，不上传服务器。书架与阅读进度保存在当前浏览器，不跨设备同步。'}</p></div></div>
    <div className="notice"><HardDrive size={18} /><span>{native ? '删除 App 会移除本机书架。其他设备和网页版的数据不会自动迁移，请重新导入并保留原始书籍文件。' : '清除网站数据、浏览器自动回收存储或使用无痕模式，可能丢失书架。请保留原始书籍文件。'}</span></div>
    <button className="primary-button full-width" onClick={onClose}>知道了，去读书</button>
  </Modal>;
}
