// 版权所有：波哥
import { describe, expect, it, vi } from 'vitest';
import { activityOf, effectiveSettings, preferencesFor, readingHistoryOf, validateBookState, type PracticeState } from './book-state';
import { fixedPracticeUnits, connectPrevious, practiceRange } from './practice-layout';
import { createBackup, encodeBackup, parseBackup, planRestore } from './backup';
import { defaultSettings, textLength, type Book } from './model';
import { sampleBooks } from './samples';

describe('续接摘要与完成历史', () => {
  const book: Book = { ...sampleBooks[0], lines: ['甲乙丙丁', '戊己庚辛'], line: 0, character: 0, offset: null, completed: false, lastReadAt: 0 };
  it('旧书默认阅读，未开始与不足1%的非零位置使用不同动作', () => {
    expect(activityOf(book)).toEqual({ mode: 'reading', label: '阅读', action: '开启阅读', detail: '当前0%', progress: 0, finished: false });
    expect(activityOf({ ...book, character: 0.01 })).toMatchObject({ action: '继续阅读', progress: 0, finished: false });
    expect(activityOf({ ...book, readingPreference: preferencesFor(defaultSettings, 'reciting') })).toMatchObject({ mode: 'reciting', label: '念诵', action: '开始念诵' });
    expect(activityOf({ ...book, character: 3, readingPreference: preferencesFor(defaultSettings, 'reciting') })).toMatchObject({ action: '继续念诵', detail: '当前33%', progress: 33 });
  });
  it('章节按原文锚点选择最接近且最深的目录，旧行位置仍可摘要', () => {
    const contents = [{ title: '后章', source: 5, level: 1 }, { title: '第一章', source: 0, level: 1 }, { title: '第一节', source: 0, level: 2 }];
    expect(activityOf({ ...book, character: 3, contents }).detail).toBe('第一节 · 当前33%');
    expect(activityOf({ ...book, character: 5, contents }).detail).toBe('后章 · 当前55%');
    expect(activityOf({ ...book, character: undefined, line: 1, contents }).detail).toBe('后章 · 当前50%');
    expect(activityOf({ ...book, character: 0, contents: contents.slice(0, 1) }).detail).toBe('当前0%');
    expect(activityOf({ ...book, completed: true, contents }).detail).toBe('后章 · 当前100%');
  });
  it('完成历史不冒充当前位置，旧完成标记仍被识别', () => {
    expect(activityOf({ ...book, completed: true })).toMatchObject({ finished: true, progress: 100, action: '继续阅读' });
    expect(activityOf({ ...book, readingFinished: true, character: 3 })).toMatchObject({ finished: true, progress: 33, detail: '当前33%' });
    expect(activityOf({ ...book, readingFinished: false, completed: true }).finished).toBe(true);
  });
  it('听书摘要只看听书源位置与完成标记，不挪用阅读完成历史', () => {
    const listeningBook = { ...book, completed: true, readingFinished: true, readingPreference: preferencesFor(defaultSettings, 'listening') };
    expect(activityOf(listeningBook)).toEqual({ mode: 'listening', label: '听书', action: '开始听书', detail: '已听0%', progress: 0, finished: false });
    expect(activityOf({ ...listeningBook, listening: { source: 3, completed: false, rate: 1 } })).toMatchObject({ action: '继续听书', detail: '已听33%', progress: 33, finished: false });
    expect(activityOf({ ...listeningBook, listening: { source: textLength(book.lines), completed: false, rate: 1 } })).toMatchObject({ progress: 99, finished: false });
    expect(activityOf({ ...book, readingPreference: listeningBook.readingPreference, listening: { source: textLength(book.lines), completed: true, rate: 1 } })).toMatchObject({ action: '回顾听书', detail: '已听完', progress: 100, finished: true });
  });
  it('无练习记录从阅读所在段默认看全文，最后一段不推断背会', () => {
    const practiceBook = { ...book, character: 6, readingFinished: true, readingPreference: preferencesFor(defaultSettings, 'practice') };
    const before = JSON.stringify(practiceBook);
    expect(activityOf(practiceBook)).toEqual({ mode: 'practice', label: '背诵', action: '开始背诵', detail: '第2 / 2段 · 看全文', progress: null, finished: false });
    const practice: PracticeState = { source: 6, span: 1, mask: 'hidden', unit: 'paragraph' };
    expect(activityOf({ ...practiceBook, practice })).toMatchObject({ action: '继续背诵', detail: '第2 / 2段 · 全遮', progress: null, finished: false });
    expect(JSON.stringify(practiceBook)).toBe(before);
  });
  it('按正文引用和分段单位缓存，变化的位置和遮字仍实时更新', () => {
    const lines = ['甲。乙。', '丙。'], join = vi.spyOn(lines, 'join');
    const practiceBook = { ...book, lines, readingPreference: preferencesFor(defaultSettings, 'practice') };
    const practice: PracticeState = { source: 0, span: 1, mask: 'partial', unit: 'paragraph' };
    expect(activityOf({ ...practiceBook, practice }).detail).toBe('第1 / 2段 · 留1遮1');
    expect(activityOf({ ...practiceBook, practice: { ...practice, source: 5, partialMask: { visible: 2, hidden: 3 } } }).detail).toBe('第2 / 2段 · 留2遮3');
    expect(join).toHaveBeenCalledTimes(1);
    expect(activityOf({ ...practiceBook, practice: { ...practice, unit: 'sentence', source: 2, mask: 'cue' } }).detail).toBe('第2 / 3段 · 留句首');
    activityOf({ ...practiceBook, practice: { ...practice, unit: 'sentence', source: 5 } });
    expect(join).toHaveBeenCalledTimes(2);
    expect(activityOf({ ...practiceBook, lines: ['新的一段。'], practice }).detail).toBe('第1 / 1段 · 留1遮1');
    join.mockRestore();
  });
  it('可选自评标记保存备份往返，不影响阅读进度且拒绝坏字段', () => {
    const practice: PracticeState = { source: 0, span: 1, mask: 'hidden', unit: 'paragraph', reviews: [{ source: 0, unit: 'paragraph', rating: 'again' }] };
    expect(validateBookState({ practice }, 100).practice).toEqual(practice);
    const backup = createBackup([{ book: { ...sampleBooks[0], practice }, notes: [] }], defaultSettings);
    expect(parseBackup(encodeBackup(backup)).books[0].book.practice).toEqual(practice);
    for (const reviews of [null, {}, [{ source: -1, unit: 'paragraph', rating: 'again' }], [{ source: 0, unit: 'html', rating: 'known' }], [{ source: 0, unit: 'paragraph', rating: 'score' }], [...practice.reviews!, ...practice.reviews!], Array(201).fill(practice.reviews![0])]) {
      expect(() => validateBookState({ practice: { ...practice, reviews } }, 100)).toThrow();
    }
  });
  it('空正文不制造百分比或虚构练习段落', () => {
    expect(activityOf({ ...book, lines: [], readingPreference: preferencesFor(defaultSettings, 'practice') })).toMatchObject({ detail: '暂无可练习段落 · 看全文', progress: null, finished: false });
    expect(activityOf({ ...book, lines: [], readingPreference: preferencesFor(defaultSettings, 'listening') }).progress).toBe(0);
  });
  it('完成历史字段可选且严格校验，任何已有完成记录都不会被false抹掉', () => {
    expect(validateBookState({}, 100)).not.toHaveProperty('readingFinished');
    for (const readingFinished of [true, false]) expect(validateBookState({ readingFinished }, 100)).toEqual({ readingFinished });
    for (const readingFinished of [null, 'true', 1, 0, [], {}]) expect(() => validateBookState({ readingFinished }, 100)).toThrow('阅读完成记录格式无效');
    expect(readingHistoryOf({ completed: false }, undefined, {})).toEqual({});
    expect(readingHistoryOf({ readingFinished: false })).toEqual({ readingFinished: false });
    expect(readingHistoryOf({ completed: true }, { completed: false, readingFinished: false })).toEqual({ readingFinished: true });
    expect(readingHistoryOf({ readingFinished: true }, { readingFinished: false })).toEqual({ readingFinished: true });
  });
  it('备份保持历史与当前回看位置、遮字字段独立，旧备份不回填', () => {
    const practice: PracticeState = { source: 5, span: 1, mask: 'partial', unit: 'paragraph', partialMask: { visible: 2, hidden: 3 } };
    const backup = createBackup([{ book: { ...book, readingFinished: true, character: 3, practice }, notes: [] }], defaultSettings);
    expect(parseBackup(encodeBackup(backup)).books[0].book).toMatchObject({ completed: false, readingFinished: true, character: 3, practice });
    expect(planRestore(backup.books, parseBackup(encodeBackup(backup)).books).skipped).toBe(1);
    const old = createBackup([{ book: { ...book, completed: true }, notes: [] }], defaultSettings);
    expect(parseBackup(encodeBackup(old)).books[0].book).not.toHaveProperty('readingFinished');
    const invalid = structuredClone(backup) as unknown as { books: { book: { readingFinished: unknown } }[] };
    invalid.books[0].book.readingFinished = 'true';
    expect(() => parseBackup(JSON.stringify(invalid))).toThrow();
  });
});

