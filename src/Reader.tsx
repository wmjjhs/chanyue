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
import { createSystemSpeech, type SpeechOptions } from './system-speech';
import { parsePronunciationRules } from './speech-text';
import { SaveStatus } from './components';

export type ReadingPosition = Pick<Book, 'line' | 'offset' | 'character' | 'completed'>;
type ListeningTrack = { to: number; speed: number; target: number; last: number | null };
type Props = { book: Book; settings: Settings; onBack: () => void; onSettings: () => void; onQuickSettings?: (change: Partial<Pick<Settings, 'speed' | 'fontSize'>>) => void; onProgress: (position: ReadingPosition) => void; blocked: boolean; onBookState: (state: BookState) => Promise<void> };

export default function Reader({ book, settings, onBack, onSettings, onQuickSettings, onProgress, blocked, onBookState }: Props) {
  const documentModel = useMemo(() => createDocument(book.lines, book.typography), [book.lines, book.typography]);
  const sentences = useMemo(() => splitSentences(book.lines.join('\n')), [book.lines]);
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
  const [quickOpen, setQuickOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const quickPanel = useRef<HTMLDivElement>(null), quickToggle = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ x: number; y: number; started: number; moved: boolean } | null>(null);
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
  const lastStarted = useRef<{ id: number; at: number; words: number } | null>(null);
  const lastSeek = useRef(0);
  const pageInput = useRef<HTMLInputElement>(null);
  const pageLabel = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const [toolsSource, setToolsSource] = useState<number | null>(null);
  const resumeAfterTools = useRef(false);
  const [toolsView, setToolsView] = useState<ReadingToolsView>({ tab: book.contents?.length ? 'contents' : 'search', query: '', hit: null });
  const [returnPoint, setReturnPoint] = useState<{ source: number; completed: boolean } | null>(null);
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
  const completed = listening ? speechState.completed : hasWords && position.current >= documentModel.words.length && manualSource.current === null;
  const pageCount = pagination(layout.rows.length, metrics.visibleLines, 0).total;

  const setRunning = useCallback((value: boolean) => {
    playingRef.current = value; setPlaying(value);
    if (value) setReviewing(false);
    if (listeningRef.current) ambientAudio.stopSession(true);
    else ambientAudio.configure(latest.current.settings, value);
  }, []);
  useEffect(() => { if (listening) ambientAudio.stopSession(true); else ambientAudio.configure(settings, playingRef.current); }, [settings, listening]);
  useEffect(() => () => { speech.pause(); ambientAudio.stopSession(); }, [speech]);
  const persist = useCallback(() => {
    const { documentModel: doc, onProgress: save } = latest.current;
    if (!doc.glyphs.length || listeningRef.current) return;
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
    const pageText = listeningRef.current
      ? spoken.active ? spoken.speaking ? '正在听书 · 按句同步' : '正在准备语音…' : spoken.completed ? '本书已听完' : '听书 · 暂停后从当前句重读'
      : `第 ${pages.current} / ${pages.total} 页`;
    if (pageLabel.current && pageLabel.current.textContent !== pageText) pageLabel.current.textContent = pageText;
    const placeholder = String(pages.current || 1);
    if (pageInput.current && pageInput.current.placeholder !== placeholder) pageInput.current.placeholder = placeholder;
    const sentence = sentenceIndex(latest.current.sentences, manualSource.current ?? sourcePosition(doc, position.current));
    const sentenceMode = listeningRef.current || latest.current.settings.sentenceMode;
    const previousDisabled = sentenceMode ? sentence < 0 || (sentence === 0 && position.current === 0) : pages.current <= 1;
    const nextDisabled = sentenceMode ? sentence < 0 || sentence >= latest.current.sentences.length - 1 : pages.current >= pages.total;
    if (previousButton.current && previousButton.current.disabled !== previousDisabled) previousButton.current.disabled = previousDisabled;
    if (nextButton.current && nextButton.current.disabled !== nextDisabled) nextButton.current.disabled = nextDisabled;
    const percent = `${Math.floor(frame.progress * 100)}% 已读`;
    if (progressLabel.current && progressLabel.current.textContent !== percent) progressLabel.current.textContent = percent;
    const progressWidth = `${frame.progress * 100}%`;
    if (progressFill.current && progressFill.current.style.width !== progressWidth) progressFill.current.style.width = progressWidth;
  }, [currentRow]);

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

    const rate = Math.max(0.5, Math.min(2, spoken.rate)) || 1;
    const previous = listeningTrack.current;
    const started = spoken.speaking && !spoken.completed && spoken.startedId !== (lastStarted.current?.id ?? 0);
    let speed = previous?.speed ?? 0;
    let target = 0;
    if (started) {
      const last = lastStarted.current;
      // 系统语音拿不到精确时长，用两次真实发声之间的耗时逐句校正估算速度。
      const elapsed = last ? (now - last.at) / 1000 : 0;
      if (last && !seeked && spoken.duration <= 0 && elapsed <= 120) {
        listeningSpeed.current = adaptiveSpeechSpeed(listeningSpeed.current, last.words, elapsed, rate);
      }
      const words = Math.max(0, end - position.current);
      const measured = spoken.duration > 0 ? measuredSpeechSpeed(words, spoken.duration) : null;
      target = measured ?? listeningSpeed.current * rate;
      if (measured !== null && !seeked) listeningSpeed.current = Math.max(1.5, Math.min(12, measured / rate));
      // 句界只改变目标速度，当前速度保留，由 rAF 逐帧平滑过渡。
      if (firstEntry || seeked || !previous || previous.speed === 0) speed = target;
      lastStarted.current = { id: spoken.startedId, at: now, words: Math.max(0, end - start) };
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
      const limit = latest.current.settings.sentenceMode && sentenceTarget.current !== null ? glyphPosition(documentModel, sentenceTarget.current) : documentModel.words.length;
      if (last !== null) position.current = advanceSentence(position.current, settings.speed / 60 * Math.min((now - last) / 1000, 0.1), limit).position;
      last = now;
      paint();
      if (position.current >= limit) { setRunning(false); persist(); return; }
      if (now - saved >= 1500) { persist(); saved = now; }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [playing, blocked, listening, settings.speed, documentModel, paint, persist, setRunning]);

  const pause = useCallback(() => { if (listeningRef.current) speech.pause(); setRunning(false); persist(); }, [persist, setRunning, speech]);
  useEffect(() => { if (blocked) pause(); }, [blocked, pause]);
  useEffect(() => {
    if (blocked || toolsSource !== null || practiceSource !== null) setQuickOpen(false);
  }, [blocked, toolsSource, practiceSource]);
  useLayoutEffect(() => {
    const back = (event: Event) => {
      event.preventDefault();
      if (quickOpen) { closeQuick(); return; }
      if (focused) { revealControls(); return; }
      pause(); ambientAudio.stopSession(true); onBack();
    };
    window.addEventListener('chanyue-back', back);
    return () => window.removeEventListener('chanyue-back', back);
  }, [pause, onBack, focused, revealControls, quickOpen, closeQuick]);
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

  const seek = useCallback((next: number, source: number | null = null) => {
    setReviewing(false);
    if (listeningRef.current) { void speech.seek(source ?? sourcePosition(latest.current.documentModel, next)).catch(() => {}); return; }
    setRunning(false); position.current = next; manualSource.current = source; persist(); paint();
  }, [persist, paint, setRunning, speech]);
  const reviewSentence = () => {
    const { documentModel: doc, sentences: ranges } = latest.current;
    const spoken = speech.getSnapshot();
    const source = listeningRef.current ? Math.max(spoken.focus, sourcePosition(doc, position.current)) : currentSource();
    const finished = listeningRef.current ? spoken.completed : position.current >= doc.words.length && manualSource.current === null;
    const index = sentenceIndex(ranges, source);
    const current = ranges[index];
    const target = finished ? ranges[ranges.length - 1] : ranges[Math.max(0, index - (current && source <= current.start ? 1 : 0))];
    if (!target) return;
    pause(); seek(glyphPosition(doc, target.start), target.start); setReviewing(true);
  };
  const onSpeechRate = (rate: number) => speech.seek(speech.getSnapshot().source, rate);
  const activateText = () => {
    if (blocked || toolsSource !== null || practiceSource !== null || window.getSelection()?.toString()) return;
    if (playingRef.current || listeningRef.current && speech.getSnapshot().active) {
      pause(); setFocused(false); setQuickOpen(true);
    } else if (focused) { setFocused(false); setQuickOpen(true); }
    else if (quickOpen) closeQuick();
    else setQuickOpen(true);
  };
  const openTools = () => {
    setQuickOpen(false);
    resumeAfterTools.current = playingRef.current;
    pause();
    setToolsSource(currentSource());
  };
  const selectMode = async (mode: ReadingPreference['mode']) => {
    setQuickOpen(false); setReviewing(false); pause();
    const preference = preferencesFor(latest.current.settings, mode);
    if (mode === 'reciting') preference.sentenceMode = false;
    const change: BookState = { readingPreference: preference };
    if (mode === 'practice' && !book.practice) {
      const units = fixedPracticeUnits(book.lines.join('\n'), 'paragraph');
      change.practice = { source: units[Math.max(0, sentenceIndex(units, currentSource()))]?.start ?? 0, span: 1, mask: 'full', unit: 'paragraph' };
    }
    if (mode === 'listening' && !book.listening) await speech.seek(currentSource());
    await onBookState(change);
    if (listening && mode !== 'listening') {
      position.current = initialPosition(book, documentModel);
      manualSource.current = !book.completed && typeof book.character === 'number' ? book.character : null;
    }
    if (mode === 'practice') setPracticeSource(currentSource());
    setReturnPoint(null); setToolsSource(null);
  };
  const jumpFromTools = (source: number) => {
    const doc = latest.current.documentModel;
    if (!Number.isFinite(source) || source < 0 || source > doc.length) return;
    const origin = { source: currentSource(), completed: position.current >= doc.words.length && manualSource.current === null };
    setReturnPoint(value => value ?? origin);
    seek(glyphPosition(doc, source), source);
    setToolsSource(null);
  };
  const returnFromTools = () => {
    if (!returnPoint) return;
    const doc = latest.current.documentModel;
    seek(returnPoint.completed ? doc.words.length : glyphPosition(doc, returnPoint.source), returnPoint.completed ? null : returnPoint.source);
    setReturnPoint(null); setToolsSource(null);
  };
  const toggle = useCallback(() => {
    if (!latest.current.documentModel.words.length) return;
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
  }, [pause, seek, setRunning]);
  const goToPage = useCallback((page: number) => {
    const { layout: lines, metrics: m, documentModel: doc } = latest.current;
    const target = pageTarget(lines, m.visibleLines, page);
    if (!target) return;
    seek(target.position, doc.offsets[lines.rows[target.rowIndex].start]);
    if (pageInput.current) pageInput.current.value = '';
  }, [seek]);
  const step = useCallback((direction: number) => {
    if (listeningRef.current) { speech.step(direction); return; }
    const { layout: lines, metrics: m, documentModel: doc, sentences, settings: preferences } = latest.current;
    if (preferences.sentenceMode) {
      const index = sentenceIndex(sentences, manualSource.current ?? sourcePosition(doc, position.current));
      const finished = position.current >= doc.words.length && manualSource.current === null;
      const target = sentences[Math.max(0, Math.min(sentences.length - 1, finished && direction < 0 ? index : index + direction))];
      if (target) seek(glyphPosition(doc, target.start), target.start);
      return;
    }
    const pages = pagination(lines.rows.length, m.visibleLines, currentRow());
    const next = Math.max(1, Math.min(pages.total, pages.current + direction));
    if (next !== pages.current) goToPage(next);
  }, [goToPage, currentRow, seek]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (quickOpen && event.key === 'Escape' && !blocked && toolsSource === null && practiceSource === null) { event.preventDefault(); closeQuick(); return; }
      if (focused && event.key === 'Escape' && !blocked && toolsSource === null && practiceSource === null) { event.preventDefault(); revealControls(); return; }
      if (blocked || toolsSource !== null || practiceSource !== null || event.altKey || event.ctrlKey || event.metaKey || (event.target instanceof HTMLElement && event.target.closest('.reader-quick-panel,input,button,select,textarea,[contenteditable]'))) return;
      if (event.code === 'Space') { event.preventDefault(); toggle(); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [blocked, toolsSource, practiceSource, toggle, step, focused, revealControls, quickOpen, closeQuick]);

  const ink = readableInk(settings.pageColor);
  const width = metrics.columns * metrics.cellWidth;
  return <div className={`reader reader-v2${focused ? ' reader-focused' : ''}`} data-reviewing={reviewing && !playing} style={{ background: settings.pageColor, color: ink, '--reader-ink': ink, '--reader-button-text': settings.pageColor, '--cursor-color': settings.cursorTransparent ? 'transparent' : settings.cursorColor } as CSSProperties}>
    <header className="reader-header" hidden={focused}>
      <button className="reader-back" aria-label="返回书架" title="返回书架" onClick={() => { pause(); onBack(); }}><ArrowLeft size={20} /></button>
      <div className="reader-book-name reader-tools-entry"><button ref={titleControl} className="reader-title-button" aria-label="目录、搜索与书签" title="目录、搜索与书签" aria-haspopup="dialog" onClick={openTools}><strong>{book.title}</strong><ChevronDown size={14} /></button>{returnPoint && <button className="reader-return" aria-label="返回刚才的阅读位置" title="返回刚才的阅读位置" onClick={returnFromTools}><ArrowUpLeft size={16} /></button>}</div>
      <button className="icon-button reader-settings" aria-label="阅读设置" title="阅读设置" onClick={() => { setQuickOpen(false); pause(); onSettings(); }}><SlidersHorizontal size={20} /></button>
    </header>
    <SaveStatus global />
    {focused && <button ref={revealControl} className="focus-restore" aria-label="显示操作区" title="显示操作区（Esc）" onClick={revealControls}><SlidersHorizontal size={19} /><span className="sr-only">显示操作区</span></button>}
    {listening && speechState.error && <div className="listening-error" role="alert">{speechState.error}<button onClick={() => { revealControls(); void speech.start(); }}>重试听书</button></div>}
    <main className="reading-workspace" ref={space} tabIndex={practiceSource !== null ? -1 : 0} aria-label="阅读正文，按 Enter 显示或收起快捷调整" style={{ position: 'relative', visibility: practiceSource !== null ? 'hidden' : undefined }} aria-hidden={practiceSource !== null}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || event.target instanceof Element && event.target.closest('.reader-quick-panel,button,input,select,textarea,a,[contenteditable]')) return;
        gesture.current = { x: event.clientX, y: event.clientY, started: performance.now(), moved: false };
      }}
      onPointerMove={event => { if (gesture.current && Math.hypot(event.clientX - gesture.current.x, event.clientY - gesture.current.y) > 10) gesture.current.moved = true; }}
      onPointerUp={event => { if (gesture.current && (Math.hypot(event.clientX - gesture.current.x, event.clientY - gesture.current.y) > 10 || window.getSelection()?.toString())) gesture.current.moved = true; }}
      onPointerCancel={() => { if (gesture.current) gesture.current.moved = true; }}
      onClick={event => {
        if (event.target instanceof Element && event.target.closest('.reader-quick-panel,button,input,select,textarea,a,[contenteditable]')) return;
        const touch = gesture.current; gesture.current = null;
        if (touch && (touch.moved || performance.now() - touch.started > 600)) return;
        activateText();
      }}
      onKeyDown={event => { if (event.target === event.currentTarget && event.key === 'Enter') { event.preventDefault(); activateText(); } }}>
      <div className="reading-band multiline-band" ref={band} data-testid="reading-band" data-max-lines={settings.maxLines} data-visible-lines={metrics.visibleLines} data-line-height={metrics.lineHeight} data-cell-width={metrics.cellWidth} data-columns={metrics.columns} data-mode={settings.layoutMode} data-cursor-words={settings.cursorWords} data-cursor-mode={settings.cursorMode} data-cursor-row={metrics.cursorRow} data-requested-cursor-row={settings.cursorRow} data-underline-offset={metrics.underlineOffset}
        style={{ width: width + 32, height: '100%', background: settings.lineColor, color: settings.textColor, fontSize: metrics.fontSize, fontFamily: fonts[settings.font], '--cell-width': `${metrics.cellWidth}px`, '--line-height': `${metrics.lineHeight}px` } as CSSProperties}>
        <div className="reading-grid" style={{ width }}>
          <div className="flowing-text multiline-text" ref={text} aria-label="阅读正文" />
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
    </main>
    <div className="reading-under v2-controls" hidden={focused}>
      <div className="line-counter sr-only" ref={counter} aria-live={playing ? 'off' : 'polite'} />
      <div className="reader-controls"><button className="step-button" ref={previousButton} aria-label={listening || settings.sentenceMode ? '回退一句' : '后退一页'} onClick={() => step(-1)}><SkipBack size={21} /><span>{listening || settings.sentenceMode ? '回退一句' : '后退一页'}</span></button><button className="play-button" disabled={!hasWords} aria-label={listening ? speechState.active ? '暂停听书' : completed ? '重新听书' : '开始听书' : playing ? '停止' : completed ? '重新阅读' : settings.sentenceMode ? '开始本句' : '开始'} onClick={toggle}>{playing ? <Pause size={21} fill="currentColor" /> : completed ? <RotateCcw size={21} /> : <Play size={21} fill="currentColor" />}<span>{listening ? speechState.active ? '暂停听书' : completed ? '重新听书' : '开始听书' : playing ? '停止' : completed ? '重新阅读' : settings.sentenceMode ? '开始本句' : '开始阅读'}</span></button><button className="step-button" ref={nextButton} aria-label={listening || settings.sentenceMode ? '前进一句' : '前进一页'} onClick={() => step(1)}><SkipForward size={21} /><span>{listening || settings.sentenceMode ? '前进一句' : '前进一页'}</span></button></div>
      <form className="page-navigation" aria-label="页码跳转" onSubmit={event => {
        event.preventDefault();
        const input = pageInput.current;
        if (!input) return;
        goToPage(input.valueAsNumber);
        input.blur();
      }}>
        <span ref={pageLabel} role="status" aria-live={playing && !listening ? 'off' : 'polite'} />
        <label htmlFor="reading-page" className="sr-only">跳转页码</label>
        <input id="reading-page" ref={pageInput} type="number" inputMode="numeric" enterKeyHint="go" min="1" max={pageCount || 1} step="1" required disabled={!pageCount} onFocus={pause} aria-label="跳转页码" />
        <button type="submit" aria-label="跳转" title="跳转到指定页" disabled={!pageCount}><CornerDownLeft size={16} /></button>
        <span className="reading-progress-label" ref={progressLabel} />
        <button type="button" ref={quickToggle} className="reader-quick-toggle" aria-expanded={quickOpen} aria-controls="reader-quick-panel" onClick={() => { if (quickOpen) closeQuick(); else setQuickOpen(true); }}>快捷调整</button>
      </form>
      <div className="reader-progress" aria-hidden="true"><i ref={progressFill} /></div>
    </div>
    {toolsSource !== null && <ReadingTools book={book} source={toolsSource} view={toolsView} onViewChange={change => setToolsView(value => ({ ...value, ...change }))} onClose={() => setToolsSource(null)} onJump={jumpFromTools} canReturn={returnPoint !== null} onReturn={returnFromTools} onPractice={() => selectMode('practice')} onMode={selectMode} onSpeechRate={onSpeechRate} onFocus={() => { setToolsSource(null); setFocused(true); if (resumeAfterTools.current) toggle(); }} />}
    {practiceSource !== null && <RecitationPanel book={book} source={practiceSource} settings={settings} onSave={practice => onBookState({ practice })} onClose={() => setPracticeSource(null)} />}
  </div>;
}
