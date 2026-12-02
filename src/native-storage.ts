// 版权所有：波哥
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { textLength, validateSettings, type Book, type Settings } from './model';
import { validateTypography } from './typography';
import { sampleBooks } from './samples';
import { changeNotes, validateNotes, validateContents, type NoteChange } from './reading-tools';
import { createBackup, validateBackup, validateLocalEntries, planRestore, previewRestore, type Backup, type RestoreResult, type BackupEntry } from './backup';
import { makeId } from './model';
import { readingHistoryOf, validateBookState, type BookState } from './book-state';

const directory = Directory.Library;
const root = 'Chanyue/books';
const initializedKey = 'chanyue-native-initialized-v1';
const settingsKey = 'chanyue-settings';
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = queue.then(operation);
  queue = result.catch(() => {});
  return result;
};
const pathFor = (id: string) => {
  if (!/^[a-zA-Z0-9-]{1,120}$/.test(id)) throw new Error('无效的书籍标识。');
  return `${root}/${id}.json`;
};
const positionKey = (id: string) => `chanyue-position:${id}`;
// 正文长度只随导入/替换变化。缓存后听书每句保存位置无需重新读取并解析整本书。
const bookLengths = new Map<string, number>();
const bookReadingHistory = new Map<string, Pick<Book, 'completed' | 'readingFinished'>>();

function parseBook(data: string, id: string, onWarning?: (message: string) => void): Book {
  const value: unknown = JSON.parse(data);
  if (!value || typeof value !== 'object') throw new Error('书籍数据已损坏。');
  const book = value as Book;
  if (book.id !== id || typeof book.title !== 'string' || typeof book.author !== 'string' ||
    !['TXT', 'WORD', 'PDF'].includes(book.format) || !Array.isArray(book.lines) || !book.lines.length ||
    book.lines.some(line => typeof line !== 'string') || !Number.isFinite(book.createdAt) || !Number.isInteger(book.cover)) {
    throw new Error('书籍数据已损坏。');
  }
  const length = textLength(book.lines), state = validateBookState(book, length);
  const typography = validateTypography(book.typography, length), contents = validateContents(book.contents, length);
  if (JSON.stringify(book.typography ?? []) !== JSON.stringify(typography) || JSON.stringify(book.contents ?? []) !== JSON.stringify(contents)) {
    onWarning?.(`《${book.title}》的格式或目录异常，已降级为可读取内容；异常格式未包含，原文件保留。`);
  }
  return { ...book, ...state, typography, contents };
}

function mergePosition(book: Book, position: Partial<Book>): Book {
  return {
    ...book,
    ...validateBookState({ ...book, ...position }, textLength(book.lines)),
    ...readingHistoryOf(book, position),
    line: Number.isInteger(position.line) ? Math.max(0, Math.min(book.lines.length - 1, position.line!)) : 0,
    offset: typeof position.offset === 'number' && Number.isFinite(position.offset) ? Math.max(0, Math.min(1, position.offset)) : null,
    character: typeof position.character === 'number' && Number.isFinite(position.character) ? Math.max(0, position.character) : undefined,
    completed: position.completed === true,
    lastReadAt: typeof position.lastReadAt === 'number' && Number.isFinite(position.lastReadAt) ? position.lastReadAt : 0,
  };
}

