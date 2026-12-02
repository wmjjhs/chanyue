// 版权所有：波哥
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { textLength, validateSettings, type Book, type Settings } from './model';
import { validateTypography } from './typography';
import { sampleBooks } from './samples';
import { changeNotes, validateNotes, validateContents, type NoteChange } from './reading-tools';
import { createBackup, validateBackup, validateLocalEntries, planRestore, type Backup, type RestoreResult, type BackupEntry } from './backup';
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

function parseBook(data: string, id: string): Book {
  const value: unknown = JSON.parse(data);
  if (!value || typeof value !== 'object') throw new Error('书籍数据已损坏。');
  const book = value as Book;
  if (book.id !== id || typeof book.title !== 'string' || typeof book.author !== 'string' ||
    !['TXT', 'WORD', 'PDF'].includes(book.format) || !Array.isArray(book.lines) || !book.lines.length ||
    book.lines.some(line => typeof line !== 'string') || !Number.isFinite(book.createdAt) || !Number.isInteger(book.cover)) {
    throw new Error('书籍数据已损坏。');
  }
  const length = textLength(book.lines), state = validateBookState(book, length);
  bookLengths.set(id, length);
  bookReadingHistory.set(id, { completed: book.completed, ...readingHistoryOf(book) });
  return { ...book, ...state, typography: validateTypography(book.typography, length), contents: validateContents(book.contents, length) };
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

async function writeBook(book: Book) {
  await Filesystem.writeFile({ directory, path: pathFor(book.id), data: JSON.stringify(book), encoding: Encoding.UTF8, recursive: true });
  bookLengths.set(book.id, textLength(book.lines));
  bookReadingHistory.set(book.id, { completed: book.completed, ...readingHistoryOf(book) });
}

async function readLibrary(): Promise<Book[]> {
    try { await Filesystem.mkdir({ directory, path: root, recursive: true }); }
    catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'OS-PLUG-FILE-0010') throw error;
    }
    if (!(await Preferences.get({ key: initializedKey })).value) {
      const existing = new Set((await Filesystem.readdir({ directory, path: root })).files.map(file => file.name));
      for (const book of sampleBooks) {
        if (!existing.has(`${book.id}.json`)) await writeBook(book);
      }
      await Preferences.set({ key: initializedKey, value: 'true' });
    }
    const books: Book[] = [];
    const files = (await Filesystem.readdir({ directory, path: root })).files;
    const names = new Set(files.map(file => file.name));
    for (const file of files) {
      const orphan = /^([a-zA-Z0-9-]{1,120})\.notes\.(?:[0-9]{1,15}\.json|tmp)$/.exec(file.name);
      if (file.type === 'file' && orphan && !names.has(`${orphan[1]}.json`)) {
        try { await Filesystem.deleteFile({ directory, path: `${root}/${file.name}` }); } catch {}
      }
    }
    try {
      const { keys } = await Preferences.keys();
      for (const key of keys) {
        const orphan = /^chanyue-position:([a-zA-Z0-9-]{1,120})$/.exec(key);
        if (orphan && !names.has(`${orphan[1]}.json`)) {
          try { await Preferences.remove({ key }); } catch {}
        }
      }
    } catch {}
    for (const file of files) {
      if (file.type !== 'file' || !/^[a-zA-Z0-9-]{1,120}\.json$/.test(file.name)) continue;
      const id = file.name.slice(0, -5);
      const { data } = await Filesystem.readFile({ directory, path: pathFor(id), encoding: Encoding.UTF8 });
      if (typeof data !== 'string') throw new Error('无法读取本机书籍。');
      const book = parseBook(data, id);
      const saved = (await Preferences.get({ key: positionKey(id) })).value;
      const position: unknown = saved ? JSON.parse(saved) : book;
      books.push(mergePosition(book, position && typeof position === 'object' ? position as Partial<Book> : book));
    }
    return books.sort((a, b) => b.lastReadAt - a.lastReadAt || a.createdAt - b.createdAt);
}

