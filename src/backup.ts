// 版权所有：波哥
import { makeId, textLength, validateSettings, type Book, type Settings } from './model';
import { validateNotes, validateContents, type ReadingNote } from './reading-tools';
import { validateTypography } from './typography';
import { validateBookState } from './book-state';

export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
export type BackupEntry = { book: Book; notes: ReadingNote[] };
export type Backup = { format: 'chanyue-backup'; version: 1; exportedAt: number; settings: Settings; books: BackupEntry[]; recovery?: { incomplete: true; warnings: string[] } };
export type RestoreResult = { added: number; skipped: number; failed: number };
const invalid = () => new Error('备份格式不完整、数据损坏或超过支持范围，尚未恢复任何内容。');
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
};
const numeric = (value: unknown, min: number, max: number, integer = false): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) throw invalid();
  return value;
};
const string = (value: unknown, max: number): string => { if (typeof value !== 'string' || value.length > max) throw invalid(); return value; };
const boolean = (value: unknown): boolean => { if (typeof value !== 'boolean') throw invalid(); return value; };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function validateData(value: unknown, limited: boolean): Backup {
  const data = object(value);
  if (data.format !== 'chanyue-backup' || data.version !== 1 || !Array.isArray(data.books) || (limited && data.books.length > 500)) throw invalid();
  const settings = validateSettings(object(data.settings));
  const ids = new Set<string>(); let total = 0;
  const books = data.books.map(raw => {
    const entry = object(raw), b = object(entry.book), id = string(b.id, 120);
    if (!/^[a-zA-Z0-9-]{1,120}$/.test(id) || ids.has(id) || !['TXT', 'WORD', 'PDF'].includes(String(b.format))) throw invalid();
    ids.add(id);
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 2_000_000 || !b.lines.every(line => typeof line === 'string')) throw invalid();
    const lines = b.lines as string[], length = textLength(lines);
    total += length;
    if (!length || length > 2_000_000 || (limited && total > 20_000_000)) throw invalid();
    const typography = validateTypography(b.typography ?? [], length), contents = validateContents(b.contents ?? [], length);
    if (!same(b.typography ?? [], typography) || !same(b.contents ?? [], contents)) throw invalid();
    const title = string(b.title, 500); if (!title.trim()) throw invalid();
    const book: Book = {
      id, title, author: string(b.author, 1000), format: b.format as Book['format'], lines: [...lines],
      line: numeric(b.line, 0, lines.length, true), offset: b.offset === null ? null : numeric(b.offset, 0, 1),
      completed: boolean(b.completed), createdAt: numeric(b.createdAt, 0, Number.MAX_SAFE_INTEGER), lastReadAt: numeric(b.lastReadAt, 0, Number.MAX_SAFE_INTEGER), cover: numeric(b.cover, 0, 1000, true),
      typography, contents, ...validateBookState(b, length),
    };
    if (b.character !== undefined) book.character = numeric(b.character, 0, length);
    if (b.paragraphsPreserved !== undefined) book.paragraphsPreserved = boolean(b.paragraphsPreserved);
    if (b.sample !== undefined) book.sample = boolean(b.sample);
    if (b.typographyVersion !== undefined) { if (b.typographyVersion !== 1) throw invalid(); book.typographyVersion = 1; }
    if (b.restoreSource !== undefined) {
      const source = object(b.restoreSource), title = string(source.title, 500);
      if (!title.trim()) throw invalid();
      book.restoreSource = { title, restoredAt: numeric(source.restoredAt, 0, 8_640_000_000_000_000) };
    }
    if (!Array.isArray(entry.notes)) throw invalid();
    return { book, notes: validateNotes(entry.notes, lines.join('\n')) };
  });
  const backup: Backup = { format: 'chanyue-backup', version: 1, exportedAt: numeric(data.exportedAt, 0, Number.MAX_SAFE_INTEGER), settings, books };
  if (data.recovery !== undefined) {
    const recovery = object(data.recovery);
    if (recovery.incomplete !== true || !Array.isArray(recovery.warnings) || recovery.warnings.length > 5000) throw invalid();
    backup.recovery = { incomplete: true, warnings: recovery.warnings.map(value => string(value, 2000)) };
  }
  return backup;
}

