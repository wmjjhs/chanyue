// 版权所有：波哥
// @vitest-environment jsdom
// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Reader, { sourceSelection, writeSelectionText } from './Reader';
import { defaultSettings } from './model';
import { sampleBooks } from './samples';

const control = vi.hoisted(() => ({
  platform: 'web',
  speechPause: vi.fn(), speechStart: vi.fn(async () => {}), speechSeek: vi.fn(async () => {}), speechStep: vi.fn(), speechRate: vi.fn(async () => {}), speechRestore: vi.fn(), preflight: vi.fn(async () => ({ available: true, neural: false, voices: [] })),
  snapshot: {
    active: false, speaking: false, completed: false, focus: 0, spokenEnd: 3,
    seekId: 0, startedId: 0, duration: 0, rate: 1, source: 0, error: '',
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => control.platform,
    isNativePlatform: () => control.platform !== 'web',
  },
  registerPlugin: () => ({ prepare: async () => ({}), speak: async () => {}, stop: async () => {}, addListener: async () => ({ remove: async () => {} }) }),
}));
vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: vi.fn() })), minimizeApp: vi.fn(async () => {}) },
}));
vi.mock('./ambient-audio', () => ({
  ambientAudio: {
    subscribe: () => () => {}, getSnapshot: () => 'idle', getError: () => null,
    configure: vi.fn(), start: vi.fn(), stopSession: vi.fn(),
  },
  ambientNames: { rain: '雨', wind: '风', stream: '溪' },
}));
vi.mock('./reading-renderer', () => ({
  ReadingRenderer: class { paint = vi.fn(); dispose = vi.fn(); },
}));
vi.mock('./listening', () => ({
  SentenceListening: class {
    subscribe = () => () => {};
    getSnapshot = () => control.snapshot;
    pause = control.speechPause; start = control.speechStart; seek = control.speechSeek; step = control.speechStep; setRate = control.speechRate; restore = control.speechRestore;
  },
  DEFAULT_SPEECH_SPEED: 5,
  adaptiveSpeechSpeed: () => 5, measuredSpeechSpeed: () => 5, smoothSpeechSpeed: () => 5,
}));
vi.mock('./system-speech', () => ({ preflightSpeech: control.preflight, createSystemSpeech: () => ({ prepare: async () => {}, speak: async () => {}, stop: async () => {} }) }));
vi.mock('./reading-layout', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, rowAtSource: () => 0 };
});
vi.mock('./ReadingTools', () => ({
  ReadingTools: props => <div data-testid="tools">
    <button onClick={() => props.onViewChange({ tab: 'search' })}>页签</button>
    <button onClick={() => props.onJump(5)}>跳转</button>
    <button onClick={() => props.onReturn()}>返回刚才</button>
    <button onClick={() => void props.onPractice()}>练习</button>
    <button onClick={() => void props.onMode('listening')}>听书</button>
    <button onClick={() => void props.onMode('practice')}>背诵</button>
    <button onClick={() => void props.onMode('reciting')}>念诵</button>
    <button onClick={() => void props.onSpeechRate(1.5)}>语速</button>
    <button onClick={() => props.onFocus()}>收起</button>
    <button onClick={() => props.onClose()}>关闭工具</button>
  </div>,
}));
vi.mock('./RecitationPanel', () => ({
  RecitationPanel: props => <div data-testid="practice">
    <button onClick={() => void props.onSave({ source: 0, span: 1, mask: 'full', unit: 'paragraph' })}>保存练习</button>
    <button onClick={() => props.onClose()}>结束练习</button>
  </div>,
}));

