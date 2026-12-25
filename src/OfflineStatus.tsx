// 版权所有：波哥
import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';

export const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? '开发版';
export const BUILD_ID = import.meta.env.VITE_BUILD_ID ?? '本地预览';

export function OfflineStatus({ waitWrites }: { waitWrites: () => Promise<void> }) {
  const native = Capacitor.isNativePlatform();
  const desktop = !native && /Electron/i.test(navigator.userAgent);
  const supported = !native && import.meta.env.PROD && 'serviceWorker' in navigator;
  const [ready, setReady] = useState(native), [waiting, setWaiting] = useState(false), [later, setLater] = useState(false);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const registration = useRef<ServiceWorkerRegistration | null>(null), updating = useRef(false), generation = useRef(0);
  useEffect(() => {
    generation.current++;
    if (!supported) return () => { generation.current++; };
    let alive = true;
    const cleanups: (() => void)[] = [], seen = new Set<ServiceWorkerRegistration>();
    const changed = () => { if (updating.current) window.location.reload(); };
    navigator.serviceWorker.addEventListener('controllerchange', changed);
    const observe = (reg: ServiceWorkerRegistration) => {
      if (!alive || seen.has(reg)) return;
      seen.add(reg); registration.current = reg;
      const sync = () => {
        if (!alive) return;
        setReady(reg.active?.state === 'activated'); setWaiting(!!reg.waiting);
        if (reg.active?.state === 'activated') setMessage('');
      };
      const installing = () => {
        sync();
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', sync);
        cleanups.push(() => worker.removeEventListener('statechange', sync));
      };
      reg.addEventListener('updatefound', installing); installing();
      cleanups.push(() => reg.removeEventListener('updatefound', installing));
    };
    void navigator.serviceWorker.getRegistration().then(reg => { if (reg) observe(reg); }).catch(() => { if (alive) setMessage('离线状态暂不可读取，保持联网后重试。'); });
    void navigator.serviceWorker.ready.then(observe).catch(() => {});
    const timeout = setTimeout(() => { if (alive && !registration.current?.active) setMessage('离线资源仍在准备，请保持网络连接；准备完成前不能保证断网打开。'); }, 30000);
    return () => { alive = false; generation.current++; updating.current = false; clearTimeout(timeout); navigator.serviceWorker.removeEventListener('controllerchange', changed); cleanups.forEach(clean => clean()); };
  }, [supported]);
  const check = async () => {
    const token = generation.current;
    setBusy(true); setMessage('');
    try {
      const reg = registration.current ?? await navigator.serviceWorker.getRegistration();
      if (token !== generation.current) return;
      if (!reg) throw new Error('尚未建立离线缓存，请联网重新打开。');
      registration.current = reg; await reg.update();
      if (token !== generation.current) return;
      setWaiting(!!reg.waiting); setLater(false);
      setMessage(reg.waiting ? '新版本已准备好。' : '已检查更新；新资源会在后台准备，不打断阅读。');
    } catch (error) { if (token === generation.current) setMessage(error instanceof Error ? error.message : '暂时无法检查更新，请联网后重试。'); }
    finally { if (token === generation.current) setBusy(false); }
  };
  const apply = async () => {
    const token = generation.current;
    setBusy(true); setMessage('');
    try {
      await waitWrites();
      if (token !== generation.current) return;
      const worker = registration.current?.waiting;
      if (!worker) throw new Error('更新状态已变化，请重新检查更新。');
      updating.current = true;
      worker.postMessage({ type: 'SKIP_WAITING' });
    } catch (error) { if (token === generation.current) { updating.current = false; setBusy(false); setMessage(error instanceof Error ? error.message : '尚未保存，未执行更新。'); } }
  };
  return <section className="offline-status" aria-label="版本与离线状态">
    <span>版本 {APP_VERSION} · 构建 {BUILD_ID}</span>
    <p role="status">{native ? '安装版资源已内置，可离线阅读。' : desktop ? '桌面版资源随应用内置，无需联网；书库仍仅保存在本机，请定期备份。' : !supported ? '开发预览不启用离线缓存。' : ready ? '离线资源已准备好。书库仍仅保存在本机，请定期备份。' : '正在准备离线资源…首次使用请保持联网。'}</p>
    {supported && <button className="text-button" disabled={busy} onClick={() => void check()}>{busy ? '正在处理…' : '检查更新'}</button>}
    {waiting && !later && <div className="update-prompt"><p>发现新版本。将先检查保存状态，再更新页面；不会删除书库。</p><button className="secondary-button" disabled={busy} onClick={() => setLater(true)}>稍后</button><button className="primary-button" disabled={busy} onClick={() => void apply()}>保存后更新</button></div>}
    {message && <p role="status">{message}</p>}
  </section>;
}
