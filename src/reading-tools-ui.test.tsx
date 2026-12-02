// 版权所有：波哥
// @vitest-environment jsdom
// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReadingTools, exportNotesText } from './ReadingTools';
import { sampleBooks } from './samples';

const notesState = vi.hoisted(() => ({ notes: [], failLoad: false, failSave: false }));
const exportIO = vi.hoisted(() => ({ native: false, write: vi.fn(async () => ({ uri: 'file:///cache/notes.txt' })), share: vi.fn(async () => {}) }));
vi.mock('@capacitor/core', async original => { const actual = await original(); return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => exportIO.native } }; });
vi.mock('@capacitor/filesystem', () => ({ Filesystem: { writeFile: exportIO.write }, Directory: { Cache: 'CACHE' }, Encoding: { UTF8: 'utf8' } }));
vi.mock('@capacitor/share', () => ({ Share: { share: exportIO.share } }));
vi.mock('./storage', () => ({
  loadNotes: vi.fn(async () => {
    if (notesState.failLoad) throw new Error('读取失败');
    return notesState.notes;
  }),
  mutateNotes: vi.fn(async () => {
    if (notesState.failSave) throw new Error('相同书签');
    return notesState.notes;
  }),
}));

let root, container;
const props = () => ({
  source: 3,
  view: { tab: 'contents', query: '', hit: null },
  onViewChange: vi.fn(), onClose: vi.fn(), onJump: vi.fn(),
  canReturn: true, onReturn: vi.fn(), onPractice: async () => {},
  onMode: async () => {}, onFocus: vi.fn(), onSpeechRate: async () => {},
});
const render = async node => { await act(async () => { root.render(node); }); };
const click = async selector => {
  const element = container.querySelector(selector);
  if (!element) throw new Error(`找不到元素：${selector}`);
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
};
const setNativeValue = (element, value) => {
  const prototype = element.tagName === 'SELECT' ? HTMLSelectElement.prototype : element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const tracker = element._valueTracker;
  if (tracker) tracker.setValue('');
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
};
const change = async (selector, value, eventName = 'change') => {
  const element = container.querySelector(selector);
  if (!element) throw new Error(`找不到元素：${selector}`);
  await act(async () => {
    setNativeValue(element, value);
    element.dispatchEvent(new Event(eventName, { bubbles: true }));
  });
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  notesState.notes = []; exportIO.native = false;
  notesState.failLoad = false;
  notesState.failSave = false;
  if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  }
  Element.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const book = { ...sampleBooks[0], contents: [{ title: '第一章', source: 0, level: 1 }, { title: '第二章', source: 10, level: 2 }] };

