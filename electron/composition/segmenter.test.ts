import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  __setSegmenterLoaderForTest,
  extractChineseKeywords,
  formatNativeBindingError,
  getSegmenterBackendStatus,
  loadProjectDictionary,
  segmentCaptionText,
  plainCaptionWords,
  segmentChinese,
  tokenizeSearchText
} from './segmenter.js';

afterEach(() => {
  __setSegmenterLoaderForTest();
  vi.restoreAllMocks();
});

describe('Chinese segmenter', () => {
  it('segments Chinese without returning punctuation', () => {
    const words = segmentChinese('产品很好，却一直卖不出去。');
    expect(getSegmenterBackendStatus().backend).toBe('jieba');
    expect(words).toContain('产品');
    expect(words).not.toContain('，');
    expect(words).not.toContain('。');
  });

  it('retains meaningful symbols in product captions', () => {
    expect(plainCaptionWords('型号ABC-V，数值-0.1/0.3Mpa；16+16。').join(''))
      .toBe('型号ABC-V数值-0.1/0.3Mpa16+16');
  });

  it('supports project-specific dictionaries', () => {
    loadProjectDictionary(['声织自动成片 100000 n']);
    expect(segmentChinese('声织自动成片很好用')).toContain('声织自动成片');
  });

  it('extracts a bounded keyword list', () => {
    const keywords = extractChineseKeywords('电商产品需要更清晰的产品表达和广告素材', 3);
    expect(keywords.length).toBeLessThanOrEqual(3);
    expect(keywords.every(keyword => keyword.length > 1)).toBe(true);
  });

  it('formats nested native binding cause chain into actionable VC++ guidance', () => {
    const dlopenError = new Error('The specified module could not be found. (ERR_DLOPEN_FAILED)');
    const wrapped = new Error('Cannot find native binding. npm has a bug related to optional dependencies.');
    (wrapped as Error & { cause?: unknown }).cause = dlopenError;

    const message = formatNativeBindingError(wrapped);
    expect(message).toContain('Visual C++ 2015-2022 Redistributable');
    expect(message).toContain('ERR_DLOPEN_FAILED');
    expect(message).toContain('已自动降级为内置分词模式');
  });

  it('gracefully falls back to Intl.Segmenter when native jieba fails to load', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dlopenError = new Error('ERR_DLOPEN_FAILED: VCRUNTIME140_1.dll missing');
    const wrapped = new Error('Cannot find native binding.');
    (wrapped as Error & { cause?: unknown }).cause = dlopenError;
    __setSegmenterLoaderForTest(() => {
      throw wrapped;
    });

    const status = getSegmenterBackendStatus();
    expect(status.backend).toBe('intl-fallback');
    expect(status.loadError).toContain('Visual C++ 2015-2022 Redistributable');
    expect(errorSpy).toHaveBeenCalledTimes(1);

    const words = segmentChinese('产品很好，却一直卖不出去。');
    expect(words).toContain('产品');
    expect(words).not.toContain('，');

    const caption = '支持7天无理由退货，高级感拉满！';
    const parts = segmentCaptionText(caption);
    expect(parts.map(part => part.text).join('')).toBe(caption);
    expect(parts.some(part => part.text === '无理由退货')).toBe(true);
    expect(parts.some(part => part.text === '高级感')).toBe(true);

    const searchTokens = tokenizeSearchText('电商产品展示视频');
    expect(searchTokens).toContain('电商产品展示视频');
    expect(searchTokens.length).toBeGreaterThan(1);

    const keywords = extractChineseKeywords('电商产品需要更清晰的产品表达和广告素材', 3);
    expect(keywords.length).toBeGreaterThan(0);
    expect(keywords.length).toBeLessThanOrEqual(3);
  });
});
