// 版权所有：波哥
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Modal } from './components';
import { fonts, type Book, type Settings } from './model';
import { DEFAULT_PARTIAL_MASK, MAX_PARTIAL_MASK_COUNT, maskSentence, sentenceIndex, type PartialMask } from './sentence-reading';
import { fixedPracticeUnits, practiceRange, connectPrevious } from './practice-layout';
import type { PracticeState } from './book-state';

const MASK_PRESETS = [
  { label: '轻松', visible: 2, hidden: 1 },
  { label: '均衡', visible: 1, hidden: 1 },
  { label: '挑战', visible: 1, hidden: 2 },
] as const;
const MASK_COUNTS = Array.from({ length: MAX_PARTIAL_MASK_COUNT }, (_, i) => i + 1);
const MASK_EXAMPLE = '清风拂过山间，溪水缓缓流淌。静下心来读书，让文字留在心里。';

export function RecitationPanel({ book, source, settings, onClose, onSave, onReturnToReading }: {
  book: Book; source: number; settings: Settings; onClose: () => void; onSave: (state: PracticeState) => Promise<void>; onReturnToReading?: () => Promise<void>;
}) {
  const text = useMemo(() => book.lines.join('\n'), [book.lines]);
  const [state, setState] = useState<PracticeState>(() => book.practice ?? { source: Math.floor(source), span: 1, mask: 'full', unit: 'paragraph' });
  const units = useMemo(() => fixedPracticeUnits(text, state.unit), [text, state.unit]);
  const { index, ranges } = practiceRange(units, state.source, state.span);
  const [reveal, setReveal] = useState<number | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [maskExpanded, setMaskExpanded] = useState(false);
  const [activeRange, setActiveRange] = useState(0), [hint, setHint] = useState({ characters: 0, sentences: 0 });
  const [exitError, setExitError] = useState(''), [markNotice, setMarkNotice] = useState('');
  useEffect(() => { setActiveRange(0); setHint({ characters: 0, sentences: 0 }); }, [state.source, state.span, state.unit]);
  const body = useRef<HTMLDivElement>(null), maskToggle = useRef<HTMLButtonElement>(null);
  const maskOptionsId = useId();
  const lock = useRef(false), pending = useRef<PracticeState | null>(null);
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [state.source, state.unit, state.span]);
  const finishMaskAdjustment = () => {
    setMaskExpanded(false);
    if (body.current) body.current.scrollTop = 0;
    maskToggle.current?.focus({ preventScroll: true });
  };
  const change = async (next: PracticeState) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); pending.current = next;
    setState(next); setReveal(null); setHint({ characters: 0, sentences: 0 }); setMarkNotice('');
    try { await onSave(next); pending.current = null; }
    catch { setError('练习记录尚未保存，已保留当前练习。请重试；不要直接关闭应用。'); }
    finally { lock.current = false; setBusy(false); }
  };
  const close = () => { if (!lock.current && !pending.current) onClose(); };
  const move = (next: number) => { const unit = units[next]; if (unit) void change({ ...state, source: unit.start }); };
  const partialMask = state.partialMask ?? DEFAULT_PARTIAL_MASK;
  const setPartialMask = (pattern: PartialMask) => void change({ ...state, partialMask: pattern });
  const selected = ranges[activeRange] ?? ranges[0];
  const currentRating = state.reviews?.find(item => item.source === selected?.start && item.unit === state.unit)?.rating;
  const mark = (rating: 'again' | 'known') => {
    if (!selected || lock.current) return;
    const reviews = (state.reviews ?? []).filter(item => item.source !== selected.start || item.unit !== state.unit);
    if (currentRating !== rating) {
      if (reviews.length >= 200) { setMarkNotice('最多保存200条练习标记，请先取消一些标记。'); return; }
      reviews.push({ source: selected.start, unit: state.unit, rating });
    }
    void change({ ...state, reviews });
  };
  const returnToReading = async () => {
    if (lock.current || pending.current || !onReturnToReading) return;
    lock.current = true; setBusy(true); setExitError('');
    try { await onReturnToReading(); }
    catch { setExitError('切换未保存，练习仍保留，请重试“结束并返回阅读”。'); }
    finally { lock.current = false; setBusy(false); }
  };
  return <Modal title="小段背诵" eyebrow={book.title} onClose={close} className="recitation-modal">
    <div className="practice-body" ref={body}>
      <details className="practice-range-settings"><summary>{state.unit === 'paragraph' ? '按原文段落' : '按句练习'} · 每次{state.span}段 · 调整范围</summary>
      <div className="practice-range"><label>分段 <select aria-label="练习分段" disabled={busy} value={state.unit} onChange={event => {
        const unit = event.target.value as PracticeState['unit'], nextUnits = fixedPracticeUnits(text, unit);
        const start = nextUnits[Math.max(0, sentenceIndex(nextUnits, state.source))]?.start ?? 0;
        void change({ ...state, unit, source: start, span: 1 });
      }}><option value="paragraph">按原文段落</option><option value="sentence">按句练习</option></select></label><label>练习范围 <select aria-label="练习段数" disabled={busy} value={state.span} onChange={event => void change({ ...state, span: Number(event.target.value) })}>{[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}段</option>)}</select></label></div>
      <p className="field-note">只调整练习范围，阅读位置不变。</p></details>
      <div className="practice-levels" aria-label="遮字程度">{([['full', '看全文'], ['partial', '遮一部分'], ['cue', '留句首'], ['hidden', '全遮']] as const).map(([id, label]) => <button key={id} className="secondary-button" disabled={busy} aria-pressed={state.mask === id} onClick={() => { if (id !== state.mask) setMaskExpanded(false); void change({ ...state, source: units[index]?.start ?? 0, mask: id }); }}>{label}</button>)}</div>
      {state.mask === 'partial' && <div className="practice-mask-summary"><span>留{partialMask.visible}字 · 遮{partialMask.hidden}字</span><button ref={maskToggle} type="button" className="text-button practice-mask-toggle" aria-expanded={maskExpanded} aria-controls={maskOptionsId} onClick={() => setMaskExpanded(!maskExpanded)}>{maskExpanded ? '收起调整' : '调整遮字'}</button></div>}
      {state.mask === 'partial' && maskExpanded && <section id={maskOptionsId} className="practice-mask-options" aria-label="部分遮字设置">
        <div className="practice-mask-heading"><h3>保留多少提示？</h3><span>先轻松，再逐步减少</span></div>
        <div className="practice-mask-presets" role="group" aria-label="遮字预设">
          {MASK_PRESETS.map(({ label, visible, hidden }) => <button key={label} type="button" className="secondary-button" disabled={busy} aria-label={`${label}：留${visible}字，遮${hidden}字`} aria-pressed={partialMask.visible === visible && partialMask.hidden === hidden} onClick={() => setPartialMask({ visible, hidden })}><strong>{label}</strong><small>留{visible}字 · 遮{hidden}字</small></button>)}
        </div>
        <div className="practice-mask-counts">
          <label>每次保留<select aria-label="每次保留字数" value={partialMask.visible} disabled={busy} onChange={event => setPartialMask({ ...partialMask, visible: Number(event.target.value) })}>{MASK_COUNTS.map(n => <option key={n} value={n}>{n}字</option>)}</select></label>
          <label>接着遮住<select aria-label="每次遮住字数" value={partialMask.hidden} disabled={busy} onChange={event => setPartialMask({ ...partialMask, hidden: Number(event.target.value) })}>{MASK_COUNTS.map(n => <option key={n} value={n}>{n}字</option>)}</select></label>
        </div>
        <div className="practice-mask-example" role="status" aria-atomic="true"><span>效果示例 · 留{partialMask.visible}字，再遮{partialMask.hidden}字，循环重复</span><p aria-label="遮字效果预览">{maskSentence(MASK_EXAMPLE, 'partial', partialMask)}</p></div>
        <p className="field-note">可自由组合1–{MAX_PARTIAL_MASK_COUNT}字。每个练习段从头重复，标点和空格保留、不计数。点正文可临时揭示，再点恢复；设置只为本书记住。</p>
        <button type="button" className="secondary-button practice-mask-done" onClick={finishMaskAdjustment}>完成调整</button>
      </section>}
      <div className="practice-text" style={{ background: settings.lineColor, color: settings.textColor, fontFamily: fonts[settings.font], fontSize: Math.min(36, settings.fontSize) } as CSSProperties}>
        {ranges.map((range, i) => <button className="practice-sentence" key={`${range.start}-${state.mask}`} aria-label={state.mask === 'full' ? undefined : reveal === i ? `第${i + 1}段，点击重新遮住` : `第${i + 1}段，点击揭示`} aria-describedby={`${maskOptionsId}-text-${i}`} disabled={state.mask === 'full'} aria-pressed={reveal === i} onClick={() => { setActiveRange(i); setHint({ characters: 0, sentences: 0 }); setReveal(reveal === i ? null : i); }}><span id={`${maskOptionsId}-text-${i}`}>{maskSentence(text.slice(range.start, range.end), reveal === i ? 'full' : state.mask, partialMask, i === activeRange ? hint : {})}</span></button>)}
        {!ranges.length && <p>这里没有可练习的文字。</p>}
      </div>
      <details className="practice-hint-options"><summary>逐字提示与练习标记</summary>
        {ranges.length > 1 && <label>提示哪一段<select aria-label="提示目标段" value={activeRange} onChange={event => { setActiveRange(Number(event.target.value)); setReveal(null); setHint({ characters: 0, sentences: 0 }); }}>{ranges.map((_, i) => <option key={i} value={i}>第{index + i + 1}段</option>)}</select></label>}
        <div className="tools-actions"><button className="secondary-button" disabled={state.mask === 'full' || !selected} onClick={() => { setReveal(null); setHint(value => ({ ...value, characters: Math.min(2000, value.characters + 1) })); }}>提示一个字</button><button className="secondary-button" disabled={state.mask === 'full' || !selected} onClick={() => { setReveal(null); setHint(value => ({ ...value, sentences: Math.min(2000, value.sentences + 1) })); }}>提示一句</button><button className="text-button" onClick={() => { setReveal(null); setHint({ characters: 0, sentences: 0 }); }}>清除临时提示</button></div>
        {state.mask === 'partial' && <div className="tools-actions"><button className="secondary-button" disabled={busy || partialMask.hidden <= 1} onClick={() => setPartialMask({ ...partialMask, hidden: partialMask.hidden - 1 })}>多些提示</button><button className="secondary-button" disabled={busy || partialMask.hidden >= 10} onClick={() => setPartialMask({ ...partialMask, hidden: partialMask.hidden + 1 })}>少些提示</button></div>}
        <p className="field-note">自我标记仅帮助下次找到，不评分、不打卡。当前目标：第{index + activeRange + 1}段。</p>
        <div className="tools-actions"><button className="secondary-button" disabled={busy || !selected} aria-pressed={currentRating === 'again'} onClick={() => mark('again')}>再练一次</button><button className="secondary-button" disabled={busy || !selected} aria-pressed={currentRating === 'known'} onClick={() => mark('known')}>已掌握</button></div>
        {(state.reviews ?? []).some(item => item.rating === 'again') && <label>找到难段<select aria-label="选择需要再练的段落" value="" disabled={busy} onChange={event => { const item = state.reviews?.[Number(event.target.value)]; if (item) void change({ ...state, source: item.source, unit: item.unit, span: 1 }); }}><option value="" disabled>选择需要再练的位置</option>{state.reviews?.map((item, i) => item.rating === 'again' && <option key={`${item.unit}:${item.source}`} value={i}>{item.unit === 'paragraph' ? '段落' : '句子'} · 原文位置{Math.round(item.source / Math.max(1, text.length) * 100)}%</option>)}</select></label>}
        {markNotice && <p role="status">{markNotice}</p>}
      </details>
      <details className="practice-description"><summary>练习规则</summary><p className="field-note">分段固定，不随字号或横竖屏改变；长段按2000字符续分。临时提示不保存，练习方式与标记只为本书记住。收起后下次继续背诵；结束并返回阅读则下次按阅读打开，练习记录仍保留。</p></details>
    </div>
    <div className="practice-footer">
      <p className="field-note" role="status">{ranges.length ? `第${index + 1}–${index + ranges.length}段 / 共${units.length}段` : '请选择有正文的书籍'}{busy ? ' · 正在保存' : book.practice && !error ? ' · 已记住练习位置' : ''}</p>
      <button type="button" className="secondary-button practice-reveal" disabled={state.mask === 'full' || !ranges.length} aria-pressed={reveal !== null} onClick={() => { setHint({ characters: 0, sentences: 0 }); setReveal(reveal === null ? activeRange : null); }}>{reveal === null ? '提示本段' : '收起提示'}</button>
      <div className="practice-navigation"><button className="text-button" disabled={busy || index === 0} onClick={() => move(index - 1)}>前一段</button><button className="secondary-button" disabled={busy || index === 0 || state.span >= 4} onClick={() => void change(connectPrevious(units, state))}>连同前段练</button><button className="text-button" disabled={busy || index + ranges.length >= units.length} onClick={() => move(index + ranges.length)}>下一段</button></div>
      {error && <div className="tools-discard"><p className="error-note" role="alert">{error}</p><button className="secondary-button" disabled={busy} onClick={() => void change(pending.current ?? state)}>重试保存练习</button><button className="text-button" disabled={busy} onClick={() => { pending.current = null; onClose(); }}>放弃本次记录并关闭</button></div>}
      {exitError && <p className="error-note practice-exit-error" role="alert">{exitError}</p>}
      <div className="practice-exit-actions"><button className="secondary-button" disabled={busy || !!error} onClick={close}>收起练习，下次继续</button>{onReturnToReading && <button className="primary-button" disabled={busy || !!error} onClick={() => void returnToReading()}>结束并返回阅读</button>}</div>
    </div>
  </Modal>;
}
