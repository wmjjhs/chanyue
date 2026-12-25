// 版权所有：波哥
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Book, Settings } from './model';
import { defaultSettings, textLength, validateSettings } from './model';
import { validateTypography } from './typography';
import { sampleBooks } from './samples';
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { deleteNativeBook, loadNativeBooks, loadNativeSettings, saveNativeBook, saveNativePosition, saveNativeSettings, loadNativeNotes, mutateNativeNotes } from './native-storage';
import { changeNotes, validateNotes, validateContents, type ReadingNote, type NoteChange } from './reading-tools';
import { createBackup, validateBackup, validateLocalEntries, planRestore, previewRestore, type Backup, type BackupEntry, type RestoreResult, type RestorePreview } from './backup';
import { exportNativeBackup, exportReadableNativeBackup, previewNativeRestore, restoreNativeBackup, saveNativeBookState } from './native-storage';
import { readingHistoryOf, validateBookState, type BookState } from './book-state';

type Position = Pick<Book, 'id' | 'line' | 'offset' | 'character' | 'completed' | 'lastReadAt'> & BookState;
interface LibraryDB extends DBSchema {
  books: { key: string; value: Book };
  positions: { key: string; value: Position };
  meta: { key: string; value: boolean };
  notes: { key: string; value: ReadingNote[] };
}
let connection: Promise<IDBPDatabase<LibraryDB>> | undefined;
const database = () => connection ??= openDB<LibraryDB>('chanyue-library', 3, {
  upgrade(db) {
    if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    if (!db.objectStoreNames.contains('positions')) db.createObjectStore('positions', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes');
  },
  terminated() { connection = undefined; },
  blocking() { void connection?.then(db => db.close()); connection = undefined; },
}).catch(error => { connection = undefined; throw error; });

export async function loadBooks(onWarning?: (message: string) => void): Promise<Book[]> {
  if (Capacitor.isNativePlatform()) return loadNativeBooks(onWarning);
  const db = await database();
  const tx = db.transaction(['books', 'meta', 'positions'], 'readwrite');
  if (!(await tx.objectStore('meta').get('initialized'))) {
    for (const book of sampleBooks) await tx.objectStore('books').put(book);
    await tx.objectStore('meta').put(true, 'initialized');
  }
  const books = await tx.objectStore('books').getAll();
  const positions = new Map((await tx.objectStore('positions').getAll()).map(position => [position.id, position]));
  await tx.done;
  return books.map(book => ({ ...book, typography: validateTypography(book.typography, textLength(book.lines)), contents: validateContents(book.contents, textLength(book.lines)), ...positions.get(book.id), ...validateBookState({ ...book, ...positions.get(book.id) }, textLength(book.lines)), ...readingHistoryOf(book, positions.get(book.id)) }))
    .sort((a, b) => b.lastReadAt - a.lastReadAt || a.createdAt - b.createdAt);
}

export async function saveBook(book: Book) {
  if (Capacitor.isNativePlatform()) return saveNativeBook(book);
  const db = await database(), tx = db.transaction(['books', 'positions'], 'readwrite');
  try {
    const stored = await tx.objectStore('books').get(book.id), previous = await tx.objectStore('positions').get(book.id);
    await tx.objectStore('books').put({ ...book, ...readingHistoryOf(stored, previous, book) });
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch {}
    await tx.done.catch(() => {}); throw error;
  }
}

export async function savePosition(book: Book) {
  if (Capacitor.isNativePlatform()) return saveNativePosition(book);
  const { id, line, offset, character, completed, lastReadAt } = book;
  const db = await database();
  const tx = db.transaction(['books', 'positions'], 'readwrite');
  try {
    const stored = await tx.objectStore('books').get(id);
    if (stored) {
      const previous = await tx.objectStore('positions').get(id);
      await tx.objectStore('positions').put({ ...previous, id, line, offset, character, completed, lastReadAt, ...readingHistoryOf(stored, previous, book) });
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch {}
    await tx.done.catch(() => {}); throw error;
  }
}

export async function saveBookState(id: string, change: BookState): Promise<BookState> {
  if (Capacitor.isNativePlatform()) return saveNativeBookState(id, change);
  const db = await database(), tx = db.transaction(['books', 'positions'], 'readwrite');
  try {
    const book = await tx.objectStore('books').get(id);
    if (!book) throw new Error('书籍已删除，使用记录未保存。');
    const previous = await tx.objectStore('positions').get(id) ?? { id, line: book.line, offset: book.offset, character: book.character, completed: book.completed, lastReadAt: book.lastReadAt };
    const state = { ...validateBookState({ ...book, ...previous }, textLength(book.lines)), ...validateBookState(change, textLength(book.lines)), ...readingHistoryOf(book, previous, change) };
    await tx.objectStore('positions').put({ ...previous, ...state });
    await tx.done; return state;
  } catch (error) {
    try { tx.abort(); } catch {}
    await tx.done.catch(() => {}); throw error;
  }
}

export async function deleteBook(id: string) {
  if (Capacitor.isNativePlatform()) return deleteNativeBook(id);
  const db = await database();
  const tx = db.transaction(['books', 'positions', 'notes'], 'readwrite');
  await tx.objectStore('books').delete(id);
  await tx.objectStore('positions').delete(id);
  await tx.objectStore('notes').delete(id);
  await tx.done;
}

export async function loadNotes(id: string): Promise<ReadingNote[]> {
  if (Capacitor.isNativePlatform()) return loadNativeNotes(id);
  const db = await database(), tx = db.transaction(['books', 'notes'], 'readonly');
  const book = await tx.objectStore('books').get(id);
  const value = await tx.objectStore('notes').get(id);
  await tx.done;
  if (!book) throw new Error('书籍已不存在，请返回书架。');
  return validateNotes(value, book.lines.join('\n'));
}
export async function mutateNotes(id: string, change: NoteChange): Promise<ReadingNote[]> {
  if (Capacitor.isNativePlatform()) return mutateNativeNotes(id, change);
  const db = await database(), tx = db.transaction(['books', 'notes'], 'readwrite');
  try {
    const book = await tx.objectStore('books').get(id);
    if (!book) throw new Error('书籍已不存在，请返回书架。');
    const next = changeNotes(await tx.objectStore('notes').get(id), change, book.lines.join('\n'));
    await tx.objectStore('notes').put(next, id);
    await tx.done;
    return next;
  } catch (error) {
    try { tx.abort(); } catch {}
    await tx.done.catch(() => {});
    throw error;
  }
}

export async function loadSettings(onWarning?: (message: string) => void): Promise<Settings> {
  if (Capacitor.isNativePlatform()) return loadNativeSettings(onWarning);
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('chanyue-settings') ?? 'null');
    if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error('invalid settings');
    return validateSettings(parsed);
  } catch {
    onWarning?.('阅读设置无法读取，已暂用默认设置；原设置记录未删除。');
    return { ...defaultSettings };
  }
}

