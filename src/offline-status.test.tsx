// 版权所有：波哥
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OfflineStatus } from './OfflineStatus';

const environment = vi.hoisted(() => ({ native: false }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => environment.native } }));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class Worker extends EventTarget {
  constructor(public state: ServiceWorkerState = 'installed') { super(); }
  postMessage = vi.fn();
}
class Registration extends EventTarget {
  active: Worker | null = null;
  waiting: Worker | null = null;
  installing: Worker | null = null;
  update = vi.fn(async () => {});
}
class ServiceWorkers extends EventTarget {
  readyResult = deferred<Registration>();
  ready = this.readyResult.promise;
  getRegistration = vi.fn<() => Promise<Registration | undefined>>(async () => undefined);
}

let root: Root;
let container: HTMLDivElement;
let serviceWorkers: ServiceWorkers;
let reload: ReturnType<typeof vi.fn>;
let mounted = false;
const render = async (waitWrites: () => Promise<void> = async () => {}) => {
  await act(async () => { root.render(<OfflineStatus waitWrites={waitWrites} />); });
};
const button = (name: string) => {
  const match = [...container.querySelectorAll('button')].find(item => item.textContent === name);
  if (!match) throw new Error(`未找到按钮：${name}`);
  return match;
};
const click = async (name: string) => { await act(async () => { button(name).click(); }); };
const emit = async (target: EventTarget, event: string) => { await act(async () => { target.dispatchEvent(new Event(event)); }); };
const unmount = async () => { await act(async () => { root.unmount(); mounted = false; }); };
const installed = () => {
  const registration = new Registration();
  registration.active = new Worker('activated');
  serviceWorkers.getRegistration.mockResolvedValue(registration);
  return registration;
};
const withUpdate = () => {
  const registration = installed();
  registration.waiting = new Worker();
  return registration;
};

