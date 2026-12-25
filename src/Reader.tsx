// 版权所有：波哥
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import { ArrowLeft, Play, Pause, SkipBack, SkipForward, SlidersHorizontal, RotateCcw, CornerDownLeft, ChevronDown, ArrowUpLeft } from 'lucide-react';
import { fonts, readableInk, type Book, type Settings } from './model';
import { createDocument, floorIndex, initialPosition, layoutDocument, pagination, pageTarget, readingMetrics, rowAtSource, sourcePosition } from './reading-layout';
import { buildMotion, motionFrame } from './reading-motion';
import { ReadingRenderer } from './reading-renderer';
import { ambientAudio } from './ambient-audio';
import { ReadingTools, type ReadingToolsView } from './ReadingTools';
import { glyphPosition } from './reading-layout';
import { splitSentences, sentenceIndex, sentenceStop, advanceSentence } from './sentence-reading';
import { RecitationPanel } from './RecitationPanel';
import { fixedPracticeUnits } from './practice-layout';
import { preferencesFor, type BookState, type ReadingPreference } from './book-state';
import { SentenceListening, DEFAULT_SPEECH_SPEED, adaptiveSpeechSpeed, measuredSpeechSpeed, smoothSpeechSpeed } from './listening';
import { createSystemSpeech, preflightSpeech, type SpeechOptions } from './system-speech';
import { MAX_EXCERPT, safeBoundary } from './reading-tools';
import { parsePronunciationRules } from './speech-text';
import { Modal, SaveStatus } from './components';

/** DOM 仅负责标记选区，最终摘录总是取原文；虚拟化缺段时拒绝猜测。 */
export function sourceSelection(root: HTMLElement, selection: Selection | null, original: string): { start: number; end: number } | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const endpoint = (node: Node, offset: number) => {
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
    const glyph = element?.closest<HTMLElement>('.reading-glyph[data-source]');
    if (!glyph || !root.contains(glyph)) throw new Error('请仅选择当前已显示的正文；跨未显示区域的选区不能摘录。');
    const prefix = document.createRange(); prefix.selectNodeContents(glyph); prefix.setEnd(node, offset);
    const source = Number(glyph.dataset.source), value = glyph.textContent ?? '';
    if (!Number.isInteger(source) || source < 0 || original.slice(source, source + value.length) !== value) throw new Error('正文已移动，请重新选择当前显示的文字。');
    return source + prefix.toString().length;
  };
  const start = endpoint(range.startContainer, range.startOffset), end = endpoint(range.endContainer, range.endOffset);
  if (end <= start || !original.slice(start, end).trim()) return null;
  if (end - start > MAX_EXCERPT) throw new Error(`单条摘录最多${MAX_EXCERPT}个字符，请缩小选区。`);
  if (safeBoundary(original, start) !== start || safeBoundary(original, end, true) !== end) throw new Error('选区不能拆开一个字符，请重新选择。');
  const glyphs = Array.from(root.querySelectorAll<HTMLElement>('.reading-glyph[data-source]')).sort((a, b) => Number(a.dataset.source) - Number(b.dataset.source));
  let covered = start;
  for (const glyph of glyphs) {
    const at = Number(glyph.dataset.source), value = glyph.textContent ?? '', until = at + value.length;
    if (!Number.isInteger(at) || at < 0 || !value) throw new Error('正文位置无效，请重新选择当前显示的文字。');
    if (until <= start || at >= end) continue;
    if (at > covered && !/^\r?\n*$/.test(original.slice(covered, at))) throw new Error('选区跨过未显示的正文，请分段摘录。');
    if (original.slice(at, until) !== value) throw new Error('正文已移动，请重新选择。');
    covered = Math.max(covered, until);
  }
  if (covered < end) throw new Error('选区包含未显示的正文，请重新选择。');
  return { start, end };
}

/** 隐藏标点等排版下，按选区覆盖的字形源位置取原文区间。 */
function coveredSourceSpan(range: Range, root: HTMLElement, original: string): { start: number; end: number } | null {
  let start = Infinity, end = 0;
  for (const glyph of root.querySelectorAll<HTMLElement>('.reading-glyph[data-source]')) {
    if (!range.intersectsNode(glyph)) continue;
    const at = Number(glyph.dataset.source), value = glyph.textContent ?? '';
    if (!Number.isInteger(at) || at < 0 || !value) return null;
    start = Math.min(start, at); end = Math.max(end, at + value.length);
  }
  if (!Number.isFinite(start) || end <= start || end > original.length || !original.slice(start, end).trim()) return null;
  return { start: Math.round(start), end: Math.round(end) };
}

/** 复制正文选区时写入原文：渲染层逐字绝对定位，浏览器默认会给每个字插换行。 */
export function writeSelectionText(event: ClipboardEvent, root: HTMLElement | null, selection: Selection | null, original: string): boolean {
  if (!root || !selection || selection.isCollapsed || !event.clipboardData) return false;
  if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return false;
  let range: { start: number; end: number } | null = null;
  try { range = sourceSelection(root, selection, original); }
  catch { try { range = coveredSourceSpan(selection.getRangeAt(0), root, original); } catch { return false; } }
  if (!range) return false;
  event.clipboardData.setData('text/plain', original.slice(range.start, range.end));
  return true;
}

export type ReadingPosition = Pick<Book, 'line' | 'offset' | 'character' | 'completed'>;
type ListeningTrack = { to: number; speed: number; target: number; last: number | null };
type Props = { book: Book; settings: Settings; onBack: () => void; onSettings: () => void; onQuickSettings?: (change: Partial<Pick<Settings, 'speed' | 'fontSize'>>) => void; onProgress: (position: ReadingPosition) => void; blocked: boolean; onBookState: (state: BookState) => Promise<void> };