export function loadNativeBooks(): Promise<Book[]> { return serial(readLibrary); }

async function readEntries(): Promise<BackupEntry[]> {
  const entries: BackupEntry[] = [];
  for (const book of await readLibrary()) entries.push({ book, notes: await readNotes(book.id, book.lines.join('\n')) });
  return entries;
}
export function exportNativeBackup(): Promise<Backup> { return serial(async () => createBackup(await readEntries(), await loadNativeSettings())); }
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
      try {
        await Preferences.remove({ key: positionKey(id) });
        const encodedNotes = JSON.stringify(entry.notes), encodedBook = JSON.stringify(book);
        await Filesystem.writeFile({ directory, path: notesPath, data: encodedNotes, encoding: Encoding.UTF8 });
        if ((await Filesystem.readFile({ directory, path: notesPath, encoding: Encoding.UTF8 })).data !== encodedNotes) throw new Error('笔记写入不完整');
        await Filesystem.writeFile({ directory, path: temporary, data: encodedBook, encoding: Encoding.UTF8 });
        if ((await Filesystem.readFile({ directory, path: temporary, encoding: Encoding.UTF8 })).data !== encodedBook) throw new Error('正文写入不完整');
        await Filesystem.rename({ directory, from: temporary, to: pathFor(id) });
        names.add(`${id}.json`); result.added++;
      } catch {
        for (const path of [temporary, notesPath]) { try { await Filesystem.deleteFile({ directory, path }); } catch {} }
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
    const saved = (await Preferences.get({ key: positionKey(book.id) })).value;
    await writeBook({ ...book, ...readingHistoryOf(bookReadingHistory.get(book.id), saved ? JSON.parse(saved) : undefined, book) });
  });
}

export function saveNativePosition(book: Book) {
  const { id, line, offset, character, completed, lastReadAt } = book;
  pathFor(id);
  return serial(async () => {
    const saved = (await Preferences.get({ key: positionKey(id) })).value;
    const previous: Partial<Book> | undefined = saved ? JSON.parse(saved) : undefined;
    const stored = bookReadingHistory.get(id) ?? await readNoteBook(id);
    await Preferences.set({ key: positionKey(id), value: JSON.stringify({ ...previous, line, offset, character, completed, lastReadAt, ...readingHistoryOf(stored, previous, book) }) });
  });
}
export function saveNativeBookState(id: string, change: BookState): Promise<BookState> {
  pathFor(id);
  return serial(async () => {
    const saved = (await Preferences.get({ key: positionKey(id) })).value;
    const previous: Partial<Book> | null = saved ? JSON.parse(saved) : null;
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
    bookLengths.delete(id);
    bookReadingHistory.delete(id);
    const path = pathFor(id);
    const names = new Set((await Filesystem.readdir({ directory, path: root })).files.map(file => file.name));
    await Filesystem.deleteFile({ directory, path });
    for (const name of names) if (name === `${id}.notes.tmp` || new RegExp(`^${id}\\.notes\\.[0-9]{1,15}\\.json$`).test(name)) {
      try { await Filesystem.deleteFile({ directory, path: `${root}/${name}` }); } catch {}
    }
    try { await Preferences.remove({ key: positionKey(id) }); } catch {}
  });
}

async function readNoteBook(id: string) {
  const { data } = await Filesystem.readFile({ directory, path: pathFor(id), encoding: Encoding.UTF8 });
  if (typeof data !== 'string') throw new Error('书籍不可用，请返回书架重试。');
  return parseBook(data, id);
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
  return validateNotes(JSON.parse(data), text);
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

export async function loadNativeSettings(): Promise<Settings> {
  const { value } = await Preferences.get({ key: settingsKey });
  return validateSettings(value ? JSON.parse(value) : null);
}

export function saveNativeSettings(settings: Settings) {
  return serial(() => Preferences.set({ key: settingsKey, value: JSON.stringify(validateSettings(settings)) }));
}
