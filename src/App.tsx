// 版权所有：波哥
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { BookOpen, Library, SlidersHorizontal, CircleHelp, Plus, ArrowUpRight, ArrowRight, Search, ChevronDown, MoreHorizontal, Upload, FileText, X, ShieldCheck, Leaf, Check, CircleAlert, Headphones, Brain, LoaderCircle, Trash2, Pencil, CheckCircle2, Coffee, Smartphone } from 'lucide-react';
import { Brand, BookCover, Modal, SettingsPanel, Guide, SaveStatus, SaveStatusContext } from './components';
import Reader, { type ReadingPosition } from './Reader';
import { importBook } from './importer';
import { defaultSettings, readableInk, textLength, updateImportedTypography, validateSettings, type Book, type Settings } from './model';
import { loadBooks, loadSettings, saveSettings, saveBook, savePosition, deleteBook, saveBookState } from './storage';
import { activityOf, effectiveSettings, preferencesFor, validateBookState, type BookState } from './book-state';
import { listenForAndroidBack } from './native-navigation';
import { Capacitor } from '@capacitor/core';
import { BackupPanel } from './BackupPanel';
import { OfflineStatus, APP_VERSION } from './OfflineStatus';

type FailedWrite = { revision: symbol; action: () => Promise<unknown>; message: string; bookId?: string };
type Notice = { message: string; kind: 'success' | 'error' };