let root, container;
const props = (overrides = {}) => ({
  book: sampleBooks[0], settings: defaultSettings,
  onBack: vi.fn(), onSettings: vi.fn(), onProgress: vi.fn(),
  blocked: false, onBookState: vi.fn(async () => {}), ...overrides,
});
const renderReader = async overrides => {
  await act(async () => { root.render(<Reader {...props(overrides)} />); });
};
const click = async selector => {
  const element = container.querySelector(selector);
  if (!element) throw new Error(`找不到元素：${selector}`);
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
};
const keydown = async (key, options = {}) => {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...options }));
  });
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  control.platform = 'web';
  for (const callback of [control.speechPause, control.speechStart, control.speechSeek, control.speechStep, control.speechRate, control.speechRestore, control.preflight]) callback.mockClear();
  control.snapshot = { active: false, speaking: false, completed: false, focus: 0, spokenEnd: 3, seekId: 0, startedId: 0, duration: 0, rate: 1, source: 0, error: '' };
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 360 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 640 });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('阅读器主屏', () => {
  it('渲染阅读区并支持播放、翻页、页码跳转与键盘操作', async () => {
    await renderReader();
    expect(container.querySelector('.reader-v2')).toBeTruthy();
    await click('.play-button');
    await click('.step-button:nth-child(1)');
    await click('.step-button:nth-child(3)');
    await keydown(' ');
    await keydown('ArrowLeft');
    await keydown('ArrowRight');
    const input = container.querySelector('#reading-page');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2');
      container.querySelector('.page-navigation').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await click('button[aria-label="阅读设置"]');
    await click('button[aria-label="返回书架"]');
  });

  it('展开工具面板后跳转、返回、切换模式与收起操作区', async () => {
    await renderReader();
    const toolButton = async index => {
      if (!container.querySelector('[data-testid="tools"]')) await click('.reader-title-button');
      await click(`[data-testid="tools"] button:nth-child(${index})`);
    };
    await toolButton(1);
    expect(container.querySelector('[data-testid="tools"]')).toBeTruthy();
    await toolButton(2);
    await toolButton(3);
    await toolButton(8);
    await toolButton(9);
    expect(container.querySelector('.focus-restore')).toBeTruthy();
    await keydown('Escape');
    for (const index of [4, 5, 6, 7, 10]) await toolButton(index);
  });

  it('按句模式、已完成与空文档分别给出对应状态', async () => {
    await renderReader({ settings: { ...defaultSettings, sentenceMode: true } });
    await click('.step-button:nth-child(1)');
    await click('.step-button:nth-child(3)');
    await click('.play-button');
    await act(async () => { root.render(<Reader {...props({ book: { ...sampleBooks[0], completed: true }, blocked: true })} />); });
    await act(async () => { root.render(<Reader {...props({ book: { ...sampleBooks[0], lines: ['。'] } })} />); });
    expect(container.querySelector('.play-button')?.disabled).toBe(true);
  });

  it('收起操作区后点击正文或恢复按钮可重新显示', async () => {
    await renderReader();
    await click('.reader-title-button');
    await click('[data-testid="tools"] button:nth-child(9)');
    await act(async () => {
      container.querySelector('.reading-workspace').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await click('.reader-title-button');
    await click('[data-testid="tools"] button:nth-child(9)');
    await click('.focus-restore');
  });

  it('系统返回、切后台与页面隐藏都会暂停并保存', async () => {
    await renderReader();
    await act(async () => { window.dispatchEvent(new Event('chanyue-back', { bubbles: true, cancelable: true })); });
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    control.platform = 'android';
    await act(async () => { root.render(<Reader {...props()} />); });
  });

  it('听书模式按真实发声驱动逐字跟随', async () => {
    control.snapshot = { ...control.snapshot, active: true, speaking: true, startedId: 1, duration: 2, spokenEnd: 6, error: '' };
    await renderReader({ book: { ...sampleBooks[0], readingPreference: { mode: 'listening', fontSize: 20, speed: 120, sentenceMode: false } } });
    const frame = globalThis.requestAnimationFrame.mock.calls[0]?.[0];
    if (frame) await act(async () => { frame(1000); });
    await click('.play-button');
    await click('.step-button:nth-child(1)');
    await click('.step-button:nth-child(3)');
    expect(container.querySelector('.reading-band')).toBeTruthy();
  });

  it('听书失败可重试，练习模式可保存与结束', async () => {
    control.snapshot = { ...control.snapshot, active: false, error: '语音不可用' };
    await renderReader({ book: { ...sampleBooks[0], readingPreference: { mode: 'listening', fontSize: 20, speed: 120, sentenceMode: false } } });
    await click('.listening-error button');
    await act(async () => { root.render(<Reader key="practice" {...props({ book: { ...sampleBooks[0], readingPreference: { mode: 'practice', fontSize: 20, speed: 120, sentenceMode: false } } })} />); });
    expect(container.querySelector('[data-testid="practice"]')).toBeTruthy();
    await click('[data-testid="practice"] button:nth-child(1)');
    await click('[data-testid="practice"] button:nth-child(2)');
  });

  it('播放帧推进时会持续刷新进度并持久化', async () => {
    await renderReader();
    await click('.play-button');
    const frame = globalThis.requestAnimationFrame.mock.calls[0]?.[0];
    if (frame) {
      await act(async () => { frame(1000); });
      await act(async () => { frame(2600); });
    }
    expect(container.querySelector('.reading-band')).toBeTruthy();
  });

  it('按原始字符位置校准当前行', async () => {
    const { createDocument } = await import('./reading-layout');
    const model = createDocument(sampleBooks[0].lines);
    const punctuationIndices = model.wordOrdinal.map((value, index) => value < 0 ? index : -1).filter(index => index >= 0);
    const punctuation = punctuationIndices[punctuationIndices.length - 1] ?? 0;
    const source = model.offsets[punctuation];
    await renderReader({ book: { ...sampleBooks[0], character: source, line: 0 } });
    await click('.step-button:nth-child(1)');
    await click('.step-button:nth-child(3)');
    expect(container.querySelector('.reading-band')).toBeTruthy();
  });

  it('听书帧推进、速度自适应与状态回退', async () => {
    const listeningBook = { ...sampleBooks[0], readingPreference: { mode: 'listening', fontSize: 20, speed: 120, sentenceMode: false } };
    control.snapshot = { ...control.snapshot, active: true, speaking: true, startedId: 1, duration: 2, spokenEnd: 8, focus: 2 };
    await renderReader({ book: listeningBook });
    const frame = globalThis.requestAnimationFrame.mock.calls[0]?.[0];
    if (frame) {
      await act(async () => { frame(1000); });
      await act(async () => { frame(1160); });
    }
    control.snapshot = { ...control.snapshot, focus: 4 };
    await act(async () => { root.render(<Reader {...props({ book: listeningBook })} />); });
    control.snapshot = { ...control.snapshot, startedId: 2, duration: 0 };
    await act(async () => { root.render(<Reader {...props({ book: listeningBook })} />); });
    expect(container.querySelector('.reading-band')).toBeTruthy();
  });

  it('听书暂停后可恢复播放，切换其它方式会重置位置', async () => {
    const listeningBook = { ...sampleBooks[0], readingPreference: { mode: 'listening', fontSize: 20, speed: 120, sentenceMode: false } };
    await renderReader({ book: listeningBook });
    await click('.play-button');
    await click('.reader-title-button');
    await click('[data-testid="tools"] button:nth-child(6)');
    expect(container.querySelector('.reading-band')).toBeTruthy();
  });
});

describe('轻量快捷阅读', () => {
  const shortBook = { ...sampleBooks[0], lines: ['第一句。第二句话。最后一句。'], character: 0, line: 0, completed: false, readingPreference: undefined };
  const renderQuick = async (overrides = {}) => {
    const options = props(overrides);
    options.onQuickSettings = vi.fn(change => {
      options.settings = { ...options.settings, ...change };
      root.render(<Reader {...options} />);
    });
    await act(async () => { root.render(<Reader {...options} />); });
    return options;
  };
  const pointer = async (type, x, y) => {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { clientX: x, clientY: y, isPrimary: true, button: 0, pointerId: 1 });
    await act(async () => { container.querySelector('.flowing-text').dispatchEvent(event); });
  };

  it('可选回调缺省时不崩溃，禁用不可保存的调节但保留回看', async () => {
    await renderReader({ book: shortBook });
    await click('.reader-quick-toggle');
    expect(container.querySelector('.reader-quick-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.reader-quick-panel').getAttribute('role')).toBe('region');
    expect(container.querySelector('.reader-quick-panel').style.position).toBe('absolute');
    expect(document.activeElement).toBe(container.querySelector('.reader-quick-panel'));
    expect(container.querySelector('button[aria-label="增大字号"]').disabled).toBe(true);
    expect(container.querySelector('button[aria-label="提高阅读速度"]').disabled).toBe(true);
    expect(container.querySelector('.reader-quick-review').disabled).toBe(false);
    await click('.reader-quick-actions button:last-child');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.reader-quick-toggle'));
  });

  it('播放时快捷调速不暂停，调字号保留精确源位置，暂停时也不自动开始', async () => {
    const options = await renderQuick({ book: { ...shortBook, character: 5.25 }, settings: { ...defaultSettings, speed: 100, fontSize: 24 } });
    await click('.play-button');
    await click('.reader-quick-toggle');
    await click('button[aria-label="提高阅读速度"]');
    expect(options.onQuickSettings).toHaveBeenLastCalledWith({ speed: 120 });
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
    const frame = globalThis.requestAnimationFrame.mock.calls.at(-1)[0];
    await act(async () => { frame(1000); frame(1100); });
    expect(Number(container.querySelector('.reading-band').dataset.source)).toBeGreaterThan(5.25);
    const source = container.querySelector('.reading-band').dataset.source;
    await click('button[aria-label="增大字号"]');
    expect(options.onQuickSettings).toHaveBeenLastCalledWith({ fontSize: 26 });
    expect(container.querySelector('.reading-band').dataset.source).toBe(source);
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
    await click('.play-button');
    await click('button[aria-label="降低阅读速度"]');
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
    expect(container.querySelector('[aria-label="当前阅读速度"]').textContent).toBe('100 字/分');
  });

  it.each([
    [13, 35, '减小字号', '降低阅读速度', 12, 30],
    [63, 1595, '增大字号', '提高阅读速度', 64, 1600],
  ])('字号 %s 与字速 %s 靠近边界时夹紧并禁用越界按钮', async (fontSize, speed, fontButton, speedButton, expectedFont, expectedSpeed) => {
    const options = await renderQuick({ settings: { ...defaultSettings, fontSize, speed } });
    await click('.reader-quick-toggle');
    await click(`button[aria-label="${fontButton}"]`);
    await click(`button[aria-label="${speedButton}"]`);
    expect(options.onQuickSettings).toHaveBeenCalledWith({ fontSize: expectedFont });
    expect(options.onQuickSettings).toHaveBeenCalledWith({ speed: expectedSpeed });
    expect(container.querySelector(`button[aria-label="${fontButton}"]`).disabled).toBe(true);
    expect(container.querySelector(`button[aria-label="${speedButton}"]`).disabled).toBe(true);
  });

  it.each([
    ['句中', { character: 6 }, 4],
    ['句首字正在读', { character: 4.25 }, 4],
    ['句首', { character: 4 }, 0],
    ['书首', { character: 0 }, 0],
    ['已读完', { completed: true }, 9],
  ])('%s 回看一句正确定位而非退整页', async (_label, position, expected) => {
    const options = props({ book: { ...shortBook, ...position }, settings: { ...defaultSettings, sentenceMode: false } });
    await renderReader(options);
    await click('.reader-quick-toggle');
    await click('.reader-quick-review');
    expect(Number(container.querySelector('.reading-band').dataset.source)).toBe(expected);
    expect(options.onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ character: position.completed ? shortBook.lines.join('\n').length : position.character, completed: !!position.completed }));
    expect(container.querySelector('.reader-preview-bar').textContent).toContain('原进度未改变');
    expect(container.querySelector('.reader-v2').dataset.reviewing).toBe('true');
    expect(container.querySelector('.reader-review-status').textContent).toContain('已回到句首');
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
    expect(container.querySelector('.step-button').getAttribute('aria-label')).toBe('后退一页');
  });

  it('播放中回看先暂停，重复回看逐句退且开始后清除提示', async () => {
    await renderReader({ book: { ...shortBook, character: 11 } });
    await click('.play-button');
    await click('.reader-quick-toggle');
    await click('.reader-quick-review');
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
    expect(Number(container.querySelector('.reading-band').dataset.source)).toBe(9);
    await click('.reader-quick-review');
    expect(Number(container.querySelector('.reading-band').dataset.source)).toBe(4);
    await click('.play-button');
    expect(container.querySelector('.reader-v2').dataset.reviewing).toBe('false');
    expect(container.querySelector('.reader-review-status')).toBeNull();
  });

  it('没有句子的空文档安全禁用回看', async () => {
    await renderReader({ book: { ...shortBook, lines: ['。'] } });
    await click('.reader-quick-toggle');
    expect(container.querySelector('.reader-quick-review').disabled).toBe(true);
  });

  it('有效正文点击切换浮层，播放中点击先暂停且显示控制', async () => {
    await renderReader();
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeTruthy();
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    await click('.play-button');
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeTruthy();
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
  });

  it('选择正文、滑动、取消手势不触发，也不会暂停', async () => {
    await renderReader();
    await click('.play-button');
    const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '选中的正文' });
    await click('.flowing-text');
    selection.mockRestore();
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    await pointer('pointerdown', 20, 20);
    await pointer('pointermove', 20, 70);
    await pointer('pointerup', 20, 70);
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    await pointer('pointerdown', 20, 20);
    await pointer('pointercancel', 20, 20);
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
    await pointer('pointerdown', 20, 20);
    await pointer('pointerup', 22, 22);
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeTruthy();
  });

  it('长按与抬手时才检测到的拖动不误开浮层', async () => {
    await renderReader();
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    await pointer('pointerdown', 20, 20);
    now.mockReturnValue(1700);
    await click('.flowing-text');
    now.mockRestore();
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    await pointer('pointerdown', 20, 20);
    await pointer('pointerup', 90, 20);
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
  });

  it('专注态点正文只切换播放，不退出专注也不弹面板', async () => {
    await renderReader();
    await click('.reader-title-button');
    await click('[data-testid="tools"] button:nth-child(9)');
    expect(container.querySelector('.reader-focused')).toBeTruthy();
    expect(container.querySelector('.focus-play')).toBeTruthy();
    expect(container.querySelector('.reader-header').hidden).toBe(true);
    await click('.flowing-text');
    expect(container.querySelector('.reader-focused')).toBeTruthy();
    expect(container.querySelector('.reader-header').hidden).toBe(true);
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
    await click('.flowing-text');
    expect(container.querySelector('.reader-focused')).toBeTruthy();
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
  });

  it('进入专注态恢复被打断的播放，播放按钮可直接暂停', async () => {
    await renderReader();
    await click('.play-button');
    await click('.reader-title-button');
    await click('[data-testid="tools"] button:nth-child(9)');
    expect(container.querySelector('.reader-focused')).toBeTruthy();
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
    await click('.focus-play');
    expect(container.querySelector('.reader-focused')).toBeTruthy();
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
    await click('.focus-play');
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
  });

  it('Esc 和 Android back 优先收起浮层并恢复入口焦点', async () => {
    const options = props();
    await renderReader(options);
    await click('.reader-quick-toggle');
    await keydown('Escape');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.reader-quick-toggle'));
    await click('.reader-quick-toggle');
    await act(async () => { window.dispatchEvent(new Event('chanyue-back', { cancelable: true })); });
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    expect(options.onBack).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event('chanyue-back', { cancelable: true })); });
    expect(options.onBack).toHaveBeenCalledOnce();
  });

  it('打开设置、工具或练习时收起浮层，弹窗期间正文不能唤起', async () => {
    const options = props();
    await renderReader(options);
    await click('.reader-quick-toggle');
    await click('button[aria-label="阅读设置"]');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    expect(options.onSettings).toHaveBeenCalledOnce();
    await click('.reader-quick-toggle');
    await act(async () => { root.render(<Reader {...options} blocked />); });
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    await act(async () => { root.render(<Reader {...options} />); });
    await click('.reader-quick-toggle');
    await click('.reader-title-button');
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
    await click('[data-testid="tools"] button:nth-child(4)');
    await click('.flowing-text');
    expect(container.querySelector('[data-testid="practice"]')).toBeTruthy();
    expect(container.querySelector('.reader-quick-panel')).toBeNull();
  });

  it('正文 Enter 可访问浮层，但按钮和输入框空格不被全局播放快捷键劫持', async () => {
    await renderQuick();
    await act(async () => { container.querySelector('.reading-workspace').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(container.querySelector('.reader-quick-panel')).toBeTruthy();
    for (const selector of ['.reader-quick-panel', 'button[aria-label="增大字号"]', '#reading-page']) {
      const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
      await act(async () => { container.querySelector(selector).dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
  });

  it('听书快捷速度调用独立倍速且回看不写普通阅读进度', async () => {
    control.snapshot = { ...control.snapshot, source: 4, focus: 4 };
    const options = await renderQuick({ book: { ...shortBook, character: 11, readingPreference: { mode: 'listening' } } });
    await click('.reader-quick-toggle');
    expect(container.querySelector('[aria-label="当前阅读速度"]')).toBeNull();
    expect(container.querySelector('[aria-label="当前听书倍速"]').textContent).toBe('1.0 倍');
    await click('button[aria-label="提高听书倍速"]');
    expect(control.speechRate).toHaveBeenLastCalledWith(1.1);
    expect(options.onQuickSettings).not.toHaveBeenCalled();
    await click('.reader-quick-review');
    expect(control.speechSeek).not.toHaveBeenCalled();
    expect(container.querySelector('.reader-preview-bar')).toBeTruthy();
    expect(options.onProgress).not.toHaveBeenCalled();
    expect(control.speechStart).not.toHaveBeenCalled();
  });

  it('听书播放中点正文暂停但不改写普通阅读位置', async () => {
    control.snapshot = { ...control.snapshot, active: true, speaking: true, source: 4, focus: 4, spokenEnd: 9 };
    const options = props({ book: { ...shortBook, character: 11, readingPreference: { mode: 'listening' } } });
    await renderReader(options);
    await click('.flowing-text');
    expect(container.querySelector('.reader-quick-panel')).toBeTruthy();
    expect(control.speechPause).toHaveBeenCalled();
    expect(control.speechStart).not.toHaveBeenCalled();
    expect(options.onProgress).not.toHaveBeenCalled();
  });

  it.each([[0.5, '降低听书倍速'], [2, '提高听书倍速']])('听书倍速 %s 到边界后不能继续越界', async (rate, label) => {
    control.snapshot = { ...control.snapshot, rate };
    await renderReader({ book: { ...shortBook, readingPreference: { mode: 'listening' } } });
    await click('.reader-quick-toggle');
    expect(container.querySelector(`button[aria-label="${label}"]`).disabled).toBe(true);
  });
});

describe('阅读方式、临时查看与选区安全', () => {
  const small = { ...sampleBooks[0], title: '一部有完整长标题的测试书', lines: ['第一句。第二句。第三句。'], character: 8, completed: false, readingPreference: { mode: 'reading', fontSize: 24, speed: 150, sentenceMode: true } };
  it('单一入口仅三个一级选项，跨模式先选位置，确认才保存且不自动播放', async () => {
    const options = props({ book: { ...small, listening: { source: 12, completed: true, rate: 1.25 } } });
    await renderReader(options); await click('.reader-mode-entry');
    expect(Array.from(container.querySelectorAll('.reader-mode-options button')).map(button => button.textContent)).toEqual(['阅读', '听书', '背诵']);
    await click('.reader-mode-options button:nth-child(2)');
    expect(options.onBookState).not.toHaveBeenCalled(); expect(control.speechSeek).not.toHaveBeenCalled();
    expect(container.querySelector('.reader-mode-location').textContent).toContain('上次位置');
    await click('.reader-mode-location .secondary-button');
    expect(options.onBookState).toHaveBeenCalledWith({ readingPreference: { ...small.readingPreference, mode: 'listening' } });
    expect(control.speechRestore).toHaveBeenCalledWith({ source: 12, completed: true, rate: 1.25 });
    expect(control.speechStart).not.toHaveBeenCalled(); expect(options.onProgress).not.toHaveBeenCalled();
  });
  it('听书采用相同source句首锚点，阅读原进度保持；连续念诵不覆盖raw句末偏好', async () => {
    const options = props({ book: { ...small, character: 6 } });
    await renderReader(options); await click('.reader-mode-entry'); await click('.reader-mode-options button:nth-child(2)');
    await click('.reader-mode-location .primary-button');
    expect(options.onBookState).toHaveBeenCalledWith(expect.objectContaining({ listening: { source: 4, completed: false, rate: 1 } }));
    expect(options.onProgress).not.toHaveBeenCalled();
    await click('.reader-mode-entry'); await click('.reader-reading-presets button');
    expect(options.onBookState).toHaveBeenLastCalledWith({ readingPreference: { ...small.readingPreference, mode: 'reciting' } });
  });
  it('网页或缺中文语音的预检失败不写入模式，可重试进入选择', async () => {
    const options = props({ book: small });
    control.preflight.mockRejectedValueOnce(new Error('网页版不能使用设备离线语音'));
    await renderReader(options); await click('.reader-mode-entry'); await click('.reader-mode-options button:nth-child(2)');
    expect(container.querySelector('.reading-mode-modal').textContent).toContain('网页版');
    expect(options.onBookState).not.toHaveBeenCalled(); expect(control.speechStart).not.toHaveBeenCalled();
    await click('.reader-mode-options button:nth-child(2)'); expect(container.querySelector('.reader-mode-location')).toBeTruthy();
  });
  it('查阅和后台不写临时位置，明确继续才提交且返回恢复原完成状态', async () => {
    const options = props({ book: small }); await renderReader(options);
    await click('.reader-title-button'); await click('[data-testid="tools"] button:nth-child(2)');
    expect(container.querySelector('.reading-band').dataset.source).toBe('5');
    expect(options.onProgress.mock.calls.every(([value]) => value.character === 8)).toBe(true);
    options.onProgress.mockClear();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(options.onProgress).not.toHaveBeenCalled();
    await click('.reader-preview-bar button:first-of-type');
    expect(container.querySelector('.reading-band').dataset.source).toBe('8'); expect(options.onProgress).not.toHaveBeenCalled();
    await click('.reader-title-button'); await click('[data-testid="tools"] button:nth-child(2)'); options.onProgress.mockClear();
    await click('.reader-preview-bar button:last-of-type');
    expect(options.onProgress).toHaveBeenCalledWith(expect.objectContaining({ character: 5, completed: false }));
    expect(container.querySelector('.reader-preview-bar')).toBeNull();
  });
  it('听书临时查看不seek，提交失败可返回原听书点', async () => {
    control.snapshot = { ...control.snapshot, source: 8, focus: 8 };
    const options = props({ book: { ...small, readingPreference: { ...small.readingPreference, mode: 'listening' } }, onBookState: vi.fn(async () => { throw new Error('disk'); }) });
    await renderReader(options); await click('.reader-title-button'); await click('[data-testid="tools"] button:nth-child(2)');
    await click('.reader-preview-bar button:last-of-type');
    expect(control.speechSeek).not.toHaveBeenCalled(); expect(control.speechRestore).not.toHaveBeenCalled();
    expect(container.textContent).toContain('仍可返回');
    await click('.reader-preview-bar button:first-of-type'); expect(container.querySelector('.reading-band').dataset.source).toBe('8');
    expect(options.onProgress).not.toHaveBeenCalled();
  });
  it('明确开始等待保存期间进入后台，保存完成也不能迟到发声', async () => {
    let resolve!: () => void;
    control.snapshot = { ...control.snapshot, source: 8, focus: 8 };
    const options = props({ book: { ...small, readingPreference: { ...small.readingPreference, mode: 'listening' } }, onBookState: vi.fn(() => new Promise<void>(yes => { resolve = yes; })) });
    await renderReader(options); await click('.reader-title-button'); await click('[data-testid="tools"] button:nth-child(2)');
    await click('.play-button');
    await act(async () => { window.dispatchEvent(new Event('pagehide')); resolve(); });
    expect(control.speechStart).not.toHaveBeenCalled(); expect(control.speechRestore).toHaveBeenCalled();
  });
  it('标题包含完整书名，视觉字span不重复读，提供非live当前正文', async () => {
    await renderReader({ book: small });
    expect(container.querySelector('.reader-title-button').getAttribute('aria-label')).toContain(small.title);
    expect(container.querySelector('.reader-title-button').title).toBe(small.title);
    expect(container.querySelector('.flowing-text').getAttribute('aria-hidden')).toBe('true');
    const readable = container.querySelector('[aria-label="当前显示正文"]');
    expect(readable.textContent).toBe('第三句。'); expect(readable.hasAttribute('aria-live')).toBe(false);
  });
  it('选区按source取原文，跨缺失正文或半代理对拒绝而不修改原文', () => {
    const original = '甲😀乙丙。', root = document.createElement('div'); document.body.append(root);
    const add = (source, value) => { const glyph = document.createElement('span'); glyph.className = 'reading-glyph'; glyph.dataset.source = String(source); glyph.textContent = value; root.append(glyph); return glyph.firstChild; };
    const first = add(0, '甲'), emoji = add(1, '😀'), last = add(4, '丙');
    const selection = window.getSelection(), range = document.createRange();
    try {
      range.setStart(first, 0); range.setEnd(emoji, 2); selection.removeAllRanges(); selection.addRange(range);
      expect(sourceSelection(root, selection, original)).toEqual({ start: 0, end: 3 });
      range.setEnd(last, 1); expect(() => sourceSelection(root, selection, original)).toThrow('未显示');
      range.setStart(emoji, 1); range.setEnd(emoji, 2); expect(() => sourceSelection(root, selection, original)).toThrow('不能拆开');
      expect(root.textContent).toBe('甲😀丙');
    } finally { selection.removeAllRanges(); root.remove(); }
  });
  it('复制正文选区写入连续原文，非正文选区不拦截', () => {
    const original = '甲乙丙丁戊。', root = document.createElement('div'); document.body.append(root);
    const add = (source, value) => { const glyph = document.createElement('span'); glyph.className = 'reading-glyph'; glyph.dataset.source = String(source); glyph.textContent = value; root.append(glyph); return glyph.firstChild; };
    const nodes = [0, 1, 2, 3, 4, 5].map((at, index) => [at, original[index]] as const).map(([source, value]) => add(source, value));
    const selection = window.getSelection(), range = document.createRange();
    const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
    const written: string[] = [];
    Object.defineProperty(event, 'clipboardData', { value: { setData: (type: string, value: string) => { if (type === 'text/plain') written.push(value); } } });
    const outside = document.createElement('span'); outside.textContent = '界面文字'; document.body.append(outside);
    try {
      range.setStart(nodes[0], 0); range.setEnd(nodes[2], 1); selection.removeAllRanges(); selection.addRange(range);
      expect(writeSelectionText(event, root, selection, original)).toBe(true);
      expect(written).toEqual(['甲乙丙']);
      // 模拟隐藏标点排版：字形源位置不连续时仍按覆盖区间写回连续原文。
      (nodes[2] as Node).parentElement!.remove();
      range.setStart(nodes[0], 0); range.setEnd(nodes[3], 1); selection.removeAllRanges(); selection.addRange(range);
      expect(writeSelectionText(event, root, selection, original)).toBe(true);
      expect(written).toEqual(['甲乙丙', '甲乙丙丁']);
      range.setStart(outside.firstChild!, 0); range.setEnd(outside.firstChild!, 1); selection.removeAllRanges(); selection.addRange(range);
      expect(writeSelectionText(event, root, selection, original)).toBe(false);
      expect(written).toEqual(['甲乙丙', '甲乙丙丁']);
      selection.removeAllRanges();
      expect(writeSelectionText(event, root, selection, original)).toBe(false);
    } finally { selection.removeAllRanges(); root.remove(); outside.remove(); }
  });
  it('默认手工翻页只在首次进入时说明一次', async () => {
    localStorage.removeItem('chanyue-manual-page-tip');
    await renderReader();
    expect(container.textContent).toContain('定页阅读：读完一屏会停下');
    expect(localStorage.getItem('chanyue-manual-page-tip')).toBe('1');
    await act(async () => { root.unmount(); root = createRoot(container); });
    await renderReader();
    expect(container.textContent).not.toContain('定页阅读：读完一屏会停下');
    localStorage.removeItem('chanyue-manual-page-tip');
  });
  it('播放按钮持有焦点时空格仍可暂停，按钮不再吞掉阅读快捷键', async () => {
    await renderReader();
    await click('.play-button');
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
    const button = container.querySelector('.play-button'); button.focus();
    await act(async () => { button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
  });
  it('触屏横向滑动被识别为翻页手势，不误触点击正文的快捷面板', async () => {
    await renderReader();
    const pointer = (type, x, buttons) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 200, button: 0, buttons });
      Object.defineProperties(event, { pointerType: { value: 'touch' }, isPrimary: { value: true } });
      return event;
    };
    await act(async () => {
      const el = container.querySelector('.reading-workspace');
      el.dispatchEvent(pointer('pointerdown', 200, 1));
      el.dispatchEvent(pointer('pointermove', 140, 1));
      el.dispatchEvent(pointer('pointerup', 80, 0));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 80, clientY: 200 }));
    });
    expect(container.querySelector('#reader-quick-panel')).toBeFalsy();
  });
  it('空正文给出可见空态与明确页码文案，越界页码给出应用内提示', async () => {
    await renderReader({ book: { ...sampleBooks[0], lines: ['。'] } });
    expect(container.querySelector('.reading-empty')).toBeTruthy();
    expect(container.querySelector('.reader-more').textContent).toContain('没有可阅读的正文');
    await act(async () => { root.unmount(); root = createRoot(container); });
    await renderReader();
    const input = container.querySelector('#reading-page');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '999');
      container.querySelector('.page-navigation').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain('请输入 1 –');
  });
  it('常亮不支持时温和提示，不影响开始阅读', async () => {
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
    await renderReader({ book: small, settings: { ...defaultSettings, keepAwake: true } });
    expect(container.textContent).toContain('不支持屏幕常亮');
    await click('.play-button'); expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('停止');
  });
  it('后台释放屏幕常亮且不会自动开始阅读', async () => {
    const release = vi.fn(async () => {}), request = vi.fn(async () => ({ release }));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    await renderReader({ book: small, settings: { ...defaultSettings, keepAwake: true } });
    expect(request).toHaveBeenCalledWith('screen');
    await act(async () => { window.dispatchEvent(new Event('pagehide')); }); expect(release).toHaveBeenCalledOnce();
    expect(container.querySelector('.play-button').getAttribute('aria-label')).toBe('开始');
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
  });
});

