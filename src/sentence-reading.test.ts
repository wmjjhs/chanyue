// 版权所有：波哥
import { describe, expect, it } from 'vitest';
import { splitSentences, sentenceIndex, sentenceStop, advanceSentence, maskSentence, practiceSentences } from './sentence-reading';
import { createDocument, glyphPosition, sourcePosition } from './reading-layout';

describe('按源锚点逐句阅读和小段遮字', () => {
  it('超长不构成句尾的句点串在线性时间内处理', () => {
    const text = '.'.repeat(100_000) + '甲', start = performance.now();
    expect(splitSentences(text)).toEqual([{ start: 0, end: text.length }]);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it('中文结束标点、连续标点、闭引号、诗歌换行及无标点结尾', () => {
    const text = '第一句。“第二句！”\n床前明月光\n疑是地上霜\n结尾';
    const spans = splitSentences(text);
    expect(spans.map(s => text.slice(s.start, s.end).trim())).toEqual(['第一句。', '“第二句！”', '床前明月光', '疑是地上霜', '结尾']);
    expect(spans.every((s, i) => i === 0 || s.start >= spans[i - 1].end)).toBe(true);
  });
  it('小数和单词内部句点不分割，英文末尾标点正常分句', () => {
    const text = 'Value 3.14. Next?! Last.';
    expect(splitSentences(text).map(s => text.slice(s.start, s.end))).toEqual(['Value 3.14.', 'Next?!', 'Last.']);
  });
  it('句边界、小数源位置、最后一句与空正文', () => {
    const text = '甲乙。丙丁。最后', spans = splitSentences(text);
    expect(sentenceIndex(spans, 2.99)).toBe(0); expect(sentenceIndex(spans, 3)).toBe(1);
    expect(sentenceStop(spans, 3, text.length)).toBe(6);
    expect(sentenceStop(spans, 6, text.length)).toBe(text.length);
    expect(splitSentences('。\n！？')).toEqual([]); expect(sentenceIndex([], 0)).toBe(-1);
  });
  it('帧时间很大也不会越过本句终点，恢复源锚点精确', () => {
    const doc = createDocument(['甲🌱。第二句。']), spans = splitSentences('甲🌱。第二句。');
    const target = sentenceStop(spans, 0, doc.length), stop = glyphPosition(doc, target);
    const next = advanceSentence(0, 100, stop);
    expect(next.stopped).toBe(true); expect(sourcePosition(doc, next.position)).toBe(target);
    expect(advanceSentence(0, .25, stop)).toEqual({ position: .25, stopped: false });
    expect(advanceSentence(.2, -1, stop).position).toBe(.2);
  });
  it('遮字不改原文，保留标点，只留句首并安全处理组合字符', () => {
    const text = '床前明月光，🌱。';
    expect(maskSentence(text, 'full')).toBe(text);
    expect(maskSentence(text, 'cue')).toBe('床前＿＿＿，＿。');
    expect(maskSentence(text, 'hidden')).toBe('＿＿＿＿＿，＿。');
    expect(maskSentence('a\u0301👨‍👩‍👧，', 'hidden')).toBe('＿＿，');
    expect(maskSentence(text, 'partial')).toBe('床＿明＿光，＿。');
  });
  it('留句首对每一句重置两字提示，保留引号、空白和诗歌换行', () => {
    const text = '  “甲乙丙！” \n丁戊己；庚辛壬……“癸子丑。”\n寅卯辰\n巳午未';
    expect(maskSentence(text, 'cue')).toBe('  “甲乙＿！” \n丁戊＿；庚辛＿……“癸子＿。”\n寅卯＿\n巳午＿');
    expect(maskSentence('甲。乙丙！丁戊己？', 'cue')).toBe('甲。乙丙！丁戊＿？');
    expect(maskSentence('，！？\n  ', 'cue')).toBe('，！？\n  ');
    expect(maskSentence('', 'cue')).toBe('');
  });
  it('逐句提示按 Unicode 字素计数，英文内部句点与标点不误重置', () => {
    expect(maskSentence('a\u0301👨‍👩‍👧🌱。\t🌱乙丙！', 'cue')).toBe('a\u0301👨‍👩‍👧＿。\t🌱乙＿！');
    expect(maskSentence('Value 3.14. Next?! Last.', 'cue')).toBe('Va＿＿＿ ＿.＿＿. Ne＿＿?! La＿＿.');
    expect(maskSentence('甲，乙 丙：丁戊。', 'cue')).toBe('甲，乙 ＿：＿＿。');
  });
  it('逐字或逐句临时揭示不拆组合字素、不泄漏后面句子', () => {
    const text = '甲🌱乙。丙丁戊。', pattern = { visible: 1, hidden: 1 };
    expect(maskSentence(text, 'hidden', pattern, { characters: 1 })).toBe('甲＿＿。＿＿＿。');
    expect(maskSentence(text, 'hidden', pattern, { characters: 2 })).toBe('甲🌱＿。＿＿＿。');
    expect(maskSentence(text, 'hidden', pattern, { sentences: 1 })).toBe('甲🌱乙。＿＿＿。');
    expect(maskSentence(text, 'hidden', pattern, { sentences: 1, characters: 1 })).toBe('甲🌱乙。丙＿＿。');
    expect(maskSentence(text, 'hidden', pattern, { sentences: 99 })).toBe(text);
    expect(maskSentence('a\u0301👨‍👩‍👧乙', 'hidden', pattern, { characters: 2 })).toBe('a\u0301👨‍👩‍👧＿');
    expect(maskSentence(text, 'partial', pattern, { characters: 1 })).toBe('甲🌱乙。＿丁＿。');
    expect(maskSentence(text, 'hidden', pattern)).toBe('＿＿＿。＿＿＿。');
  });
  it('分句重置只影响句首模式，其他模式跨句连续计数不变', () => {
    const text = '甲乙丙。丁戊己。';
    expect(maskSentence(text, 'full')).toBe(text);
    expect(maskSentence(text, 'partial')).toBe('甲＿丙。＿戊＿。');
    expect(maskSentence(text, 'partial', { visible: 2, hidden: 2 })).toBe('甲乙＿。＿戊己。');
    expect(maskSentence(text, 'hidden')).toBe('＿＿＿。＿＿＿。');
    expect(maskSentence(text, 'cue', { visible: 10, hidden: 10 })).toBe('甲乙＿。丁戊＿。');
  });
  it.each([
    [2, 1, '甲乙＿丁戊＿庚辛＿癸'],
    [1, 2, '甲＿＿丁＿＿庚＿＿癸'],
    [2, 2, '甲乙＿＿戊己＿＿壬癸'],
    [3, 1, '甲乙丙＿戊己庚＿壬癸'],
  ] as const)('部分遮字按留%d字、遮%d字循环', (visible, hidden, expected) => {
    expect(maskSentence('甲乙丙丁戊己庚辛壬癸', 'partial', { visible, hidden })).toBe(expected);
  });
  it('自定义间隔不计标点空白，按字素计数且结果稳定', () => {
    const pattern = { visible: 2, hidden: 1 };
    expect(maskSentence('甲，乙 \n丙丁。戊', 'partial', pattern)).toBe('甲，乙 \n＿丁。戊');
    const text = 'a\u0301👨‍👩‍👧🌱，乙丙。';
    expect(maskSentence(text, 'partial', pattern)).toBe('a\u0301👨‍👩‍👧＿，乙丙。');
    expect(maskSentence(text, 'partial', pattern)).toBe(maskSentence(text, 'partial', pattern));
    expect(pattern).toEqual({ visible: 2, hidden: 1 });
    expect(maskSentence('，！\n ', 'partial', pattern)).toBe('，！\n ');
    expect(maskSentence('', 'partial', pattern)).toBe('');
  });
  it('最大间隔与短段不补字，其他遮字程度不受自定义间隔影响', () => {
    const text = '甲乙丙丁戊己庚辛壬癸';
    const pattern = { visible: 10, hidden: 10 };
    expect(maskSentence(text.repeat(3), 'partial', pattern)).toBe(text + '＿'.repeat(10) + text);
    expect(maskSentence('甲乙。', 'partial', pattern)).toBe('甲乙。');
    expect(maskSentence(text, 'full', pattern)).toBe(text);
    expect(maskSentence(text, 'cue', pattern)).toBe('甲乙' + '＿'.repeat(8));
    expect(maskSentence(text, 'hidden', pattern)).toBe('＿'.repeat(10));
    expect(maskSentence(text, 'partial', { visible: 1, hidden: 1 })).toBe(maskSentence(text, 'partial'));
  });
  it('小段限1至4句及2000字符，不切断代理对', () => {
    const text = '短句。第二句。第三句。第四句。第五句。', spans = splitSentences(text);
    expect(practiceSentences(text, spans, 0, 9)).toHaveLength(4);
    expect(practiceSentences(text, spans, 2, 1)).toEqual([spans[2]]);
    const long = '字'.repeat(1999) + '🌱最后';
    expect(practiceSentences(long, splitSentences(long), 0, 1)[0].end).toBe(1999);
    expect(practiceSentences('', [], 0, 2)).toEqual([]);
  });
});