type Warning = (message: string) => void;
const rememberBook = (book: Book) => {
  bookLengths.set(book.id, textLength(book.lines));
  bookReadingHistory.set(book.id, { completed: book.completed, ...readingHistoryOf(book) });
};
const previousPattern = /^([a-zA-Z0-9-]{1,120})\.previous\.([0-9]+)\.[a-zA-Z0-9-]+\.json$/;
async function fileNames() {
  return (await Filesystem.readdir({ directory, path: root })).files.filter(file => file.type === 'file').map(file => file.name);
}
async function readBody(path: string, id: string, onWarning?: Warning) {
  const { data } = await Filesystem.readFile({ directory, path, encoding: Encoding.UTF8 });
  if (typeof data !== 'string') throw new Error('无法读取本机书籍。');
  return parseBook(data, id, onWarning);
}
async function readRecoverableBook(id: string, onWarning?: Warning): Promise<Book> {
  try { return await readBody(pathFor(id), id, onWarning); }
  catch {
    const versions = (await fileNames()).filter(name => previousPattern.exec(name)?.[1] === id)
      .sort((a, b) => Number(previousPattern.exec(b)![2]) - Number(previousPattern.exec(a)![2]));
    for (const name of versions) {
      try {
        const book = await readBody(`${root}/${name}`, id, onWarning);
        onWarning?.(`《${book.title}》正文异常，已读取上一份有效副本；最新改动可能未包含。原文件保留，可重新导入或导出应用原始数据。`);
        return book;
      } catch { /* 继续尝试较早的副本，绝不删除异常原件。 */ }
    }
    throw new Error(`书籍 ${id} 无法读取，已跳过；原文件和笔记保留，可重新导入或导出应用原始数据。`);
  }
}
async function readPosition(id: string, onWarning?: Warning, strictIO = false): Promise<Partial<Book> | undefined> {
  let saved: string | null;
  try { saved = (await Preferences.get({ key: positionKey(id) })).value; }
  catch (error) {
    if (strictIO) throw error;
    onWarning?.(`书籍 ${id} 的独立位置暂时无法读取，已使用正文内位置；原记录保留。`);
    return undefined;
  }
  try {
    if (!saved) return undefined;
    const value: unknown = JSON.parse(saved);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid position');
    const position = value as Partial<Book>;
    if ((position.line !== undefined && (!Number.isInteger(position.line) || position.line < 0)) ||
      (position.offset !== undefined && position.offset !== null && (typeof position.offset !== 'number' || !Number.isFinite(position.offset) || position.offset < 0 || position.offset > 1)) ||
      (position.character !== undefined && (typeof position.character !== 'number' || !Number.isFinite(position.character) || position.character < 0 || position.character > (bookLengths.get(id) ?? Number.MAX_SAFE_INTEGER))) ||
      (position.completed !== undefined && typeof position.completed !== 'boolean') ||
      (position.lastReadAt !== undefined && (typeof position.lastReadAt !== 'number' || !Number.isFinite(position.lastReadAt) || position.lastReadAt < 0))) throw new Error('invalid position');
    validateBookState(position, bookLengths.get(id) ?? Number.MAX_SAFE_INTEGER);
    return position;
  } catch {
    onWarning?.(`书籍 ${id} 的独立位置记录损坏，已使用正文内的上次位置；原记录未删除。`);
    return undefined;
  }
}
async function writeBook(book: Book) {
  const target = pathFor(book.id), temporary = `${root}/${book.id}.write.${makeId()}.tmp`, encoded = JSON.stringify(book);
  const previous = `${root}/${book.id}.previous.${Date.now()}.${makeId()}.json`;
  let moved = false, moveAttempted = false, preserveTemporary = false;
  try {
    await Filesystem.writeFile({ directory, path: temporary, data: encoded, encoding: Encoding.UTF8, recursive: true });
    if ((await Filesystem.readFile({ directory, path: temporary, encoding: Encoding.UTF8 })).data !== encoded) throw new Error('正文写入不完整，原书未修改。');
    parseBook(encoded, book.id);
    const names = await fileNames();
    if (names.includes(`${book.id}.json`)) {
      // 不覆盖损坏原件：先由用户导出原始数据或使用备份恢复为新书。
      try { await readBody(target, book.id); }
      catch { throw new Error('原书正文异常，未覆盖原文件。请先导出可读取备份，再重新导入为新书。'); }
      moveAttempted = true;
      await Filesystem.rename({ directory, from: target, to: previous });
      moved = true;
    }
    // 目标此时不存在，不依赖 iOS/Android 对 rename 覆盖已有文件的不同行为。
    await Filesystem.rename({ directory, from: temporary, to: target });
    if ((await Filesystem.readFile({ directory, path: target, encoding: Encoding.UTF8 })).data !== encoded) throw new Error('正文提交核验失败。');
    rememberBook(book);
    if (moved) for (const name of names.filter(name => previousPattern.exec(name)?.[1] === book.id)) {
      try { await readBody(`${root}/${name}`, book.id); await Filesystem.deleteFile({ directory, path: `${root}/${name}` }); } catch {}
    }
  } catch (error) {
    const names = await fileNames().catch(() => null);
    if (names === null) {
      // 目录未知不是空目录：不可假设 target 不存在，更不能用跨平台 rename 覆盖它。
      // 插件也可能移动成功后才报错，因此保留全部残余，包括可能唯一的临时正文。
      preserveTemporary = true;
      throw new Error(moveAttempted
        ? '保存未完成且目录暂时无法读取，未再覆盖或清理文件。旧书可能在原路径或 previous 副本中，临时正文也保持原样；请重开恢复读取，勿清理应用数据。'
        : '保存未完成且目录暂时无法读取，未移动或覆盖原书；原路径与临时正文保持原样。请重试或重开，勿清理应用数据。');
    }
    if (moved || names.includes(previous.slice(root.length + 1))) {
      try {
        if (names.includes(`${book.id}.json`)) await Filesystem.rename({ directory, from: target, to: `${root}/${book.id}.damaged.${makeId()}.json` });
        await Filesystem.rename({ directory, from: previous, to: target });
      } catch {
        throw new Error('保存未完成，旧书保留在 previous 副本中；重开可恢复读取，请勿清理应用数据。');
      }
    }
    throw error;
  } finally {
    if (!preserveTemporary) {
      try { await Filesystem.deleteFile({ directory, path: temporary }); } catch {}
    }
  }
}

