// 版权所有：波哥
// @vitest-environment jsdom
// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Modal, SaveStatusContext, SettingsPanel } from './components';
import { AmbientAudio, ambientAudio } from './ambient-audio';
import { BackupPanel } from './BackupPanel';
import { ReadingTools } from './ReadingTools';
import { defaultSettings } from './model';
import { sampleBooks } from './samples';

const env = vi.hoisted(() => ({
  native: false, platform: 'web', notes: [], failSave: false,
  restoreResult: { added: 1, skipped: 0, failed: 1 }, saveSettingsFails: false,
  speechDrivers: [], speechStarts: false, speechFailure: '', speechPendingPrepare: false,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => env.platform, isNativePlatform: () => env.native },
  registerPlugin: () => ({ addListener: async () => ({ remove: async () => {} }) }),
}));
vi.mock('./system-speech', () => ({
  emptySpeechAvailability: { available: false, neural: false, voices: [] },
  speechVoices: vi.fn(async () => ({ available: env.native, neural: env.native, voices: env.native ? [{ id: 'zh-CN', name: '中文女声' }] : [] })),
  createSystemSpeech: vi.fn(getOptions => {
    const driver = {
      getOptions,
      prepare: vi.fn(async () => { if (env.speechFailure) throw new Error(env.speechFailure); if (env.speechPendingPrepare) await new Promise(resolve => { driver.ready = resolve; }); }),
      speak: vi.fn((_text, _rate, started) => { driver.started = started; if (env.speechStarts) started(); return new Promise(resolve => { driver.finish = resolve; }); }),
      stop: vi.fn(async () => {}),
    };
    env.speechDrivers.push(driver); return driver;
  }),
}));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' }, Encoding: { UTF8: 'utf8' },
  Filesystem: { writeFile: vi.fn(async () => ({ uri: 'file:///x' })), readFile: vi.fn(async () => ({ data: '' })) },
}));
vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn(async () => ({})) } }));
vi.mock('./storage', () => ({
  loadNotes: vi.fn(async () => env.notes),
  mutateNotes: vi.fn(async () => { if (env.failSave) throw new Error('相同书签'); return env.notes; }),
  exportBackup: vi.fn(async () => {
    const { createBackup } = await import('./backup');
    const { defaultSettings } = await import('./model');
    return createBackup([], defaultSettings);
  }),
  loadBackupHistory: vi.fn(async () => ({})),
  saveBackupHistory: vi.fn(async () => {}),
  previewBackupRestore: vi.fn(async () => ({ added: 1, identical: 0, conflicts: 0 })),
  exportReadableBackup: vi.fn(async () => {
    const { createBackup } = await import('./backup');
    const { defaultSettings } = await import('./model');
    return { backup: createBackup([], defaultSettings), warnings: ['一项书籍不可读取，未包含在应急文件中'] };
  }),
  restoreBackup: vi.fn(async () => env.restoreResult),
  saveSettings: vi.fn(async () => { if (env.saveSettingsFails) throw new Error('quota'); }),
  loadBooks: vi.fn(async () => []),
}));

