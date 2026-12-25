// 版权所有：波哥
import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Modal } from './components';
import { exportBackup, exportReadableBackup, restoreBackup, previewBackupRestore, saveSettings, loadBackupHistory, saveBackupHistory, type BackupHistory } from './storage';
import { encodeBackup, parseBackup, localBackupStamp, MAX_BACKUP_BYTES, type Backup, type RestorePreview } from './backup';
import type { Settings } from './model';

const displayTime = (time?: number) => time === undefined ? '尚无记录' : new Date(time).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
export function BackupPanel({ onClose, onReload, onSettingsSaved, waitWrites }: {
  onClose: () => void; onReload: () => Promise<void>; onSettingsSaved: (settings: Settings) => void; waitWrites?: (action?: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [backup, setBackup] = useState<Backup | null>(null), [preview, setPreview] = useState<RestorePreview | null>(null), [applySettings, setApplySettings] = useState(false);
  const [download, setDownload] = useState<{ url: string; name: string } | null>(null);
  const [history, setHistory] = useState<BackupHistory>({}), [historyLoaded, setHistoryLoaded] = useState(false), [historyError, setHistoryError] = useState('');
  const [nativeFile, setNativeFile] = useState<{ path: string; uri: string } | null>(null);
  const [emergency, setEmergency] = useState(false), [warnings, setWarnings] = useState<string[]>([]);
  const lock = useRef(false), input = useRef<HTMLInputElement>(null), nativeFileRef = useRef<{ path: string; uri: string } | null>(null);
  useEffect(() => () => { if (download) URL.revokeObjectURL(download.url); }, [download]);
  const deleteCached = async (path: string) => {
    try { await Filesystem.deleteFile?.({ directory: Directory.Cache, path }); } catch { /* 临时文件清理失败不影响备份。 */ }
  };
  const discardNativeFile = async () => {
    const previous = nativeFileRef.current;
    nativeFileRef.current = null;
    setNativeFile(null);
    if (previous) await deleteCached(previous.path);
  };
  useEffect(() => () => { const previous = nativeFileRef.current; nativeFileRef.current = null; if (previous) void deleteCached(previous.path); }, []);
  useEffect(() => {
    let active = true;
    void loadBackupHistory(message => { if (active) setHistoryError(message); }).then(value => {
      if (active) { setHistory(value); setHistoryLoaded(true); }
    }).catch(() => { if (active) { setHistoryError('备份记录暂不可读，不代表未备份，请检查存储权限或稍后重新打开。'); setHistoryLoaded(true); } });
    return () => { active = false; };
  }, []);
  const perform = async (action: () => Promise<void>, label: string, skipWait = false) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { if (!skipWait) await waitWrites?.(label); await action(); }
    catch (reason) { setError(`${label}未完成：${reason instanceof Error ? reason.message : '操作未完成，请检查可用空间后重试。'}`); }
    finally { lock.current = false; setBusy(false); }
  };
  const recordGenerated = async (generatedAt: number, readable: boolean) => {
    const next: BackupHistory = { ...history, generatedAt, generatedKind: readable ? 'readable' : 'complete' };
    setHistory(next);
    try { await saveBackupHistory(next); }
    catch { setWarnings(current => [...current, '文件已生成，但生成时间未能持久保存。请保留外部文件。']); }
  };
  const shareNativeFile = async (uri: string) => {
    try {
      await Share.share({ title: '保存禅阅备份', files: [uri], dialogTitle: '选择备份保存位置' });
      setNotice('已返回分享面板，不能据此判断是否保存。请核实外部文件后再手动确认；取消分享不会记为已保存。');
    } catch { setNotice('分享未完成或已取消，仅生成了本机临时文件，未确认保存到外部位置。可点『重新分享已生成文件』再试。'); }
  };
  const prepare = () => void perform(async () => {
    setDownload(null); setWarnings([]);
    const messages: string[] = [];
    const result = emergency ? await exportReadableBackup() : { backup: await exportBackup(message => messages.push(message)), warnings: messages };
    setWarnings(result.warnings);
    const encoded = encodeBackup(result.backup), name = `禅阅${emergency ? '应急可读取数据' : '备份'}-${localBackupStamp(result.backup.exportedAt)}.json`;
    if (Capacitor.isNativePlatform()) {
      await discardNativeFile();
      const path = name;
      const file = await Filesystem.writeFile({ directory: Directory.Cache, path, data: encoded, encoding: Encoding.UTF8 });
      if ((await Filesystem.readFile({ directory: Directory.Cache, path, encoding: Encoding.UTF8 })).data !== encoded) throw new Error('备份文件写入不完整，未打开分享。');
      nativeFileRef.current = { path, uri: file.uri }; setNativeFile({ path, uri: file.uri });
      await recordGenerated(result.backup.exportedAt, emergency);
      await shareNativeFile(file.uri);
    } else {
      setDownload({ url: URL.createObjectURL(new Blob([encoded], { type: 'application/json' })), name });
      await recordGenerated(result.backup.exportedAt, emergency);
      setNotice('备份已生成，请点击“保存备份文件”，检查外部文件后再手动确认。');
    }
  }, emergency ? '生成应急可读取数据' : '导出当前书库', emergency);
  const reshare = () => void perform(async () => {
    const current = nativeFileRef.current;
    if (!current) throw new Error('临时备份文件已清理，请重新导出当前书库。');
    await shareNativeFile(current.uri);
  }, '重新分享已生成文件', true);
  const confirmSaved = () => void perform(async () => {
    if (history.generatedAt === undefined) return;
    const next = { ...history, confirmedAt: Date.now(), confirmedGeneratedAt: history.generatedAt };
    await saveBackupHistory(next); setHistory(next);
    setNotice('已记录你的外部保存确认；应用无法验证外部文件，请妥善保管。');
    if (nativeFileRef.current) await discardNativeFile();
  }, '确认外部保存', true);
  const restore = () => void perform(async () => {
    if (!backup) return;
    const result = await restoreBackup(backup);
    let message = `已新增 ${result.added} 本，跳过完全相同的 ${result.skipped} 本。现有书籍和笔记未覆盖。`;
    if (result.failed) message += `另有 ${result.failed} 本未完成，请保留备份，检查空间后重试；已成功恢复的无需重做。`;
    else if (applySettings) {
      try { await saveSettings(backup.settings); onSettingsSaved(backup.settings); message += ' 已应用备份设置。'; }
      catch { message += ' 书籍已恢复，但设置保存失败，当前设置保持不变。'; }
    }
    try { await onReload(); } catch { message += ' 书架刷新失败，请重新打开应用查看已恢复内容。'; }
    setNotice(message);
    if (!result.failed) { setBackup(null); setPreview(null); }
    else { try { setPreview(await previewBackupRestore(backup)); } catch { setPreview(null); } }
  }, '恢复备份');
  return <Modal title="备份与恢复" eyebrow="只在本机处理" onClose={() => { if (!lock.current) onClose(); }} className="backup-modal">
    <p className="modal-description">保护正文、目录、格式、阅读进度、书签摘录和阅读设置。不包含原始 PDF / Word 文件。</p>
    <p className="field-note">备份是未加密的 JSON 文件，请保存在可信位置，不要随意分享。支持最多100 MB、500本、合计2000万字符。</p>
    <section className="backup-history" aria-label="备份记录"><p>最近生成：{historyError ? '备份记录暂不可读，不代表未备份' : displayTime(history.generatedAt)}{!historyError && history.generatedKind === 'readable' ? '（应急部分数据）' : ''}</p><p>最近用户确认外部保存：{historyError ? '备份记录暂不可读，不代表未备份' : displayTime(history.confirmedAt)}</p>{!historyError && history.confirmedGeneratedAt !== undefined && <p className="field-note">确认对应生成时间：{displayTime(history.confirmedGeneratedAt)}</p>}{historyError && <p className="error-note" role="status">{historyError}</p>}<p className="field-note">生成或打开分享不等于已备份到外部；这里只记录时间与用户确认，不检测外部文件。</p></section>
    <label className="backup-settings"><input type="checkbox" checked={emergency} disabled={busy} onChange={event => setEmergency(event.target.checked)} />仅导出已保存的可读取数据（应急，非完整备份）</label>
    {emergency && <p className="error-note">不等待未完成的界面保存。未保存的改动不会包含，损坏记录会列出并跳过；原始记录不会删除。请保留原设备和原始数据。</p>}
    <div className="tools-actions"><button className="primary-button" disabled={busy || !historyLoaded} onClick={prepare}>{emergency ? '生成应急可读取备份' : '导出当前书库'}</button><button className="secondary-button" disabled={busy} onClick={() => input.current?.click()}>选择备份文件</button></div>
    {download && <a className="secondary-button backup-download" href={download.url} download={download.name}>保存备份文件</a>}
    {nativeFile && <button className="secondary-button backup-reshare" disabled={busy} onClick={reshare}>重新分享已生成文件</button>}
    {history.generatedAt !== undefined && <button className="secondary-button backup-confirm" disabled={busy || history.confirmedGeneratedAt === history.generatedAt} onClick={confirmSaved}>我已保存到外部位置</button>}
    <input ref={input} className="sr-only" type="file" accept=".json,application/json" aria-label="选择禅阅备份" disabled={busy} onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
      setBackup(null); setPreview(null); setApplySettings(false); setWarnings([]);
      void perform(async () => {
        if (file.size > MAX_BACKUP_BYTES) throw new Error('备份超过100 MB，本次未恢复。');
        const parsed = parseBackup(await file.text()), nextPreview = await previewBackupRestore(parsed);
        setBackup(parsed); setPreview(nextPreview); setWarnings(parsed.recovery?.warnings ?? []);
      }, '读取备份文件');
    }} />
    {backup && <section className="backup-preview"><h3>确认恢复{backup.recovery ? '（应急部分数据）' : ''}</h3><p>{backup.books.length} 本书 · {backup.books.reduce((sum, entry) => sum + entry.notes.length, 0)} 条书签与摘录</p>{preview && <p className="backup-counts">新增正文 {preview.added} 本 · 完全相同 {preview.identical} 本 · 同正文冲突 {preview.conflicts} 本</p>}<p className="field-note">不删除、不覆盖现有书籍。完全相同会跳过；同正文但进度、笔记或其他数据不同会保留独立副本，书名标注“恢复副本”和当地日期。不会按进度大小判断新旧。预览以当前已保存数据为准，恢复时会重新检查。手机端逐本提交，失败会说明已完成数量。</p><label className="backup-settings"><input type="checkbox" checked={applySettings} disabled={busy} onChange={event => setApplySettings(event.target.checked)} />同时应用备份中的阅读设置</label><div className="tools-actions"><button className="secondary-button" disabled={busy} onClick={() => { setBackup(null); setPreview(null); }}>取消恢复</button><button className="primary-button" disabled={busy} onClick={restore}>确认恢复，不覆盖原书</button></div></section>}
    {warnings.length > 0 && <section className="backup-warnings" aria-label="备份范围警告"><h3>请核对未包含的数据</h3><ul>{warnings.map((message, index) => <li key={index}>{message}</li>)}</ul></section>}
    {busy && <p role="status">正在处理，请不要关闭应用…</p>}
    {error && <p className="error-note" role="alert">{error}</p>}
    {notice && <p className="tools-notice" role="status">{notice}</p>}
  </Modal>;
}
