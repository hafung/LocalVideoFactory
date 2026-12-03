import { Jieba, TfIdf } from '@node-rs/jieba';
import { dict, idf } from '@node-rs/jieba/dict.js';

const jieba = Jieba.withDict(dict);
const tfIdf = TfIdf.withDict(idf);
const punctuation = /^[\p{P}\p{S}\s]+$/u;
const captionJieba = Jieba.withDict(dict);
captionJieba.loadDict(Buffer.from('高级感 100000 n\n无理由退货 100000 v', 'utf8'));
const protectedText = /\d+(?:[.,]\d+)*(?:万元|亿元|小时|分钟|秒钟|毫秒|公斤|厘米|毫米|公里|千米|元|块|天|年|月|日|秒|米|克|岁|个|%|％)|[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*/gu;

export interface CaptionPart { text: string; tag: string; startChar: number; endChar: number; lexical: boolean }

/** Retain punctuation and use codepoint offsets, never UTF-16 or UTF-8 offsets. */
export function segmentCaptionText(text: string, dictionary: string[] = []): CaptionPart[] {
  const instance = dictionary.length ? Jieba.withDict(dict) : captionJieba;
  if (dictionary.length) instance.loadDict(Buffer.from(['高级感 100000 n', '无理由退货 100000 v', ...dictionary].join('\n'), 'utf8'));
  const parts: CaptionPart[] = [];
  let offset = 0;
  const append = (value: string, protectedTag?: string) => {
    for (const item of protectedTag ? [{ word: value, tag: protectedTag }] : instance.tag(value, true)) {
      const size = Array.from(item.word).length;
      parts.push({ text: item.word, tag: item.tag, startChar: offset, endChar: offset + size,
        lexical: !punctuation.test(item.word) });
      offset += size;
    }
  };
  let cursor = 0;
  for (const match of text.matchAll(protectedText)) {
    append(text.slice(cursor, match.index));
    append(match[0], /^\d/u.test(match[0]) ? 'm' : 'eng');
    cursor = match.index + match[0].length;
  }
  append(text.slice(cursor));
  if (parts.map(part => part.text).join('') !== text) throw new Error('字幕分词未保留完整原文');
  return parts;
}

export function segmentChinese(text: string): string[] {
  return jieba.cut(text, true).filter(token => token.trim() && !punctuation.test(token));
}

const searchSplitPattern = /[\s_,，。、;；:：!！?？()（）【】[\]「」"'·\-./\\]+/u;
const hasCjk = /[\u3400-\u9fff]/u;

/** Tokenize text for FTS5 indexing/querying while preserving original phrases and CJK subwords. */
export function tokenizeSearchText(text: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const normalized = value.trim().toLowerCase();
    if (!normalized || punctuation.test(normalized) || seen.has(normalized)) return;
    seen.add(normalized);
    tokens.push(normalized);
  };
  for (const raw of text.split(searchSplitPattern)) {
    const chunk = raw.trim();
    if (!chunk || punctuation.test(chunk)) continue;
    add(chunk);
    if (hasCjk.test(chunk) && Array.from(chunk).length > 1) {
      for (const piece of jieba.cutForSearch(chunk, true)) {
        const cleaned = piece.trim();
        if (!cleaned || punctuation.test(cleaned)) continue;
        if (Array.from(cleaned).length > 1) add(cleaned);
      }
    }
  }
  return tokens;
}

export function indexSearchText(text: string): string {
  return tokenizeSearchText(text).join(' ');
}

const englishStopWords = new Set([
  'the', 'and', 'for', 'that', 'this', 'these', 'those', 'with', 'from', 'into', 'onto', 'upon',
  'what', 'when', 'where', 'which', 'while', 'how', 'why', 'who', 'whom', 'whose',
  'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'does', 'did', 'done',
  'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
  'your', 'yours', 'our', 'ours', 'their', 'theirs', 'its', 'his', 'her', 'hers',
  'you', 'they', 'them', 'she', 'him', 'not', 'but', 'all', 'any', 'each', 'every', 'some',
  'more', 'most', 'very', 'just', 'also', 'only', 'even', 'still', 'almost', 'really',
  'before', 'after', 'then', 'once', 'about', 'around', 'along', 'through', 'over', 'under',
  'between', 'out', 'off', 'back', 'away', 'down', 'here', 'there', 'now', 'than', 'too',
  'make', 'makes', 'made', 'start', 'starts', 'stay', 'stays', 'ready', 'bring', 'brings',
  'together', 'place', 'side', 'first', 'last', 'final', 'mind', 'get', 'gets', 'keep', 'keeps',
  'take', 'takes', 'give', 'gives', 'see', 'look', 'looks', 'way', 'one', 'two', 'new', 'well'
]);

export function extractChineseKeywords(text: string, limit = 5): string[] {
  const fromTfIdf = tfIdf.extractKeywords(jieba, text, Math.max(limit * 3, 15))
    .map(item => item.keyword.trim())
    .filter(keyword => {
      if (keyword.length <= 1 || punctuation.test(keyword)) return false;
      if (/^[a-z]+$/iu.test(keyword)) return keyword.length >= 3 && !englishStopWords.has(keyword.toLowerCase());
      return true;
    });
  if (fromTfIdf.length >= limit) return fromTfIdf.slice(0, limit);
  const seen = new Set(fromTfIdf.map(word => word.toLowerCase()));
  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9-]{2,}/gu)) {
    const word = match[0].toLowerCase();
    if (englishStopWords.has(word) || seen.has(word)) continue;
    seen.add(word);
    fromTfIdf.push(word);
    if (fromTfIdf.length >= limit) break;
  }
  return fromTfIdf.slice(0, limit);
}

export function loadProjectDictionary(entries: string[]): void {
  const normalized = entries.map(entry => entry.trim()).filter(Boolean);
  if (normalized.length) jieba.loadDict(Buffer.from(normalized.join('\n'), 'utf8'));
}
