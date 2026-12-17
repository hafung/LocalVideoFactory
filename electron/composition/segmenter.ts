import { createRequire } from 'node:module';
import path from 'node:path';

interface JiebaInstance {
  cut(sentence: string, hmm?: boolean): string[];
  cutForSearch(sentence: string, hmm?: boolean): string[];
  tag(sentence: string, hmm?: boolean): Array<{ word: string; tag: string }>;
  loadDict(dict: Buffer): void;
}

interface TfIdfInstance {
  extractKeywords(jieba: JiebaInstance, sentence: string, topK: number): Array<{ keyword: string; weight: number }>;
}

interface JiebaModule {
  Jieba: { withDict(dict: Uint8Array): JiebaInstance };
  TfIdf: { withDict(idf: Uint8Array): TfIdfInstance };
}

interface JiebaDictModule {
  dict: Uint8Array;
  idf: Uint8Array;
}

interface SegmenterRuntime {
  backend: 'jieba' | 'intl-fallback';
  loadError?: string;
  cut(text: string): string[];
  cutForSearch(text: string): string[];
  tagCaption(text: string, extraDictionary: string[]): Array<{ word: string; tag: string }>;
  extractKeywords(text: string, topK: number): Array<{ keyword: string; weight: number }>;
  loadProjectDictionary(entries: string[]): void;
}

const require = createRequire(import.meta.url);
const punctuation = /^[\p{P}\p{S}\s]+$/u;
const defaultCaptionDictionary = ['高级感 100000 n', '无理由退货 100000 v'];
const protectedText = /\d+(?:[.,]\d+)*(?:万元|亿元|小时|分钟|秒钟|毫秒|公斤|厘米|毫米|公里|千米|元|块|天|年|月|日|秒|米|克|岁|个|%|％)|[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*/gu;
const searchSplitPattern = /[\s_,，。、;；:：!！?？()（）【】[\]「」"'·\-./\\]+/u;
const hasCjk = /[\u3400-\u9fff]/u;

export interface CaptionPart { text: string; tag: string; startChar: number; endChar: number; lexical: boolean }

export function formatNativeBindingError(error: unknown): string {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) {
      if (current.message) messages.push(current.message);
      current = (current as Error & { cause?: unknown }).cause;
    } else {
      messages.push(String(current));
      break;
    }
  }
  const combined = messages.join(' | ');
  const looksLikeMissingDll = /ERR_DLOPEN_FAILED|specified module could not be found|找不到指定的模块|VCRUNTIME140|MSVCP140/iu.test(combined);
  const hint = looksLikeMissingDll
    ? '原生中文分词组件 @node-rs/jieba 加载失败，通常是因为系统缺少 Microsoft Visual C++ 2015-2022 Redistributable (x64) 运行库或杀毒软件拦截了 jieba.win32-x64-msvc.node。'
    : '原生中文分词组件 @node-rs/jieba 加载失败，请检查安装包是否完整或杀毒软件是否误删了 jieba.win32-x64-msvc.node。';
  return combined ? `${hint} 已自动降级为内置分词模式。底层原因：${combined}` : `${hint} 已自动降级为内置分词模式。`;
}

function ensureWindowsExecDirOnPath(): void {
  if (process.platform !== 'win32' || !process.execPath) return;
  const execDir = path.dirname(process.execPath);
  const currentPath = process.env.PATH ?? '';
  const entries = currentPath.split(';').filter(Boolean);
  if (!entries.some(entry => entry.toLowerCase() === execDir.toLowerCase())) {
    process.env.PATH = currentPath ? `${execDir};${currentPath}` : execDir;
  }
}

function extractDictionaryWords(entries: string[]): string[] {
  return entries
    .map(entry => entry.trim().split(/\s+/u)[0] ?? '')
    .filter(Boolean);
}