let root, container;
const render = async node => { await act(async () => { root.render(node); }); };
const click = async selector => {
  const element = container.querySelector(selector);
  if (!element) throw new Error(`找不到元素：${selector}`);
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
};
const change = async (element, value, eventName = 'input') => {
  await act(async () => {
    const prototype = element.tagName === 'SELECT' ? HTMLSelectElement.prototype : element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event(eventName, { bubbles: true }));
  });
};
const exercise = async () => {
  for (const input of Array.from(container.querySelectorAll('.settings-modal input'))) {
    if (input.disabled) continue;
    await act(async () => {
      if (input.type === 'checkbox') input.click();
      else {
        const value = input.type === 'color' ? '#336699' : String(Math.min(Number(input.max || 100), Number(input.min || 0) + 1));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  }
  for (const select of Array.from(container.querySelectorAll('.settings-modal select'))) {
    const option = select.options[Math.min(1, select.options.length - 1)];
    if (option) await change(select, option.value, 'change');
  }
  for (const button of Array.from(container.querySelectorAll('.settings-modal button'))) {
    // 试听按钮会启动真实 AudioContext 与原生语音异步，由专项用例覆盖，不参与控件遍历。
    if (button.dataset.preview) continue;
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
  }
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  env.native = false; env.platform = 'web'; env.notes = []; env.failSave = false;
  env.restoreResult = { added: 1, skipped: 0, failed: 1 }; env.saveSettingsFails = false;
  if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  }
  URL.createObjectURL = vi.fn(() => 'blob:chanyue');
  URL.revokeObjectURL = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('设置面板全部控件', () => {
  it('打开设置时焦点落在弹窗容器，关闭按钮不默认选中', async () => {
    await render(<SettingsPanel settings={defaultSettings} onChange={() => {}} onClose={() => {}} />);
    const dialog = container.querySelector('dialog');
    expect(dialog.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(dialog);
    expect(document.activeElement).not.toBe(container.querySelector('button[aria-label="关闭弹窗"]'));
  });

  it('指针模式下每个控件都可交互', async () => {
    await render(<SettingsPanel settings={{ ...defaultSettings, trailFadeAvailable: true }} onChange={() => {}} onClose={() => {}} />);
    await exercise();
    expect(container.querySelector('.settings-modal')).toBeTruthy();
  }, 15000);

  it('渐隐模式下渐隐参数可交互', async () => {
    await render(<SettingsPanel settings={{ ...defaultSettings, cursorMode: 'trail', trailFade: true, trailFadeAvailable: true }} onChange={() => {}} onClose={() => {}} />);
    expect(container.querySelector('button[aria-label="留痕·渐隐"][aria-pressed="true"]')).toBeTruthy();
    expect(container.querySelector('#trail-fade-lines')).toBeTruthy();
    await exercise();
  }, 15000);

  it('原生设备列出系统音色并允许选择', async () => {
    env.native = true; env.platform = 'ios';
    await render(<SettingsPanel settings={{ ...defaultSettings, speechEngine: 'neural' }} onChange={() => {}} onClose={() => {}} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(container.querySelectorAll('#speech-voice option').length).toBeGreaterThan(1);
    await exercise();
  }, 15000);
});

describe('备份面板异常分支', () => {
  const base = (overrides = {}) => ({ onClose: () => {}, onReload: async () => {}, onSettingsSaved: () => {}, waitWrites: async () => {}, ...overrides });

  it('导出失败时展示错误原因', async () => {
    await render(<BackupPanel {...base({ waitWrites: async () => { throw new Error('磁盘已满'); } })} />);
    await click('.tools-actions button:first-child');
    expect(container.textContent).toContain('磁盘已满');
  });

  it('恢复成功且勾选应用设置时写回设置', async () => {
    env.restoreResult = { added: 1, skipped: 0, failed: 0 };
    const onSettingsSaved = vi.fn();
    await render(<BackupPanel {...base({ onSettingsSaved })} />);
    const { createBackup, encodeBackup } = await import('./backup');
    const encoded = encodeBackup(createBackup([], defaultSettings));
    const input = container.querySelector('input[type="file"]');
    const file = new File([encoded], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => encoded });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); await Promise.resolve(); });
    await click('.backup-preview .backup-settings input');
    await click('.backup-preview .primary-button');
    expect(onSettingsSaved).toHaveBeenCalled();
  });

  it('设置写回失败时保留书籍并提示', async () => {
    env.restoreResult = { added: 1, skipped: 0, failed: 0 };
    env.saveSettingsFails = true;
    await render(<BackupPanel {...base()} />);
    const { createBackup, encodeBackup } = await import('./backup');
    const encoded = encodeBackup(createBackup([], defaultSettings));
    const input = container.querySelector('input[type="file"]');
    const file = new File([encoded], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => encoded });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); await Promise.resolve(); });
    await click('.backup-preview .backup-settings input');
    await click('.backup-preview .primary-button');
    expect(container.textContent).toContain('设置保存失败');
  });

  it('点击选择文件按钮触发系统文件选择器', async () => {
    await render(<BackupPanel {...base()} />);
    await click('.tools-actions button:nth-child(2)');
    expect(container.querySelector('input[type="file"]')).toBeTruthy();
  });
});

