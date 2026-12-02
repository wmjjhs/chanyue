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

export function RecitationPanel({ book, source, settings, onClose, onSave }: {
  book: Book; source: number; settings: Settings; onClose: () => void; onSave: (state: PracticeState) => Promise<void>;
}) {
  const text = useMemo(() => book.lines.join('\n'), [book.lines]);
  const [state, setState] = useState<PracticeState>(() => book.practice ?? { source: Math.floor(source), span: 1, mask: 'full', unit: 'paragraph' });
  const units = useMemo(() => fixedPracticeUnits(text, state.unit), [text, state.unit]);
  const { index, ranges } = practiceRange(units, state.source, state.span);
  const [reveal, setReveal] = useState<number | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [maskExpanded, setMaskExpanded] = useState(false);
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
    setState(next); setReveal(null);
    try { await onSave(next); pending.current = null; }
    catch { setError('练习记录尚未保存，已保留当前练习。请重试；不要直接关闭应用。'); }
    finally { lock.current = false; setBusy(false); }
  };
  const close = () => { if (!lock.current && !pending.current) onClose(); };
  const move = (next: number) => { const unit = units[next]; if (unit) void change({ ...state, source: unit.start }); };
  const partialMask = state.partialMask ?? DEFAULT_PARTIAL_MASK;
  const setPartialMask = (pattern: PartialMask) => void change({ ...state, partialMask: pattern });
  return <Modal title="小段背诵" eyebrow={book.title} onClose={close} className="recitation-modal">
    <div className="practice-body" ref={body}>
      <div className="practice-range"><label>分段 <select aria-label="练习分段" disabled={busy} value={state.unit} onChange={event => {
        const unit = event.target.value as PracticeState['unit'], nextUnits = fixedPracticeUnits(text, unit);
        const start = nextUnits[Math.max(0, sentenceIndex(nextUnits, state.source))]?.start ?? 0;
        void change({ ...state, unit, source: start, span: 1 });
      }}><option value="paragraph">按原文段落</option><option value="sentence">按句练习</option></select></label><label>练习范围 <select aria-label="练习段数" disabled={busy} value={state.span} onChange={event => void change({ ...state, span: Number(event.target.value) })}>{[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}段</option>)}</select></label></div>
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
        {ranges.map((range, i) => <button className="practice-sentence" key={`${range.start}-${state.mask}`} aria-label={state.mask === 'full' ? undefined : reveal === i ? `第${i + 1}段，点击重新遮住` : `第${i + 1}段，点击揭示`} disabled={state.mask === 'full'} aria-pressed={reveal === i} onClick={() => setReveal(reveal === i ? null : i)}><span>{maskSentence(text.slice(range.start, range.end), reveal === i ? 'full' : state.mask, partialMask)}</span></button>)}
        {!ranges.length && <p>这里没有可练习的文字。</p>}
      </div>
      <p className="field-note practice-description">分段固定，不随字号或横竖屏改变。记住本书的练习位置、遮字程度和间隔，不改变阅读进度。长段按2000字符续分，下一段可接着练完。{state.mask !== 'full' && '点一段揭示，再点收起。'}</p>
    </div>
    <div className="practice-footer">
      <p className="field-note" role="status">{ranges.length ? `第${index + 1}–${index + ranges.length}段 / 共${units.length}段` : '请选择有正文的书籍'}{busy ? ' · 正在保存' : book.practice && !error ? ' · 已记住练习位置' : ''}</p>
      <button type="button" className="secondary-button practice-reveal" disabled={state.mask === 'full' || !ranges.length} aria-pressed={reveal !== null} onClick={() => setReveal(reveal === null ? 0 : null)}>{reveal === null ? '提示本段' : '收起提示'}</button>
      <div className="practice-navigation"><button className="text-button" disabled={busy || index === 0} onClick={() => move(index - 1)}>前一段</button><button className="secondary-button" disabled={busy || index === 0 || state.span >= 4} onClick={() => void change(connectPrevious(units, state))}>连同前段练</button><button className="text-button" disabled={busy || index + ranges.length >= units.length} onClick={() => move(index + ranges.length)}>下一段</button></div>
      {error && <div className="tools-discard"><p className="error-note" role="alert">{error}</p><button className="secondary-button" disabled={busy} onClick={() => void change(pending.current ?? state)}>重试保存练习</button><button className="text-button" disabled={busy} onClick={() => { pending.current = null; onClose(); }}>放弃本次记录并关闭</button></div>}
      <button className="primary-button full-width" disabled={busy || !!error} onClick={close}>结束练习，回到原处</button>
    </div>
  </Modal>;
}