function createFallbackRuntime(loadError: string): SegmenterRuntime {
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
  const customWords = new Set<string>();
  const captionDefaults = extractDictionaryWords(defaultCaptionDictionary);

  const segmentWithWords = (text: string, words: string[]): string[] => {
    if (!text) return [];
    const sorted = [...new Set(words)].filter(word => word.length > 1).sort((a, b) => b.length - a.length);
    const out: string[] = [];
    let cursor = 0;
    const flushPlain = (slice: string) => {
      if (!slice) return;
      for (const item of segmenter.segment(slice)) {
        if (item.segment) out.push(item.segment);
      }
    };
    while (cursor < text.length) {
      let matched: string | undefined;
      for (const word of sorted) {
        if (text.startsWith(word, cursor)) {
          matched = word;
          break;
        }
      }
      if (matched) {
        out.push(matched);
        cursor += matched.length;
      } else {
        let nextHit = text.length;
        for (const word of sorted) {
          const idx = text.indexOf(word, cursor + 1);
          if (idx !== -1 && idx < nextHit) nextHit = idx;
        }
        flushPlain(text.slice(cursor, nextHit));
        cursor = nextHit;
      }
    }
    return out;
  };

  const inferTag = (word: string): string => {
    if (punctuation.test(word)) return 'x';
    if (/^\d/u.test(word)) return 'm';
    if (/^[A-Za-z]/u.test(word)) return 'eng';
    return 'n';
  };

  return {
    backend: 'intl-fallback',
    loadError,
    cut(text: string): string[] {
      return segmentWithWords(text, [...customWords]);
    },
    cutForSearch(text: string): string[] {
      const base = segmentWithWords(text, [...customWords]);
      const result: string[] = [];
      for (const token of base) {
        result.push(token);
        const chars = Array.from(token);
        if (hasCjk.test(token) && chars.length > 2) {
          for (let i = 0; i <= chars.length - 2; i++) {
            result.push(chars.slice(i, i + 2).join(''));
          }
        }
      }
      return result;
    },
    tagCaption(text: string, extraDictionary: string[]): Array<{ word: string; tag: string }> {
      const words = [...captionDefaults, ...extractDictionaryWords(extraDictionary)];
      return segmentWithWords(text, words).map(word => ({ word, tag: inferTag(word) }));
    },
    extractKeywords(text: string, topK: number): Array<{ keyword: string; weight: number }> {
      const scores = new Map<string, number>();
      for (const token of segmentWithWords(text, [...customWords])) {
        const cleaned = token.trim();
        if (!cleaned || cleaned.length <= 1 || punctuation.test(cleaned)) continue;
        scores.set(cleaned, (scores.get(cleaned) ?? 0) + 1 + Math.min(cleaned.length, 6) * 0.1);
      }
      return [...scores.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, topK)
        .map(([keyword, weight]) => ({ keyword, weight }));
    },
    loadProjectDictionary(entries: string[]): void {
      for (const word of extractDictionaryWords(entries)) customWords.add(word);
    }
  };
}

function defaultNativeLoader(): { jiebaModule: JiebaModule; dictModule: JiebaDictModule } {
  ensureWindowsExecDirOnPath();
  const jiebaModule = require('@node-rs/jieba') as JiebaModule;
  const dictModule = require('@node-rs/jieba/dict.js') as JiebaDictModule;
  return { jiebaModule, dictModule };
}

let activeLoader: () => { jiebaModule: JiebaModule; dictModule: JiebaDictModule } = defaultNativeLoader;
let cachedRuntime: SegmenterRuntime | null = null;
const pendingProjectEntries: string[] = [];