describe('阅读工具边角分支', () => {
  const book = { ...sampleBooks[0], contents: [] };
  const base = (overrides = {}) => ({
    book, source: 0, view: { tab: 'contents', query: '', hit: null },
    onViewChange: vi.fn(), onClose: vi.fn(), onJump: vi.fn(), canReturn: false, onReturn: vi.fn(),
    onPractice: async () => {}, onMode: async () => {}, onFocus: vi.fn(), onSpeechRate: async () => {},
    ...overrides,
  });

  it('搜索结果列表与输入法失焦回调', async () => {
    const text = book.lines.join('\n');
    await render(<ReadingTools {...base({ view: { tab: 'search', query: text.slice(0, 1), hit: null } })} />);
    expect(container.querySelector('.search-result')).toBeTruthy();
    const input = container.querySelector('#book-search');
    await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  });

  it('关闭弹窗时区分普通关闭与未保存内容', async () => {
    const onClose = vi.fn();
    await render(<ReadingTools {...base({ onClose, view: { tab: 'notes', query: '', hit: null } })} />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { container.querySelector('dialog').dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })); });
    expect(onClose).toHaveBeenCalled();
    await click('.tools-panel .tools-actions button:nth-child(2)');
    await change(container.querySelector('#reading-note'), '未保存草稿');
    await act(async () => { container.querySelector('dialog').dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })); });
    expect(container.querySelector('.tools-discard')).toBeTruthy();
  });

  it('保存笔记失败时给出提示', async () => {
    env.failSave = true;
    await render(<ReadingTools {...base({ view: { tab: 'notes', query: '', hit: null } })} />);
    await act(async () => { await Promise.resolve(); });
    await click('.tools-panel .tools-actions button:nth-child(2)');
    await click('.tools-editor .primary-button');
    expect(container.textContent).toContain('相同书签');
  });

  it('阅读工具不再切换本书方式，专注按钮只通知进入专注', async () => {
    const onFocus = vi.fn(), onMode = vi.fn();
    await render(<ReadingTools {...base({ onFocus, onMode, book: { ...book, readingPreference: { mode: 'reading', fontSize: 20, speed: 120, sentenceMode: false } } })} />);
    expect(container.querySelector('select[aria-label="本书使用方式"]')).toBeNull();
    await click('.book-mode button');
    expect(onFocus).toHaveBeenCalledOnce();
    expect(onMode).not.toHaveBeenCalled();
  });
});