async function readLibrary(onWarning?: Warning): Promise<Book[]> {
  try { await Filesystem.mkdir({ directory, path: root, recursive: true }); }
  catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'OS-PLUG-FILE-0010') throw error;
  }
  if (!(await Preferences.get({ key: initializedKey })).value) {
    const existing = await fileNames();
    for (const book of sampleBooks) {
      if (!existing.some(name => name === `${book.id}.json` || previousPattern.exec(name)?.[1] === book.id)) await writeBook(book);
    }
    await Preferences.set({ key: initializedKey, value: 'true' });
  }
  const books: Book[] = [], names = await fileNames();
  const ids = new Set(names.flatMap(name => /^[a-zA-Z0-9-]{1,120}\.json$/.test(name) ? [name.slice(0, -5)] : previousPattern.exec(name)?.[1] ? [previousPattern.exec(name)![1]] : []));
  // 加载不清理孤立笔记或位置；正文可能只是暂时损坏或处于可恢复的提交中。
  for (const id of ids) {
    try {
      const book = await readRecoverableBook(id, onWarning);
      rememberBook(book);
      const position = await readPosition(id, onWarning);
      try { books.push(mergePosition(book, position ? { ...book, ...position } : book)); }
      catch {
        onWarning?.(`书籍 ${id} 的位置状态损坏，已退回正文内位置，原记录保留。`);
        books.push(mergePosition(book, book));
      }
    } catch (error) { onWarning?.(error instanceof Error ? error.message : `书籍 ${id} 无法读取，原文件保留。`); }
  }
  return books.sort((a, b) => b.lastReadAt - a.lastReadAt || a.createdAt - b.createdAt);
}

export function loadNativeBooks(onWarning?: Warning): Promise<Book[]> { return serial(() => readLibrary(onWarning)); }