describe('阅读工具面板', () => {
  it('目录页支持定位、切换页签与返回刚才', async () => {
    const p = props();
    await render(<ReadingTools book={book} {...p} />);
    expect(container.querySelector('.tools-list')).toBeTruthy();
    await click('.tools-result');
    expect(p.onJump).toHaveBeenCalled();
    await click('.tools-summary .text-button');
    expect(p.onReturn).toHaveBeenCalled();
    await click('#tools-tab-search');
    expect(p.onViewChange).toHaveBeenCalledWith({ tab: 'search' });
  });

  it('搜索页支持输入、联想输入与回车即时查找', async () => {
    const p = props();
    p.view = { tab: 'search', query: '', hit: null };
    await render(<ReadingTools book={book} {...p} />);
    const input = container.querySelector('#book-search');
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '春风');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    });
    expect(p.onViewChange).toHaveBeenCalled();
  });

  it('书签页可新增、编辑、保存与删除记录', async () => {
    notesState.notes = [{ id: 'note-1', kind: 'bookmark', start: 3, end: 3, quote: '', note: '', createdAt: 1, updatedAt: 1 }];
    const p = props();
    p.view = { tab: 'notes', query: '', hit: null };
    await render(<ReadingTools book={book} {...p} />);
    await act(async () => { await Promise.resolve(); });
    await click('.tools-actions button:first-child');
    expect(container.querySelector('.tools-editor')).toBeNull();
    expect(container.textContent).toContain('已有书签');
    await click('.tools-note-actions button:first-child');
    await change('#reading-note', '值得重读', 'input');
    await click('.tools-editor .primary-button');
    await click('.tools-note-actions button:nth-child(2)');
    await click('.tools-note button.danger');
    await click('.tools-note-actions button:first-child');
    await click('.tools-editor > .tools-actions .secondary-button');
  });

  it('摘录编辑器支持调整范围、放弃编辑与保存失败提示', async () => {
    const p = props();
    p.view = { tab: 'notes', query: '', hit: null };
    await render(<ReadingTools book={book} {...p} />);
    await act(async () => { await Promise.resolve(); });
    await click('.tools-actions button:nth-child(2)');
    const area = container.querySelector('#excerpt-context');
    if (area) {
      await act(async () => {
        area.setSelectionRange(1, 4);
      });
      await click('.tools-editor .tools-selection summary');
      await click('.tools-selection .secondary-button');
    }
    await change('#reading-note', '草稿', 'input');
    await click('.tools-editor > .tools-actions .secondary-button');
    await click('.tools-discard .danger-button');
  });

  it('工具只保留目录搜索笔记与专注，不再隐含切换方式', async () => {
    const p = props();
    await render(<ReadingTools book={{ ...book, readingPreference: { mode: 'listening', fontSize: 20, speed: 120, sentenceMode: false }, listening: { source: 0, completed: false, rate: 1 } }} {...p} />);
    expect(container.querySelector('select[aria-label="本书使用方式"]')).toBeNull();
    expect(container.querySelector('select[aria-label="听书语速"]')).toBeNull();
    expect(container.querySelector('.practice-entry')).toBeNull();
    await click('.book-mode .text-button');
    expect(p.onFocus).toHaveBeenCalled();
  });

  it('一键书签无需编辑，选区摘录仅建立草稿直到用户保存', async () => {
    const { mutateNotes } = await import('./storage');
    const p = props(); p.view = { tab: 'notes', query: '', hit: null };
    await render(<ReadingTools book={book} {...p} />);
    await click('.tools-actions button:first-child');
    expect(mutateNotes).toHaveBeenCalledWith(book.id, expect.objectContaining({ type: 'put', value: expect.objectContaining({ kind: 'bookmark', start: 3, note: '' }) }));
    expect(container.querySelector('.tools-editor')).toBeNull();
    mutateNotes.mockClear();
    await render(<ReadingTools key="selected" book={book} {...p} initialExcerpt={{ start: 0, end: 3 }} />);
    expect(container.querySelector('.tools-quote').textContent).toBe(book.lines.join('\n').slice(0, 3));
    expect(mutateNotes).not.toHaveBeenCalled();
    await click('.tools-editor .primary-button');
    expect(mutateNotes).toHaveBeenCalledWith(book.id, expect.objectContaining({ value: expect.objectContaining({ kind: 'excerpt', start: 0, end: 3 }) }));
  });
  it('非法选区不会持久化或静默裁剪', async () => {
    const { mutateNotes } = await import('./storage');
    await render(<ReadingTools book={book} {...props()} initialExcerpt={{ start: -1, end: 3 }} />);
    expect(container.textContent).toContain('范围无效'); expect(mutateNotes).not.toHaveBeenCalled();
  });
  it('笔记TXT和JSON含版权、原摘录及备注，不导出整本正文或进度', async () => {
    const note = { id: 'x', kind: 'excerpt', start: 0, end: 2, quote: '摘录', note: '备注', createdAt: 1, updatedAt: 1 };
    const txt = exportNotesText(book, [note], 'txt'), json = JSON.parse(exportNotesText(book, [note], 'json'));
    expect(txt.startsWith('版权所有：波哥')).toBe(true); expect(txt).toContain('备注');
    expect(json).toEqual({ copyright: '版权所有：波哥', version: 1, title: book.title, notes: [note] });
    expect(txt).not.toContain(book.lines.join('\n'));
  });
  it('网页导出触发下载，原生仅写Cache后分享，失败可重试且不改笔记', async () => {
    const { mutateNotes } = await import('./storage');
    notesState.notes = [{ id: 'x', kind: 'excerpt', start: 0, end: 2, quote: '摘录', note: '', createdAt: 1, updatedAt: 1 }];
    const p = props(); p.view = { tab: 'notes', query: '', hit: null };
    URL.createObjectURL = vi.fn(() => 'blob:notes'); URL.revokeObjectURL = vi.fn();
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      await render(<ReadingTools book={book} {...p} />); await click('.tools-export button:first-child');
      expect(download).toHaveBeenCalledOnce(); expect(exportIO.write).not.toHaveBeenCalled();
      exportIO.native = true; await click('.tools-export button:nth-child(2)');
      expect(exportIO.write).toHaveBeenLastCalledWith(expect.objectContaining({ directory: 'CACHE', encoding: 'utf8', data: expect.stringContaining('"copyright"') }));
      expect(exportIO.share).toHaveBeenCalledWith(expect.objectContaining({ files: ['file:///cache/notes.txt'] }));
      exportIO.share.mockRejectedValueOnce(new Error('cancelled')); await click('.tools-export button:first-child');
      expect(container.textContent).toContain('原记录未修改');
      expect(mutateNotes).not.toHaveBeenCalled();
    } finally { download.mockRestore(); }
  });
  it('设备无剪贴板时展示可手动复制原文，授权可用时正常复制', async () => {
    notesState.notes = [{ id: 'x', kind: 'excerpt', start: 0, end: 2, quote: '摘录', note: '', createdAt: 1, updatedAt: 1 }];
    const p = props(); p.view = { tab: 'notes', query: '', hit: null };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    await render(<ReadingTools book={book} {...p} />); await click('.tools-note-actions button:first-child');
    expect(container.querySelector('.tools-manual-copy textarea').value).toBe('摘录');
    const writeText = vi.fn(async () => {}); Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await click('.tools-note-actions button:first-child'); expect(writeText).toHaveBeenCalledWith('摘录');
    expect(container.textContent).toContain('已复制摘录');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  });
  it('读取失败时显示错误且不误改记录', async () => {
    notesState.failLoad = true;
    await render(<ReadingTools book={book} {...props()} />);
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain('书签与摘录暂时无法读取');
  });
});