function createNativeRuntime(jiebaModule: JiebaModule, dictModule: JiebaDictModule): SegmenterRuntime {
  const { Jieba, TfIdf } = jiebaModule;
  const { dict, idf } = dictModule;
  const jieba = Jieba.withDict(dict);
  const tfIdf = TfIdf.withDict(idf);
  const captionJieba = Jieba.withDict(dict);
  captionJieba.loadDict(Buffer.from(defaultCaptionDictionary.join('\n'), 'utf8'));

  return {
    backend: 'jieba',
    cut(text: string): string[] {
      return jieba.cut(text, true);
    },
    cutForSearch(text: string): string[] {
      return jieba.cutForSearch(text, true);
    },
    tagCaption(text: string, extraDictionary: string[]): Array<{ word: string; tag: string }> {
      const instance = extraDictionary.length ? Jieba.withDict(dict) : captionJieba;
      if (extraDictionary.length) {
        instance.loadDict(Buffer.from([...defaultCaptionDictionary, ...extraDictionary].join('\n'), 'utf8'));
      }
      return instance.tag(text, true);
    },
    extractKeywords(text: string, topK: number): Array<{ keyword: string; weight: number }> {
      return tfIdf.extractKeywords(jieba, text, topK);
    },
    loadProjectDictionary(entries: string[]): void {
      if (entries.length) jieba.loadDict(Buffer.from(entries.join('\n'), 'utf8'));
    }
  };
}

function getRuntime(): SegmenterRuntime {
  if (cachedRuntime) return cachedRuntime;
  try {
    const { jiebaModule, dictModule } = activeLoader();
    cachedRuntime = createNativeRuntime(jiebaModule, dictModule);
  } catch (error) {
    const message = formatNativeBindingError(error);
    console.error(`[segmenter] ${message}`);
    cachedRuntime = createFallbackRuntime(message);
  }
  if (pendingProjectEntries.length > 0) {
    cachedRuntime.loadProjectDictionary(pendingProjectEntries);
  }
  return cachedRuntime;
}

export function getSegmenterBackendStatus(): { backend: 'jieba' | 'intl-fallback'; loadError?: string } {
  const runtime = getRuntime();
  return { backend: runtime.backend, loadError: runtime.loadError };
}

/** Internal hook for unit tests to simulate native binding failures and restore the default loader. */
export function __setSegmenterLoaderForTest(
  loader?: () => { jiebaModule: JiebaModule; dictModule: JiebaDictModule }
): void {
  activeLoader = loader ?? defaultNativeLoader;
  cachedRuntime = null;
}

/** Retain punctuation and use codepoint offsets, never UTF-16 or UTF-8 offsets. */
export function segmentCaptionText(text: string, dictionary: string[] = []): CaptionPart[] {
  const runtime = getRuntime();
  const parts: CaptionPart[] = [];
  let offset = 0;
  const append = (value: string, protectedTag?: string) => {
    for (const item of protectedTag ? [{ word: value, tag: protectedTag }] : runtime.tagCaption(value, dictionary)) {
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

// Punctuation inside model identifiers, signed readings and numeric
// expressions is part of the caption, even in plain (non-highlighted) mode.
export function plainCaptionWords(text: string): string[] {
  const technical = /\b[A-Za-z]+-[A-Za-z0-9]+\b|[-+−]?\d+(?:\.\d+)?(?:[\/+][-+−]?\d+(?:\.\d+)?)+(?:[A-Za-z]+)?/gu;
  const words: string[] = [];
  let cursor = 0;
  for (const match of text.matchAll(technical)) {
    if (cursor < match.index!) words.push(...segmentChinese(text.slice(cursor, match.index)));
    words.push(match[0]);
    cursor = match.index! + match[0].length;
  }
  if (cursor < text.length) words.push(...segmentChinese(text.slice(cursor)));
  return words;
}

export function segmentChinese(text: string): string[] {
  return getRuntime().cut(text).filter(token => token.trim() && !punctuation.test(token));
}

/** Tokenize text for FTS5 indexing/querying while preserving original phrases and CJK subwords. */
export function tokenizeSearchText(text: string): string[] {
  const runtime = getRuntime();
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
      for (const piece of runtime.cutForSearch(chunk)) {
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
  const fromTfIdf = getRuntime().extractKeywords(text, Math.max(limit * 3, 15))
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
  if (!normalized.length) return;
  pendingProjectEntries.push(...normalized);
  if (cachedRuntime) cachedRuntime.loadProjectDictionary(normalized);
}
