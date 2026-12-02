// 版权所有：波哥
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from './model';
import { sampleBooks } from './samples';

const state = vi.hoisted(() => ({ files: new Map<string, string>(), preferences: new Map<string, string>(), exists: false, failWrite: false, failRename: false }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Library: 'LIBRARY' }, Encoding: { UTF8: 'utf8' },
  Filesystem: {
    mkdir: vi.fn(async () => {
      if (state.exists) throw { code: 'OS-PLUG-FILE-0010' };
      state.exists = true;
    }),
    readdir: vi.fn(async () => ({ files: [...state.files.keys()].map(path => ({ name: path.split('/').pop(), type: 'file' })) })),
    writeFile: vi.fn(async ({ path, data }) => {
      if (state.failWrite) throw new Error('disk full');
      state.files.set(path, data); return { uri: path };
    }),
    readFile: vi.fn(async ({ path }) => {
      if (!state.files.has(path)) throw new Error('missing');
      return { data: state.files.get(path) };
    }),
    deleteFile: vi.fn(async ({ path }) => { state.files.delete(path); }),
    rename: vi.fn(async ({ from, to }) => {
      if (state.failRename || !state.files.has(from) || state.files.has(to)) throw new Error('rename failed');
      state.files.set(to, state.files.get(from)!); state.files.delete(from);
    }),
  },
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {
  get: vi.fn(async ({ key }) => ({ value: state.preferences.get(key) ?? null })),
  keys: vi.fn(async () => ({ keys: [...state.preferences.keys()] })),
  set: vi.fn(async ({ key, value }) => { state.preferences.set(key, value); }),
  remove: vi.fn(async ({ key }) => { state.preferences.delete(key); }),
} }));
import { deleteNativeBook, loadNativeBooks, loadNativeSettings, saveNativeBook, saveNativePosition, saveNativeSettings, loadNativeNotes, mutateNativeNotes } from './native-storage';
import { noteRevision, type ReadingNote } from './reading-tools';
import { exportNativeBackup, exportReadableNativeBackup, previewNativeRestore, restoreNativeBackup, saveNativeBookState } from './native-storage';
import { preferencesFor, type PracticeState } from './book-state';
import { createBackup } from './backup';
import { Filesystem } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';

beforeEach(() => {
  state.files.clear(); state.preferences.clear(); state.exists = false; state.failWrite = false; state.failRename = false;
  vi.clearAllMocks();
});