describe('阅读器状态分支矩阵', () => {
  const listeningBook = { ...sampleBooks[0], readingPreference: { mode: 'listening', fontSize: 20, speed: 120, sentenceMode: false } };
  const fresh = async (overrides = {}, snapshot = null) => {
    act(() => root.unmount());
    root = createRoot(container);
    control.snapshot = { active: false, speaking: false, completed: false, focus: 0, spokenEnd: 3, seekId: 0, startedId: 0, duration: 0, rate: 1, source: 0, error: '', ...snapshot };
    await renderReader(overrides);
  };
  const pulse = async () => {
    const frames = globalThis.requestAnimationFrame.mock.calls;
    const frame = frames[frames.length - 1]?.[0];
    if (frame) {
      await act(async () => { frame(1000); });
      await act(async () => { frame(1160); });
    }
    const play = container.querySelector('.play-button');
    if (play && !play.disabled) await click('.play-button');
    for (const selector of ['.step-button:nth-child(1)', '.step-button:nth-child(3)']) {
      const button = container.querySelector(selector);
      if (button && !button.disabled) await click(selector);
    }
  };

  const variants = [
    ['空文档', { book: { ...sampleBooks[0], lines: [''], contents: undefined, listening: undefined, readingPreference: undefined } }, null],
    ['已完成书籍', { book: { ...sampleBooks[0], completed: true, character: undefined, listening: undefined } }, null],
    ['带听读位置', { book: { ...sampleBooks[0], listening: { source: 3, completed: false, rate: 1.5 }, contents: [] } }, null],
    ['按句推进', { settings: { ...defaultSettings, sentenceMode: true } }, null],
    ['留痕淡出', { settings: { ...defaultSettings, cursorMode: 'trail', trailFade: true, trailFadeAvailable: true } }, null],
    ['语义段落', { settings: { ...defaultSettings, layoutMode: 'semantic' } }, null],
    ['被遮挡的阅读器', { blocked: true }, null],
    ['听书准备中', { book: listeningBook }, { active: true, speaking: false, error: '' }],
    ['听书已完成', { book: listeningBook }, { active: false, speaking: false, completed: true }],
    ['听书出错', { book: listeningBook }, { active: false, error: '语音不可用' }],
    ['听书发声中', { book: listeningBook }, { active: true, speaking: true, startedId: 7, duration: 0, spokenEnd: 9, focus: 4 }],
    ['背诵模式', { book: { ...sampleBooks[0], readingPreference: { mode: 'practice', fontSize: 20, speed: 120, sentenceMode: false } } }, null],
  ];

  it.each(variants)('%s 状态下渲染、推进与操作都不崩溃', async (_name, overrides, snapshot) => {
    await fresh(overrides, snapshot);
    expect(container.querySelector('.reader-v2')).toBeTruthy();
    await pulse();
    expect(container.querySelector('.reading-band')).toBeTruthy();
  });

  it('聚焦与恢复、页码输入与键盘组合', async () => {
    await fresh();
    await click('.reader-title-button');
    await click('[data-testid="tools"] button:nth-child(9)');
    expect(container.querySelector('.focus-restore')).toBeTruthy();
    await keydown('Escape');
    const input = container.querySelector('#reading-page');
    if (input) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2');
        container.querySelector('.page-navigation').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
    }
    for (const options of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) await keydown(' ', options);
    await keydown('Home');
    await keydown('End');
  });

  it('尺寸变化后重新测量排版', async () => {
    let observer;
    globalThis.ResizeObserver = class {
      constructor(callback) { observer = callback; }
      observe() {}
      disconnect() {}
    };
    await fresh();
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 420 });
    await act(async () => { observer?.([], {}); });
    expect(container.querySelector('.reader-v2')).toBeTruthy();
  });
});