describe('设置面板与备份面板剩余分支', () => {
  it('三种排版模式、滑杆边界与关闭环境音', async () => {
    for (const layoutMode of ['plain', 'semantic', 'flow']) {
      act(() => root.unmount());
      root = createRoot(container);
      await render(<SettingsPanel settings={{ ...defaultSettings, layoutMode } as any} onChange={() => {}} onClose={() => {}} />);
      expect(container.querySelector('.settings-modal')).toBeTruthy();
    }
    act(() => root.unmount());
    root = createRoot(container);
    await render(<SettingsPanel settings={{ ...defaultSettings, cursorMode: 'pointer', cursorWords: 20, ambientEnabled: false }} onChange={() => {}} onClose={() => {}} />);
    expect(container.textContent).toContain('环境音已关闭');
    expect(container.textContent).toContain('预览仅示意');
  });

  it('未保存的修改在关闭时先确认，放弃不落库', async () => {
    const onClose = vi.fn(), onChange = vi.fn();
    await render(<SettingsPanel settings={defaultSettings} onChange={onChange} onClose={onClose} />);
    const input = container.querySelector('input[type="range"]') as HTMLInputElement;
    input.min = '5';
    input.max = '5';
    await change(input, '5');
    input.min = '12';
    input.max = '64';
    await change(container.querySelector('#font-size'), '40');
    expect(container.textContent).toContain('有尚未保存的修改');
    await click('button[aria-label="关闭弹窗"]');
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('.settings-discard')).toBeTruthy();
    await click('.settings-discard button:nth-of-type(1)');
    expect(container.querySelector('.settings-discard')).toBeNull();
    const dialog = container.querySelector('dialog');
    await act(async () => { dialog.dispatchEvent(new MouseEvent('click', { clientX: -50, clientY: -50, bubbles: true })); });
    await click('.settings-discard button:last-child');
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('只有点保存设置才把草稿提交给外部', async () => {
    const onChange = vi.fn();
    await render(<SettingsPanel settings={defaultSettings} onChange={onChange} onClose={() => {}} />);
    await change(container.querySelector('#font-size'), '40');
    expect(onChange).not.toHaveBeenCalled();
    await click('.settings-footer .primary-button');
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.calls[0][0].fontSize).toBe(40);
  });

  it('应用并继续调整即时生效但不关闭面板，保存设置仍关闭', async () => {
    const onChange = vi.fn(async () => {}), onClose = vi.fn();
    await render(<SettingsPanel settings={defaultSettings} onChange={onChange} onClose={onClose} />);
    await change(container.querySelector('#font-size'), '40');
    await click('.settings-footer-actions button:nth-child(2)');
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.calls[0][0].fontSize).toBe(40);
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('.settings-hint').textContent).toContain('已应用，可继续调整');
    await change(container.querySelector('#font-size'), '42');
    await click('.settings-footer .primary-button');
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1][0].fontSize).toBe(42);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('预览使用真实字号且没有按窗口缩小文字', async () => {
    await render(<SettingsPanel settings={{ ...defaultSettings, fontSize: 48, cursorWords: 20 }} onChange={() => {}} onClose={() => {}} />);
    const preview = container.querySelector('.multiline-preview');
    expect(preview.style.fontSize).toBe('48px');
    expect(container.querySelector('.preview-window').style.fontSize).toBe('');
    await change(container.querySelector('#font-size'), '64');
    expect(preview.style.fontSize).toBe('64px');
    expect(container.textContent).toContain('不缩小字号');
  });

  it('触摸拖动滑块会更新草稿，不被滚动防误触吞掉', async () => {
    const onChange = vi.fn();
    await render(<SettingsPanel settings={defaultSettings} onChange={onChange} onClose={() => {}} />);
    const slider = container.querySelector('#font-size');
    const touch = (type, x) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerType: { value: 'touch' }, clientX: { value: x }, clientY: { value: 10 } });
      slider.dispatchEvent(event);
    };
    await act(async () => { touch('pointerdown', 10); touch('pointermove', 50); });
    await change(slider, '44');
    await act(async () => { touch('pointerup', 50); });
    expect(container.querySelector('.multiline-preview').style.fontSize).toBe('44px');
    await click('.settings-footer .primary-button');
    expect(onChange.mock.lastCall[0].fontSize).toBe(44);
  });

  it('分组导航一次只显示一组', async () => {
    await render(<SettingsPanel settings={defaultSettings} onChange={() => {}} onClose={() => {}} />);
    const visible = () => [...container.querySelectorAll('.settings-section')].filter(section => !section.hasAttribute('hidden'));
    expect(visible()).toHaveLength(1);
    await click('.settings-groups button:nth-child(4)');
    expect(visible()).toHaveLength(1);
    expect(visible()[0].textContent).toContain('指引线');
  });

  it('触摸滚动后吞掉紧随的点击，避免误触设置项', async () => {
    await render(<SettingsPanel settings={defaultSettings} onChange={() => {}} onClose={() => {}} />);
    const dialog = container.querySelector('dialog');
    const touch = (type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'pointerType', { value: 'touch' });
      Object.defineProperty(event, 'clientX', { value: x });
      Object.defineProperty(event, 'clientY', { value: y });
      dialog.dispatchEvent(event);
    };
    await act(async () => {
      touch('pointerdown', 10, 10);
      touch('pointermove', 10, 60);
      touch('pointerup', 10, 60);
    });
    const button = container.querySelector('.font-options-grid button:nth-child(2)');
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    await click('.font-options-grid button:nth-child(2)');
    expect(container.querySelector('.font-options-grid button:nth-child(2)').getAttribute('aria-pressed')).toBe('true');
  });

  it('回读校验失败、非 Error 异常与超大备份文件', async () => {
    env.native = true;
    const { Filesystem } = await import('@capacitor/filesystem');
    vi.mocked(Filesystem.readFile).mockResolvedValueOnce({ data: 'mismatch' });
    await render(<BackupPanel onClose={() => {}} onReload={async () => {}} onSettingsSaved={() => {}} waitWrites={async () => {}} />);
    await click('.tools-actions button:first-child');
    expect(container.textContent).toContain('写入不完整');
    act(() => root.unmount());
    root = createRoot(container);
    await render(<BackupPanel onClose={() => {}} onReload={async () => {}} onSettingsSaved={() => {}} waitWrites={async () => { throw 'disk'; }} />);
    await click('.tools-actions button:first-child');
    expect(container.textContent).toContain('操作未完成');
    const input = container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', { value: [], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    const huge = new File(['{}'], 'huge.json', { type: 'application/json' });
    Object.defineProperty(huge, 'size', { value: 101 * 1024 * 1024 });
    Object.defineProperty(input, 'files', { value: [huge], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); await Promise.resolve(); });
    expect(container.textContent).toContain('100 MB');
  });
});