export default function Reader({ book, settings, onBack, onSettings, onQuickSettings, onProgress, blocked, onBookState }: Props) {
  const documentModel = useMemo(() => createDocument(book.lines, book.typography), [book.lines, book.typography]);
  const sourceText = useMemo(() => book.lines.join('\n'), [book.lines]);
  const sentences = useMemo(() => splitSentences(sourceText), [sourceText]);
  const sentenceTarget = useRef<number | null>(null);
  const listening = book.readingPreference?.mode === 'listening';
  const listeningRef = useRef(listening); listeningRef.current = listening;
  const saveListening = useRef(onBookState); saveListening.current = onBookState;
  const speechOptions = useMemo<SpeechOptions>(() => ({
    engine: settings.speechEngine, voice: settings.speechVoice, rules: parsePronunciationRules(settings.speechRules),
  }), [settings.speechEngine, settings.speechVoice, settings.speechRules]);
  const speechOptionsRef = useRef(speechOptions); speechOptionsRef.current = speechOptions;
  const [speech] = useState(() => new SentenceListening(book.lines.join('\n'), createSystemSpeech(() => speechOptionsRef.current), book.listening ?? { source: sentences[Math.max(0, sentenceIndex(sentences, book.character ?? 0))]?.start ?? 0, completed: false, rate: 1 }, state => saveListening.current({ listening: state })));
  const speechState = useSyncExternalStore(speech.subscribe, speech.getSnapshot);
  const [practiceSource, setPracticeSource] = useState<number | null>(() => book.readingPreference?.mode === 'practice' ? book.practice?.source ?? sourcePosition(documentModel, initialPosition(book, documentModel)) : null);
  const [focused, setFocused] = useState(false);
  const resumeAfterTools = useRef(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [restNotice, setRestNotice] = useState('');
  const [pageNotice, setPageNotice] = useState('');
  const waitingPage = useRef(false);
  const restElapsed = useRef(0), restShown = useRef(false), restNoticeUntil = useRef(0);
  const [reviewing, setReviewing] = useState(false);
  const [modeOpen, setModeOpen] = useState(false), [modeTarget, setModeTarget] = useState<ReadingPreference['mode'] | null>(null);
  const [modeBusy, setModeBusy] = useState(false), [modeError, setModeError] = useState('');
  const modeInFlight = useRef(false);
  const [notice, setNoticeState] = useState(''), [selectedExcerpt, setSelectedExcerpt] = useState<{ start: number; end: number } | null>(null);
  const [selectionPaused, setSelectionPaused] = useState(false);
  const [introNotice, setIntroNotice] = useState('');
  const introTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((message: string, duration = 8000) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = null;
    setNoticeState(message);
    if (message && duration > 0) noticeTimer.current = setTimeout(() => { noticeTimer.current = null; setNoticeState(''); }, duration);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);
  const [initialExcerpt, setInitialExcerpt] = useState<{ start: number; end: number } | undefined>();
  const [copyText, setCopyText] = useState('');
  const accessibleText = useRef<HTMLParagraphElement>(null);
  const quickPanel = useRef<HTMLDivElement>(null), quickToggle = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ x: number; y: number; started: number; moved: boolean; swiped: boolean } | null>(null);
  const closeQuick = useCallback(() => {
    if (quickPanel.current?.contains(document.activeElement)) quickToggle.current?.focus({ preventScroll: true });
    setQuickOpen(false);
  }, []);
  useLayoutEffect(() => { if (quickOpen) quickPanel.current?.focus({ preventScroll: true }); }, [quickOpen]);
  const revealControl = useRef<HTMLButtonElement>(null), titleControl = useRef<HTMLButtonElement>(null);
  const revealControls = useCallback(() => { setFocused(false); requestAnimationFrame(() => titleControl.current?.focus({ preventScroll: true })); }, []);
  useEffect(() => { if (focused) revealControl.current?.focus({ preventScroll: true }); }, [focused]);
  const position = useRef(initialPosition(book, documentModel));
  const manualSource = useRef<number | null>(!book.completed && typeof book.character === 'number' && documentModel.wordOrdinal[floorIndex(documentModel.offsets, book.character)] < 0 ? book.character : null);
  const listeningTrack = useRef<ListeningTrack | null>(null);
  const listeningSpeed = useRef(DEFAULT_SPEECH_SPEED);
  const lastStarted = useRef<{ id: number; at: number; words: number; rate: number } | null>(null);
  const lastSeek = useRef(0);
  const pageInput = useRef<HTMLInputElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (drawerOpen) pageInput.current?.focus({ preventScroll: true }); }, [drawerOpen]);
  const pageLabel = useRef<HTMLSpanElement>(null);
  const pageBadge = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const playbackIntent = useRef(0);
  const continuePending = useRef(false);
  const [continuing, setContinuing] = useState(false);
  const [toolsSource, setToolsSource] = useState<number | null>(null);
  const [toolsView, setToolsView] = useState<ReadingToolsView>({ tab: book.contents?.length ? 'contents' : 'search', query: '', hit: null });
  const [returnPoint, setReturnPoint] = useState<{ source: number; completed: boolean } | null>(null);
  const returnPointRef = useRef(returnPoint);
  const updateReturnPoint = (value: typeof returnPoint) => { returnPointRef.current = value; setReturnPoint(value); };
  const [bounds, setBounds] = useState({ width: 320, height: 320 });
  const space = useRef<HTMLDivElement>(null);
  const band = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const counter = useRef<HTMLDivElement>(null);
  const previousButton = useRef<HTMLButtonElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const progressLabel = useRef<HTMLSpanElement>(null);
  const progressFill = useRef<HTMLElement>(null);
  const renderer = useRef<ReadingRenderer | null>(null);
  const metrics = useMemo(() => readingMetrics(bounds.width, bounds.height, settings, documentModel.maxScale), [bounds, settings, documentModel.maxScale]);
  const layout = useMemo(() => layoutDocument(documentModel, metrics.columns, settings.layoutMode), [documentModel, metrics.columns, settings.layoutMode]);
  const motion = useMemo(() => buildMotion(documentModel, layout, settings.cursorWords), [documentModel, layout, settings.cursorWords]);
  const latest = useRef({ onProgress, documentModel, layout, metrics, motion, settings, sentences });
  latest.current = { onProgress, documentModel, layout, metrics, motion, settings, sentences };
  const hasWords = documentModel.words.length > 0;
  // 手工翻页是默认值，首次进入阅读时说明一次，避免用户以为读完一屏后卡住了。
  useEffect(() => {
    if (!hasWords || settings.motionMode !== 'paged' || settings.pageTurn !== 'manual') return;
    try {
      if (localStorage.getItem('chanyue-manual-page-tip')) return;
      localStorage.setItem('chanyue-manual-page-tip', '1');
    } catch { return; }
    setIntroNotice('定页阅读：读完一屏会停下，点正文、按空格 / →、左右滑动或点「前进一页」继续。');
    introTimer.current = setTimeout(() => { introTimer.current = null; setIntroNotice(''); }, 12000);
    return () => { if (introTimer.current) clearTimeout(introTimer.current); introTimer.current = null; };
  }, [hasWords, settings.motionMode, settings.pageTurn]);
  useEffect(() => { if (playing) { setSelectionPaused(false); setIntroNotice(''); } }, [playing]);
  const completed = !returnPoint && (listening ? speechState.completed : hasWords && position.current >= documentModel.words.length && manualSource.current === null);
  const pageCount = pagination(layout.rows.length, metrics.visibleLines, 0).total;

  const setRunning = useCallback((value: boolean) => {
    playingRef.current = value; setPlaying(value);
    if (value) setReviewing(false);
    if (listeningRef.current) ambientAudio.stopSession(true);
    else ambientAudio.configure(latest.current.settings, value);
  }, []);
  useEffect(() => { if (listening) ambientAudio.stopSession(true); else ambientAudio.configure(settings, playingRef.current); }, [settings, listening]);
  useEffect(() => () => { playbackIntent.current++; speech.pause(); ambientAudio.stopSession(); }, [speech]);
  const persist = useCallback(() => {
    const { documentModel: doc, onProgress: save } = latest.current;
    if (!doc.glyphs.length || listeningRef.current || returnPointRef.current) return;
    const character = manualSource.current ?? sourcePosition(doc, position.current);
    save({ character, line: floorIndex(doc.lineStarts, character), offset: null, completed: doc.words.length > 0 && position.current >= doc.words.length && manualSource.current === null });
  }, []);
  const currentSource = () => manualSource.current ?? sourcePosition(latest.current.documentModel, position.current);
  const currentRow = useCallback(() => {
    const { documentModel: doc, layout: lines, motion: path } = latest.current;
    if (manualSource.current !== null) return rowAtSource(doc, lines, manualSource.current);
    if (path.total && position.current >= path.total) return Math.max(0, lines.rows.length - 1);
    return motionFrame(path, position.current).rowIndex;
  }, []);
  const paint = useCallback(() => {
    const { motion: path, documentModel: doc, metrics: m, layout: lines } = latest.current;
    const frame = motionFrame(path, position.current);
    const rowIndex = listeningRef.current ? frame.rowIndex : currentRow();
    if (!listeningRef.current && manualSource.current !== null && rowIndex !== frame.rowIndex) {
      frame.rowIndex = rowIndex; frame.y = rowIndex; frame.scroll = rowIndex;
      frame.x = lines.rows[rowIndex]?.columns[0] ?? 0;
      frame.width = 1; frame.span = 0; frame.inkX = frame.x;
    }
    if (!listeningRef.current && manualSource.current !== null) frame.completed = false;
    const pages = pagination(lines.rows.length, m.visibleLines, rowIndex);
    const spoken = speech.getSnapshot();
    const track = listeningTrack.current;
    const secondsPerWord = listeningRef.current && track && track.target > 0 ? 1 / Math.max(0.1, track.speed || track.target) : undefined;
    renderer.current?.paint(frame, secondsPerWord);
    const word = Math.min(doc.words.length - 1, Math.floor(position.current));
    const bandElement = band.current;
    if (bandElement) {
      const values: Record<string, string> = {
        position: String(position.current),
        source: String(manualSource.current ?? sourcePosition(doc, position.current)),
        scroll: String(frame.scroll * m.lineHeight),
        total: String(doc.words.length),
        row: String(rowIndex),
        page: String(pages.current),
        pages: String(pages.total),
        rows: String(lines.rows.length),
      };
      for (const [key, value] of Object.entries(values)) {
        if (bandElement.dataset[key] !== value) bandElement.dataset[key] = value;
      }
    }
    const label = !doc.words.length ? '没有可计数的文字（仅有标点或空白）' : position.current >= doc.words.length && manualSource.current === null
      ? '已读完 · 愿这一刻的宁静，陪你走远一点'
      : `第 ${rowIndex + 1} 行 / 共 ${lines.rows.length} 行 · 第 ${word + 1} / ${doc.words.length} 字（不含标点）`;
    if (counter.current && counter.current.textContent !== label) counter.current.textContent = label;
    const pageText = !doc.words.length ? '没有可阅读的正文' : listeningRef.current
      ? spoken.active ? spoken.speaking ? '正在听书 · 按句同步' : '正在准备语音…' : spoken.completed ? '本书已听完' : '听书 · 暂停后从当前句重读'
      : `第 ${pages.current} / ${pages.total} 页`;
    if (pageLabel.current && pageLabel.current.textContent !== pageText) pageLabel.current.textContent = pageText;
    if (pageBadge.current && pageBadge.current.textContent !== pageText) pageBadge.current.textContent = pageText;
    const placeholder = String(pages.current || 1);
    if (pageInput.current && pageInput.current.placeholder !== placeholder) pageInput.current.placeholder = placeholder;
    const sentence = sentenceIndex(latest.current.sentences, manualSource.current ?? sourcePosition(doc, position.current));
    const range = latest.current.sentences[sentence];
    const spokenText = range ? doc.glyphs.length ? sourceText.slice(range.start, range.end) : '' : '';
    if (accessibleText.current && accessibleText.current.textContent !== spokenText) accessibleText.current.textContent = spokenText;
    const sentenceMode = listeningRef.current || latest.current.settings.sentenceMode;
    const previousDisabled = sentenceMode ? sentence < 0 || (sentence === 0 && position.current === 0) : pages.current <= 1;
    const nextDisabled = sentenceMode ? sentence < 0 || sentence >= latest.current.sentences.length - 1 : pages.current >= pages.total;
    if (previousButton.current && previousButton.current.disabled !== previousDisabled) previousButton.current.disabled = previousDisabled;
    if (nextButton.current && nextButton.current.disabled !== nextDisabled) nextButton.current.disabled = nextDisabled;
    const percent = `${Math.floor(frame.progress * 100)}% 已读`;
    if (progressLabel.current && progressLabel.current.textContent !== percent) progressLabel.current.textContent = percent;
    const progressWidth = `${frame.progress * 100}%`;
    if (progressFill.current && progressFill.current.style.width !== progressWidth) progressFill.current.style.width = progressWidth;
  }, [currentRow, sourceText]);

  useLayoutEffect(() => {
    const target = space.current;
    if (!target) return;
    const measure = () => setBounds(previous => previous.width === target.clientWidth && previous.height === target.clientHeight ? previous : { width: target.clientWidth, height: target.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(target); measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!text.current || !cursor.current) return;
    renderer.current = new ReadingRenderer(text.current, cursor.current, documentModel, layout, metrics, settings);
    paint();
    return () => { renderer.current?.dispose(); renderer.current = null; };
  }, [documentModel, layout, metrics, settings, paint]);
  useLayoutEffect(() => { paint(); });

  useLayoutEffect(() => {
    if (!listening) {
      listeningTrack.current = null; lastStarted.current = null; listeningSpeed.current = DEFAULT_SPEECH_SPEED; return;
    }
    if (returnPointRef.current) { paint(); return; }
    const spoken = speech.getSnapshot();
    const { documentModel: doc } = latest.current;
    const now = performance.now();
    const start = glyphPosition(doc, spoken.focus);
    const end = glyphPosition(doc, spoken.spokenEnd);
    const firstEntry = listeningTrack.current === null;
    const seeked = spoken.seekId !== lastSeek.current;
    lastSeek.current = spoken.seekId;

    // 只有首次进入/主动跳句/已听完才定位；正常续句保持位置连续，绝不回跳。
    if (spoken.completed) position.current = doc.words.length;
    else if (firstEntry || seeked) position.current = start;

    const rate = Math.max(0.5, Math.min(2, spoken.speaking ? spoken.spokenRate ?? spoken.rate : spoken.rate)) || 1;
    const previous = listeningTrack.current;
    const started = spoken.speaking && !spoken.completed && spoken.startedId !== (lastStarted.current?.id ?? 0);
    let speed = previous?.speed ?? 0;
    let target = 0;
    if (started) {
      const last = lastStarted.current;
      // 系统语音拿不到精确时长，用两次真实发声之间的耗时逐句校正估算速度。
      const elapsed = last ? (now - last.at) / 1000 : 0;
      if (last && !seeked && spoken.duration <= 0 && elapsed <= 120) {
        listeningSpeed.current = adaptiveSpeechSpeed(listeningSpeed.current, last.words, elapsed, last.rate);
      }
      const words = Math.max(0, end - position.current);
      const measured = spoken.duration > 0 ? measuredSpeechSpeed(words, spoken.duration) : null;
      target = measured ?? listeningSpeed.current * rate;
      if (measured !== null && !seeked) listeningSpeed.current = Math.max(1.5, Math.min(12, measured / rate));
      // 句界只改变目标速度，当前速度保留，由 rAF 逐帧平滑过渡。
      if (firstEntry || seeked || !previous || previous.speed === 0) speed = target;
      lastStarted.current = { id: spoken.startedId, at: now, words: Math.max(0, end - start), rate };
    } else if (seeked || firstEntry || spoken.completed) {
      speed = 0; // 跳句后重新定位，等真实发声再启动。
    } else {
      // 句间尚未发声时冻结；保留当前速度供下一句平滑接续。
      target = spoken.speaking ? previous?.target ?? 0 : 0;
    }
    listeningTrack.current = { to: Math.max(position.current, end), speed, target, last: null };
    manualSource.current = spoken.completed ? null : spoken.focus;
    setRunning(spoken.active); paint();
  }, [listening, speechState, documentModel, paint, setRunning]);

  useEffect(() => {
    if (!listening || !speechState.active || !speechState.speaking) return;
    let animation = 0;
    const tick = (now: number) => {
      const track = listeningTrack.current;
      if (!track) return;
      if (track.last === null) track.last = now;
      const dt = Math.max(0, Math.min(0.1, (now - track.last) / 1000));
      track.last = now;
      if (dt > 0 && track.target > 0) {
        track.speed = smoothSpeechSpeed(track.speed, track.target, dt);
        if (position.current < track.to) {
          position.current = Math.min(track.to, position.current + track.speed * dt);
          paint();
        }
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [listening, speechState.active, speechState.speaking, paint]);

  useEffect(() => {
    if (!playing || blocked || listening) return;
    let animation = 0;
    let last: number | null = null;
    let saved = 0;
    const tick = (now: number) => {
      if (!playingRef.current) return;
      const { layout: lines, metrics: m, settings: preferences } = latest.current;
      const baseLimit = preferences.sentenceMode && sentenceTarget.current !== null ? glyphPosition(documentModel, sentenceTarget.current) : documentModel.words.length;
      const manualPage = preferences.motionMode === 'paged' && preferences.pageTurn === 'manual';
      const pages = manualPage ? pagination(lines.rows.length, m.visibleLines, currentRow()) : null;
      const nextPage = pages ? pageTarget(lines, m.visibleLines, pages.current + 1) : null;
      // 页尾边界与「前进一页 / 页码跳转」共用 pageTarget，避免两套分页错位；句末目标更早时优先。
      // 已停在边界说明用户刚点击继续，这次推进以再下一屏末尾为目标，否则会被当前屏末尾立刻拦住。
      const atBoundary = nextPage ? position.current >= nextPage.position - 0.01 : false;
      const stopPage = atBoundary && pages ? pageTarget(lines, m.visibleLines, pages.current + 2) : null;
      const stopAt = stopPage ? stopPage.position : nextPage ? nextPage.position : Infinity;
      // 停在临界点之前一点点，画面保持当前屏，点击后继续推进才真正换页。
      const pageLimit = Number.isFinite(stopAt) ? Math.max(0, stopAt - 0.01) : Infinity;
      const limit = Math.min(baseLimit, pageLimit);
      if (last !== null) {
        const dt = Math.min((now - last) / 1000, 0.1);
        position.current = advanceSentence(position.current, settings.speed / 60 * dt, limit).position;
        if (settings.restReminder) {
          restElapsed.current += dt;
          if (!restShown.current && restElapsed.current >= 1200) {
            restShown.current = true;
            restNoticeUntil.current = now + 8000;
            setRestNotice('已连续阅读 20 分钟，可以抬头看看远处，休息一下。');
          }
        }
        if (restNoticeUntil.current && now >= restNoticeUntil.current) { restNoticeUntil.current = 0; setRestNotice(''); }
      }
      last = now;
      paint();
      if (position.current >= limit) {
        const atPageEnd = manualPage && position.current >= pageLimit && position.current < baseLimit;
        waitingPage.current = atPageEnd;
        setPageNotice(atPageEnd ? '本屏已读完，点一下继续，或按空格 / → / 左右滑动' : '');
        setRunning(false); persist(); return;
      }
      if (now - saved >= 1500) { persist(); saved = now; }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [playing, blocked, listening, settings.speed, settings.restReminder, settings.pageTurn, settings.motionMode, currentRow, documentModel, paint, persist, setRunning]);
  useEffect(() => { if (playing) { waitingPage.current = false; setPageNotice(''); } }, [playing]);
  useEffect(() => {
    if (playing) return;
    restElapsed.current = 0; restShown.current = false; restNoticeUntil.current = 0;
    setRestNotice('');
  }, [playing]);

  const pause = useCallback(() => { playbackIntent.current++; if (listeningRef.current) speech.pause(); setRunning(false); persist(); }, [persist, setRunning, speech]);
  useEffect(() => { if (blocked) pause(); }, [blocked, pause]);
  useEffect(() => {
    if (blocked || modeOpen || toolsSource !== null || practiceSource !== null) { setQuickOpen(false); setDrawerOpen(false); }
  }, [blocked, modeOpen, toolsSource, practiceSource]);
  useLayoutEffect(() => {
    const back = (event: Event) => {
      event.preventDefault();
      if (modeOpen) { if (!modeInFlight.current) setModeOpen(false); return; }
      if (quickOpen) { closeQuick(); return; }
      if (focused) { revealControls(); return; }
      pause(); ambientAudio.stopSession(true); onBack();
    };
    window.addEventListener('chanyue-back', back);
    return () => window.removeEventListener('chanyue-back', back);
  }, [pause, onBack, focused, revealControls, modeOpen, quickOpen, closeQuick]);
  useEffect(() => {
    const leave = () => { ambientAudio.stopSession(true); pause(); };
    const hide = () => { if (document.hidden) leave(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);
    const listener = Capacitor.isNativePlatform() ? NativeApp.addListener('appStateChange', ({ isActive }) => { if (!isActive) leave(); }).catch(() => null) : null;
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
      void listener?.then(handle => handle?.remove());
    };
  }, [pause]);

  useEffect(() => {
    const selected = () => {
      const selection = window.getSelection(), root = text.current;
      if (!root || !selection || selection.isCollapsed) { setSelectedExcerpt(null); return; }
      if (!root.contains(selection.anchorNode) && !root.contains(selection.focusNode)) { setSelectedExcerpt(null); return; }
      if (playingRef.current) { pause(); setSelectionPaused(true); }
      try { setSelectedExcerpt(sourceSelection(root, selection, sourceText)); showNotice(''); }
      catch (error) { setSelectedExcerpt(null); showNotice(error instanceof Error ? error.message : '无法识别选区，请重新选择正文。'); }
    };
    document.addEventListener('selectionchange', selected);
    return () => document.removeEventListener('selectionchange', selected);
  }, [pause, sourceText]);
  useEffect(() => {
    const copying = (event: ClipboardEvent) => {
      if (writeSelectionText(event, text.current, window.getSelection(), sourceText)) {
        event.preventDefault(); showNotice('已复制所选原文');
      }
    };
    document.addEventListener('copy', copying);
    return () => document.removeEventListener('copy', copying);
  }, [sourceText]);
  const copySelection = async () => {
    if (!selectedExcerpt) return;
    const value = sourceText.slice(selectedExcerpt.start, selectedExcerpt.end);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('unavailable');
      await navigator.clipboard.writeText(value); showNotice('已复制所选原文'); setCopyText('');
    } catch { showNotice('无法自动复制，可在下方文本框中长按或选中复制。'); setCopyText(value); }
  };
  const keepAwake = (settings as Settings & { keepAwake?: boolean }).keepAwake === true;
  useEffect(() => {
    if (!keepAwake || blocked) return;
    let disposed = false, generation = 0;
    let lock: { release(): Promise<void> } | null = null;
    const release = () => { generation++; const old = lock; lock = null; void old?.release().catch(() => {}); };
    const acquire = async () => {
      if (disposed || document.hidden || lock) return;
      if (!navigator.wakeLock?.request) { showNotice('此设备不支持屏幕常亮，可在系统中调整自动锁屏；阅读不受影响。'); return; }
      const token = ++generation;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (disposed || document.hidden || token !== generation) { await next.release(); return; }
        lock = next;
      } catch { if (!disposed) showNotice('未能保持屏幕常亮，请检查省电或系统锁屏设置；阅读不受影响。'); }
    };
    const visibility = () => { if (document.hidden) release(); else void acquire(); };
    void acquire();
    document.addEventListener('visibilitychange', visibility); window.addEventListener('pagehide', release);
    const native = Capacitor.isNativePlatform() ? NativeApp.addListener('appStateChange', ({ isActive }) => { if (!isActive) release(); else void acquire(); }).catch(() => null) : null;
    return () => { disposed = true; release(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', release); void native?.then(handle => handle?.remove()); };
  }, [keepAwake, blocked]);

  const seek = useCallback((next: number, source: number | null = null) => {
    if (continuePending.current) return;
    setReviewing(false);
    if (listeningRef.current && !returnPointRef.current) { void speech.seek(source ?? sourcePosition(latest.current.documentModel, next)).catch(() => {}); return; }
    setRunning(false); position.current = next; manualSource.current = source; persist(); paint();
  }, [persist, paint, setRunning, speech]);
  const reviewSentence = () => {
    const { documentModel: doc, sentences: ranges } = latest.current;
    const spoken = speech.getSnapshot();
    const source = listeningRef.current && !returnPointRef.current ? Math.max(spoken.focus, sourcePosition(doc, position.current)) : currentSource();
    const finished = listeningRef.current && !returnPointRef.current ? spoken.completed : position.current >= doc.words.length && manualSource.current === null;
    const index = sentenceIndex(ranges, source);
    const current = ranges[index];
    const target = finished ? ranges[ranges.length - 1] : ranges[Math.max(0, index - (current && source <= current.start ? 1 : 0))];
    if (!target) return;
    jumpFromTools(target.start); setReviewing(true);
  };
  const onSpeechRate = (rate: number) => speech.setRate(rate);
  const activateText = () => {
    if (blocked || modeOpen || toolsSource !== null || practiceSource !== null || window.getSelection()?.toString()) return;
    // 手工翻页等待中，点正文就是翻到下一屏，不弹快捷调整。
    if (waitingPage.current) { void toggle(); return; }
    // 专注模式只做一件事：点正文就是暂停/继续，绝不退出专注、也绝不弹出面板。
    if (focused) { void toggle(); return; }
    if (playingRef.current || listeningRef.current && speech.getSnapshot().active) {
      pause(); setQuickOpen(true);
    } else if (quickOpen) closeQuick();
    else setQuickOpen(true);
  };
  const openTools = () => {
    resumeAfterTools.current = playingRef.current || listeningRef.current && speech.getSnapshot().active;
    setQuickOpen(false);
    pause();
    setInitialExcerpt(undefined); setToolsSource(currentSource());
  };
  const openModes = () => {
    setQuickOpen(false); setModeError(''); setModeTarget(null);
    if (playingRef.current) pause(); else { speech.pause(); setRunning(false); }
    setModeOpen(true);
  };
  const selectMode = async (mode: ReadingPreference['mode'], location?: 'current' | 'last') => {
    if (modeInFlight.current) return;
    const crossTrack = mode === 'listening' ? !listening : listening && (mode === 'reading' || mode === 'reciting');
    if (crossTrack && !location) { speech.pause(); setRunning(false); setModeTarget(mode); setModeOpen(true); setToolsSource(null); return; }
    modeInFlight.current = true; setModeBusy(true); setModeError('');
    try {
      if (mode === 'listening') await preflightSpeech();
      const source = listening && !returnPointRef.current ? speech.getSnapshot().source : currentSource();
      const preference = book.readingPreference ? { ...book.readingPreference, mode } : preferencesFor(latest.current.settings, mode);
      const change: BookState = { readingPreference: preference };
      if (mode === 'practice' && !book.practice) {
        const units = fixedPracticeUnits(sourceText, 'paragraph');
        change.practice = { source: units[Math.max(0, sentenceIndex(units, source))]?.start ?? 0, span: 1, mask: 'full', unit: 'paragraph' };
      }
      if (mode === 'listening' && (location === 'current' || !book.listening)) {
        const target = location === 'last' && !book.listening ? 0 : source;
        change.listening = { source: sentences[Math.max(0, sentenceIndex(sentences, target))]?.start ?? 0, completed: false, rate: speech.getSnapshot().rate };
      }
      await onBookState(change);
      speech.pause(); setRunning(false); setQuickOpen(false); setReviewing(false);
      const previewOrigin = returnPointRef.current;
      if (previewOrigin && !listening && mode !== 'listening') {
        position.current = previewOrigin.completed ? documentModel.words.length : glyphPosition(documentModel, previewOrigin.source);
        manualSource.current = previewOrigin.completed ? null : previewOrigin.source;
      }
      updateReturnPoint(null);
      if (mode === 'listening') {
        speech.restore(change.listening ?? book.listening ?? speech.getSnapshot());
      } else if (listening) {
        const character = location === 'current' ? source : book.character ?? sourcePosition(documentModel, initialPosition(book, documentModel));
        const done = location !== 'current' && book.completed;
        position.current = done ? documentModel.words.length : glyphPosition(documentModel, character);
        manualSource.current = done ? null : character;
        if (location === 'current') onProgress({ character, line: floorIndex(documentModel.lineStarts, character), offset: null, completed: false });
      }
      if (mode === 'practice') setPracticeSource(book.practice?.source ?? change.practice?.source ?? source);
      else setPracticeSource(null);
      setToolsSource(null); setModeOpen(false); setModeTarget(null); paint();
    } catch (error) {
      setModeError(error instanceof Error ? error.message : '阅读方式尚未保存，请重试。');
      setModeOpen(true);
      throw error;
    } finally { modeInFlight.current = false; setModeBusy(false); }
  };
  const requestMode = async (mode: ReadingPreference['mode']) => {
    if (modeInFlight.current) return;
    if (mode === 'listening') {
      modeInFlight.current = true; setModeBusy(true); setModeError('');
      try { await preflightSpeech(); }
      catch (error) { setModeError(error instanceof Error ? error.message : '无法检查设备语音，请重试。'); return; }
      finally { modeInFlight.current = false; setModeBusy(false); }
    }
    await selectMode(mode).catch(() => {});
  };
  const jumpFromTools = (source: number) => {
    const doc = latest.current.documentModel;
    if (!Number.isFinite(source) || source < 0 || source > doc.length) return;
    pause();
    const spoken = speech.getSnapshot();
    const origin = listeningRef.current ? { source: spoken.source, completed: spoken.completed } : { source: currentSource(), completed: position.current >= doc.words.length && manualSource.current === null };
    updateReturnPoint(returnPointRef.current ?? origin);
    position.current = glyphPosition(doc, source); manualSource.current = source;
    setReviewing(false); paint(); setToolsSource(null);
  };
  const returnFromTools = () => {
    const origin = returnPointRef.current;
    if (!origin || continuePending.current) return;
    const doc = latest.current.documentModel;
    position.current = origin.completed ? doc.words.length : glyphPosition(doc, origin.source);
    manualSource.current = origin.completed ? null : origin.source;
    updateReturnPoint(null); setToolsSource(null); setReviewing(false); paint();
  };
  const continueFromHere = async () => {
    if (!returnPointRef.current || continuePending.current) return false;
    continuePending.current = true; setContinuing(true);
    const source = currentSource();
    try {
      if (listeningRef.current) {
        const next = { source: sentences[Math.max(0, sentenceIndex(sentences, source))]?.start ?? 0, completed: false, rate: speech.getSnapshot().rate };
        try { await onBookState({ listening: next }); }
        catch { showNotice('听书位置未保存，仍可返回原阅读处；请重试。'); return false; }
        updateReturnPoint(null); speech.restore(next);
      } else updateReturnPoint(null);
      setReviewing(false); persist(); paint(); return true;
    } finally { continuePending.current = false; setContinuing(false); }
  };
  const toggle = useCallback(async () => {
    if (!latest.current.documentModel.words.length || continuePending.current) return;
    const intent = ++playbackIntent.current;
    if (returnPointRef.current && !await continueFromHere()) return;
    if (intent !== playbackIntent.current || document.hidden) return;
    if (listeningRef.current) {
      if (speech.getSnapshot().active) speech.pause();
      else { ambientAudio.stopSession(true); void speech.start(); }
      return;
    }
    if (playingRef.current) { pause(); return; }
    if (position.current >= latest.current.documentModel.words.length && manualSource.current === null) seek(0);
    const { documentModel: doc, sentences, settings: preferences } = latest.current;
    sentenceTarget.current = preferences.sentenceMode ? sentenceStop(sentences, manualSource.current ?? sourcePosition(doc, position.current), doc.length) : null;
    manualSource.current = null;
    ambientAudio.start(latest.current.settings);
    setRunning(true);
  }, [pause, seek, setRunning, continueFromHere]);
  const goToPage = useCallback((page: number): boolean => {
    const { layout: lines, metrics: m, documentModel: doc } = latest.current;
    const target = pageTarget(lines, m.visibleLines, page);
    if (!target) return false;
    seek(target.position, doc.offsets[lines.rows[target.rowIndex].start]);
    waitingPage.current = false; setPageNotice('');
    if (pageInput.current) pageInput.current.value = '';
    return true;
  }, [seek]);
  const step = useCallback((direction: number) => {
    // 页尾等待时「前进一页」与 → 都表示继续推进，而不是跳到下一页页首并暂停。
    if (waitingPage.current && !listeningRef.current) {
      if (direction > 0) { void toggle(); return; }
      waitingPage.current = false; setPageNotice('');
    }
    if (listeningRef.current && !returnPointRef.current) { speech.step(direction); return; }
    const { layout: lines, metrics: m, documentModel: doc, sentences, settings: preferences } = latest.current;
    if (listeningRef.current || preferences.sentenceMode) {
      const index = sentenceIndex(sentences, manualSource.current ?? sourcePosition(doc, position.current));
      const finished = position.current >= doc.words.length && manualSource.current === null;
      const target = sentences[Math.max(0, Math.min(sentences.length - 1, finished && direction < 0 ? index : index + direction))];
      if (target) seek(glyphPosition(doc, target.start), target.start);
      return;
    }
    const pages = pagination(lines.rows.length, m.visibleLines, currentRow());
    const next = Math.max(1, Math.min(pages.total, pages.current + direction));
    if (next !== pages.current) goToPage(next);
  }, [goToPage, currentRow, seek, toggle]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (quickOpen && event.key === 'Escape' && !blocked && toolsSource === null && practiceSource === null) { event.preventDefault(); closeQuick(); return; }
      if (focused && event.key === 'Escape' && !blocked && toolsSource === null && practiceSource === null) { event.preventDefault(); revealControls(); return; }
      if (drawerOpen && event.key === 'Escape') { event.preventDefault(); setDrawerOpen(false); moreButton.current?.focus({ preventScroll: true }); return; }
      if (blocked || modeOpen || toolsSource !== null || practiceSource !== null || event.altKey || event.ctrlKey || event.metaKey) return;
      // 页尾等待时焦点常在播放按钮上，键盘守卫会拦掉空格和方向键；这里单独放行翻页手势。
      if (waitingPage.current && (event.code === 'Space' || event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        event.preventDefault();
        if (event.key === 'ArrowLeft') step(-1);
        else if (event.key === 'ArrowRight') step(1);
        else void toggle();
        return;
      }
      // 播放按钮等控件获得焦点后不应吞掉空格与方向键：这里只需避开输入类控件与快捷面板。
      if (event.target instanceof HTMLElement && event.target.closest('.reader-quick-panel,input,select,textarea,[contenteditable]')) return;
      if (event.code === 'Space') { event.preventDefault(); toggle(); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [blocked, modeOpen, toolsSource, practiceSource, toggle, step, focused, revealControls, quickOpen, closeQuick, drawerOpen]);

  const focusRunning = listening ? speechState.active : playing;
  const ink = readableInk(settings.pageColor);
  const width = metrics.columns * metrics.cellWidth;
  return <div className={`reader reader-v2${focused ? ' reader-focused' : ''}`} data-reviewing={reviewing && !playing} style={{ background: settings.pageColor, color: ink, '--reader-ink': ink, '--reader-button-text': settings.pageColor, '--cursor-color': settings.cursorTransparent ? 'transparent' : settings.cursorColor } as CSSProperties}>
    <header className="reader-header" hidden={focused}>
      <button className="reader-back" aria-label="返回书架" title="返回书架" onClick={() => { pause(); onBack(); }}><ArrowLeft size={20} /></button>
      <div className="reader-book-name reader-tools-entry"><button ref={titleControl} className="reader-title-button" aria-label={`${book.title}，目录、搜索与书签`} title={book.title} aria-haspopup="dialog" onClick={openTools}><strong>{book.title}</strong><ChevronDown size={14} /></button>{returnPoint && <button className="reader-return" aria-label="返回刚才的阅读位置" title="返回刚才的阅读位置" onClick={returnFromTools}><ArrowUpLeft size={16} /></button>}</div>
      <button className="icon-button reader-settings" aria-label="阅读设置" title="阅读设置" onClick={() => { setQuickOpen(false); pause(); onSettings(); }}><SlidersHorizontal size={20} /></button>
    </header>
    <SaveStatus global />
    <div className="reader-context-bar" hidden={focused}>
      {returnPoint && <div className="reader-preview-bar" role="region" aria-label="临时查看"><span>临时查看 · 原进度未改变</span><button disabled={continuing} onClick={returnFromTools}>返回阅读处</button><button disabled={continuing} onClick={() => void continueFromHere()}>{continuing ? '正在保存…' : '从这里继续'}</button></div>}
      {notice && <p className="reader-notice" role="status">{notice}</p>}
      {selectionPaused && <p className="reader-notice" role="status">已暂停以便选择文字，选完点「开始」继续。</p>}
      {restNotice && <p className="reader-notice" role="status">{restNotice}</p>}
      {pageNotice && <p className="reader-notice" role="status">{pageNotice}</p>}
      {copyText && <label className="tools-manual-copy">手动复制所选文字<textarea readOnly value={copyText} rows={3} onFocus={event => event.currentTarget.select()} /><button onClick={() => setCopyText('')}>收起复制框</button></label>}
      {selectedExcerpt && toolsSource === null && <div className="reader-selection-actions" role="group" aria-label="所选正文操作"><button onPointerDown={event => event.preventDefault()} onClick={() => { pause(); setInitialExcerpt(selectedExcerpt); setToolsView(value => ({ ...value, tab: 'notes' })); setToolsSource(selectedExcerpt.start); }}>摘录所选</button><button onPointerDown={event => event.preventDefault()} onClick={() => void copySelection()}>复制</button></div>}
    </div>
    {focused && <><button ref={revealControl} className="focus-restore" aria-label="显示操作区" title="显示操作区（Esc）" onClick={revealControls}><SlidersHorizontal size={19} /><span className="sr-only">显示操作区</span></button>
      <button className="focus-play" aria-label={focusRunning ? '暂停' : '继续阅读'} title="点正文也可以暂停或继续" onClick={() => void toggle()}>{focusRunning ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}<span className="sr-only">暂停或继续</span></button></>}
    {listening && speechState.error && <div className="listening-error" role="alert">{speechState.error}<button onClick={() => { revealControls(); void speech.start(); }}>重试听书</button></div>}
    <main className="reading-workspace" ref={space} tabIndex={practiceSource !== null ? -1 : 0} aria-label="阅读正文，点一下暂停、翻页或继续；Enter 显示快捷调整" style={{ position: 'relative', visibility: practiceSource !== null ? 'hidden' : undefined }} aria-hidden={practiceSource !== null}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || event.target instanceof Element && event.target.closest('.reader-quick-panel,button,input,select,textarea,a,[contenteditable]')) return;
        gesture.current = { x: event.clientX, y: event.clientY, started: performance.now(), moved: false, swiped: false };
      }}
      onPointerMove={event => { if (gesture.current && Math.hypot(event.clientX - gesture.current.x, event.clientY - gesture.current.y) > 10) gesture.current.moved = true; }}
      onPointerUp={event => {
        const touch = gesture.current;
        if (!touch) return;
        const dx = event.clientX - touch.x, dy = event.clientY - touch.y;
        if (Math.hypot(dx, dy) > 10 || window.getSelection()?.toString()) touch.moved = true;
        // 触屏左右滑动翻页；鼠标横向拖拽留给选区，不干扰复制。
        if (event.pointerType !== 'mouse' && !window.getSelection()?.toString() && Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          touch.swiped = true; touch.moved = true;
          step(dx < 0 ? 1 : -1);
        }
      }}
      onPointerCancel={() => { if (gesture.current) gesture.current.moved = true; }}
      onClick={event => {
        if (event.target instanceof Element && event.target.closest('.reader-quick-panel,button,input,select,textarea,a,[contenteditable]')) return;
        const touch = gesture.current; gesture.current = null;
        if (touch && (touch.swiped || touch.moved || performance.now() - touch.started > 600)) return;
        activateText();
      }}
      onKeyDown={event => { if (event.target === event.currentTarget && event.key === 'Enter') { event.preventDefault(); activateText(); } }}>
      <div className="reading-band multiline-band" ref={band} data-testid="reading-band" data-max-lines={settings.maxLines} data-visible-lines={metrics.visibleLines} data-line-height={metrics.lineHeight} data-cell-width={metrics.cellWidth} data-columns={metrics.columns} data-mode={settings.layoutMode} data-cursor-words={settings.cursorWords} data-cursor-mode={settings.cursorMode} data-motion-mode={settings.motionMode} data-cursor-row={metrics.cursorRow} data-requested-cursor-row={settings.cursorRow} data-underline-offset={metrics.underlineOffset}
        style={{ width: width + 32, height: '100%', background: settings.lineColor, color: settings.textColor, fontSize: metrics.fontSize, fontFamily: fonts[settings.font], '--cell-width': `${metrics.cellWidth}px`, '--line-height': `${metrics.lineHeight}px` } as CSSProperties}>
        <div className="reading-grid" style={{ width }}>
          <div className="flowing-text multiline-text" ref={text} aria-hidden="true" />
          <p className="sr-only" ref={accessibleText} aria-label="当前显示正文" />
          <div className="scan-cursor" ref={cursor} aria-hidden="true" />
        </div>
      </div>
      {quickOpen && !blocked && toolsSource === null && practiceSource === null && <div id="reader-quick-panel" ref={quickPanel} className="reader-quick-panel" role="region" aria-label="快捷调整" tabIndex={-1} style={{ position: 'absolute' }}>
        <div className="reader-quick-row" role="group" aria-label="快捷字号">
          <span>字号</span><button type="button" aria-label="减小字号" disabled={!onQuickSettings || settings.fontSize <= 12} onClick={() => onQuickSettings?.({ fontSize: Math.max(12, settings.fontSize - 2) })}>−</button>
          <output aria-label="当前字号">{settings.fontSize}</output><button type="button" aria-label="增大字号" disabled={!onQuickSettings || settings.fontSize >= 64} onClick={() => onQuickSettings?.({ fontSize: Math.min(64, settings.fontSize + 2) })}>+</button>
        </div>
        {listening ? <div className="reader-quick-row" role="group" aria-label="快捷听书倍速">
          <span>听书倍速</span><button type="button" aria-label="降低听书倍速" disabled={speechState.rate <= 0.5} onClick={() => void onSpeechRate(Math.max(0.5, Math.round((speechState.rate - 0.1) * 10) / 10)).catch(() => {})}>−</button>
          <output aria-label="当前听书倍速">{speechState.rate.toFixed(1)} 倍</output><button type="button" aria-label="提高听书倍速" disabled={speechState.rate >= 2} onClick={() => void onSpeechRate(Math.min(2, Math.round((speechState.rate + 0.1) * 10) / 10)).catch(() => {})}>+</button>
        </div> : <div className="reader-quick-row" role="group" aria-label="快捷阅读速度">
          <span>速度</span><button type="button" aria-label="降低阅读速度" disabled={!onQuickSettings || settings.speed <= 30} onClick={() => onQuickSettings?.({ speed: Math.max(30, settings.speed - 20) })}>−</button>
          <output aria-label="当前阅读速度">{settings.speed} 字/分</output><button type="button" aria-label="提高阅读速度" disabled={!onQuickSettings || settings.speed >= 1600} onClick={() => onQuickSettings?.({ speed: Math.min(1600, settings.speed + 20) })}>+</button>
        </div>}
        {reviewing && !playing && <p className="reader-review-status" role="status">已回到句首，点击开始继续</p>}
        <div className="reader-quick-actions"><button type="button" className="reader-quick-review" disabled={!sentences.length} onClick={reviewSentence}>回看一句</button><button type="button" onClick={closeQuick}>收起快捷调整</button></div>
      </div>}
      {introNotice && <div className="reader-intro" role="status">{introNotice}</div>}
      {pageNotice && <div className="reader-waiting" aria-hidden="true"><span className="reader-waiting-dot" /><strong>本屏已读完</strong><span>点一下继续，或按空格 / → / 左右滑动</span></div>}
      {!hasWords && <p className="reading-empty" role="status">这本书没有可计数的文字（仅有标点或空白），请重新导入含正文的文件。</p>}
    </main>
    <div className="reading-under v2-controls" hidden={focused}>
      <div className="line-counter sr-only" ref={counter} aria-live={playing ? 'off' : 'polite'} />
      <div className="reader-progress" aria-hidden="true"><i ref={progressFill} /></div>
      <button type="button" ref={moreButton} className="reader-more" aria-label="页码与跳转" aria-expanded={drawerOpen} aria-controls="reader-drawer" onClick={() => setDrawerOpen(value => !value)}><span ref={pageBadge}>页码</span><ChevronDown size={13} /></button>
      <div className="reader-controls"><button className="step-button" ref={previousButton} aria-label={listening || settings.sentenceMode ? '回退一句' : '后退一页'} onClick={() => step(-1)}><SkipBack size={21} /><span className="sr-only">{listening || settings.sentenceMode ? '回退一句' : '后退一页'}</span></button><button className="play-button" disabled={!hasWords} aria-label={listening ? speechState.active ? '暂停听书' : completed ? '重新听书' : '开始听书' : playing ? '停止' : completed ? '重新阅读' : settings.sentenceMode ? '开始本句' : '开始'} onClick={toggle}>{playing ? <Pause size={21} fill="currentColor" /> : completed ? <RotateCcw size={21} /> : <Play size={21} fill="currentColor" />}<span>{listening ? speechState.active ? '暂停听书' : completed ? '重新听书' : '开始听书' : playing ? '停止' : completed ? '重新阅读' : settings.sentenceMode ? '开始本句' : '开始阅读'}</span></button><button className="step-button" ref={nextButton} aria-label={listening || settings.sentenceMode ? '前进一句' : '前进一页'} onClick={() => step(1)}><SkipForward size={21} /><span className="sr-only">{listening || settings.sentenceMode ? '前进一句' : '前进一页'}</span></button></div>
      <div className="reader-entry-actions">
        <button type="button" ref={quickToggle} className="reader-quick-toggle" aria-label="快捷调整" aria-expanded={quickOpen} aria-controls="reader-quick-panel" onClick={() => { if (quickOpen) closeQuick(); else setQuickOpen(true); }}>调整</button>
        <button type="button" className="reader-mode-entry" disabled={continuing} aria-label="阅读方式" aria-haspopup="dialog" onClick={openModes}><span>{listening ? '听书' : book.readingPreference?.mode === 'practice' ? '背诵' : '阅读'}</span><ChevronDown size={13} /><span className="sr-only">阅读方式</span></button>
      </div>
      <form id="reader-drawer" className="page-navigation reader-drawer" aria-label="页码跳转" hidden={!drawerOpen} noValidate onSubmit={event => {
        event.preventDefault();
        const input = pageInput.current;
        if (!input) return;
        const page = input.valueAsNumber;
        if (!Number.isInteger(page) || page < 1 || page > pageCount) {
          showNotice(pageCount ? `请输入 1 – ${pageCount} 之间的页码。` : '这本书没有可跳转的页码。');
          return;
        }
        if (goToPage(page)) { setDrawerOpen(false); moreButton.current?.focus({ preventScroll: true }); }
        else showNotice('该页码暂不可跳转，请换一个页码。');
      }}>
        <span ref={pageLabel} role="status" aria-live={playing && !listening ? 'off' : 'polite'} />
        <label htmlFor="reading-page" className="sr-only">跳转页码</label>
        <input id="reading-page" ref={pageInput} type="number" inputMode="numeric" enterKeyHint="go" min="1" max={pageCount || 1} step="1" required disabled={!pageCount} onFocus={pause} aria-label="跳转页码" />
        <button type="submit" aria-label="跳转" title="跳转到指定页" disabled={!pageCount}><CornerDownLeft size={16} /></button>
        <span className="reading-progress-label" ref={progressLabel} />
        <button type="button" className="reader-drawer-quick" onClick={() => { setDrawerOpen(false); setQuickOpen(true); }}>打开快捷调整</button>
      </form>
    </div>
    {toolsSource !== null && <ReadingTools book={book} source={toolsSource} initialExcerpt={initialExcerpt} view={toolsView} onViewChange={change => setToolsView(value => ({ ...value, ...change }))} onClose={() => { setToolsSource(null); setInitialExcerpt(undefined); resumeAfterTools.current = false; }} onJump={jumpFromTools} canReturn={returnPoint !== null} onReturn={returnFromTools} onPractice={() => requestMode('practice')} onMode={requestMode} onSpeechRate={onSpeechRate} onFocus={() => {
      const shouldResume = resumeAfterTools.current;
      resumeAfterTools.current = false;
      setToolsSource(null); setFocused(true);
      // 打开工具时暂停只是避免遮挡；进入专注必须把阅读意图还给用户。
      if (shouldResume) void toggle();
    }} />}
    {practiceSource !== null && <RecitationPanel book={book} source={practiceSource} settings={settings} onSave={practice => onBookState({ practice })} onClose={() => setPracticeSource(null)} onReturnToReading={() => selectMode('reading', 'last')} />}
    {modeOpen && <Modal title="阅读方式" eyebrow={book.title} className="reading-mode-modal" onClose={() => { if (!modeInFlight.current) { setModeOpen(false); setModeTarget(null); } }}>
      {modeError && <p className="error-note" role="alert">{modeError}</p>}
      {modeTarget ? <div className="reader-mode-location"><p>切换到{modeTarget === 'listening' ? '听书' : '阅读'}，从哪里继续？</p><p className="field-note">选择前不改变任何进度。切换后保持暂停，听书按当前句句首对齐。</p><button className="primary-button" disabled={modeBusy} onClick={() => void selectMode(modeTarget, 'current').catch(() => {})}>接着当前位置</button><button className="secondary-button" disabled={modeBusy} onClick={() => void selectMode(modeTarget, 'last').catch(() => {})}>{modeTarget === 'listening' && !book.listening ? '从书首开始（尚无听书记录）' : `使用${modeTarget === 'listening' ? '听书' : '阅读'}上次位置`}</button><button className="text-button" disabled={modeBusy} onClick={() => setModeTarget(null)}>返回方式选择</button></div> : <>
        <div className="reader-mode-options" role="group" aria-label="选择阅读方式">{([['reading', '阅读'], ['listening', '听书'], ['practice', '背诵']] as const).map(([mode, label]) => <button key={mode} className="secondary-button" disabled={modeBusy} aria-pressed={mode === 'reading' ? !listening && book.readingPreference?.mode !== 'practice' : book.readingPreference?.mode === mode} onClick={() => void requestMode(mode)}>{label}</button>)}</div>
        <p className="field-note">阅读、听书、背诵各自保留位置；选择后不会自动播放。</p>
        <details className="reader-reading-presets"><summary>阅读预设</summary><p className="field-note">连续念诵属于阅读，暂不在句末暂停；原有句末暂停偏好仍保留。</p><button className="secondary-button" disabled={modeBusy} onClick={() => void requestMode('reciting')}>连续念诵预设</button></details>
        {listening && <label>听书倍速<select aria-label="听书倍速" value={speechState.rate} disabled={modeBusy} onChange={event => void onSpeechRate(Number(event.target.value)).catch(() => {})}>{[0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => <option value={rate} key={rate}>{rate} 倍</option>)}</select><span className="field-note">当前句不打断，新倍速从下一句生效；后台或锁屏会暂停。</span></label>}
      </>}
    </Modal>}
  </div>;
}