async function readEntries(readable = false, warnings: string[] = []): Promise<BackupEntry[]> {
  const entries: BackupEntry[] = [], books = await readLibrary(message => warnings.push(message));
  const ids = new Set(books.map(book => book.id));
  for (const name of await fileNames()) {
    const orphan = /^([a-zA-Z0-9-]{1,120})\.notes\.(?:[0-9]+\.json|tmp)$/.exec(name);
    if (orphan && !ids.has(orphan[1])) warnings.push(`未包含书籍 ${orphan[1]} 的孤立笔记 ${name}，原文件保留。`);
    if (/\.damaged\./.test(name)) warnings.push(`未包含异常原始文件 ${name}，原文件保留。`);
  }
  for (const key of (await Preferences.keys()).keys) {
    const match = /^chanyue-position:([a-zA-Z0-9-]{1,120})$/.exec(key);
    if (match && !ids.has(match[1])) warnings.push(`未包含书籍 ${match[1]} 的孤立位置记录，原记录保留。`);
  }
  for (const book of books) {
    let notes: BackupEntry['notes'] = [];
    try { notes = await readNotes(book.id, book.lines.join('\n')); }
    catch { warnings.push(`《${book.title}》的笔记损坏，未包含该书笔记；正文仍可导出，原笔记保留。`); }
    try { entries.push(...validateLocalEntries([{ book, notes }])); }
    catch { warnings.push(`《${book.title}》不符合备份格式，未包含该书及其笔记，原记录保留。`); }
  }
  if (!readable && warnings.length) throw new Error(`无法生成完整备份或恢复预览：${warnings.join(' ')} 请明确选择“仅导出已保存的可读取数据”进行应急备份。`);
  return entries;
}
export function exportNativeBackup(onWarning?: Warning): Promise<Backup> { return serial(async () => createBackup(await readEntries(), await loadNativeSettings(onWarning))); }
export function exportReadableNativeBackup(): Promise<{ backup: Backup; warnings: string[] }> {
  return serial(async () => {
    const warnings = ['仅包含本机已成功保存且可读取的数据；未保存的编辑、失败或尚未完成的写入不包含，无法从持久化记录判断这些改动的具体内容。'];
    const entries = await readEntries(true, warnings), settings = await loadNativeSettings(message => warnings.push(message));
    return { backup: { ...createBackup(entries, settings), recovery: { incomplete: true as const, warnings } }, warnings };
  });
}
export function previewNativeRestore(backup: Backup) { return serial(async () => previewRestore(validateLocalEntries(await readEntries()), validateLocalEntries(backup.books.map(entry => ({ ...entry, book: { ...entry.book, ...readingHistoryOf(entry.book) } }))))); }
export function restoreNativeBackup(value: Backup): Promise<RestoreResult> {
  const backup = validateBackup(value);
  return serial(async () => {
    const current = validateLocalEntries(await readEntries()), { additions, skipped } = planRestore(current, validateLocalEntries(backup.books.map(entry => ({ ...entry, book: { ...entry.book, ...readingHistoryOf(entry.book) } }))));
    const result = { added: 0, skipped, failed: 0 };
    const names = new Set((await Filesystem.readdir({ directory, path: root })).files.map(file => file.name));
    for (const entry of additions) {
      let id = makeId();
      while ([...names].some(name => name.startsWith(id + '.'))) id = makeId();
      const book = { ...entry.book, id }, temporary = `${root}/${id}.restore.tmp`, notesPath = `${root}/${id}.notes.1.json`;
      const encodedNotes = JSON.stringify(entry.notes), encodedBook = JSON.stringify(book);
      try {
        await Preferences.remove({ key: positionKey(id) });
        await Filesystem.writeFile({ directory, path: notesPath, data: encodedNotes, encoding: Encoding.UTF8 });
        if ((await Filesystem.readFile({ directory, path: notesPath, encoding: Encoding.UTF8 })).data !== encodedNotes) throw new Error('笔记写入不完整');
        await Filesystem.writeFile({ directory, path: temporary, data: encodedBook, encoding: Encoding.UTF8 });
        if ((await Filesystem.readFile({ directory, path: temporary, encoding: Encoding.UTF8 })).data !== encodedBook) throw new Error('正文写入不完整');
        await Filesystem.rename({ directory, from: temporary, to: pathFor(id) });
        if ((await Filesystem.readFile({ directory, path: pathFor(id), encoding: Encoding.UTF8 })).data !== encodedBook) throw new Error('正文提交核验失败');
        names.add(`${id}.json`); result.added++;
      } catch {
        // 部分插件可能已移动文件但仍返回错误，不能删除已发布书籍的笔记。
        const published = await fileNames().then(values => values.includes(`${id}.json`)).catch(() => true);
        if (published) {
          try {
            if ((await Filesystem.readFile({ directory, path: pathFor(id), encoding: Encoding.UTF8 })).data === encodedBook &&
              (await Filesystem.readFile({ directory, path: notesPath, encoding: Encoding.UTF8 })).data === encodedNotes) {
              names.add(`${id}.json`); result.added++; continue;
            }
          } catch {}
        } else for (const path of [temporary, notesPath]) { try { await Filesystem.deleteFile({ directory, path }); } catch {} }
        result.failed = additions.length - result.added;
        break;
      }
    }
    return result;
  });
}

export function saveNativeBook(book: Book) {
  return serial(async () => {
    pathFor(book.id);
    const saved = await readPosition(book.id, undefined, true);
    await writeBook({ ...book, ...readingHistoryOf(bookReadingHistory.get(book.id), saved, book) });
  });
}

export function saveNativePosition(book: Book) {
  const { id, line, offset, character, completed, lastReadAt } = book;
  pathFor(id);
  return serial(async () => {
    const previous = await readPosition(id, undefined, true);
    const stored = bookReadingHistory.get(id) ?? await readNoteBook(id);
    await Preferences.set({ key: positionKey(id), value: JSON.stringify({ ...previous, line, offset, character, completed, lastReadAt, ...readingHistoryOf(stored, previous, book) }) });
  });
}
export function saveNativeBookState(id: string, change: BookState): Promise<BookState> {
  pathFor(id);
  return serial(async () => {
    const previous = await readPosition(id, undefined, true) ?? null;
    // 已有位置记录时不再读整本正文：听书每句都要保存一次，读大书会在句间造成明显等待。
    const book = previous !== null && bookLengths.has(id) ? null : await readNoteBook(id);
    const length = bookLengths.get(id) ?? (book ? textLength(book.lines) : 0);
    const base = book ?? previous ?? {};
    const state = { ...validateBookState({ ...base, ...(previous ?? {}) }, length), ...validateBookState(change, length), ...readingHistoryOf(bookReadingHistory.get(id), previous ?? undefined, change) };
    const position = previous ?? (book ? { line: book.line, offset: book.offset, character: book.character, completed: book.completed, lastReadAt: book.lastReadAt } : {});
    await Preferences.set({ key: positionKey(id), value: JSON.stringify({ ...position, ...state }) });
    return state;
  });
}

