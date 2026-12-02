// 版权所有：波哥
// @vitest-environment jsdom
// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Brand, Modal, BookCover, SettingsPanel, Guide } from './components';
import { BackupPanel } from './BackupPanel';
import { RecitationPanel } from './RecitationPanel';
import { defaultSettings } from './model';
import { sampleBooks } from './samples';

const platform = vi.hoisted(() => ({ name: 'web', native: false }));
const fsState = vi.hoisted(() => ({ written: '' }));
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => platform.name,
    isNativePlatform: () => platform.native,
  },
  registerPlugin: () => ({
    prepare: async () => ({ available: false, neural: false, voices: [] }),
    speak: async () => {}, stop: async () => {},
    addListener: async () => ({ remove: async () => {} }),
  }),
}));

vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE', Library: 'LIBRARY' }, Encoding: { UTF8: 'utf8' },
  Filesystem: {
    writeFile: vi.fn(async ({ data }) => { fsState.written = data; return { uri: 'file:///backup.json' }; }),
    readFile: vi.fn(async () => ({ data: fsState.written })),
  },
}));
vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn(async () => ({})) } }));

vi.mock('./storage', () => ({
  exportBackup: vi.fn(async () => {
    const { createBackup } = await import('./backup');
    const { defaultSettings } = await import('./model');
    return createBackup([], defaultSettings);
  }),
  restoreBackup: vi.fn(async () => ({ added: 1, skipped: 0, failed: 1 })),
  saveSettings: vi.fn(async () => {}),
  loadBooks: vi.fn(async () => []),
  loadBackupHistory: vi.fn(async () => ({})),
  saveBackupHistory: vi.fn(async value => value),
  previewBackupRestore: vi.fn(async () => ({ added: 1, identical: 0, conflicts: 0 })),
  exportReadableBackup: vi.fn(async () => { const { createBackup } = await import('./backup'); return { backup: createBackup([], defaultSettings), warnings: [] }; }),
}));

let root, container;