export default function App() {
  const [books, setBooks] = useState<Book[]>([]);
  const booksRef = useRef(books);
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const [libraryWarnings, setLibraryWarnings] = useState<string[]>([]);
  const warnLibrary = useCallback((message: string) => setLibraryWarnings(values => [...new Set([...values, message])]), []);
  const [settings, setSettings] = useState<Settings>({ ...defaultSettings });
  const [readingId, setReadingId] = useState<string | null>(null);
  const [panel, setPanel] = useState<'settings' | 'guide' | 'import' | 'backup' | null>(null);
  const [manageId, setManageId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [managing, setManaging] = useState(false);
  const [manageError, setManageError] = useState('');
  useEffect(() => setManageError(''), [manageId]);
  const [filter, setFilter] = useState('全部书籍');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent');
  const [busy, setBusy] = useState(false);
  const importLock = useRef(false);
  const [importStatus, setImportStatus] = useState('');
  const [importResults, setImportResults] = useState<{ name: string; error?: string; message?: string; bookId?: string }[]>([]);
  const importController = useRef<AbortController | null>(null);
  const [importPreview, setImportPreview] = useState<Book | null>(null);
  const previewDecision = useRef<((accepted: boolean) => void) | null>(null);
  const libraryScroll = useRef<number | null>(null);
  useLayoutEffect(() => { if (readingId === null && libraryScroll.current !== null) { window.scrollTo(0, libraryScroll.current); libraryScroll.current = null; } }, [readingId]);
  useEffect(() => () => { importController.current?.abort(); previewDecision.current?.(false); }, []);
  const cancelImport = () => {
    importController.current?.abort(); previewDecision.current?.(false);
    setImportStatus('正在取消；已经加入书架的内容仍保留…');
    setImportResults(previous => [...previous, { name: '本次导入', message: '已取消当前及剩余导入，已加入书架的内容仍保留' }]);
  };
  const decidePreview = (accepted: boolean) => { previewDecision.current?.(accepted); previewDecision.current = null; setImportPreview(null); };
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<Notice | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [retry, setRetry] = useState(0);
  const pendingWrites = useRef(new Set<Promise<unknown>>());
  const failedWrites = useRef(new Map<string, FailedWrite>());
  const latestWrites = useRef(new Map<string, symbol>());
  const [saveIssues, setSaveIssues] = useState<string[]>([]), [retryingWrites, setRetryingWrites] = useState(false);
  const retryInFlight = useRef<Promise<void> | null>(null);
  const refreshSaveIssues = useCallback(() => setSaveIssues([...failedWrites.current.values()].map(value => value.message)), []);
  const trackWrite = useCallback((key: string, action: () => Promise<unknown>, message: string, bookId?: string): Promise<boolean> => {
    const revision = Symbol(); latestWrites.current.set(key, revision);
    const pending: Promise<boolean> = Promise.resolve().then(action).then(() => {
      if (latestWrites.current.get(key) === revision && failedWrites.current.delete(key)) refreshSaveIssues();
      return true;
    }, () => {
      if (latestWrites.current.get(key) === revision) {
        failedWrites.current.set(key, { revision, action, message, bookId }); refreshSaveIssues();
      }
      return false;
    }).finally(() => pendingWrites.current.delete(pending));
    pendingWrites.current.add(pending);
    return pending;
  }, [refreshSaveIssues]);
  const retryFailedWrites = useCallback(() => {
    if (retryInFlight.current) return retryInFlight.current;
    setRetryingWrites(true);
    const attempt = (async () => {
      await Promise.allSettled([...pendingWrites.current]);
      for (const [key, failed] of [...failedWrites.current]) {
        if (latestWrites.current.get(key) !== failed.revision) continue;
        if (failed.bookId && !booksRef.current.some(book => book.id === failed.bookId)) {
          failedWrites.current.delete(key); continue;
        }
        try {
          await failed.action();
          if (latestWrites.current.get(key) === failed.revision) failedWrites.current.delete(key);
        } catch { /* 保留当前失败项，用户可检查空间后再次重试。 */ }
      }
      refreshSaveIssues();
    })().finally(() => { retryInFlight.current = null; setRetryingWrites(false); });
    retryInFlight.current = attempt;
    return attempt;
  }, [refreshSaveIssues]);
  const waitWrites = async (action?: string): Promise<void> => {
    await retryFailedWrites();
    if (failedWrites.current.size) throw new Error(action
      ? `最近的进度或设置尚未保存，暂时无法${action}。请检查空间后重试。`
      : '最近的进度或设置尚未保存，备份操作已暂停。请检查空间后重试。');
  };

  const notify = useCallback((message: string, kind: Notice['kind'] = 'success') => {
    setToast({ message, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = kind === 'success' ? setTimeout(() => setToast(null), 5000) : null;
  }, []);

  const replaceBooks = useCallback((next: Book[]) => { booksRef.current = next; setBooks(next); }, []);

  useEffect(() => {
    let active = true;
    setLoading(true); setLibraryWarnings([]);
    const warning = (message: string) => { if (active) warnLibrary(message); };
    Promise.all([loadBooks(warning), loadSettings(warning)]).then(([result, savedSettings]) => {
      if (active) { replaceBooks(result); setSettings(savedSettings); setStorageError(false); }
    })
      .catch(() => { if (active) setStorageError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [replaceBooks, retry, warnLibrary]);

  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  useEffect(listenForAndroidBack, []);
  const darkTheme = readableInk(settings.pageColor) === '#eeeee3';
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const previousMeta = meta?.content, previousBackground = document.body.style.backgroundColor;
    const previousScheme = document.documentElement.style.colorScheme;
    if (meta) meta.content = settings.pageColor;
    document.body.style.backgroundColor = settings.pageColor;
    document.documentElement.style.colorScheme = darkTheme ? 'dark' : 'light';
    return () => {
      if (meta && previousMeta !== undefined) meta.content = previousMeta;
      document.body.style.backgroundColor = previousBackground;
      document.documentElement.style.colorScheme = previousScheme;
    };
  }, [settings.pageColor, darkTheme]);

  const updateBook = useCallback((book: Book) => {
    const previous = booksRef.current.find(value => value.id === book.id);
    if (book.completed || book.readingFinished || previous?.completed || previous?.readingFinished) book = { ...book, readingFinished: true };
    replaceBooks(booksRef.current.map(value => value.id === book.id ? book : value));
    trackWrite(book.id, () => savePosition(book), `《${book.title}》的阅读进度尚未保存，请检查本机空间后重试。`, book.id);
  }, [replaceBooks, trackWrite]);

  const readBook = (book: Book) => {
    libraryScroll.current = window.scrollY;
    setPanel(null);
    if (!Capacitor.isNativePlatform() && activityOf(book).mode === 'listening') notify('当前版本不支持离线听书，请使用 Android 或 iPhone 安装版', 'error');
    const readingPreference = book.readingPreference ?? preferencesFor(settings);
    updateBook({ ...book, readingPreference, lastReadAt: Date.now() });
    if (!book.readingPreference) trackWrite(`preference:${book.id}`, () => saveBookState(book.id, { readingPreference }), '本书偏好尚未保存，请检查空间后重试。', book.id);
    setReadingId(book.id);
    window.scrollTo(0, 0);
  };

  const updateBookState = useCallback(async (id: string, change: BookState) => {
    const book = booksRef.current.find(value => value.id === id);
    if (!book) throw new Error('书籍已不存在。');
    change = validateBookState(change, textLength(book.lines));
    const revision = Symbol(), fields = Object.keys(change) as (keyof BookState)[];
    const keyFor = (field: keyof BookState) => `${field === 'readingPreference' ? 'preference' : field}:${id}`;
    for (const field of fields) latestWrites.current.set(keyFor(field), revision);
    const pending = saveBookState(id, change).then(saved => {
      const currentFields = fields.filter(field => latestWrites.current.get(keyFor(field)) === revision);
      for (const field of currentFields) failedWrites.current.delete(keyFor(field));
      refreshSaveIssues();
      const patch = Object.fromEntries(currentFields.map(field => [field, saved[field]]));
      replaceBooks(booksRef.current.map(value => value.id === id ? { ...value, ...patch } : value));
    }, error => {
      if (change.listening && fields.length === 1 && latestWrites.current.get(keyFor('listening')) === revision) {
        const listening = change.listening, key = keyFor('listening');
        failedWrites.current.set(key, { revision, bookId: id, message: '听读位置尚未保存，请检查空间后重试。未保存时会暂停备份。', action: async () => {
          const saved = await saveBookState(id, { listening });
          if (latestWrites.current.get(key) === revision) replaceBooks(booksRef.current.map(value => value.id === id ? { ...value, listening: saved.listening } : value));
        } });
        refreshSaveIssues();
      }
      for (const field of fields) {
        const key = keyFor(field);
        const previousFailure = failedWrites.current.get(key);
        if ((field !== 'listening' || fields.length > 1) && previousFailure && latestWrites.current.get(key) === revision) latestWrites.current.set(key, previousFailure.revision);
      }
      refreshSaveIssues();
      throw error;
    });
    pendingWrites.current.add(pending);
    try { await pending; } finally { pendingWrites.current.delete(pending); }
  }, [replaceBooks, refreshSaveIssues]);
  const updateSettings = async (next: Settings) => {
    const book = booksRef.current.find(book => book.id === readingId);
    if (book) {
      const mode = book.readingPreference?.mode ?? 'reading';
      const preference = preferencesFor(next, mode);
      replaceBooks(booksRef.current.map(value => value.id === book.id ? { ...value, readingPreference: preference } : value));
      trackWrite(`preference:${book.id}`, () => saveBookState(book.id, { readingPreference: preference }), '本书偏好尚未保存，请检查空间后重试。', book.id);
      next = { ...next, fontSize: settings.fontSize, speed: settings.speed, sentenceMode: settings.sentenceMode };
    }
    setSettings(next);
    const saved = await trackWrite('settings', () => saveSettings(next), '本次设置已生效，但未能保存到本机，请检查空间后重试。');
    if (!saved) throw new Error('本次设置已生效，但未能保存到本机，请检查空间后重试。');
  };
  const updateQuickSettings = (change: Partial<Pick<Settings, 'speed' | 'fontSize'>>) => {
    const book = booksRef.current.find(value => value.id === readingId);
    if (!book) return;
    const next = validateSettings({ ...effectiveSettings(settings, book), sentenceMode: book.readingPreference?.sentenceMode ?? settings.sentenceMode, ...change });
    const readingPreference = preferencesFor(next, book.readingPreference?.mode ?? 'reading');
    replaceBooks(booksRef.current.map(value => value.id === book.id ? { ...value, readingPreference } : value));
    trackWrite(`preference:${book.id}`, () => saveBookState(book.id, { readingPreference }), '本书字号或速度尚未保存，请检查空间后重试。', book.id);
  };

  const importFiles = async (files: File[]) => {
    if (importLock.current || !files.length) return;
    importLock.current = true;
    const controller = new AbortController(); importController.current = controller;
    setBusy(true); setImportPreview(null);
    setImportResults([]);
    let succeeded = 0;
    const queue = files.slice(0, 10), skipped = files.slice(10);
    try {
      if (skipped.length) setImportResults([
        { name: '本次最多导入 10 本，请分批选择', error: '一次最多导入 10 本，请分批选择，以下文件已跳过：' },
        ...skipped.map(value => ({ name: value.name, message: '已跳过，未加入书架' })),
      ]);
      for (const [index, file] of queue.entries()) {
        if (controller.signal.aborted) {
          setImportResults(previous => [...previous, ...queue.slice(index).map(value => ({ name: value.name, message: '已取消，未加入书架' }))]); break;
        }
        try {
          const book = await importBook(file, status => setImportStatus(`${index + 1} / ${queue.length} · ${status}`), controller.signal);
          if (controller.signal.aborted) throw new DOMException('已取消导入', 'AbortError');
          // 先按行数、总字符数与开头若干行做廉价预筛，再对候选逐行比较，避免大文件导入时冻结界面。
          const candidates = booksRef.current.filter(current => current.lines.length === book.lines.length && textLength(current.lines) === textLength(book.lines)
            && current.lines.slice(0, 5).every((line, i) => line === book.lines[i]));
          const existing = candidates.find(current => current.lines.every((line, i) => line === book.lines[i]));
          const updated = existing ? updateImportedTypography(existing, book) : null;
          if (existing && !updated) {
            setImportResults(previous => [...previous, { name: file.name, message: '这本书已经在书架中，可以直接打开', bookId: existing.id }]); continue;
          }
          if (book.format === 'PDF' || book.lines.slice(0, 20).some(line => line.includes('\ufffd'))) {
            setImportStatus(`${index + 1} / ${queue.length} · 解析完成，请确认文字`);
            setImportPreview(book);
            const accepted = await new Promise<boolean>(resolve => { previewDecision.current = resolve; });
            previewDecision.current = null; setImportPreview(null);
            if (!accepted || controller.signal.aborted) {
              setImportResults(previous => [...previous, { name: file.name, message: '已跳过，未加入书架' }]); continue;
            }
          }
          setImportStatus(`${index + 1} / ${queue.length} · 正在保存 ${file.name}`);
          await saveBook(updated ?? book);
          replaceBooks(updated ? booksRef.current.map(current => current.id === updated.id ? updated : current) : [...booksRef.current, book]);
          succeeded++;
          setImportResults(previous => [...previous, { name: file.name, message: updated ? '已更新原书格式或目录，阅读进度保持不变' : '已加入书架', bookId: updated?.id ?? book.id }]);
        } catch (error) {
          const message = error instanceof Error ? error.message : '无法读取该文件，请重新导出后重试。';
          setImportResults(previous => [...previous, controller.signal.aborted ? { name: file.name, message: '已取消，未加入书架' } : { name: file.name, error: /quota/i.test(message) ? '本机存储空间不足，请删除不需要的书籍后重试。' : message }]);
        }
      }
    } finally {
      importLock.current = false; importController.current = null; previewDecision.current = null;
      setBusy(false); setImportPreview(null);
      setImportStatus('');
      if (fileInput.current) fileInput.current.value = '';
      if (succeeded) notify(`已完成 ${succeeded} 本书的导入或格式更新`);
    }
  };

  const openImport = () => { setImportResults([]); setPanel('import'); };
  const handleFile = (event: ChangeEvent<HTMLInputElement>) => { void importFiles(Array.from(event.target.files ?? [])); };
  const handleDrop = (event: DragEvent) => {
    event.preventDefault(); setDragging(false);
    void importFiles(Array.from(event.dataTransfer.files));
  };
  const current = books.find(book => book.id === readingId);
  const currentSettings = useMemo(() => effectiveSettings(settings, current), [settings, current?.readingPreference]);
  const rawSettings = useMemo(() => ({ ...currentSettings, sentenceMode: current?.readingPreference?.sentenceMode ?? settings.sentenceMode }), [currentSettings, current?.readingPreference, settings.sentenceMode]);
  const managed = books.find(book => book.id === manageId);
  const firstUse = books.every(book => book.sample && !book.lastReadAt);
  const continuing = [...books].sort((a, b) => b.lastReadAt - a.lastReadAt || Number(!!a.sample) - Number(!!b.sample) || b.createdAt - a.createdAt)[0];
  const firstImport = importResults.find(result => result.bookId);
  const openImported = (id: string) => { const book = booksRef.current.find(value => value.id === id); if (book) { setFilter('全部书籍'); setSearch(''); setSort('added'); readBook(book); } };
  const activities = useMemo(() => new Map(books.map(book => [book.id, activityOf(book)])), [books]);
  const continuingActivity = continuing ? activities.get(continuing.id)! : null;
  const filtered = books.filter(book =>
    (filter === '全部书籍' || (filter === '进行中' && book.lastReadAt > 0 && !activities.get(book.id)!.finished) || (filter === '已完成' && activities.get(book.id)!.finished)) &&
    `${book.title} ${book.author}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .sort((a, b) => sort === 'name' ? a.title.localeCompare(b.title, 'zh-CN') : sort === 'added' ? b.createdAt - a.createdAt : b.lastReadAt - a.lastReadAt || Number(!!a.sample) - Number(!!b.sample) || b.createdAt - a.createdAt);

  return <SaveStatusContext.Provider value={{ messages: saveIssues, retrying: retryingWrites, retry: () => { void retryFailedWrites(); } }}><div className="app-root" data-theme={darkTheme ? 'dark' : 'light'} style={{ background: settings.pageColor }}>
    {current ? <Reader key={current.id} book={current} settings={currentSettings} onQuickSettings={updateQuickSettings} onBookState={change => updateBookState(current.id, change)} onBack={() => setReadingId(null)} onSettings={() => setPanel('settings')} blocked={panel !== null}
      onProgress={(position: ReadingPosition) => {
        const stored = booksRef.current.find(book => book.id === current.id);
        if (stored) updateBook({ ...stored, ...position, lastReadAt: Date.now() });
      }} /> : <div className="app-shell">
      <aside className="sidebar">
        <Brand />
        <span className="nav-label">我的阅读空间</span>
        <nav aria-label="主导航">
          <button className="nav-item active" aria-current="page" onClick={() => { setFilter('全部书籍'); setSearch(''); }}><Library size={19} /><span>我的书架</span><span className="nav-count">{books.length}</span></button>
          <button className="nav-item" onClick={() => setPanel('settings')}><SlidersHorizontal size={19} /><span>阅读设置</span></button>
          <button className="nav-item" onClick={() => setPanel('guide')}><CircleHelp size={19} /><span>使用指南</span></button>
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-note"><span className="little-branch"><Leaf size={27} strokeWidth={1} /></span><p>读书不觉已春深，<br />一寸光阴一寸金。</p><span>让心慢下来，让文字流淌。</span></div>
          <div className="local-indicator"><span /><span>本地书库 · 安心私享</span><ShieldCheck size={15} /></div>
          <div className="sidebar-version">禅阅 CHAN YUE <span>v{APP_VERSION}</span></div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar"><div className="breadcrumb"><Library size={16} /><span>我的空间</span><span>/</span><strong>我的书架</strong></div><div className="mobile-brand"><Brand compact /></div>
          <div className="topbar-right"><span className="today"><span className="status-dot" />今日，也宜读书</span><button className="topbar-help icon-button" aria-label="使用指南" onClick={() => setPanel('guide')}><CircleHelp size={19} /></button><button className="avatar" aria-label="阅读设置" onClick={() => setPanel('settings')}>阅</button></div>
        </header>
        <SaveStatus global />
        <main className="library-main">
          <section className="welcome welcome-compact"><div><h1>{firstUse ? '把自己的文字，带进来' : '接着上次，慢慢读'}</h1><p>本地阅读、听书与背诵，不上传你的文字。</p></div><button className="primary-button import-top" onClick={openImport} disabled={storageError || loading}><Plus size={18} />导入书籍</button></section>
          {libraryWarnings.length > 0 && <div className="library-warnings" role="alert"><strong>部分数据需要留意，正常书籍仍可使用</strong><ul>{libraryWarnings.map((message, i) => <li key={i}>{message}</li>)}</ul><button className="secondary-button" onClick={() => setPanel('backup')}>打开数据与备份</button><button className="text-button" onClick={() => setRetry(value => value + 1)}>重新检查</button></div>}
          {!loading && !storageError && firstUse && <section className="first-use" aria-label="开始使用"><button className="primary-button" onClick={openImport}>导入自己的文字</button><button className="secondary-button" disabled={!books.length} onClick={() => { if (books[0]) { readBook(books[0]); notify('点击“开始阅读”体验跟读；点正文即可暂停，阅读方式里可练习背诵。'); } }}>先体验一分钟</button><p>1 选择文字　2 按自己的节奏读　3 下次直接继续。示例书可以自由移除。</p></section>}
          {storageError ? <div className="storage-error"><ShieldCheck size={28} /><h2>暂时无法打开本地书库</h2><p>请检查本机存储空间；网页端还需允许网站存储并退出无痕模式。现有数据不会被主动删除。</p><button className="primary-button" onClick={() => setRetry(value => value + 1)}>重试</button></div> : loading ? <div className="loading-state"><LoaderCircle className="spinning" />正在整理你的书架…</div> : <>
            <section className="continue-card" aria-label="上次活动">
              <div className="continue-content"><span className="continue-eyebrow"><span />{continuing?.lastReadAt ? `上次在${continuingActivity?.label}` : '从这一行，开始静下来'}</span><h2>{continuing?.title ?? '下一本好书，等你翻开'}</h2><p>{continuing ? continuing.author : '导入喜欢的文字，拥有自己的宁静角落。'}</p>
                {continuingActivity && <div className="continue-activity" data-mode={continuingActivity.mode}><p>{continuingActivity.detail}</p>{continuingActivity.progress !== null && <div className="progress-track"><i style={{ width: `${continuingActivity.progress}%` }} /></div>}</div>}
                <button className="primary-button continue-button" onClick={() => continuing ? readBook(continuing) : openImport()}>{continuingActivity?.mode === 'listening' ? <Headphones size={17} /> : continuingActivity?.mode === 'practice' ? <Brain size={17} /> : <BookOpen size={17} />}{continuingActivity?.action ?? '导入第一本书'}<ArrowRight size={17} /></button>
              </div>
              <div className="hero-art" aria-hidden="true"><div className="zen-ring ring-one" /><div className="zen-ring ring-two" /><div className="zen-ring ring-three" /><div className="hero-vertical">一行文字<br />一念清欢</div>{continuing && <div className="hero-book"><BookCover book={continuing} /></div>}<div className="hero-caption">慢一点，读深一点。</div><span className="art-leaf leaf-one" /><span className="art-leaf leaf-two" /></div>
            </section>
            <section className="bookshelf" aria-labelledby="shelf-title">
              <div className="shelf-heading"><div><h2 id="shelf-title">我的书架</h2><span>{books.length} 本藏书</span></div><div className="shelf-controls"><div className="search-box"><Search size={16} /><input aria-label="搜索书籍" placeholder="寻找一本书…" value={search} onChange={event => setSearch(event.target.value)} />{search && <button aria-label="清除搜索" onClick={() => setSearch('')}><X size={14} /></button>}</div><label className="sort-select"><span className="sr-only">书架排序</span><select value={sort} onChange={event => setSort(event.target.value)}><option value="recent">最近阅读</option><option value="added">最近添加</option><option value="name">书名排序</option></select><ChevronDown size={14} /></label></div></div>
              <div className="shelf-tabs" role="tablist" aria-label="阅读状态">{['全部书籍', '进行中', '已完成'].map(label => <button key={label} role="tab" aria-selected={filter === label} onClick={() => setFilter(label)}>{label}{label === '全部书籍' && <span>{books.length}</span>}</button>)}</div>
              <div className="book-grid" role="tabpanel" aria-label={filter}>
                {filtered.map(book => {
                  const activity = activities.get(book.id)!;
                  return <article className="book-card" key={book.id} data-mode={activity.mode}>
                    <button className={`book-cover-area tone-${book.cover % 6}`} onClick={() => readBook(book)} aria-label={`阅读《${book.title}》`}><BookCover book={book} /><span className="cover-open"><BookOpen size={16} />{activity.action}<ArrowUpRight size={16} /></span><span className="format-badge">{book.format === 'WORD' ? 'DOCX' : book.format}</span></button>
                    <div className="book-info"><div className="book-title-row"><button className="book-title" onClick={() => readBook(book)} title={book.title}>{book.title}</button><button className="book-menu icon-button" aria-label={`管理《${book.title}》`} onClick={() => { setManageId(book.id); setNewTitle(book.title); setConfirmDelete(false); }}><MoreHorizontal size={18} /></button></div><p>{book.author}</p><div className="book-progress-row"><span className={activity.finished ? 'finished' : book.lastReadAt ? 'in-progress' : ''}>{activity.finished && <CheckCircle2 size={12} />}{activity.finished ? activity.mode === 'listening' ? '已听完' : '已读完' : activity.label}</span><span>约 {textLength(book.lines)} 字</span></div><p className="book-activity-detail">{activity.detail}</p>{activity.progress !== null && <div className="book-progress"><i style={{ width: `${activity.progress}%` }} /></div>}</div>
                  </article>;
                })}
                {!filtered.length && (search || filter !== '全部书籍') ? <div className="empty-state"><Search size={30} strokeWidth={1.2} /><h3>{search ? '还没有找到这本书' : filter === '进行中' ? '故事，等待你的开始' : '慢慢读，不必急着读完'}</h3><p>{search ? '换个关键词，或把它带进书架。' : '阅读状态会随你的进度自动更新。'}</p><button className="text-button" onClick={() => { setSearch(''); setFilter('全部书籍'); }}>查看全部书籍 <ArrowRight size={15} /></button></div> : <button className="add-book-card" onClick={openImport}><span className="add-circle"><Plus size={27} strokeWidth={1.2} /></span><strong>带一本书进来</strong><p>给心灵，添一处风景</p><span className="supported-formats">TXT <i /> WORD <i /> PDF</span><span className="add-book-bottom">点击导入本地文件 <ArrowUpRight size={13} /></span></button>}
              </div>
            </section>
            <div className="reading-note"><div className="note-icon"><Coffee size={23} strokeWidth={1.2} /></div><div><h3>不必读得很快，只需读得自在。</h3><p>多行文字，逐字光标。保留段落或紧凑排列，让每一字都跟得上。</p></div><button className="text-button" onClick={() => setPanel('settings')}>调整我的节奏 <ArrowRight size={16} /></button></div>
          </>}
          <OfflineStatus waitWrites={waitWrites} />
          <footer className="library-footer"><span><ShieldCheck size={14} />书籍仅保存在本机，不上传云端</span><button disabled={loading || busy || managing} onClick={() => setPanel('backup')}>备份与恢复</button><button onClick={() => setPanel('guide')}><Smartphone size={14} />{Capacitor.isNativePlatform() ? '使用指南' : '在手机上使用'} <ArrowUpRight size={12} /></button></footer>
        </main>
      </div>
      <nav className="mobile-nav" aria-label="手机导航"><button className="active" onClick={() => { setFilter('全部书籍'); setSearch(''); }}><Library size={20} /><span>书架</span></button><button onClick={openImport} disabled={storageError || loading}><Plus size={21} /><span>导入</span></button><button onClick={() => setPanel('settings')}><SlidersHorizontal size={20} /><span>设置</span></button><button onClick={() => setPanel('guide')}><CircleHelp size={20} /><span>指南</span></button></nav>
    </div>}
    {panel === 'backup' && <BackupPanel onClose={() => setPanel(null)} waitWrites={waitWrites} onReload={async () => { setLibraryWarnings([]); replaceBooks(await loadBooks(warnLibrary)); }} onSettingsSaved={setSettings} />}
    {panel === 'settings' && <SettingsPanel settings={rawSettings} readingMode={current?.readingPreference?.mode} bookSpecific={!!current} onChange={updateSettings} onBackup={() => setPanel('backup')} onClose={() => setPanel(null)} />}
    {panel === 'guide' && <Guide onClose={() => setPanel(null)} />}
    {panel === 'import' && <Modal title="把喜欢的书，带进来" eyebrow="YOUR PRIVATE LIBRARY / 导入书籍" onClose={() => { if (!busy) setPanel(null); }} className="import-modal">
      <p className="modal-description">一本好书，就是一段属于自己的时光。</p>
      <input ref={fileInput} className="sr-only" tabIndex={-1} type="file" multiple accept=".txt,.docx,.pdf,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={handleFile} disabled={busy} aria-label="选择书籍文件" />
      <button className={`dropzone ${dragging ? 'dragging' : ''}`} onClick={() => fileInput.current?.click()} disabled={busy}
        onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={handleDrop}>
        <span className="upload-icon">{busy ? <LoaderCircle className="spinning" size={29} /> : <Upload size={29} strokeWidth={1.4} />}</span>
        <strong>{busy ? importStatus : '点击选择，或将书籍拖到这里'}</strong><p>{busy ? '正在本地解析，请稍候…' : '支持一次导入多本书籍'}</p>
        <span className="file-formats"><span><FileText size={13} />TXT</span><span><FileText size={13} />Word .docx</span><span><FileText size={13} />PDF</span></span>
      </button>
      <div className="import-limits"><span>每本 ≤ 20 MB / 200万字符</span><span>每次最多10本 · PDF最多2000页</span></div>
      {busy && <button className="secondary-button import-cancel" onClick={cancelImport}>取消当前及剩余导入</button>}
      {importPreview && <section className="import-preview" aria-label="导入文字预览"><h3>确认《{importPreview.title}》的文字</h3><p>{textLength(importPreview.lines)}字符 · {importPreview.contents?.length ?? 0}项目录。只保存解析文字，不保留原版式。</p><pre>{importPreview.lines.slice(0, 6).join('\n').slice(0, 700)}</pre><div className="tools-actions"><button className="secondary-button" onClick={() => decidePreview(false)}>跳过这本</button><button className="primary-button" onClick={() => decidePreview(true)}>加入书架</button></div></section>}
      <p className="field-note">Word .docx 保留字号层级与加粗；PDF 尽量保留可识别字体，扫描件需先 OCR。字号随阅读设置整体调整，不复刻原页版式。旧书请重新导入原文件：正文完全相同时补充格式或目录并保留进度与书签。EPUB/MOBI 暂不支持，请先转成 TXT 或 .docx 后导入。阅读时点击顶部书名，即可打开目录、搜索和书签摘录。</p>
      {importResults.length > 0 && <ul className="import-results" aria-live="polite">{importResults.map((result, index) => <li key={index} className={result.error ? 'error' : 'success'}>{result.error ? <CircleHelp size={18} /> : <CheckCircle2 size={18} />}<div><strong>{result.name}</strong><p>{result.error ?? result.message ?? '已加入书架，随时开始阅读'}</p>{result.bookId && <button className="text-button" disabled={busy} onClick={() => openImported(result.bookId!)}>打开这本书</button>}</div></li>)}</ul>}
      <div className="notice"><ShieldCheck size={18} /><span>文件只在你的设备上处理，不会被上传。请保留原始文件作为备份。</span></div>
      <button className="primary-button full-width" disabled={busy} onClick={() => firstImport?.bookId ? openImported(firstImport.bookId) : setPanel(null)}>{busy ? '正在导入…' : firstImport ? '立即阅读' : '完成'}</button>
      {firstImport && <button className="text-button full-width" disabled={busy} onClick={() => { setImportResults([]); fileInput.current?.click(); }}>继续导入</button>}
    </Modal>}
    {managed && <Modal title="管理这本书" eyebrow="BOOK DETAILS / 书籍管理" onClose={() => { if (!managing) setManageId(null); }} className="manage-modal">
      <div className="manage-summary"><BookCover book={managed} small /><div><h3>{managed.title}</h3><p>{managed.format} · 约 {textLength(managed.lines)} 字</p><span>{managed.sample ? '禅阅原创示例，可自由移除' : `导入于 ${new Date(managed.createdAt).toLocaleDateString('zh-CN')}`}</span><span>{activities.get(managed.id)?.detail}</span></div></div>
      {manageError && <p className="error-note" role="alert">{manageError}</p>}
      <form onSubmit={async event => {
        event.preventDefault(); if (!newTitle.trim()) return;
        if (newTitle.trim() === managed.title) { setManageId(null); return; }
        setManaging(true); setManageError('');
        const renamed = { ...managed, title: newTitle.trim() };
        try { await saveBook(renamed); replaceBooks(booksRef.current.map(book => book.id === renamed.id ? renamed : book)); setManageId(null); notify('书名已更新'); }
        catch { setManageError('书名尚未保存，请检查本机空间后重新点击“保存书名”。输入内容仍保留。'); } finally { setManaging(false); }
      }}><label className="input-label" htmlFor="rename-book">书籍名称</label><input className="text-input" id="rename-book" value={newTitle} onChange={event => setNewTitle(event.target.value)} required maxLength={150} />
        <button className="primary-button full-width" type="submit" disabled={managing || !newTitle.trim()}><Pencil size={16} />保存书名</button>
      </form>
      <div className="delete-area">{confirmDelete ? <><p>确定移除《{managed.title}》？此操作不可撤销，建议先到「备份与恢复」导出备份。本地书籍、阅读进度、书签与摘录将被删除，原始文件不受影响。</p><div><button className="secondary-button" disabled={managing} onClick={() => { setConfirmDelete(false); setManageId(null); setPanel('backup'); }}>先去备份</button><button className="text-button" disabled={managing} onClick={() => setConfirmDelete(false)}>再想想</button><button className="danger-button" disabled={managing} onClick={async () => {
        setManaging(true); setManageError('');
        try {
          await deleteBook(managed.id);
          replaceBooks(booksRef.current.filter(book => book.id !== managed.id));
          for (const key of latestWrites.current.keys()) if (key === managed.id || key.endsWith(`:${managed.id}`)) {
            latestWrites.current.delete(key); failedWrites.current.delete(key);
          }
          refreshSaveIssues(); setManageId(null); notify(`已移除《${managed.title}》，原始文件不受影响；如需找回请用原始文件重新导入`);
        } catch { setManageError('移除未完成，原始文件不受影响。请检查本机空间后再次点击“确认移除”。'); } finally { setManaging(false); }
      }}>确认移除</button></div></> : <button className="text-button danger-text" disabled={managing} onClick={() => setConfirmDelete(true)}><Trash2 size={16} />从书架移除</button>}</div>
    </Modal>}
    {toast && <div className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>{toast.kind === 'error' ? <CircleAlert size={17} /> : <Check size={17} />}<span>{toast.message}</span><button aria-label="关闭提示" onClick={() => setToast(null)}><X size={16} /></button></div>}
    </div></SaveStatusContext.Provider>;
}