describe('设置可达性、草稿与隔离试听', () => {
  const props = (overrides = {}) => ({ settings: defaultSettings, onChange: vi.fn(), onClose: vi.fn(), ...overrides });
  const group = async name => {
    const tab = [...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === name);
    await act(async () => { tab.click(); });
  };
  beforeEach(() => {
    env.speechDrivers = []; env.speechStarts = false; env.speechFailure = ''; env.speechPendingPrepare = false;
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete document.hidden; });

  it('未保存确认始终是顶层dialog，默认继续编辑，连续cancel不丢草稿', async () => {
    const options = props();
    await render(<SettingsPanel {...options} />);
    await change(container.querySelector('#font-size'), '42');
    const outer = container.querySelector('.settings-modal');
    outer.querySelector('[aria-label="关闭弹窗"]').focus();
    await act(async () => { outer.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })); });
    const confirm = container.querySelector('.settings-confirm');
    expect(confirm.open).toBe(true);
    expect(document.activeElement.textContent).toBe('继续编辑');
    await act(async () => { confirm.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })); });
    expect(container.querySelector('.settings-confirm')).toBeNull();
    expect(options.onClose).not.toHaveBeenCalled();
    expect(container.querySelector('#font-size').value).toBe('42');
    expect(document.activeElement).toBe(outer.querySelector('[aria-label="关闭弹窗"]'));
  });

  it('Modal关闭返回原trigger，trigger移除后回阅读标题', async () => {
    function Screen() {
      const [open, setOpen] = useState(false), [showTrigger, setShowTrigger] = useState(true);
      return <main><button className="reader-title-button">阅读标题</button>{showTrigger && <button id="trigger" onClick={() => setOpen(true)}>设置</button>}{open && <Modal title="测试弹窗" onClose={() => setOpen(false)}><button id="remove-trigger" onClick={() => setShowTrigger(false)}>移除触发器</button></Modal>}</main>;
    }
    await render(<Screen />);
    container.querySelector('#trigger').focus(); await click('#trigger');
    await click('[aria-label="关闭弹窗"]');
    expect(document.activeElement.id).toBe('trigger');
    await click('#trigger'); await click('#remove-trigger'); await click('[aria-label="关闭弹窗"]');
    expect(document.activeElement.className).toBe('reader-title-button');
  });

  it('保存失败保留草稿且保留全局失败重试上下文', async () => {
    const retry = vi.fn(), options = props({ onChange: vi.fn(async () => { throw new Error('quota'); }) });
    await render(<SaveStatusContext.Provider value={{ messages: ['磁盘未保存'], retrying: false, retry }}><SettingsPanel {...options} /></SaveStatusContext.Provider>);
    await change(container.querySelector('#font-size'), '40');
    await click('.settings-footer .primary-button');
    expect(options.onClose).not.toHaveBeenCalled();
    expect(container.textContent).toContain('设置未保存，请重试');
    expect(container.querySelector('#font-size').value).toBe('40');
    await click('.save-status button'); expect(retry).toHaveBeenCalledOnce();
  });

  it('tabs具有关联panel与单一tabstop，方向键和首尾键切换，会话内记住分组', async () => {
    await render(<SettingsPanel {...props()} />); await group('文字');
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    expect(tabs.filter(tab => tab.tabIndex === 0)).toHaveLength(1);
    for (const tab of tabs) expect(document.getElementById(tab.getAttribute('aria-controls')).getAttribute('aria-labelledby')).toBe(tab.id);
    await act(async () => { tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(document.activeElement).toBe(tabs.at(-1));
    expect(tabs.at(-1).getAttribute('aria-selected')).toBe('true');
    await act(async () => { tabs.at(-1).dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); });
    expect(document.activeElement).toBe(tabs[0]);
    await act(async () => { tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); });
    await render(null); await render(<SettingsPanel {...props()} />);
    expect(container.querySelector('[role="tab"][aria-selected="true"]').textContent).toBe('听书');
  });

  it('恢复当前分组只改变所属字段，恢复全部必须确认且仍不保存', async () => {
    const options = props({ settings: { ...defaultSettings, cursorMode: 'pointer', fontSize: 48, speed: 390, cursorWords: 17, pageColor: '#336699' } });
    await render(<SettingsPanel {...options} />); await group('文字');
    await click('[data-reset="group"]');
    expect(container.querySelector('.settings-reset-confirm')).toBeTruthy();
    expect(document.activeElement.textContent).toBe('继续编辑');
    expect(container.querySelector('#font-size').value).toBe('48');
    await click('.settings-reset-confirm button:last-child');
    expect(container.querySelector('#font-size').value).toBe(String(defaultSettings.fontSize));
    expect(container.querySelector('#reading-speed').value).toBe('390');
    expect(container.querySelector('#cursor-words').value).toBe('17');
    await click('[data-reset="all"]');
    expect(container.querySelector('.settings-reset-confirm')).toBeTruthy();
    expect(document.activeElement.textContent).toBe('继续编辑');
    expect(container.querySelector('#reading-speed').value).toBe('390');
    await click('.settings-reset-confirm button:last-child');
    expect(container.querySelector('#reading-speed').value).toBe(String(defaultSettings.speed));
    expect(options.onChange).not.toHaveBeenCalled();
  });

  it('高级参数默认折叠但不会被字号或密度选择清零，念诵禁句末仍保留值', async () => {
    const options = props({ settings: { ...defaultSettings, cursorWords: 17, trailFadeLines: 23, maxLines: 19, sentenceMode: true }, readingMode: 'reciting' });
    await render(<SettingsPanel {...options} />); await group('排版');
    expect([...container.querySelectorAll('.settings-advanced')].every(item => !item.open)).toBe(true);
    const density = container.querySelector('[aria-label="阅读密度"] button');
    await act(async () => density.click());
    expect(container.querySelector('#font-size').value).toBe(String(defaultSettings.fontSize));
    expect(container.querySelector('#max-lines').disabled).toBe(true);
    expect(container.querySelector('#sentence-mode').disabled).toBe(true);
    expect(container.querySelector('#sentence-mode').checked).toBe(true);
    await click('.settings-footer .primary-button');
    expect(options.onChange.mock.lastCall[0]).toMatchObject({ density: 'relaxed', fontSize: defaultSettings.fontSize, maxLines: 19, cursorWords: 17, trailFadeLines: 23, sentenceMode: true });
    expect(options.onChange.mock.lastCall[0]).not.toHaveProperty('mode');
  });

  it('指引线正向开关保留颜色；减少动态效果时不启动演示', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const options = props(); await render(<SettingsPanel {...options} />); await group('指引线');
    expect(container.querySelector('#guide-visible').checked).toBe(true);
    expect(container.querySelector('.settings-preview-actions button').disabled).toBe(true);
    await click('#guide-visible'); await click('.settings-footer .primary-button');
    expect(options.onChange.mock.lastCall[0]).toMatchObject({ cursorTransparent: true, cursorColor: defaultSettings.cursorColor });
    expect(container.textContent).toContain('已遵循系统减少动态效果');
  });

  it('用户主动演示可停止且10秒自动停止，不改设置', async () => {
    vi.useFakeTimers(); const options = props(); await render(<SettingsPanel {...options} />);
    const button = container.querySelector('.settings-preview-actions button');
    await act(async () => button.click()); expect(button.textContent).toBe('停止演示');
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(button.textContent).toBe('演示指引线'); expect(options.onChange).not.toHaveBeenCalled();
  });

  it('指引线演示按阅读速度逐帧连续推进，不按整格跳动', async () => {
    vi.useFakeTimers(); const options = props({ settings: { ...defaultSettings, cursorMode: 'pointer' } });
    await render(<SettingsPanel {...options} />);
    const button = container.querySelector('.settings-preview-actions button');
    const line = container.querySelector('.preview-underline') as HTMLElement;
    await act(async () => button.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    const first = parseFloat(line.style.left);
    expect(first).toBeGreaterThan(0);
    expect(Number.isInteger(first / 10)).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(parseFloat(line.style.left)).toBeGreaterThan(first);
    expect(options.onChange).not.toHaveBeenCalled();
  });

  it('默认留痕渐隐的演示按阅读速度逐帧增长，不按整格跳动', async () => {
    vi.useFakeTimers(); const options = props(); await render(<SettingsPanel {...options} />);
    const line = container.querySelector('.preview-underline') as HTMLElement;
    await act(async () => container.querySelector('.settings-preview-actions button').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    const first = parseFloat(line.style.width);
    expect(first).toBeGreaterThan(10);
    expect(Number.isInteger(first / 10)).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(parseFloat(line.style.width)).toBeGreaterThan(first);
    expect(options.onChange).not.toHaveBeenCalled();
  });

  it('未保存打开备份先确认，不会无提示丢草稿', async () => {
    const options = props({ onBackup: vi.fn() }); await render(<SettingsPanel {...options} />);
    await change(container.querySelector('#font-size'), '44'); await click('[data-settings-backup]');
    expect(options.onBackup).not.toHaveBeenCalled();
    await click('.settings-discard button:last-child');
    expect(options.onBackup).toHaveBeenCalledOnce(); expect(options.onChange).not.toHaveBeenCalled();
  });

  it('无效读音明确展示行号原因，保存按钮提示未启用而保留草稿文字', async () => {
    const options = props(); await render(<SettingsPanel {...options} />); await group('听书');
    await change(container.querySelector('#speech-rules'), '甲=乙\n甲=丙\n无等号\n长词=短');
    expect(container.querySelector('#speech-rule-errors').textContent).toContain('第 2 行：原词重复');
    expect(container.querySelector('#speech-rule-errors').textContent).toContain('第 3 行：');
    expect(container.querySelector('.settings-footer .primary-button').textContent).toContain('3 行读音未启用');
    await click('.settings-footer .primary-button');
    expect(options.onChange.mock.lastCall[0].speechRules).toContain('无等号');
  });

  it('环境音试听独立于阅读实例，显式停止、切组和10秒到时都会释放', async () => {
    vi.useFakeTimers();
    const start = vi.spyOn(AmbientAudio.prototype, 'start').mockImplementation(() => {});
    const stop = vi.spyOn(AmbientAudio.prototype, 'stopSession');
    const options = props(); await render(<SettingsPanel {...options} />); await group('环境音');
    await click('[data-preview="ambient"]');
    expect(start.mock.contexts[0]).not.toBe(ambientAudio);
    expect(start.mock.calls[0][0].ambientEnabled).toBe(true);
    expect(container.querySelector('#ambient-enabled').checked).toBe(false);
    const preview = start.mock.contexts[0];
    const before = stop.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(stop.mock.calls.length).toBeGreaterThan(before); expect(stop.mock.contexts.at(-1)).toBe(preview);
    expect(container.textContent).toContain('10 秒试听已结束');
    await click('[data-preview="ambient"]'); await group('文字');
    expect(stop.mock.contexts.at(-1)).toBe(preview); expect(options.onChange).not.toHaveBeenCalled();
    expect(stop.mock.contexts).not.toContain(ambientAudio);
  });

  it('网页版语音试听明确不可用，不指引去手机系统下载', async () => {
    await render(<SettingsPanel {...props()} />); await group('听书');
    await click('[data-preview="speech"]');
    expect(env.speechDrivers).toHaveLength(0);
    expect(container.querySelector('[data-speech-preview]').textContent).toContain('网页版不支持');
    expect(container.querySelector('.speech-settings').textContent).not.toContain('手机系统');
  });

  it('语音只在显式手势准备，用草稿音色规则与固定短句；start、结束均有反馈', async () => {
    env.native = true; env.speechStarts = true;
    const options = props({ settings: { ...defaultSettings, speechVoice: 'zh-CN', speechRules: '甲=乙' } });
    await render(<SettingsPanel {...options} />); await group('听书');
    expect(env.speechDrivers).toHaveLength(0);
    await click('[data-preview="speech"]'); const driver = env.speechDrivers[0];
    expect(driver.getOptions()).toEqual({ engine: 'system', voice: 'zh-CN', rules: [{ from: '甲', to: '乙' }] });
    expect(driver.speak.mock.calls[0][0]).toBe('把目光留在此刻，一字一句，从容阅读。');
    expect(container.querySelector('[data-speech-preview]').textContent).toContain('正在试听');
    await act(async () => { driver.finish(); });
    expect(driver.stop).toHaveBeenCalledOnce(); expect(container.querySelector('[data-speech-preview]').textContent).toBe('试听已结束');
    expect(options.onChange).not.toHaveBeenCalled();
  });

  it('未start的语音6秒停止，迟到回调不会复活，已start最多12秒', async () => {
    vi.useFakeTimers(); env.native = true;
    await render(<SettingsPanel {...props()} />); await group('听书'); await click('[data-preview="speech"]');
    const waiting = env.speechDrivers[0];
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(waiting.stop).toHaveBeenCalledOnce(); expect(container.querySelector('[data-speech-preview]').textContent).toContain('6 秒内未开始');
    await act(async () => { waiting.started(); waiting.finish(); });
    expect(container.querySelector('[data-speech-preview]').textContent).toContain('6 秒内未开始');
    env.speechStarts = true; await click('[data-preview="speech"]');
    const started = env.speechDrivers[1]; await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(started.stop).toHaveBeenCalledOnce(); expect(container.querySelector('[data-speech-preview]').textContent).toContain('12 秒试听已结束');
  });

  it('试听准备中关设置后迟到prepare不发声，失败显示错误，后台立即停止', async () => {
    env.native = true; env.speechPendingPrepare = true;
    await render(<SettingsPanel {...props()} />); await group('听书'); await click('[data-preview="speech"]');
    const preparing = env.speechDrivers[0]; await render(null);
    await act(async () => preparing.ready());
    expect(preparing.speak).not.toHaveBeenCalled(); expect(preparing.stop).toHaveBeenCalledOnce();
    env.speechPendingPrepare = false; env.speechFailure = '此设备没有离线中文语音';
    await render(<SettingsPanel {...props()} />); await group('听书'); await click('[data-preview="speech"]');
    expect(container.querySelector('[data-speech-preview]').textContent).toContain('试听失败：此设备没有离线中文语音');
    env.speechFailure = ''; env.speechStarts = true; await click('[data-preview="speech"]');
    const speaking = env.speechDrivers.at(-1);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(speaking.stop).toHaveBeenCalledOnce(); expect(container.querySelector('[data-speech-preview]').textContent).toBe('试听已停止');
  });
});

