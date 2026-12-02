// 版权所有：波哥
import { progressOf, textLength, type Book, type Settings } from './model';
import { DEFAULT_PARTIAL_MASK, validatePartialMask, type MaskLevel, type PartialMask } from './sentence-reading';
import { fixedPracticeUnits, practiceRange } from './practice-layout';
import { currentContentsIndex } from './reading-tools';
export type PracticeReview = { source: number; unit: 'paragraph' | 'sentence'; rating: 'again' | 'known' };
export type PracticeState = { source: number; span: number; mask: MaskLevel; unit: 'paragraph' | 'sentence'; partialMask?: PartialMask; reviews?: PracticeReview[] };
export type ListeningState = { source: number; completed: boolean; rate: number };
export type ReadingPreference = { mode: 'reading' | 'reciting' | 'practice' | 'listening'; sentenceMode: boolean; fontSize: number; speed: number };
export type BookState = { practice?: PracticeState; readingPreference?: ReadingPreference; listening?: ListeningState; readingFinished?: boolean };
export type BookActivity = { mode: ReadingPreference['mode']; label: string; action: string; detail: string; progress: number | null; finished: boolean };

// 完成历史只增不减；旧的未完成书不新增字段，当前 completed 仍独立表示停留位置。
export function readingHistoryOf(...states: ({ completed?: boolean; readingFinished?: boolean } | undefined)[]): Pick<BookState, 'readingFinished'> {
  if (states.some(state => state?.completed === true || state?.readingFinished === true)) return { readingFinished: true };
  return states.some(state => state?.readingFinished === false) ? { readingFinished: false } : {};
}

const activityUnits = new WeakMap<string[], Partial<Record<PracticeState['unit'], ReturnType<typeof fixedPracticeUnits>>>>();
const lineSources = new WeakMap<string[], number[]>();
function readingSource(book: Book): number {
  if (book.completed) return textLength(book.lines);
  if (typeof book.character === 'number' && Number.isFinite(book.character)) return Math.max(0, book.character);
  let sources = lineSources.get(book.lines);
  if (!sources) {
    let source = 0;
    sources = book.lines.map(line => { const start = source; source += line.length + 1; return start; });
    lineSources.set(book.lines, sources);
  }
  return sources[Math.max(0, Math.min(book.lines.length - 1, book.line))] ?? 0;
}

export function activityOf(book: Book): BookActivity {
  const mode = book.readingPreference?.mode ?? 'reading';
  if (mode === 'listening') {
    const listening = book.listening, finished = listening?.completed === true;
    const progress = finished ? 100 : Math.max(0, Math.min(99, Math.floor((listening?.source ?? 0) / Math.max(1, textLength(book.lines)) * 100)));
    return { mode, label: '听书', action: finished ? '回顾听书' : (listening?.source ?? 0) > 0 ? '继续听书' : '开始听书', detail: finished ? '已听完' : `已听${progress}%`, progress, finished };
  }
  if (mode === 'practice') {
    const practice: PracticeState = book.practice ?? { source: readingSource(book), span: 1, mask: 'full', unit: 'paragraph' };
    let cached = activityUnits.get(book.lines);
    if (!cached) { cached = {}; activityUnits.set(book.lines, cached); }
    const units = cached[practice.unit] ??= fixedPracticeUnits(book.lines.join('\n'), practice.unit);
    const { index } = practiceRange(units, practice.source, practice.span);
    const pattern = practice.partialMask ?? DEFAULT_PARTIAL_MASK;
    const mask = practice.mask === 'partial' ? `留${pattern.visible}遮${pattern.hidden}` : { full: '看全文', cue: '留句首', hidden: '全遮' }[practice.mask];
    return { mode, label: '背诵', action: book.practice ? '继续背诵' : '开始背诵', detail: `${units.length ? `第${index + 1} / ${units.length}段` : '暂无可练习段落'} · ${mask}`, progress: null, finished: false };
  }
  const progress = progressOf(book), source = readingSource(book), finished = book.readingFinished === true || book.completed;
  const contents = book.contents ?? [], chapter = contents[currentContentsIndex(contents, source)];
  const started = source > 0 || book.line > 0 || finished;
  return { mode, label: mode === 'reciting' ? '念诵' : '阅读', action: mode === 'reciting' ? started ? '继续念诵' : '开始念诵' : started ? '继续阅读' : '开启阅读', detail: `${chapter ? chapter.title + ' · ' : ''}当前${progress}%`, progress, finished };
}