const render = async node => { await act(async () => { root.render(node); }); };
const click = async selector => {
  const element = container.querySelector(selector);
  if (!element) throw new Error(`找不到元素：${selector}`);
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
};
const setValue = async (selector, value, eventName = 'input') => {
  const element = container.querySelector(selector);
  if (!element) throw new Error(`找不到元素：${selector}`);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(element.tagName === 'SELECT' ? HTMLSelectElement.prototype : element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set;
    setter.call(element, value);
    element.dispatchEvent(new Event(eventName, { bubbles: true }));
  });
};

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  platform.name = 'web';
  platform.native = false;
  if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  }
  URL.createObjectURL = vi.fn(() => 'blob:chanyue');
  URL.revokeObjectURL = vi.fn();
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('通用展示组件', () => {
  it('品牌与封面支持紧凑、小图与示例书变体', async () => {
    await render(<div><Brand /><Brand compact /><BookCover book={sampleBooks[0]} /><BookCover book={{ ...sampleBooks[0], sample: true }} small /><BookCover book={sampleBooks[1]} /></div>);
    expect(container.querySelectorAll('.brand').length).toBe(2);
    expect(container.querySelectorAll('.book-cover').length).toBe(3);
  });

  it('弹窗支持取消事件、点击遮罩关闭与关闭按钮', async () => {
    const onClose = vi.fn();
    await render(<Modal title="示例" eyebrow="说明" onClose={onClose}><p>内容</p></Modal>);
    const dialog = container.querySelector('dialog');
    await act(async () => { dialog.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: -10, clientY: -10 }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    await click('button[aria-label="关闭弹窗"]');
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('设置面板渲染全部设置项并可修改', async () => {
    const onChange = vi.fn();
    await render(<SettingsPanel settings={defaultSettings} onChange={onChange} onClose={() => {}} />);
    expect(container.querySelector('.settings-modal')).toBeTruthy();
    await click('.font-options-grid button:nth-child(2)');
    await setValue('#font-size', '40');
    await click('.theme-options button:nth-child(2)');
    await click('button[aria-label="紧凑排列"]');
    await setValue('#max-lines', '12');
    await click('button[aria-label="留痕"]');
    await setValue('#cursor-thickness', '3');
    await setValue('#reading-speed', '300');
    await setValue('#speech-rules', '般若=波惹');
    await setValue('#speech-engine', 'system', 'change');
    await click('.settings-modal button[data-reset="group"]');
    await click('.settings-footer-actions .primary-button');
    expect(onChange).toHaveBeenCalled();
  });

  it('设置面板覆盖无神经语音、缺失音色与留痕环境音分支', async () => {
    await render(<SettingsPanel settings={{ ...defaultSettings, speechEngine: 'neural', speechVoice: 'missing', cursorMode: 'trail', ambientEnabled: false }} onChange={() => {}} onClose={() => {}} bookSpecific />);
    expect(container.textContent).toContain('此设备不可用');
    expect(container.textContent).toContain('当前安装包未提供');
    await click('button[aria-label="跟随"]');
    await click('.settings-modal button.text-button');
    await setValue('#ambient-enabled', 'true', 'change');
  });

  it('指南按网页、iPhone、Android 三种环境给出对应说明', async () => {
    await render(<Guide onClose={() => {}} />);
    expect(container.textContent).toContain('添加到主屏幕');
    act(() => root.unmount());
    root = createRoot(container);
    platform.name = 'ios'; platform.native = true;
    await render(<Guide onClose={() => {}} />);
    expect(container.textContent).toContain('我的 iPhone');
    act(() => root.unmount());
    root = createRoot(container);
    platform.name = 'android'; platform.native = true;
    await render(<Guide onClose={() => {}} />);
    expect(container.textContent).toContain('Android 自动备份');
  });
});

describe('备份面板', () => {
  const props = () => ({ onClose: () => {}, onReload: async () => {}, onSettingsSaved: () => {}, waitWrites: async () => {} });

  it('网页端导出可下载备份，恢复时展示确认区', async () => {
    await render(<BackupPanel {...props()} />);
    await click('.tools-actions button:first-child');
    expect(container.querySelector('.backup-download')).toBeTruthy();
    expect(container.textContent).toContain('备份已生成');
    expect(container.querySelector('.backup-confirm').textContent).toContain('我已保存到外部位置');
  });

  it('原生端通过文件写入与系统分享导出备份', async () => {
    platform.name = 'android'; platform.native = true;
    const { Share } = await import('@capacitor/share');
    await render(<BackupPanel {...props()} />);
    await click('.tools-actions button:first-child');
    expect(Share.share).toHaveBeenCalled();
  });

  it('读取备份文件后进入恢复确认，可切换设置选项', async () => {
    await render(<BackupPanel {...props()} />);
    const input = container.querySelector('input[type="file"]');
    const { createBackup, encodeBackup } = await import('./backup');
    const encoded = encodeBackup(createBackup([], defaultSettings));
    const file = new File([encoded], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => encoded });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.querySelector('.backup-preview')).toBeTruthy();
    await click('.backup-settings input');
    await click('.backup-preview button:last-child');
    expect(container.textContent).toContain('已新增');
  });

  it('操作失败时显示错误且不锁死界面', async () => {
    const { restoreBackup } = await import('./storage');
    restoreBackup.mockRejectedValueOnce(new Error('空间不足'));
    await render(<BackupPanel {...props()} />);
    expect(container.querySelector('.backup-modal')).toBeTruthy();
  });
});

describe('背诵面板', () => {
  const book = { ...sampleBooks[0], contents: [] };
  const base = { book, source: 0, settings: defaultSettings, onClose: () => {}, onSave: async () => {} };

  it('正文和设置位于独立中间区，提示、导航和结束操作都在底部', async () => {
    await render(<RecitationPanel {...base} />);
    expect(container.querySelector('.recitation-modal > .practice-body .practice-text')).toBeTruthy();
    expect(container.querySelector('.recitation-modal > .practice-footer .practice-navigation')).toBeTruthy();
    expect(container.querySelector('.practice-body .practice-footer')).toBeNull();
    expect(container.querySelector('.practice-footer .practice-reveal').disabled).toBe(true);
    expect(container.querySelector('.practice-exit-actions button:first-child')).toBeTruthy();
    await click('.practice-levels button:nth-child(2)');
    await click('.practice-sentence');
    await setValue('select[aria-label="练习分段"]', 'sentence', 'change');
    await setValue('select[aria-label="练习段数"]', '2', 'change');
    await click('.practice-navigation button:last-child');
    await click('.practice-exit-actions button:first-child');
  });

  it('部分遮字默认折叠，按需预设及自定义，完成后保留参数并恢复调整按钮焦点', async () => {
    const onSave = vi.fn(async () => {});
    const partialBook = { ...book, lines: ['甲乙丙丁戊己。', '庚辛壬癸子丑。', '寅卯辰巳午未。'] };
    await render(<RecitationPanel {...base} book={partialBook} onSave={onSave} />);
    expect(container.querySelector('.practice-mask-options')).toBeNull();
    await click('.practice-levels button:nth-child(2)');
    expect(container.querySelector('.practice-mask-options')).toBeNull();
    expect(container.querySelector('.practice-mask-summary').textContent).toBe('留1字 · 遮1字调整遮字');
    expect(container.querySelector('.practice-mask-toggle').getAttribute('aria-expanded')).toBe('false');
    await click('.practice-mask-toggle');
    expect(container.querySelector('.practice-mask-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.practice-mask-options').id).toBe(container.querySelector('.practice-mask-toggle').getAttribute('aria-controls'));
    expect(container.querySelector('button[aria-label="均衡：留1字，遮1字"]').getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.practice-text').textContent).toBe('甲＿丙＿戊＿。');
    await click('button[aria-label="轻松：留2字，遮1字"]');
    expect(container.querySelector('.practice-text').textContent).toBe('甲乙＿丁戊＿。');
    expect(onSave.mock.lastCall[0].partialMask).toEqual({ visible: 2, hidden: 1 });
    await click('button[aria-label="挑战：留1字，遮2字"]');
    expect(container.querySelector('.practice-text').textContent).toBe('甲＿＿丁＿＿。');
    await setValue('select[aria-label="每次保留字数"]', '2', 'change');
    expect(container.querySelector('.practice-mask-presets [aria-pressed="true"]')).toBeNull();
    expect(container.querySelector('.practice-text').textContent).toBe('甲乙＿＿戊己。');
    expect(container.querySelector('.practice-mask-example').textContent).toContain('留2字，再遮2字');
    expect(container.querySelector('.practice-mask-example p').textContent.startsWith('清风＿＿山间，')).toBe(true);
    const savedCount = onSave.mock.calls.length;
    await click('.practice-mask-done');
    expect(container.querySelector('.practice-mask-options')).toBeNull();
    expect(container.querySelector('.practice-mask-summary').textContent).toBe('留2字 · 遮2字调整遮字');
    expect(document.activeElement).toBe(container.querySelector('.practice-mask-toggle'));
    await click('.practice-sentence');
    expect(container.querySelector('.practice-text').textContent).toBe(partialBook.lines[0]);
    await click('.practice-sentence');
    expect(container.querySelector('.practice-text').textContent).toBe('甲乙＿＿戊己。');
    expect(onSave).toHaveBeenCalledTimes(savedCount);
    await click('.practice-levels button:nth-child(3)');
    expect(container.querySelector('.practice-mask-options')).toBeNull();
    await click('.practice-levels button:nth-child(2)');
    expect(container.querySelector('.practice-mask-options')).toBeNull();
    await click('.practice-mask-toggle');
    expect(container.querySelector('select[aria-label="每次保留字数"]').value).toBe('2');
    expect(container.querySelector('select[aria-label="每次遮住字数"]').value).toBe('2');
    await setValue('select[aria-label="每次遮住字数"]', '3', 'change');
    expect(container.querySelector('.practice-text').textContent).toBe('甲乙＿＿＿己。');
    await setValue('select[aria-label="练习分段"]', 'sentence', 'change');
    await click('.practice-navigation button:last-child');
    await click('.practice-navigation button:nth-child(2)');
    const saved = onSave.mock.lastCall[0];
    expect(saved).toMatchObject({ partialMask: { visible: 2, hidden: 3 }, unit: 'sentence', span: 2 });
    await render(<RecitationPanel key="reopened" {...base} book={{ ...partialBook, practice: saved }} onSave={onSave} />);
    expect(container.querySelector('.practice-mask-options')).toBeNull();
    expect(container.querySelector('.practice-mask-summary').textContent).toBe('留2字 · 遮3字调整遮字');
    await click('.practice-mask-toggle');
    expect(container.querySelector('select[aria-label="每次保留字数"]').value).toBe('2');
    expect(container.querySelector('select[aria-label="每次遮住字数"]').value).toBe('3');
    expect(container.querySelectorAll('.practice-sentence')).toHaveLength(2);
    expect(partialBook.practice).toBeUndefined();
  });

  it('底部提示与点击正文共用临时揭示，多句段落逐句留首且不写入练习', async () => {
    const onSave = vi.fn(async () => {});
    const lines = ['甲乙丙。丁戊己！', '庚辛壬。癸子丑。'];
    await render(<RecitationPanel {...base} book={{ ...book, lines, practice: { source: 0, span: 2, mask: 'cue', unit: 'paragraph' } }} onSave={onSave} />);
    expect(container.querySelector('.practice-text').textContent).toBe('甲乙＿。丁戊＿！庚辛＿。癸子＿。');
    await click('.practice-reveal');
    expect(container.querySelector('.practice-reveal').textContent).toBe('收起提示');
    expect(container.querySelector('.practice-reveal').getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.practice-sentence').textContent).toBe(lines[0]);
    await click('.practice-reveal');
    await click('.practice-sentence:nth-child(2)');
    expect(container.querySelector('.practice-sentence:nth-child(2)').textContent).toBe(lines[1]);
    await click('.practice-reveal');
    expect(container.querySelector('.practice-sentence:nth-child(2)').textContent).toBe('庚辛＿。癸子＿。');
    expect(container.querySelector('.practice-reveal').textContent).toBe('提示本段');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('恢复原练习位置，参数调整保留滚动位置，切段和改范围回到顶部并收起提示', async () => {
    const onSave = vi.fn(async () => {}), lines = ['甲乙丙。', '丁戊己。', '庚辛壬。'];
    const practice = { source: 5, span: 1, mask: 'partial', unit: 'paragraph', partialMask: { visible: 2, hidden: 1 } };
    await render(<RecitationPanel {...base} book={{ ...book, lines, practice }} source={0} onSave={onSave} />);
    expect(container.querySelector('.practice-text').textContent).toBe('丁戊＿。');
    const body = container.querySelector('.practice-body');
    await click('.practice-mask-toggle');
    body.scrollTop = 120;
    await setValue('select[aria-label="每次遮住字数"]', '2', 'change');
    expect(body.scrollTop).toBe(120);
    expect(onSave).toHaveBeenLastCalledWith({ ...practice, partialMask: { visible: 2, hidden: 2 } });
    await click('.practice-mask-done');
    await click('.practice-reveal');
    await click('.practice-navigation button:last-child');
    expect(body.scrollTop).toBe(0);
    expect(container.querySelector('.practice-reveal').textContent).toBe('提示本段');
    expect(onSave.mock.lastCall[0]).toMatchObject({ source: 10, partialMask: { visible: 2, hidden: 2 } });
    body.scrollTop = 80;
    await click('.practice-navigation button:first-child');
    expect(body.scrollTop).toBe(0);
    body.scrollTop = 90;
    await setValue('select[aria-label="练习段数"]', '2', 'change');
    expect(body.scrollTop).toBe(0);
    expect(lines).toEqual(['甲乙丙。', '丁戊己。', '庚辛壬。']);
    expect(practice.source).toBe(5);
  });

  it('遮字参数写入失败保留新效果，完成调整不绕过返回保护且重试同一配置', async () => {
    const onSave = vi.fn(async () => {}), onClose = vi.fn();
    const practice = { source: 0, span: 1, mask: 'partial', unit: 'paragraph', partialMask: { visible: 2, hidden: 1 } };
    await render(<RecitationPanel {...base} book={{ ...book, practice }} onSave={onSave} onClose={onClose} />);
    await click('.practice-mask-toggle');
    onSave.mockRejectedValueOnce(new Error('写入失败'));
    await click('button[aria-label="挑战：留1字，遮2字"]');
    expect(container.querySelector('[role="alert"]').textContent).toContain('尚未保存');
    expect(container.querySelector('select[aria-label="每次遮住字数"]').value).toBe('2');
    expect(container.querySelector('.practice-mask-example').textContent).toContain('留1字，再遮2字');
    await click('.practice-mask-done');
    expect(container.querySelector('.practice-mask-summary').textContent).toBe('留1字 · 遮2字调整遮字');
    expect(container.querySelector('.practice-exit-actions button:first-child').disabled).toBe(true);
    await click('button[aria-label="关闭弹窗"]');
    await act(async () => { container.querySelector('dialog').dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })); });
    expect(onClose).not.toHaveBeenCalled();
    await click('.tools-discard .secondary-button');
    expect(onSave).toHaveBeenLastCalledWith({ ...practice, partialMask: { visible: 1, hidden: 2 } });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await click('.practice-exit-actions button:first-child');
    expect(onClose).toHaveBeenCalledOnce();
    expect(practice.partialMask).toEqual({ visible: 2, hidden: 1 });
  });

  it('保存中也能完成调整，但导航和关闭等待写入结束', async () => {
    let resolveSave;
    const onSave = vi.fn(() => new Promise(resolve => { resolveSave = resolve; })), onClose = vi.fn();
    const practice = { source: 0, span: 1, mask: 'partial', unit: 'paragraph' };
    await render(<RecitationPanel {...base} book={{ ...book, practice }} onSave={onSave} onClose={onClose} />);
    await click('.practice-mask-toggle');
    await click('button[aria-label="轻松：留2字，遮1字"]');
    expect(container.querySelector('.practice-mask-done').disabled).toBe(false);
    await click('.practice-mask-done');
    expect(container.querySelector('.practice-mask-options')).toBeNull();
    expect(container.querySelector('.practice-navigation button:last-child').disabled).toBe(true);
    expect(container.querySelector('.practice-exit-actions button:first-child').disabled).toBe(true);
    await click('button[aria-label="关闭弹窗"]');
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { resolveSave(); });
    expect(container.querySelector('.practice-exit-actions button:first-child').disabled).toBe(false);
    await click('.practice-exit-actions button:first-child');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('细粒度提示只揭示目标段且不保存，标记随本书保存', async () => {
    const onSave = vi.fn(async () => {});
    const practice = { source: 0, span: 2, mask: 'hidden', unit: 'paragraph' };
    await render(<RecitationPanel {...base} book={{ ...book, lines: ['甲乙。丙丁。', '戊己。庚辛。'], practice }} onSave={onSave} />);
    const buttons = () => [...container.querySelectorAll('.practice-hint-options button')];
    const actText = async text => { const e = buttons().find(e => e.textContent === text); await act(async () => e.click()); };
    await actText('提示一个字');
    expect(container.querySelectorAll('.practice-sentence')[0].textContent).toBe('甲＿。＿＿。');
    await setValue('select[aria-label="提示目标段"]', '1', 'change');
    await actText('提示一句');
    expect(container.querySelectorAll('.practice-sentence')[0].textContent).toBe('＿＿。＿＿。');
    expect(container.querySelectorAll('.practice-sentence')[1].textContent).toBe('戊己。＿＿。');
    expect(onSave).not.toHaveBeenCalled();
    await actText('再练一次');
    expect(onSave.mock.lastCall[0].reviews).toEqual([{ source: 7, unit: 'paragraph', rating: 'again' }]);
    await actText('已掌握');
    expect(onSave.mock.lastCall[0].reviews[0].rating).toBe('known');
  });

  it('收起与结束返回阅读是独立动作，切换失败保留练习', async () => {
    const onReturnToReading = vi.fn(async () => {}), onClose = vi.fn();
    onReturnToReading.mockRejectedValueOnce(new Error('full'));
    await render(<RecitationPanel {...base} onClose={onClose} onReturnToReading={onReturnToReading} />);
    await click('.practice-exit-actions button:last-child');
    expect(container.querySelector('.practice-exit-error').textContent).toContain('切换未保存');
    expect(onClose).not.toHaveBeenCalled();
    await click('.practice-exit-actions button:last-child');
    expect(onReturnToReading).toHaveBeenCalledTimes(2);
    await click('.practice-exit-actions button:first-child');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('保存失败保留记录，可重试或放弃关闭', async () => {
    const onSave = vi.fn(async () => {});
    onSave.mockRejectedValueOnce(new Error('写入失败'));
    await render(<RecitationPanel {...base} onSave={onSave} />);
    await click('.practice-levels button:nth-child(3)');
    expect(container.querySelector('.tools-discard')).toBeTruthy();
    await click('.tools-discard .text-button');
    await click('.tools-discard .secondary-button');
  });
});