describe('固定分段、连段和每书偏好', () => {
  it('原文段落按源位置固定，不因字号、横竖屏或空行改变', () => {
    const text = '第一段。一句。\n\n  第二段🌱。\n第三段。', units = fixedPracticeUnits(text, 'paragraph');
    expect(units.map(r => text.slice(r.start, r.end))).toEqual(['第一段。一句。', '第二段🌱。', '第三段。']);
    expect(fixedPracticeUnits(text, 'paragraph')).toEqual(units);
    expect(practiceRange(units, units[1].start + 2, 2)).toEqual({ index: 1, ranges: units.slice(1) });
  });
  it.each(['paragraph', 'sentence'] as const)('长%s覆盖全部文字，分片不丢字、不切断代理对', unit => {
    const text = '字'.repeat(1999) + '🌱' + '文'.repeat(4100) + '结尾。', ranges = fixedPracticeUnits(text, unit);
    expect(ranges).toHaveLength(4);
    expect(ranges.map(r => text.slice(r.start, r.end)).join('')).toBe(text);
    expect(ranges[0].end).toBe(1999);
    expect(ranges.every(r => r.end - r.start <= 2000)).toBe(true);
    expect(ranges.slice(1).every((r, i) => r.start === ranges[i].end)).toBe(true);
  });
  it('连前段只扩展练习范围，不更改原文；首段和四段边界安全', () => {
    const units = fixedPracticeUnits('甲。\n乙。\n丙。\n丁。\n戊。', 'paragraph');
    const state: PracticeState = { source: units[2].start, span: 1, mask: 'cue', unit: 'paragraph' };
    const next = connectPrevious(units, state);
    expect(next).toEqual({ ...state, source: units[1].start, span: 2 });
    expect(practiceRange(units, next.source, next.span).ranges).toEqual(units.slice(1, 3));
    expect(connectPrevious(units, { ...state, span: 4 })).toEqual({ ...state, span: 4 });
    expect(connectPrevious(units, { ...state, source: 0 })).toEqual({ ...state, source: 0 });
  });
  it('偏好仅覆盖本书关键设置，连续念诵不隐式改动全局或正文', () => {
    const readingPreference = { ...preferencesFor(defaultSettings, 'reciting'), sentenceMode: true, fontSize: 35, speed: 190 };
    const before = JSON.stringify(defaultSettings);
    expect(effectiveSettings(defaultSettings, { ...sampleBooks[0], readingPreference })).toMatchObject({ fontSize: 35, speed: 190, sentenceMode: false, cursorMode: defaultSettings.cursorMode });
    expect(effectiveSettings(defaultSettings, sampleBooks[1])).toBe(defaultSettings);
    expect(JSON.stringify(defaultSettings)).toBe(before);
  });
  it('旧书状态缺省兼容，坏源位置或模式不能进入存储或备份', () => {
    expect(validateBookState({}, 100)).toEqual({});
    const practice: PracticeState = { source: 3, span: 2, mask: 'hidden', unit: 'paragraph' };
    for (const change of [{ source: -1 }, { source: 101 }, { span: 5 }, { span: 0 }, { mask: 'bad' }, { unit: 'html' }]) expect(() => validateBookState({ practice: { ...practice, ...change } }, 100)).toThrow();
    expect(() => validateBookState({ readingPreference: { ...preferencesFor(defaultSettings), speed: NaN } }, 100)).toThrow();
  });
  it('旧练习不回填遮字字段，自定义间隔只保留1–10范围内的整数', () => {
    const practice: PracticeState = { source: 3, span: 2, mask: 'partial', unit: 'paragraph' };
    expect(validateBookState({ practice }, 100)).toEqual({ practice });
    for (const partialMask of [{ visible: 1, hidden: 1 }, { visible: 2, hidden: 3 }, { visible: 10, hidden: 10 }]) {
      const next = { ...practice, partialMask };
      expect(validateBookState({ practice: next }, 100)).toEqual({ practice: next });
      const units = fixedPracticeUnits('甲。\n乙。\n丙。', 'paragraph');
      expect(connectPrevious(units, { ...next, source: units[1].start }).partialMask).toEqual(partialMask);
    }
    for (const partialMask of [null, [], '2,1', {}, { visible: 2 }, { hidden: 1 }, { visible: 0, hidden: 1 }, { visible: 2, hidden: 0 }, { visible: -1, hidden: 2 }, { visible: 2, hidden: -1 }, { visible: 11, hidden: 1 }, { visible: 1, hidden: 11 }, { visible: 1.5, hidden: 1 }, { visible: 1, hidden: 1.5 }, { visible: NaN, hidden: 1 }, { visible: 1, hidden: Infinity }, { visible: '2', hidden: 1 }]) {
      expect(() => validateBookState({ practice: { ...practice, partialMask } }, 100)).toThrow('遮字间隔无效');
    }
  });
  it('备份完整保留遮字间隔和偏好，旧备份可读、记录差异留独立副本', () => {
    const practice: PracticeState = { source: 3, span: 2, mask: 'partial', unit: 'paragraph', partialMask: { visible: 2, hidden: 3 } };
    const book = { ...sampleBooks[0], practice, readingPreference: preferencesFor(defaultSettings, 'practice') };
    const backup = createBackup([{ book, notes: [] }], defaultSettings), restored = parseBackup(encodeBackup(backup));
    expect(backup.books[0].book.practice).toEqual(practice);
    expect(restored.books[0].book.practice).toEqual(practice);
    expect(restored).toEqual(backup);
    const old = createBackup([{ book: sampleBooks[0], notes: [] }], defaultSettings);
    expect(old.books[0].book.practice).toBeUndefined();
    const { partialMask, ...legacyPractice } = practice;
    const legacy = createBackup([{ book: { ...book, practice: legacyPractice }, notes: [] }], defaultSettings);
    expect(parseBackup(encodeBackup(legacy)).books[0].book.practice).toEqual(legacyPractice);
    expect(planRestore(legacy.books, backup.books).additions).toHaveLength(1);
    expect(planRestore(old.books, backup.books).additions).toHaveLength(1);
    expect(planRestore(backup.books, backup.books).skipped).toBe(1);
    const invalid = structuredClone(backup);
    invalid.books[0].book.practice!.partialMask!.hidden = 0;
    expect(() => parseBackup(JSON.stringify(invalid))).toThrow();
    expect(partialMask).toEqual({ visible: 2, hidden: 3 });
  });
});