describe('备份生成与外部确认不混淆', () => {
  it('生成只记录生成时间，手动确认后才记录外部保存', async () => {
    const { saveBackupHistory } = await import('./storage');
    await render(<BackupPanel onClose={() => {}} onReload={async () => {}} onSettingsSaved={() => {}} waitWrites={async () => {}} />);
    await click('.tools-actions button:first-child');
    expect(saveBackupHistory.mock.lastCall[0]).toHaveProperty('generatedAt');
    expect(saveBackupHistory.mock.lastCall[0]).not.toHaveProperty('confirmedAt');
    expect(container.querySelector('.backup-download')).toBeTruthy();
    await click('.backup-confirm');
    expect(saveBackupHistory.mock.lastCall[0]).toHaveProperty('confirmedAt');
    expect(saveBackupHistory.mock.lastCall[0].confirmedGeneratedAt).toBe(saveBackupHistory.mock.lastCall[0].generatedAt);
  });
  it('应急导出跳过失败的待保存队列并明确显示未包含数据', async () => {
    const { exportReadableBackup, exportBackup } = await import('./storage');
    const waitWrites = vi.fn(async () => { throw new Error('界面保存失败'); });
    await render(<BackupPanel onClose={() => {}} onReload={async () => {}} onSettingsSaved={() => {}} waitWrites={waitWrites} />);
    await click('.backup-modal > .backup-settings input');
    await click('.tools-actions button:first-child');
    expect(waitWrites).not.toHaveBeenCalled(); expect(exportReadableBackup).toHaveBeenCalledOnce(); expect(exportBackup).not.toHaveBeenCalled();
    expect(container.querySelector('.backup-warnings').textContent).toContain('未包含在应急文件');
    expect(container.textContent).toContain('非完整备份');
  });
});