beforeEach(() => {
  vi.useFakeTimers(); vi.stubEnv('PROD', true);
  environment.native = false;
  serviceWorkers = new ServiceWorkers();
  vi.stubGlobal('navigator', { serviceWorker: serviceWorkers });
  // jsdom 的 location.reload 不可重定义；只代理 window.location，保留真实 DOM 与事件实现。
  const realWindow = window;
  reload = vi.fn();
  vi.stubGlobal('window', new Proxy(realWindow, {
    get(target, key) { return key === 'location' ? { reload } : Reflect.get(target, key, target); },
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.append(container);
  root = createRoot(container); mounted = true;
});
afterEach(async () => {
  if (mounted) await unmount();
  container.remove();
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('离线资源准备与平台边界', () => {
  it('安装版直接说明资源内置，不访问网页 serviceWorker 或主动检查', async () => {
    environment.native = true;
    const observe = vi.spyOn(serviceWorkers, 'addEventListener'), waitWrites = vi.fn(async () => {});
    await render(waitWrites);
    expect(container.textContent).toContain('安装版资源已内置，可离线阅读');
    expect(container.textContent).toContain('版本');
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(serviceWorkers.getRegistration).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled(); expect(waitWrites).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['development', 'unsupported'])('%s不注册监听、不显示更新入口', async mode => {
    if (mode === 'development') vi.stubEnv('PROD', false);
    else vi.stubGlobal('navigator', {});
    const observe = vi.spyOn(serviceWorkers, 'addEventListener');
    await render();
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(serviceWorkers.getRegistration).not.toHaveBeenCalled(); expect(observe).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('离线资源已准备好');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('首次installing到activated才显示就绪，ready重复返回不重复注册', async () => {
    const registration = new Registration(), worker = new Worker('installing');
    registration.installing = worker;
    const observeRegistration = vi.spyOn(registration, 'addEventListener');
    const observeWorker = vi.spyOn(worker, 'addEventListener');
    serviceWorkers.getRegistration.mockResolvedValue(registration);
    await render();
    expect(container.textContent).toContain('正在准备离线资源');
    expect(observeWorker).toHaveBeenCalledWith('statechange', expect.any(Function));
    worker.state = 'activated'; registration.active = worker; registration.installing = null;
    await emit(worker, 'statechange');
    await act(async () => { serviceWorkers.readyResult.resolve(registration); });
    expect(container.textContent).toContain('离线资源已准备好');
    expect(container.textContent).toContain('书库仍仅保存在本机');
    expect(observeRegistration.mock.calls.filter(([name]) => name === 'updatefound')).toHaveLength(1);
    expect(registration.update).not.toHaveBeenCalled(); expect(reload).not.toHaveBeenCalled();
  });

  it('getRegistration尚无结果时由ready获得激活后的注册', async () => {
    await render();
    expect(container.textContent).toContain('正在准备离线资源');
    const registration = new Registration(); registration.active = new Worker('activated');
    await act(async () => { serviceWorkers.readyResult.resolve(registration); });
    expect(container.textContent).toContain('离线资源已准备好');
    expect(reload).not.toHaveBeenCalled();
  });

  it('准备超过30秒明确提示联网，随后激活会清除旧准备提示', async () => {
    const registration = new Registration(), worker = new Worker('installing');
    registration.installing = worker; serviceWorkers.getRegistration.mockResolvedValue(registration);
    await render();
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(container.textContent).toContain('准备完成前不能保证断网打开');
    worker.state = 'activated'; registration.active = worker;
    await emit(worker, 'statechange');
    expect(container.textContent).toContain('离线资源已准备好');
    expect(container.textContent).not.toContain('准备完成前不能保证断网打开');
  });

  it('读取注册失败显示可恢复提示，检查更新失败不会刷新', async () => {
    serviceWorkers.getRegistration.mockRejectedValueOnce(new Error('blocked'));
    await render();
    expect(container.textContent).toContain('离线状态暂不可读取');
    await click('检查更新');
    expect(container.textContent).toContain('尚未建立离线缓存');
    expect(button('检查更新').disabled).toBe(false); expect(reload).not.toHaveBeenCalled();
  });
});

describe('新版本只在用户确认并完成保存后应用', () => {
  it('waiting只提示；稍后隐藏，主动检查重新显示且绝不自动刷新', async () => {
    const registration = withUpdate(), worker = registration.waiting!;
    const waitWrites = vi.fn(async () => {});
    await render(waitWrites);
    expect(container.querySelector('.update-prompt')).not.toBeNull();
    await emit(serviceWorkers, 'controllerchange');
    expect(reload).not.toHaveBeenCalled(); expect(worker.postMessage).not.toHaveBeenCalled();
    expect(waitWrites).not.toHaveBeenCalled();
    await click('稍后');
    expect(container.querySelector('.update-prompt')).toBeNull();
    expect(registration.update).not.toHaveBeenCalled();
    await click('检查更新');
    expect(registration.update).toHaveBeenCalledOnce();
    expect(container.querySelector('.update-prompt')).not.toBeNull();
    expect(container.textContent).toContain('新版本已准备好');
    expect(worker.postMessage).not.toHaveBeenCalled(); expect(waitWrites).not.toHaveBeenCalled(); expect(reload).not.toHaveBeenCalled();
  });

  it('updatefound安装完成后提示waiting，不抢先更新当前阅读页', async () => {
    const registration = installed(); await render();
    const worker = new Worker('installing'); registration.installing = worker;
    await emit(registration, 'updatefound');
    expect(container.querySelector('.update-prompt')).toBeNull();
    worker.state = 'installed'; registration.waiting = worker;
    await emit(worker, 'statechange');
    expect(container.querySelector('.update-prompt')).not.toBeNull();
    expect(worker.postMessage).not.toHaveBeenCalled(); expect(reload).not.toHaveBeenCalled();
  });

  it('用户确认先等待待写入队列，成功才发SKIP_WAITING；仅之后controllerchange刷新', async () => {
    const registration = withUpdate(), worker = registration.waiting!;
    const writes = deferred<void>(), waitWrites = vi.fn(() => writes.promise);
    await render(waitWrites); await click('保存后更新');
    expect(waitWrites).toHaveBeenCalledOnce();
    expect([...container.querySelectorAll('button')].every(item => item.disabled)).toBe(true);
    expect(worker.postMessage).not.toHaveBeenCalled();
    await emit(serviceWorkers, 'controllerchange'); expect(reload).not.toHaveBeenCalled();
    await act(async () => { writes.resolve(); });
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();
    await emit(serviceWorkers, 'controllerchange'); expect(reload).toHaveBeenCalledOnce();
  });

  it.each([new Error('阅读进度未保存'), 'quota'])('保存失败%s不发更新消息、可重试，也不响应外部controllerchange刷新', async failure => {
    const registration = withUpdate(), worker = registration.waiting!;
    const waitWrites = vi.fn<() => Promise<void>>(async () => { throw failure; });
    await render(waitWrites); await click('保存后更新');
    expect(container.textContent).toContain(failure instanceof Error ? failure.message : '尚未保存，未执行更新');
    expect(worker.postMessage).not.toHaveBeenCalled(); expect(button('保存后更新').disabled).toBe(false);
    await emit(serviceWorkers, 'controllerchange'); expect(reload).not.toHaveBeenCalled();
    waitWrites.mockImplementation(async () => {});
    await click('保存后更新');
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
  });

  it('保存过程中waiting消失时要求重新检查，不向过期worker发消息', async () => {
    const registration = withUpdate(), worker = registration.waiting!, writes = deferred<void>();
    await render(() => writes.promise); await click('保存后更新');
    registration.waiting = null;
    await act(async () => { writes.resolve(); });
    expect(container.textContent).toContain('更新状态已变化，请重新检查更新');
    expect(worker.postMessage).not.toHaveBeenCalled(); expect(button('检查更新').disabled).toBe(false);
    await emit(serviceWorkers, 'controllerchange'); expect(reload).not.toHaveBeenCalled();
  });

  it('worker拒绝消息时解除busy，并且不自动刷新', async () => {
    const registration = withUpdate(), worker = registration.waiting!;
    worker.postMessage.mockImplementation(() => { throw new Error('worker已停止'); });
    await render(); await click('保存后更新');
    expect(container.textContent).toContain('worker已停止');
    expect(button('保存后更新').disabled).toBe(false);
    await emit(serviceWorkers, 'controllerchange'); expect(reload).not.toHaveBeenCalled();
  });

  it('检查更新过程保持按钮禁用，检查失败展示原因且不发送更新', async () => {
    const registration = withUpdate(), worker = registration.waiting!, check = deferred<void>();
    registration.update.mockImplementation(() => check.promise);
    await render(); await click('检查更新');
    expect(button('正在处理…').disabled).toBe(true);
    await act(async () => { check.reject(new Error('网络未连接')); });
    expect(container.textContent).toContain('网络未连接');
    expect(button('检查更新').disabled).toBe(false); expect(worker.postMessage).not.toHaveBeenCalled();
  });
});

describe('离线状态卸载清理', () => {
  it('卸载移除controllerchange、updatefound和worker statechange监听并清除准备定时器', async () => {
    const registration = withUpdate(), worker = new Worker('installing'); registration.installing = worker;
    const removeContainer = vi.spyOn(serviceWorkers, 'removeEventListener');
    const removeRegistration = vi.spyOn(registration, 'removeEventListener');
    const removeWorker = vi.spyOn(worker, 'removeEventListener');
    await render(); await click('保存后更新');
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await unmount();
    expect(removeContainer).toHaveBeenCalledWith('controllerchange', expect.any(Function));
    expect(removeRegistration).toHaveBeenCalledWith('updatefound', expect.any(Function));
    expect(removeWorker).toHaveBeenCalledWith('statechange', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    await emit(serviceWorkers, 'controllerchange'); expect(reload).not.toHaveBeenCalled();
    await emit(registration, 'updatefound'); await emit(worker, 'statechange');
    expect(container.childElementCount).toBe(0);
  });

  it('卸载后迟到的registration/ready不再安装监听或触发刷新', async () => {
    const pending = deferred<Registration>(); serviceWorkers.getRegistration.mockImplementation(() => pending.promise);
    const registration = withUpdate(), observe = vi.spyOn(registration, 'addEventListener');
    // withUpdate会设置默认返回，恢复本用例的迟到请求。
    serviceWorkers.getRegistration.mockImplementation(() => pending.promise);
    await render(); await unmount();
    await act(async () => { pending.resolve(registration); serviceWorkers.readyResult.resolve(registration); });
    expect(observe).not.toHaveBeenCalled(); expect(registration.waiting!.postMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });

  it('卸载时仍在等待保存，迟到的保存成功不能再发送更新消息', async () => {
    const registration = withUpdate(), worker = registration.waiting!, writes = deferred<void>();
    await render(() => writes.promise); await click('保存后更新'); await unmount();
    await act(async () => { writes.resolve(); });
    expect(worker.postMessage).not.toHaveBeenCalled(); expect(reload).not.toHaveBeenCalled();
  });
});