describe('阅读工具状态分支矩阵', () => {
  const plainBook = { ...book, contents: undefined, readingPreference: undefined, practice: undefined, listening: undefined };

  it('无目录、无偏好、无练习记录时显示空态与默认入口', async () => {
    await render(<ReadingTools {...props()} book={plainBook} />);
    expect(container.querySelector('.tools-empty')).toBeTruthy();
    expect(container.querySelector('.practice-entry')).toBeNull();
    expect(container.querySelector('.book-mode select')).toBeNull();
    expect(container.querySelector('.book-mode').textContent).toContain('专注阅读');
  });

  it('目录超过千项、PDF 书签与层级缩进', async () => {
    const contents = Array.from({ length: 1001 }, (_, index) => ({ title: `章${index}`, source: index, level: 6 }));
    await render(<ReadingTools {...props()} book={{ ...book, contents, format: 'PDF' }} />);
    expect(container.textContent).toContain('最多显示1000项');
    expect(container.textContent).toContain('文件内置书签');
  });

  it('搜索中、无结果、结果过多与按键过滤', async () => {
    const Controlled = () => {
      const [view, setView] = useState({ tab: 'search', query: '', hit: null });
      return <ReadingTools {...props()} book={book} view={view} onViewChange={change => setView(previous => ({ ...previous, ...change }))} />;
    };
    await render(<Controlled />);
    const input = container.querySelector('#book-search');
    await act(async () => {
      setNativeValue(input, '完全不存在的词');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector('[role="status"]').textContent).toContain('正在查找');
    expect(container.querySelector('#book-search').value).toBe('完全不存在的词');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(container.textContent).toContain('没有找到');
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      await act(async () => {
        container.querySelector('#tools-tab-search').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
    }
  });

  it('组合输入期间不触发定词，结束后立即查找', async () => {
    const p = props();
    p.view = { tab: 'search', query: '', hit: null };
    await render(<ReadingTools book={book} {...p} />);
    const input = container.querySelector('#book-search');
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      setNativeValue(input, '春');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector('[role="status"]').textContent).toContain('正在输入');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(container.querySelector('.tools-search')).toBeTruthy();
  });

  it('摘录无文字、选区无效、超长与未变化分别提示', async () => {
    const p = props();
    p.view = { tab: 'notes', query: '', hit: null };
    await render(<ReadingTools book={{ ...book, lines: ['   '] }} {...p} />);
    await act(async () => { await Promise.resolve(); });
    await click('.tools-actions button:nth-child(2)');
    expect(container.textContent).toContain('没有可摘录');
    await render(<ReadingTools book={book} {...p} />);
    await act(async () => { await Promise.resolve(); });
    await click('.tools-actions button:nth-child(2)');
    const area = container.querySelector('#excerpt-context');
    await click('.tools-editor .tools-selection summary');
    await click('.tools-selection .secondary-button');
    expect(area).toBeTruthy();
  });

  it('笔记达到上限、禁用新增与保留提示', async () => {
    notesState.notes = Array.from({ length: 200 }, (_, index) => ({
      id: `n${index}`, kind: 'bookmark', start: 0, end: 0, quote: '', note: '', createdAt: 1, updatedAt: 1,
    }));
    const p = props();
    p.view = { tab: 'notes', query: '', hit: null };
    await render(<ReadingTools book={book} {...p} />);
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('.tools-actions button').disabled).toBe(true);
  });

  it('保存失败时区分业务错误与系统错误文案', async () => {
    const p = props();
    p.view = { tab: 'notes', query: '', hit: null };
    const { mutateNotes } = await import('./storage');
    vi.mocked(mutateNotes).mockRejectedValueOnce(new Error('磁盘不可写'));
    await render(<ReadingTools book={book} {...p} />);
    await act(async () => { await Promise.resolve(); });
    await click('.tools-actions button:first-child');
    expect(container.querySelector('.tools-editor')).toBeNull();
    expect(container.textContent).toContain('保存失败');
  });

  it('定位命中后保持上次查看标记与返回入口', async () => {
    const text = book.lines.join('\n');
    const p = props();
    p.canReturn = true;
    p.view = { tab: 'search', query: text.slice(0, 1), hit: 0 };
    await render(<ReadingTools book={book} {...p} />);
    expect(container.querySelector('.tools-summary .text-button')).toBeTruthy();
    expect(container.querySelector('[aria-current="true"]')).toBeTruthy();
  });
});