export function validateBookState(value: unknown, length: number): BookState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('每书使用记录格式无效。');
  const data = value as Record<string, unknown>, result: BookState = {};
  if (data.readingFinished !== undefined) {
    if (typeof data.readingFinished !== 'boolean') throw new Error('阅读完成记录格式无效。');
    result.readingFinished = data.readingFinished;
  }
  if (data.practice !== undefined) {
    const p = data.practice as PracticeState;
    if (!p || typeof p !== 'object' || !Number.isInteger(p.source) || p.source < 0 || p.source > length || !Number.isInteger(p.span) || p.span < 1 || p.span > 4 || !['full', 'partial', 'cue', 'hidden'].includes(p.mask) || !['paragraph', 'sentence'].includes(p.unit)) throw new Error('背诵记录格式无效。');
    result.practice = { source: p.source, span: p.span, mask: p.mask, unit: p.unit };
    if (p.partialMask !== undefined) result.practice.partialMask = validatePartialMask(p.partialMask);
    if (p.reviews !== undefined) {
      if (!Array.isArray(p.reviews) || p.reviews.length > 200) throw new Error('练习标记最多200条。');
      const keys = new Set<string>();
      result.practice.reviews = p.reviews.map(review => {
        if (!review || !Number.isInteger(review.source) || review.source < 0 || review.source > length || !['paragraph', 'sentence'].includes(review.unit) || !['again', 'known'].includes(review.rating)) throw new Error('练习标记无效。');
        const key = `${review.unit}:${review.source}`;
        if (keys.has(key)) throw new Error('练习标记重复。');
        keys.add(key);
        return { source: review.source, unit: review.unit, rating: review.rating };
      });
    }
  }
  if (data.listening !== undefined) {
    const p = data.listening as ListeningState;
    if (!p || typeof p !== 'object' || !Number.isInteger(p.source) || p.source < 0 || p.source > length || typeof p.completed !== 'boolean' || !Number.isFinite(p.rate) || p.rate < 0.5 || p.rate > 2 || (p.completed && p.source !== length)) throw new Error('听读记录格式无效。');
    result.listening = { source: p.source, completed: p.completed, rate: p.rate };
  }
  if (data.readingPreference !== undefined) {
    const p = data.readingPreference as ReadingPreference;
    if (!p || typeof p !== 'object' || !['reading', 'reciting', 'practice', 'listening'].includes(p.mode) || typeof p.sentenceMode !== 'boolean' || !Number.isFinite(p.fontSize) || p.fontSize < 12 || p.fontSize > 64 || !Number.isFinite(p.speed) || p.speed < 30 || p.speed > 1600) throw new Error('本书阅读偏好格式无效。');
    result.readingPreference = { mode: p.mode, sentenceMode: p.sentenceMode, fontSize: p.fontSize, speed: p.speed };
  }
  return result;
}
export function preferencesFor(settings: Settings, mode: ReadingPreference['mode'] = 'reading'): ReadingPreference {
  return { mode, sentenceMode: settings.sentenceMode, fontSize: settings.fontSize, speed: settings.speed };
}
export function effectiveSettings(settings: Settings, book?: Book): Settings {
  const p = book?.readingPreference;
  return p ? { ...settings, fontSize: p.fontSize, speed: p.speed, sentenceMode: p.mode === 'reciting' ? false : p.sentenceMode } : settings;
}