export function deleteNativeBook(id: string) {
  return serial(async () => {
    const path = pathFor(id);
    const names = new Set(await fileNames());
    // 仅显式删除书籍时移除恢复副本，避免下次打开将用户已删的书恢复出来。
    for (const name of names) if (previousPattern.exec(name)?.[1] === id) await Filesystem.deleteFile({ directory, path: `${root}/${name}` });
    if (names.has(`${id}.json`)) await Filesystem.deleteFile({ directory, path });
    bookLengths.delete(id);
    bookReadingHistory.delete(id);
    for (const name of names) if (name === `${id}.notes.tmp` || new RegExp(`^${id}\\.notes\\.[0-9]{1,15}\\.json$`).test(name)) {
      try { await Filesystem.deleteFile({ directory, path: `${root}/${name}` }); } catch {}
    }
    try { await Preferences.remove({ key: positionKey(id) }); } catch {}
  });
}

async function readNoteBook(id: string) {
  const book = await readRecoverableBook(id);
  rememberBook(book);
  return book;
}
async function noteVersions(id: string) {
  const pattern = new RegExp(`^${id}\\.notes\\.([0-9]{1,15})\\.json$`);
  return (await Filesystem.readdir({ directory, path: root })).files.flatMap(file => {
    const match = pattern.exec(file.name);
    return match ? [{ name: file.name, sequence: Number(match[1]) }] : [];
  }).sort((a, b) => b.sequence - a.sequence);
}
async function readNotes(id: string, text: string) {
  const versions = await noteVersions(id);
  if (!versions.length) return [];
  const { data } = await Filesystem.readFile({ directory, path: `${root}/${versions[0].name}`, encoding: Encoding.UTF8 });
  if (typeof data !== 'string' || data.length > 1_500_000) throw new Error('笔记无法读取，原记录未修改。');
  const parsed: unknown = JSON.parse(data);
  if (!Array.isArray(parsed)) throw new Error('笔记无法读取，原记录未修改。');
  return validateNotes(parsed, text);
}
export function loadNativeNotes(id: string) {
  pathFor(id);
  return serial(async () => { const book = await readNoteBook(id); return readNotes(id, book.lines.join('\n')); });
}
export function mutateNativeNotes(id: string, change: NoteChange) {
  pathFor(id);
  return serial(async () => {
    const book = await readNoteBook(id), text = book.lines.join('\n');
    const notes = changeNotes(await readNotes(id, text), change, text);
    const versions = await noteVersions(id), sequence = (versions[0]?.sequence ?? 0) + 1;
    if (sequence >= 1e15) throw new Error('笔记版本异常，原记录未修改。');
    const from = `${root}/${id}.notes.tmp`, to = `${root}/${id}.notes.${sequence}.json`, encoded = JSON.stringify(notes);
    await Filesystem.writeFile({ directory, path: from, data: encoded, encoding: Encoding.UTF8 });
    const check = await Filesystem.readFile({ directory, path: from, encoding: Encoding.UTF8 });
    if (check.data !== encoded) throw new Error('笔记写入不完整，原记录未修改。');
    await Filesystem.rename({ directory, from, to });
    for (const old of versions.slice(1)) {
      try { await Filesystem.deleteFile({ directory, path: `${root}/${old.name}` }); } catch {}
    }
    return notes;
  });
}

export async function loadNativeSettings(onWarning?: Warning): Promise<Settings> {
  try {
    const { value } = await Preferences.get({ key: settingsKey });
    const parsed: unknown = value ? JSON.parse(value) : null;
    if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error('invalid settings');
    return validateSettings(parsed);
  } catch {
    onWarning?.('阅读设置无法读取，已暂用默认设置；原设置记录未删除。');
    return validateSettings(null);
  }
}

export function saveNativeSettings(settings: Settings) {
  return serial(() => Preferences.set({ key: settingsKey, value: JSON.stringify(validateSettings(settings)) }));
}