async function readWebEntries(readable = false, warnings: string[] = []): Promise<BackupEntry[]> {
  const db = await database(), tx = db.transaction(['books', 'positions', 'notes'], 'readonly');
  const [books, bookKeys, positions, positionKeys, notes, noteKeys] = await Promise.all([tx.objectStore('books').getAll(), tx.objectStore('books').getAllKeys(), tx.objectStore('positions').getAll(), tx.objectStore('positions').getAllKeys(), tx.objectStore('notes').getAll(), tx.objectStore('notes').getAllKeys()]);
  await tx.done;
  const progress = new Map(positionKeys.map((key, index) => [key, positions[index]])), records = new Map(noteKeys.map((key, index) => [key, notes[index]]));
  const entries: BackupEntry[] = [], included = new Set<string>();
  for (let index = 0; index < books.length; index++) {
    const stored = books[index], id = bookKeys[index];
    let book: Book;
    try { book = validateLocalEntries([{ book: stored, notes: [] }])[0].book; }
    catch { warnings.push(`书籍 ${id} 损坏，未包含该书及其笔记，原记录保留。`); continue; }
    const position = progress.get(id);
    if (progress.has(id)) {
      try {
        if (!position || typeof position !== 'object' || Array.isArray(position) || position.id !== id) throw new Error('invalid position');
        book = validateLocalEntries([{ book: { ...book, ...position, ...readingHistoryOf(book, position) }, notes: [] }])[0].book;
      } catch { warnings.push(`《${book.title}》的独立位置记录损坏，未包含该记录，已退回正文内位置。`); }
    } else book = { ...book, ...readingHistoryOf(book) };
    let bookNotes: ReadingNote[] = [];
    try {
      if (records.has(id) && !Array.isArray(records.get(id))) throw new Error('invalid notes');
      bookNotes = validateNotes(records.get(id) ?? [], book.lines.join('\n'));
    }
    catch { warnings.push(`《${book.title}》的笔记损坏，未包含该书笔记；正文仍可导出，原记录保留。`); }
    entries.push({ book, notes: bookNotes }); included.add(id);
  }
  for (const id of noteKeys) if (!included.has(id)) warnings.push(`未包含书籍 ${id} 的孤立或不可读取笔记，原记录保留。`);
  for (const id of positionKeys) if (!included.has(id)) warnings.push(`未包含书籍 ${id} 的孤立位置记录，原记录保留。`);
  if (!readable && warnings.length) throw new Error(`无法生成完整备份或恢复预览：${warnings.join(' ')} 请明确选择“仅导出已保存的可读取数据”。`);
  return entries;
}
export async function exportBackup(onWarning?: (message: string) => void): Promise<Backup> {
  if (Capacitor.isNativePlatform()) return exportNativeBackup(onWarning);
  return createBackup(await readWebEntries(), await loadSettings(onWarning));
}
export async function exportReadableBackup(): Promise<{ backup: Backup; warnings: string[] }> {
  if (Capacitor.isNativePlatform()) return exportReadableNativeBackup();
  const warnings = ['仅包含本机已成功保存且可读取的数据；未保存的编辑、失败或尚未完成的写入不包含，无法从持久化记录判断这些改动的具体内容。'];
  const entries = await readWebEntries(true, warnings), settings = await loadSettings(message => warnings.push(message));
  return { backup: { ...createBackup(entries, settings), recovery: { incomplete: true, warnings } }, warnings };
}
export async function previewBackupRestore(value: Backup): Promise<RestorePreview> {
  const backup = validateBackup(value);
  if (Capacitor.isNativePlatform()) return previewNativeRestore(backup);
  return previewRestore(validateLocalEntries(await readWebEntries()), validateLocalEntries(backup.books.map(entry => ({ ...entry, book: { ...entry.book, ...readingHistoryOf(entry.book) } }))));
}