describe('原生持久化适配器（模拟插件）', () => {
  it('损坏单书被隔离并报告，不阻断健康书籍或删除原件', async () => {
    const [healthy] = await loadNativeBooks();
    const raw = JSON.stringify({ id: 'broken', title: '坏书', author: '', format: 'TXT', lines: [], createdAt: 1, cover: 1 });
    state.files.set('Chanyue/books/broken.json', raw);
    state.files.set('Chanyue/books/broken.notes.1.json', '[]');
    const warning = vi.fn();
    expect(await loadNativeBooks(warning)).toHaveLength(3);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('broken'));
    expect(state.files.get('Chanyue/books/broken.json')).toBe(raw);
    expect(state.files.has('Chanyue/books/broken.notes.1.json')).toBe(true);
    expect(await loadNativeNotes(healthy.id)).toEqual([]);
    await expect(exportNativeBackup()).rejects.toThrow('完整备份');
    const emergency = await exportReadableNativeBackup();
    expect(emergency.backup.books).toHaveLength(3);
    expect(emergency.warnings.join(' ')).toContain('broken');
    expect(emergency.backup.recovery?.incomplete).toBe(true);
  });
  it('听读位置与阅读/背诵独立，合并重命名与备份完整保留', async () => {
    const [book, other] = await loadNativeBooks();
    const listening = { source: 4, completed: false, rate: 1.5 };
    await Promise.all([saveNativeBookState(book.id, { listening, readingPreference: preferencesFor(defaultSettings, 'listening') }), saveNativePosition({ ...book, character: 12.5 })]);
    await saveNativeBook({ ...book, title: '听读重命名' });
    expect((await loadNativeBooks()).find(b => b.id === book.id)).toMatchObject({ listening, character: 12.5, readingPreference: { mode: 'listening' } });
    expect((await loadNativeBooks()).find(b => b.id === other.id)?.listening).toBeUndefined();
    const backup = await exportNativeBackup();
    await deleteNativeBook(book.id); await restoreNativeBackup(backup);
    expect((await loadNativeBooks()).find(b => b.title === '听读重命名')).toMatchObject({ listening, character: 12.5 });
  });
  it('每书状态与遮字间隔独立保存，旧进度与重命名不覆盖，备份恢复完整往返', async () => {
    const [book, other] = await loadNativeBooks();
    const practice: PracticeState = { source: 5, span: 2, mask: 'hidden', unit: 'paragraph', partialMask: { visible: 2, hidden: 3 } };
    const readingPreference = preferencesFor({ ...defaultSettings, fontSize: 38, speed: 180 }, 'practice');
    await Promise.all([saveNativeBookState(book.id, { practice }), saveNativePosition({ ...book, character: 5.25 }), saveNativeBookState(book.id, { readingPreference })]);
    await saveNativeBook({ ...book, title: '原书重命名' });
    let saved = (await loadNativeBooks()).find(b => b.id === book.id)!;
    expect(saved).toMatchObject({ practice, readingPreference, character: 5.25, title: '原书重命名' });
    expect((await loadNativeBooks()).find(b => b.id === other.id)?.practice).toBeUndefined();
    const backup = await exportNativeBackup();
    expect(backup.books.find(e => e.book.id === book.id)?.book).toMatchObject({ practice, readingPreference });
    await deleteNativeBook(book.id);
    await expect(saveNativeBookState(book.id, { practice })).rejects.toThrow();
    expect(await restoreNativeBackup(backup)).toEqual({ added: 1, skipped: 2, failed: 0 });
    saved = (await loadNativeBooks()).find(b => b.title === '原书重命名')!;
    await saveNativePosition({ ...saved, character: 10.5 });
    expect((await loadNativeBooks()).find(b => b.id === saved.id)).toMatchObject({ practice, readingPreference, character: 10.5 });
    expect(await restoreNativeBackup(await exportNativeBackup())).toEqual({ added: 0, skipped: 3, failed: 0 });
  });
  it('阅读完成后回看与重命名不丢历史、当前位置及遮字设置，备份恢复保留', async () => {
    const [book, other] = await loadNativeBooks();
    const practice: PracticeState = { source: 3, span: 1, mask: 'partial', unit: 'paragraph', partialMask: { visible: 2, hidden: 3 } };
    await saveNativeBookState(book.id, { practice });
    await saveNativePosition({ ...book, character: book.lines.join('\n').length, completed: true });
    await saveNativePosition({ ...book, character: 3.5, line: 0, completed: false, readingFinished: false });
    await saveNativeBookState(book.id, { readingFinished: false });
    await saveNativeBook({ ...book, title: '原生读完回看' });
    const expected = { readingFinished: true, completed: false, character: 3.5, practice };
    expect((await loadNativeBooks()).find(value => value.id === book.id)).toMatchObject(expected);
    expect((await loadNativeBooks()).find(value => value.id === other.id)).not.toHaveProperty('readingFinished');
    const backup = await exportNativeBackup();
    expect(backup.books.find(entry => entry.book.id === book.id)?.book).toMatchObject(expected);
    await deleteNativeBook(book.id); await restoreNativeBackup(backup);
    expect((await loadNativeBooks()).find(value => value.title === '原生读完回看')).toMatchObject(expected);
  });
  it('旧正文及旧轻量位置的完成标记均保留历史，未完成书不回填', async () => {
    const [book] = await loadNativeBooks(), key = `chanyue-position:${book.id}`;
    await saveNativePosition({ ...book, character: 2 });
    expect(JSON.parse(state.preferences.get(key)!)).not.toHaveProperty('readingFinished');
    state.files.set(`Chanyue/books/${book.id}.json`, JSON.stringify({ ...book, completed: true }));
    expect((await loadNativeBooks()).find(value => value.id === book.id)).toMatchObject({ readingFinished: true, completed: false, character: 2 });
    await saveNativePosition({ ...book, character: 4, completed: false });
    expect(JSON.parse(state.preferences.get(key)!)).toMatchObject({ readingFinished: true, completed: false, character: 4 });
    state.files.set(`Chanyue/books/${book.id}.json`, JSON.stringify(book));
    state.preferences.set(key, JSON.stringify({ line: 0, offset: null, completed: true, lastReadAt: 1 }));
    await loadNativeBooks();
    await saveNativePosition({ ...book, character: 0 });
    expect(JSON.parse(state.preferences.get(key)!)).toMatchObject({ readingFinished: true, completed: false, character: 0 });
  });
  it('完成保存失败不产生历史，回看失败不覆盖成功位置，后续重试可用', async () => {
    const [book] = await loadNativeBooks();
    vi.mocked(Preferences.set).mockRejectedValueOnce(new Error('full'));
    await expect(saveNativePosition({ ...book, completed: true })).rejects.toThrow('full');
    expect((await loadNativeBooks()).find(value => value.id === book.id)).not.toHaveProperty('readingFinished');
    await saveNativePosition({ ...book, character: book.lines.join('\n').length, completed: true });
    vi.mocked(Preferences.set).mockRejectedValueOnce(new Error('full'));
    await expect(saveNativePosition({ ...book, character: 3, completed: false })).rejects.toThrow('full');
    expect((await loadNativeBooks()).find(value => value.id === book.id)).toMatchObject({ readingFinished: true, completed: true });
    await saveNativePosition({ ...book, character: 3, completed: false });
    expect((await loadNativeBooks()).find(value => value.id === book.id)).toMatchObject({ readingFinished: true, completed: false, character: 3 });
  });
  it('仅正文保存的完成历史不被旧快照重命名抹掉，进度更新不反复读全书', async () => {
    const [book, other] = await loadNativeBooks();
    await saveNativeBook({ ...book, readingFinished: true });
    await saveNativeBook({ ...book, title: '保留正文历史' });
    expect((await loadNativeBooks()).find(value => value.id === book.id)).toMatchObject({ readingFinished: true, title: '保留正文历史' });
    vi.mocked(Filesystem.readFile).mockClear();
    await saveNativePosition({ ...other, character: 2, readingFinished: true });
    await saveNativePosition({ ...other, character: 1 });
    await saveNativePosition({ ...other, character: 0 });
    expect(Filesystem.readFile).not.toHaveBeenCalled();
    expect((await loadNativeBooks()).find(value => value.id === other.id)).toMatchObject({ readingFinished: true, completed: false, character: 0 });
  });
  it('旧已完成备份恢复后重复恢复不会因新增历史字段产生重复书', async () => {
    const [book] = await loadNativeBooks();
    const backup = createBackup([{ book: { ...book, completed: true }, notes: [] }], defaultSettings);
    expect(backup.books[0].book).not.toHaveProperty('readingFinished');
    await deleteNativeBook(book.id);
    expect(await restoreNativeBackup(backup)).toEqual({ added: 1, skipped: 0, failed: 0 });
    expect((await loadNativeBooks()).find(value => value.title === book.title)).toMatchObject({ completed: true, readingFinished: true });
    expect(await restoreNativeBackup(backup)).toEqual({ added: 0, skipped: 1, failed: 0 });
  });
  it('首次保存每书状态保留正文已有位置及完成标记', async () => {
    const [book] = await loadNativeBooks();
    const complete = { ...book, character: book.lines.join('\n').length, completed: true };
    await saveNativeBook(complete);
    await saveNativeBookState(book.id, { readingPreference: preferencesFor(defaultSettings, 'reciting') });
    expect((await loadNativeBooks()).find(value => value.id === book.id)).toMatchObject({ character: complete.character, completed: true, readingFinished: true });
  });
  it('每书状态写入失败与非法范围不覆盖旧记录，队列仍能重试', async () => {
    const [book] = await loadNativeBooks();
    const practice: PracticeState = { source: 5, span: 1, mask: 'cue', unit: 'paragraph' };
    await saveNativeBookState(book.id, { practice });
    vi.mocked(Preferences.set).mockRejectedValueOnce(new Error('full'));
    await expect(saveNativeBookState(book.id, { practice: { ...practice, source: 10 } })).rejects.toThrow();
    expect((await loadNativeBooks()).find(b => b.id === book.id)?.practice).toEqual(practice);
    await expect(saveNativeBookState(book.id, { practice: { ...practice, source: -1 } })).rejects.toThrow();
    await saveNativeBookState(book.id, { practice: { ...practice, source: 10 } });
    expect((await loadNativeBooks()).find(b => b.id === book.id)?.practice?.source).toBe(10);
  });
  it('备份排在进度写入之后，保留真实小数进度与独立笔记', async () => {
    const [book] = await loadNativeBooks();
    const note: ReadingNote = { id: 'backup-note', kind: 'bookmark', start: 1.5, end: 1.5, quote: '', note: '记住', createdAt: 1, updatedAt: 1 };
    await mutateNativeNotes(book.id, { type: 'put', value: note });
    const saving = saveNativePosition({ ...book, character: 5.25, lastReadAt: 88 });
    const backup = await exportNativeBackup(); await saving;
    expect(backup.books.find(entry => entry.book.id === book.id)).toMatchObject({ book: { character: 5.25, lastReadAt: 88 }, notes: [note] });
    expect(await restoreNativeBackup(backup)).toEqual({ added: 0, skipped: 3, failed: 0 });
  });
  it('恢复不同数据时新增副本且可重复恢复，原正文和笔记不改', async () => {
    const [book] = await loadNativeBooks();
    const original = new Map(state.files);
    const note: ReadingNote = { id: 'backup-note', kind: 'bookmark', start: 1.5, end: 1.5, quote: '', note: '恢复记录', createdAt: 1, updatedAt: 1 };
    const backup = createBackup([{ book: { ...book, character: 5.25 }, notes: [note] }], defaultSettings);
    expect(await restoreNativeBackup(backup)).toEqual({ added: 1, skipped: 0, failed: 0 });
    for (const [key, value] of original) expect(state.files.get(key)).toBe(value);
    const added = (await loadNativeBooks()).find(value => value.id !== book.id && value.character === 5.25)!;
    expect(added).toBeDefined(); expect(await loadNativeNotes(added.id)).toEqual([note]);
    expect(await restoreNativeBackup(backup)).toEqual({ added: 0, skipped: 1, failed: 0 });
    expect(await loadNativeNotes(book.id)).toEqual([]);
  });
  it('恢复提交失败保留旧库，后续重试仍能完成', async () => {
    const [book] = await loadNativeBooks(), original = new Map(state.files);
    const backup = createBackup([{ book: { ...book, title: '新备份' }, notes: [] }], defaultSettings);
    state.failRename = true;
    expect(await restoreNativeBackup(backup)).toEqual({ added: 0, skipped: 0, failed: 1 });
    expect(state.files).toEqual(original);
    state.failRename = false;
    expect(await restoreNativeBackup(backup)).toEqual({ added: 1, skipped: 0, failed: 0 });
  });
  it('逐本提交失败准确报告部分成功，再次恢复跳过已完成项', async () => {
    const [book] = await loadNativeBooks();
    const backup = createBackup([{ book: { ...book, id: 'incoming-1', title: '第一本恢复' }, notes: [] }, { book: { ...book, id: 'incoming-2', title: '第二本恢复' }, notes: [] }], defaultSettings);
    const rename = vi.mocked(Filesystem.rename), implementation = rename.getMockImplementation()!;
    rename.mockImplementationOnce(implementation).mockRejectedValueOnce(new Error('disk error'));
    expect(await restoreNativeBackup(backup)).toEqual({ added: 1, skipped: 0, failed: 1 });
    expect(await loadNativeBooks()).toHaveLength(4);
    expect(await restoreNativeBackup(backup)).toEqual({ added: 1, skipped: 1, failed: 0 });
    expect(await loadNativeBooks()).toHaveLength(5);
  });
  it('恢复回读核验失败时不发布书籍，不生成只有正文没有笔记的副本', async () => {
    const [book] = await loadNativeBooks(), original = new Map(state.files);
    const write = vi.mocked(Filesystem.writeFile), implementation = write.getMockImplementation()!;
    write.mockImplementationOnce(async options => { state.files.set(options.path, 'truncated'); return { uri: options.path }; });
    const backup = createBackup([{ book: { ...book, title: '核验' }, notes: [] }], defaultSettings);
    expect(await restoreNativeBackup(backup)).toEqual({ added: 0, skipped: 0, failed: 1 });
    expect(state.files).toEqual(original);
    write.mockImplementation(implementation);
  });
  it('首次建立书库，重复打开已有目录不会失败', async () => {
    expect(await loadNativeBooks()).toHaveLength(3);
    expect(await loadNativeBooks()).toHaveLength(3);
    expect(Filesystem.writeFile).toHaveBeenCalledTimes(3);
  });
  it('保存正文、轻量进度和重命名后可恢复', async () => {
    await loadNativeBooks();
    const typography = [{ start: 0, end: 2, scale: 2, bold: true, font: 'KaiTi' }, { start: 3, end: 5, scale: 0.75, bold: false, font: 'SimSun' }];
    const book = { ...sampleBooks[0], id: 'import-1', title: '我的书', typography, typographyVersion: 1 as const };
    await saveNativeBook(book);
    vi.mocked(Filesystem.writeFile).mockClear();
    await saveNativePosition({ ...book, line: 2, offset: 0.55, character: 36.375, lastReadAt: 123456 });
    expect(Filesystem.writeFile).not.toHaveBeenCalled();
    await saveNativeBook({ ...book, title: '新书名' });
    expect((await loadNativeBooks()).find(b => b.id === book.id))
      .toMatchObject({ title: '新书名', line: 2, offset: 0.55, character: 36.375, lastReadAt: 123456, typography, typographyVersion: 1 });
  });
  it('删除后不会重新生成示例书', async () => {
    const books = await loadNativeBooks();
    for (const book of books) { await saveNativePosition(book); await deleteNativeBook(book.id); }
    expect(await loadNativeBooks()).toEqual([]);
    expect([...state.preferences.keys()].some(key => key.startsWith('chanyue-position:'))).toBe(false);
  });
  it('原生设置保持12px、30行、停留行、50字窗口与双模式', async () => {
    const settings = { ...defaultSettings, speed: 1600, pageColor: '#123456', fontSize: 12, maxLines: 30, cursorRow: 18, cursorWords: 50, cursorTransparent: true, cursorThickness: 6, cursorColor: '#e5b77b', layoutMode: 'plain' as const };
    for (const cursorMode of ['pointer', 'trail'] as const) {
      for (const ambientSound of ['rain', 'wind', 'stream'] as const) {
        const comfort = { ...settings, cursorMode, ambientSound, ambientEnabled: true, ambientVolume: 0, ambientContinuePaused: false, trailCurrent: 80, trailRecent: 50, trailMinimum: 0, trailFadeLines: 10, trailFadeDuration: 0.8 };
        await saveNativeSettings(comfort);
        expect(await loadNativeSettings()).toEqual(comfort);
      }
    }
  });
  it('磁盘写失败会报告错误，后续队列仍可使用', async () => {
    state.failWrite = true;
    await expect(saveNativeBook(sampleBooks[0])).rejects.toThrow('disk full');
    state.failWrite = false;
    await saveNativeBook(sampleBooks[0]);
    expect(state.files.size).toBe(1);
  });
  it('损坏或越界格式只降级为普通文字，原书和进度仍保留', async () => {
    await loadNativeBooks();
    const book = { ...sampleBooks[0], id: 'invalid-style', character: 5.25, typography: [{ start: -1, end: 999999, scale: 9, bold: true }] };
    await saveNativeBook(book);
    const restored = (await loadNativeBooks()).find(value => value.id === book.id);
    expect(restored).toMatchObject({ lines: book.lines, character: 5.25, typography: [] });
  });
  it('拒绝路径穿越与损坏书籍，不删除原始数据', async () => {
    await expect(saveNativeBook({ ...sampleBooks[0], id: '../invalid' })).rejects.toThrow('无效');
    await loadNativeBooks();
    state.files.set('Chanyue/books/sample-0.json', '{broken');
    const warning = vi.fn();
    expect(await loadNativeBooks(warning)).toHaveLength(2);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('sample-0'));
    expect(state.files.get('Chanyue/books/sample-0.json')).toBe('{broken');
  });
  it('笔记独立保存并串行合并，不被旧书重命名或进度保存覆盖', async () => {
    const [book, other] = await loadNativeBooks();
    const note: ReadingNote = { id: 'note-1', kind: 'bookmark', start: 1.25, end: 1.25, quote: '', note: '稍后再读', createdAt: 1, updatedAt: 1 };
    expect(await loadNativeNotes(book.id)).toEqual([]);
    await Promise.all([mutateNativeNotes(book.id, { type: 'put', value: note }), mutateNativeNotes(book.id, { type: 'put', value: { ...note, id: 'note-2', start: 2, end: 2 } }), saveNativePosition({ ...book, character: 20 })]);
    await saveNativeBook({ ...book, title: '改名' });
    expect(await loadNativeNotes(book.id)).toHaveLength(2);
    expect(await loadNativeNotes(other.id)).toEqual([]);
    expect(await loadNativeBooks()).toHaveLength(3);
    await mutateNativeNotes(book.id, { type: 'remove', id: note.id });
    expect(await loadNativeNotes(book.id)).toHaveLength(1);
    expect([...state.files.keys()].filter(key => key.includes(`${book.id}.notes.`))).toHaveLength(2);
    await deleteNativeBook(book.id);
    expect([...state.files.keys()].filter(key => key.includes(`${book.id}.notes.`))).toEqual([]);
    await expect(mutateNativeNotes(book.id, { type: 'put', value: note })).rejects.toThrow();
  });
  it('写入或提交失败保留上一有效笔记，重试可恢复，路径与原文校验有效', async () => {
    const [book] = await loadNativeBooks();
    const text = book.lines.join('\n');
    const note: ReadingNote = { id: 'note-1', kind: 'excerpt', start: 0, end: 2, quote: text.slice(0, 2), note: '', createdAt: 1, updatedAt: 1 };
    await mutateNativeNotes(book.id, { type: 'put', value: note });
    state.failWrite = true;
    await expect(mutateNativeNotes(book.id, { type: 'put', expected: noteRevision(note), value: { ...note, note: '不能保存' } })).rejects.toThrow();
    state.failWrite = false; state.failRename = true;
    await expect(mutateNativeNotes(book.id, { type: 'put', expected: noteRevision(note), value: { ...note, note: '不能提交' } })).rejects.toThrow();
    expect(await loadNativeNotes(book.id)).toEqual([note]);
    state.failRename = false;
    const [restored] = await mutateNativeNotes(book.id, { type: 'put', expected: noteRevision(note), value: { ...note, note: '恢复' } });
    expect((await loadNativeNotes(book.id))[0].note).toBe('恢复');
    expect(() => loadNativeNotes('../x')).toThrow();
    await expect(mutateNativeNotes(book.id, { type: 'put', expected: noteRevision(restored), value: { ...restored, quote: '伪造' } })).rejects.toThrow('不匹配');
  });
  it('串行操作仍检查记录快照，过期更新或删除不产生新版本', async () => {
    const [book] = await loadNativeBooks();
    const note: ReadingNote = { id: 'note-1', kind: 'bookmark', start: 1, end: 1, quote: '', note: '', createdAt: 1, updatedAt: 1 };
    await mutateNativeNotes(book.id, { type: 'put', value: note });
    const expected = noteRevision(note);
    const results = await Promise.allSettled([
      mutateNativeNotes(book.id, { type: 'put', expected, value: { ...note, note: '先提交' } }),
      mutateNativeNotes(book.id, { type: 'put', expected, value: { ...note, note: '过期草稿' } }),
      mutateNativeNotes(book.id, { type: 'remove', expected, id: note.id }),
    ]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    const [current] = await loadNativeNotes(book.id);
    expect(current.note).toBe('先提交');
    expect([...state.files.keys()].filter(key => key.includes(`${book.id}.notes.`))).toHaveLength(2);
    await mutateNativeNotes(book.id, { type: 'remove', expected: noteRevision(current), id: note.id });
    await expect(mutateNativeNotes(book.id, { type: 'put', expected, value: note })).rejects.toThrow('其他窗口');
    expect(await loadNativeNotes(book.id)).toEqual([]);
  });
  it('正文删除失败时保留原书、笔记及进度，重试删除可完成', async () => {
    const [book] = await loadNativeBooks();
    const note: ReadingNote = { id: 'note-1', kind: 'bookmark', start: 1, end: 1, quote: '', note: '', createdAt: 1, updatedAt: 1 };
    await mutateNativeNotes(book.id, { type: 'put', value: note });
    await saveNativePosition({ ...book, character: 5.25 });
    const files = new Map(state.files), preferences = new Map(state.preferences);
    vi.mocked(Filesystem.deleteFile).mockRejectedValueOnce(new Error('delete failed'));
    await expect(deleteNativeBook(book.id)).rejects.toThrow('delete failed');
    expect(state.files).toEqual(files); expect(state.preferences).toEqual(preferences);
    expect(await loadNativeNotes(book.id)).toEqual([note]);
    await deleteNativeBook(book.id);
    expect((await loadNativeBooks()).some(item => item.id === book.id)).toBe(false);
    expect([...state.files.keys()].some(key => key.includes(`${book.id}.notes.`))).toBe(false);
  });
  it('正文删除后清理失败不阻断书库，加载不再擅自清理孤立笔记及进度', async () => {
    const [book, other] = await loadNativeBooks();
    const note: ReadingNote = { id: 'note-1', kind: 'bookmark', start: 1, end: 1, quote: '', note: '', createdAt: 1, updatedAt: 1 };
    await mutateNativeNotes(book.id, { type: 'put', value: note });
    await mutateNativeNotes(other.id, { type: 'put', value: note });
    await saveNativePosition(book); await saveNativePosition(other);
    const remove = vi.mocked(Filesystem.deleteFile);
    remove.mockImplementationOnce(async ({ path }) => { state.files.delete(path); });
    remove.mockRejectedValueOnce(new Error('note cleanup failed'));
    vi.mocked(Preferences.remove).mockRejectedValueOnce(new Error('position cleanup failed'));
    await expect(deleteNativeBook(book.id)).resolves.toBeUndefined();
    expect(state.files.has(`Chanyue/books/${book.id}.json`)).toBe(false);
    expect(state.files.has(`Chanyue/books/${book.id}.notes.1.json`)).toBe(true);
    expect(state.preferences.has(`chanyue-position:${book.id}`)).toBe(true);
    expect(await loadNativeBooks()).toHaveLength(2);
    expect(state.files.has(`Chanyue/books/${book.id}.notes.1.json`)).toBe(true);
    expect(state.preferences.has(`chanyue-position:${book.id}`)).toBe(true);
    expect(await loadNativeBooks()).toHaveLength(2);
    expect(state.preferences.has(`chanyue-position:${book.id}`)).toBe(true);
    await expect(exportNativeBackup()).rejects.toThrow('孤立');
    expect(await loadNativeNotes(other.id)).toEqual([note]);
    expect(state.preferences.has(`chanyue-position:${other.id}`)).toBe(true);
  });
  it('正文写入先验证临时文件，保留上一份有效书并兼容拒绝覆盖的 rename', async () => {
    const [book] = await loadNativeBooks(), target = `Chanyue/books/${book.id}.json`, original = state.files.get(target);
    vi.mocked(Filesystem.rename).mockClear();
    await saveNativeBook({ ...book, title: '安全重命名' });
    const calls = vi.mocked(Filesystem.rename).mock.calls.map(([value]) => value);
    expect(calls).toHaveLength(2);
    expect(calls[0].from).toBe(target);
    expect(calls[0].to).toContain('.previous.');
    expect(state.files.get(calls[0].to)).toBe(original);
    expect(calls[1].to).toBe(target);
    expect(JSON.parse(state.files.get(target)!).title).toBe('安全重命名');
    await saveNativeBook({ ...book, title: '再次命名' });
    expect([...state.files.keys()].filter(path => path.includes(`${book.id}.previous.`))).toHaveLength(1);
    await deleteNativeBook(book.id);
    expect((await loadNativeBooks()).some(value => value.id === book.id)).toBe(false);
  });
  it('正文临时文件截断时拒绝提交，旧书与笔记逐字保留', async () => {
    const [book] = await loadNativeBooks(), original = new Map(state.files);
    vi.mocked(Filesystem.writeFile).mockImplementationOnce(async options => { state.files.set(options.path, '{truncated'); return { uri: options.path }; });
    await expect(saveNativeBook({ ...book, title: '不会覆盖' })).rejects.toThrow('不完整');
    expect(state.files).toEqual(original);
    expect((await loadNativeBooks())[0].title).toBe(book.title);
  });
  it('正文发布失败立即恢复旧书，回滚也失败时下次读取 previous 并警告', async () => {
    const [book] = await loadNativeBooks(), target = `Chanyue/books/${book.id}.json`, original = state.files.get(target)!;
    const rename = vi.mocked(Filesystem.rename), implementation = rename.getMockImplementation()!;
    rename.mockImplementationOnce(implementation).mockRejectedValueOnce(new Error('commit failed'));
    await expect(saveNativeBook({ ...book, title: '提交失败' })).rejects.toThrow('commit failed');
    expect(state.files.get(target)).toBe(original);
    rename.mockImplementationOnce(implementation).mockRejectedValueOnce(new Error('commit failed')).mockRejectedValueOnce(new Error('rollback failed'));
    await expect(saveNativeBook({ ...book, title: '回滚失败' })).rejects.toThrow('previous');
    expect(state.files.has(target)).toBe(false);
    const warning = vi.fn();
    expect((await loadNativeBooks(warning)).find(value => value.id === book.id)?.title).toBe(book.title);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('上一份有效副本'));
    expect([...state.files.values()]).toContain(original);
  });
  it.each(['publish-failed', 'move-reported-failed'] as const)('回滚目录不可读时不再rename或删除，保留 previous 和临时正文：%s', async failure => {
    const [book] = await loadNativeBooks(), target = `Chanyue/books/${book.id}.json`, original = state.files.get(target)!;
    const rename = vi.mocked(Filesystem.rename), move = rename.getMockImplementation()!;
    const readdir = vi.mocked(Filesystem.readdir), list = readdir.getMockImplementation()!;
    rename.mockClear(); vi.mocked(Filesystem.deleteFile).mockClear();
    readdir.mockImplementationOnce(list).mockRejectedValueOnce(new Error('directory unavailable'));
    if (failure === 'publish-failed') rename.mockImplementationOnce(move).mockRejectedValueOnce(new Error('publish failed'));
    else rename.mockImplementationOnce(async options => { await move(options); throw new Error('late move error'); });
    await expect(saveNativeBook({ ...book, title: '待恢复新正文' })).rejects.toThrow('未再覆盖或清理文件');
    expect(rename).toHaveBeenCalledTimes(failure === 'publish-failed' ? 2 : 1);
    expect(Filesystem.deleteFile).not.toHaveBeenCalled();
    expect(state.files.has(target)).toBe(false);
    expect([...state.files.entries()].find(([path]) => path.includes(`${book.id}.previous.`))?.[1]).toBe(original);
    const temporary = [...state.files.entries()].find(([path]) => path.includes(`${book.id}.write.`));
    expect(JSON.parse(temporary![1]).title).toBe('待恢复新正文');
    const warning = vi.fn();
    expect((await loadNativeBooks(warning)).find(value => value.id === book.id)?.title).toBe(book.title);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('上一份有效副本'));
    expect(state.files.get(temporary![0])).toBe(temporary![1]);
  });
  it('回滚目录未知时不覆盖已发布的损坏目标，旧正文仍留在 previous', async () => {
    const [book] = await loadNativeBooks(), target = `Chanyue/books/${book.id}.json`, original = state.files.get(target)!;
    const rename = vi.mocked(Filesystem.rename), move = rename.getMockImplementation()!;
    const readdir = vi.mocked(Filesystem.readdir), list = readdir.getMockImplementation()!;
    rename.mockClear(); vi.mocked(Filesystem.deleteFile).mockClear();
    readdir.mockImplementationOnce(list).mockRejectedValueOnce(new Error('directory unavailable'));
    rename.mockImplementationOnce(move).mockImplementationOnce(async options => { await move(options); state.files.set(options.to, '{damaged commit'); });
    await expect(saveNativeBook({ ...book, title: '损坏提交' })).rejects.toThrow('目录暂时无法读取');
    expect(rename).toHaveBeenCalledTimes(2);
    expect(Filesystem.deleteFile).not.toHaveBeenCalled();
    expect(state.files.get(target)).toBe('{damaged commit');
    expect([...state.files.entries()].find(([path]) => path.includes(`${book.id}.previous.`))?.[1]).toBe(original);
    expect((await loadNativeBooks()).find(value => value.id === book.id)?.title).toBe(book.title);
    expect(state.files.get(target)).toBe('{damaged commit');
  });
  it.each([false, true])('未移动旧书时目录失败不触碰原路径，也不删除可能唯一的tmp：新书=%s', async newBook => {
    const [book] = await loadNativeBooks(), id = newBook ? 'unpublished-book' : book.id;
    const target = `Chanyue/books/${id}.json`, original = state.files.get(target);
    vi.mocked(Filesystem.rename).mockClear(); vi.mocked(Filesystem.deleteFile).mockClear();
    vi.mocked(Filesystem.readdir).mockRejectedValueOnce(new Error('directory unavailable')).mockRejectedValueOnce(new Error('directory unavailable'));
    await expect(saveNativeBook({ ...book, id, title: '仅临时数据' })).rejects.toThrow('未移动或覆盖原书');
    expect(Filesystem.rename).not.toHaveBeenCalled();
    expect(Filesystem.deleteFile).not.toHaveBeenCalled();
    expect(state.files.get(target)).toBe(original);
    expect([...state.files.keys()].some(path => path.includes(`${id}.previous.`))).toBe(false);
    const temporary = [...state.files.entries()].find(([path]) => path.includes(`${id}.write.`));
    expect(JSON.parse(temporary![1]).title).toBe('仅临时数据');
  });
  it('提交后正文校验失败会保留异常原件并恢复旧书', async () => {
    const [book] = await loadNativeBooks(), target = `Chanyue/books/${book.id}.json`, original = state.files.get(target)!;
    const rename = vi.mocked(Filesystem.rename), implementation = rename.getMockImplementation()!;
    rename.mockImplementationOnce(implementation).mockImplementationOnce(async options => { await implementation(options); state.files.set(options.to, '{broken'); });
    await expect(saveNativeBook({ ...book, title: '损坏提交' })).rejects.toThrow('核验失败');
    expect(state.files.get(target)).toBe(original);
    expect([...state.files.entries()].find(([path]) => path.includes('.damaged.'))?.[1]).toBe('{broken');
    await expect(exportNativeBackup()).rejects.toThrow('异常原始文件');
  });
  it('当前正文坏时恢复旧正文，保留坏文件和笔记并阻止覆盖坏原件', async () => {
    const [book] = await loadNativeBooks(), target = `Chanyue/books/${book.id}.json`;
    await saveNativeBook({ ...book, title: '更新标题' });
    state.files.set(target, '{broken');
    state.files.set(`Chanyue/books/${book.id}.notes.1.json`, '[]');
    const warning = vi.fn(), restored = (await loadNativeBooks(warning)).find(value => value.id === book.id)!;
    expect(restored.title).toBe(book.title);
    expect(warning).toHaveBeenCalled();
    expect(await loadNativeNotes(book.id)).toEqual([]);
    await expect(saveNativeBook({ ...restored, title: '不能覆盖损坏原件' })).rejects.toThrow('未覆盖原文件');
    expect(state.files.get(target)).toBe('{broken');
    expect(state.files.has(`Chanyue/books/${book.id}.notes.1.json`)).toBe(true);
    await expect(exportNativeBackup()).rejects.toThrow('完整备份');
    expect((await exportReadableNativeBackup()).backup.books.find(entry => entry.book.id === book.id)?.book.title).toBe(book.title);
  });
  it('坏位置记录只退回该书正文位置，坏设置回退并允许带警告导出', async () => {
    const [book] = await loadNativeBooks(), key = `chanyue-position:${book.id}`;
    state.preferences.set(key, '{bad position');
    const warning = vi.fn();
    expect((await loadNativeBooks(warning)).find(value => value.id === book.id)?.character).toBe(book.character);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('位置记录损坏'));
    expect(state.preferences.get(key)).toBe('{bad position');
    await expect(exportNativeBackup()).rejects.toThrow('完整备份');
    const readable = await exportReadableNativeBackup();
    expect(readable.backup.books).toHaveLength(3);
    expect(readable.warnings.join(' ')).toContain('位置记录损坏');
    await saveNativePosition({ ...book, character: 3.5 });
    state.preferences.set('chanyue-settings', '{bad settings');
    warning.mockClear();
    expect(await loadNativeSettings(warning)).toEqual(defaultSettings);
    expect(warning).toHaveBeenCalledOnce();
    warning.mockClear();
    expect((await exportNativeBackup(warning)).books).toHaveLength(3);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('默认设置'));
    expect(state.preferences.get('chanyue-settings')).toBe('{bad settings');
  });
  it('应急导出保留健康笔记和全部可读正文，明确缺少哪本损坏笔记', async () => {
    const [book, other] = await loadNativeBooks();
    const note: ReadingNote = { id: 'safe-note', kind: 'bookmark', start: 1, end: 1, quote: '', note: '保留', createdAt: 1, updatedAt: 1 };
    await mutateNativeNotes(other.id, { type: 'put', value: note });
    state.files.set(`Chanyue/books/${book.id}.notes.1.json`, '{bad note');
    await expect(exportNativeBackup()).rejects.toThrow(book.title);
    const result = await exportReadableNativeBackup();
    expect(result.backup.books).toHaveLength(3);
    expect(result.backup.books.find(entry => entry.book.id === other.id)?.notes).toEqual([note]);
    expect(result.backup.books.find(entry => entry.book.id === book.id)?.notes).toEqual([]);
    expect(result.warnings.join(' ')).toContain(book.title);
    expect(state.files.get(`Chanyue/books/${book.id}.notes.1.json`)).toBe('{bad note');
  });
  it('位置插件读取失败时加载回退但后续保存不盲目覆盖位置', async () => {
    const [book] = await loadNativeBooks();
    await saveNativePosition({ ...book, character: 3.5 });
    const original = new Map(state.preferences);
    vi.mocked(Preferences.get).mockRejectedValueOnce(new Error('read unavailable'));
    await expect(saveNativePosition({ ...book, character: 0 })).rejects.toThrow('read unavailable');
    expect(state.preferences).toEqual(original);
  });
  it('恢复 rename 已移动却返回错误时核验已提交内容，不删除其笔记', async () => {
    const [book] = await loadNativeBooks();
    const note: ReadingNote = { id: 'safe-note', kind: 'bookmark', start: 1, end: 1, quote: '', note: '已提交笔记', createdAt: 1, updatedAt: 1 };
    const backup = createBackup([{ book: { ...book, character: 2 }, notes: [note] }], defaultSettings);
    const rename = vi.mocked(Filesystem.rename), implementation = rename.getMockImplementation()!;
    rename.mockImplementationOnce(async options => { await implementation(options); throw new Error('late plugin error'); });
    expect(await restoreNativeBackup(backup)).toEqual({ added: 1, skipped: 0, failed: 0 });
    const copy = (await loadNativeBooks()).find(value => value.restoreSource)!;
    expect(await loadNativeNotes(copy.id)).toEqual([note]);
    expect(await restoreNativeBackup(backup)).toEqual({ added: 0, skipped: 1, failed: 0 });
  });
  it('原生预览准确区分相同与正文冲突，恢复标题来源随备份保留且可重复恢复', async () => {
    const [book] = await loadNativeBooks(), backup = createBackup([{ book: { ...book, character: 2.5 }, notes: [] }], defaultSettings);
    expect(await previewNativeRestore(backup)).toEqual({ added: 0, identical: 0, conflicts: 1 });
    await restoreNativeBackup(backup);
    const copy = (await loadNativeBooks()).find(value => value.restoreSource)!;
    expect(copy.title).toContain('恢复副本');
    expect(copy.restoreSource?.title).toBe(book.title);
    expect(await previewNativeRestore(backup)).toEqual({ added: 0, identical: 1, conflicts: 0 });
    expect(await restoreNativeBackup(backup)).toEqual({ added: 0, skipped: 1, failed: 0 });
    expect((await exportNativeBackup()).books.find(entry => entry.book.id === copy.id)?.book.restoreSource).toEqual(copy.restoreSource);
  });
  it('损坏笔记不会静默覆盖或阻止原书读取', async () => {
    const [book] = await loadNativeBooks();
    const path = `Chanyue/books/${book.id}.notes.1.json`;
    state.files.set(path, '{broken');
    await expect(loadNativeNotes(book.id)).rejects.toThrow();
    expect(await loadNativeBooks()).toHaveLength(3);
    expect(state.files.get(path)).toBe('{broken');
  });
});