export function validateBackup(value: unknown): Backup { return validateData(value, true); }
export function validateLocalEntries(books: BackupEntry[]): BackupEntry[] {
  return validateData({ format: 'chanyue-backup', version: 1, exportedAt: 0, settings: {}, books }, false).books;
}
export function parseBackup(text: string): Backup {
  if (new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) throw new Error('备份超过100 MB，请使用较小的备份。');
  let parsed: unknown;
  try { parsed = JSON.parse(text, (key, value) => { if (['__proto__', 'prototype', 'constructor'].includes(key)) throw invalid(); return value; }); }
  catch { throw invalid(); }
  return validateBackup(parsed);
}
export function createBackup(books: BackupEntry[], settings: Settings): Backup {
  return validateBackup({ format: 'chanyue-backup', version: 1, exportedAt: Date.now(), books, settings });
}
export function encodeBackup(backup: Backup): string {
  const text = JSON.stringify({ _copyright: '版权所有：波哥', ...validateBackup(backup) });
  if (new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) throw new Error('书库备份超过100 MB，本次未导出，请先拆分书库。');
  return text;
}
export function localBackupStamp(time = Date.now()): string {
  const date = new Date(time), pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}
const restoredTitle = (title: string, time: number) => `${title.slice(0, 470)}（恢复副本 ${localBackupStamp(time).slice(0, 10)}）`;
function identity(entry: BackupEntry): string {
  const { id: _id, restoreSource, ...book } = entry.book;
  // 来源仅用于识别系统生成的副本名。用户随后改名或改进度/笔记仍视作不同数据。
  if (restoreSource && book.title === restoredTitle(restoreSource.title, restoreSource.restoredAt)) book.title = restoreSource.title;
  return JSON.stringify({ book, notes: [...entry.notes].sort((a, b) => a.id.localeCompare(b.id)) });
}
export type RestorePreview = { added: number; identical: number; conflicts: number };
export function previewRestore(current: BackupEntry[], incoming: BackupEntry[]): RestorePreview {
  const known = new Set(current.map(identity)), bodies = new Set(current.map(entry => JSON.stringify(entry.book.lines)));
  const result = { added: 0, identical: 0, conflicts: 0 };
  for (const entry of incoming) {
    const key = identity(entry), body = JSON.stringify(entry.book.lines);
    if (known.has(key)) { result.identical++; continue; }
    if (bodies.has(body)) result.conflicts++; else result.added++;
    known.add(key); bodies.add(body);
  }
  return result;
}
export function planRestore(current: BackupEntry[], incoming: BackupEntry[]) {
  const known = new Set(current.map(identity)), ids = new Set(current.map(item => item.book.id));
  const bodies = new Set(current.map(entry => JSON.stringify(entry.book.lines)));
  const additions: BackupEntry[] = []; let skipped = 0;
  for (const entry of incoming) {
    const key = identity(entry), body = JSON.stringify(entry.book.lines);
    if (known.has(key)) { skipped++; continue; }
    let id = entry.book.id;
    while (ids.has(id)) id = makeId();
    const book = { ...entry.book, id };
    if (bodies.has(body)) {
      const title = book.restoreSource && book.title === restoredTitle(book.restoreSource.title, book.restoreSource.restoredAt) ? book.restoreSource.title : book.title;
      const restoredAt = Date.now();
      book.restoreSource = { title, restoredAt };
      book.title = restoredTitle(title, restoredAt);
    }
    ids.add(id); known.add(key); bodies.add(body);
    additions.push({ book, notes: entry.notes });
  }
  return { additions, skipped };
}