export type BackupHistory = { generatedAt?: number; generatedKind?: 'complete' | 'readable'; confirmedAt?: number; confirmedGeneratedAt?: number };
const backupHistoryKey = 'chanyue-backup-history-v1';
function validateBackupHistory(value: unknown): BackupHistory {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const source = value as BackupHistory, result: BackupHistory = {};
  for (const key of ['generatedAt', 'confirmedAt', 'confirmedGeneratedAt'] as const) {
    const time = source[key];
    if (typeof time === 'number' && Number.isFinite(time) && time >= 0 && time <= 8_640_000_000_000_000) result[key] = time;
  }
  if (source.generatedKind === 'complete' || source.generatedKind === 'readable') result.generatedKind = source.generatedKind;
  return result;
}
export async function loadBackupHistory(onWarning?: (message: string) => void): Promise<BackupHistory> {
  try {
    const raw = Capacitor.isNativePlatform() ? (await Preferences.get({ key: backupHistoryKey })).value : localStorage.getItem(backupHistoryKey);
    return validateBackupHistory(JSON.parse(raw ?? 'null'));
  } catch {
    onWarning?.('备份记录暂不可读，不代表未备份；请检查存储权限或稍后重新打开。');
    return {};
  }
}
export async function saveBackupHistory(value: BackupHistory): Promise<void> {
  const encoded = JSON.stringify(validateBackupHistory(value));
  if (Capacitor.isNativePlatform()) await Preferences.set({ key: backupHistoryKey, value: encoded });
  else localStorage.setItem(backupHistoryKey, encoded);
}
export async function restoreBackup(value: Backup): Promise<RestoreResult> {
  const backup = validateBackup(value);
  if (Capacitor.isNativePlatform()) return restoreNativeBackup(backup);
  const db = await database(), tx = db.transaction(['books', 'positions', 'notes', 'meta'], 'readwrite');
  try {
    const [books, positions, notes, noteKeys] = await Promise.all([tx.objectStore('books').getAll(), tx.objectStore('positions').getAll(), tx.objectStore('notes').getAll(), tx.objectStore('notes').getAllKeys()]);
    const progress = new Map(positions.map(value => [value.id, value])), records = new Map(noteKeys.map((key, index) => [key, notes[index]]));
    const current = validateLocalEntries(books.map(book => ({ book: { ...book, ...progress.get(book.id), ...readingHistoryOf(book, progress.get(book.id)) }, notes: records.get(book.id) ?? [] })));
    const { additions, skipped } = planRestore(current, validateLocalEntries(backup.books.map(entry => ({ ...entry, book: { ...entry.book, ...readingHistoryOf(entry.book) } }))));
    for (const { book, notes: records } of additions) {
      await tx.objectStore('positions').delete(book.id);
      await tx.objectStore('books').add(book);
      await tx.objectStore('notes').put(records, book.id);
    }
    await tx.objectStore('meta').put(true, 'initialized');
    await tx.done;
    return { added: additions.length, skipped, failed: 0 };
  } catch (error) {
    try { tx.abort(); } catch {}
    await tx.done.catch(() => {});
    throw error;
  }
}

export async function saveSettings(settings: Settings) {
  if (Capacitor.isNativePlatform()) return saveNativeSettings(settings);
  localStorage.setItem('chanyue-settings', JSON.stringify(settings));
}
