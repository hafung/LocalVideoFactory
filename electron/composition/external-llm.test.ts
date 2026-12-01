import { describe, expect, it, vi } from 'vitest';
import { createDraftEditPlan } from '../../shared/edit-plan.js';
import { ExternalLlmClient, normalizeExternalLlmBaseUrl, testExternalLlmConnection } from './external-llm.js';

describe('external OpenAI-compatible LLM / VLM client', () => {
  it('normalizes Ollama, LM Studio, DashScope, and full endpoint URLs', () => {
    expect(normalizeExternalLlmBaseUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434/v1');
    expect(normalizeExternalLlmBaseUrl('http://127.0.0.1:11434/v1/')).toBe('http://127.0.0.1:11434/v1');
    expect(normalizeExternalLlmBaseUrl('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'))
      .toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
    expect(() => normalizeExternalLlmBaseUrl('')).toThrow(/请填写/);
    expect(() => normalizeExternalLlmBaseUrl('ftp://example.com')).toThrow(/http/);
  });

  it('discovers models and pings chat completion on connection test', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'qwen2.5vl:7b' }, { id: 'deepseek-r1:8b' }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'OK' } }] }));

    const result = await testExternalLlmConnection({
      baseUrl: 'http://127.0.0.1:11434',
      apiKey: 'secret-key',
      model: 'qwen2.5vl:7b',
      visionEnabled: true,
      request
    });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual(['qwen2.5vl:7b', 'deepseek-r1:8b']);
    expect(String(request.mock.calls[0][0])).toBe('http://127.0.0.1:11434/v1/models');
    expect(String(request.mock.calls[1][0])).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect((request.mock.calls[1][1]?.headers as Record<string, string>).Authorization).toBe('Bearer secret-key');
  });

  it('retries without response_format on HTTP 400 and strips thinking tags & code fences', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'response_format unsupported' } }), { status: 400 }))
      .mockResolvedValueOnce(Response.json({
        choices: [{
          message: {
            content: '<think>analyze</think>\n```json\n{"description":"手指轻抚黑色皮草领口特写","tags":["特写","皮草"]}\n```'
          }
        }]
      }));

    const client = new ExternalLlmClient({
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus',
      visionModel: 'qwen-vl-plus',
      visionEnabled: true,
      request
    });

    const parsed = await client.json('system', { name: 'clip1.mp4' }, undefined, 'data:image/jpeg;base64,AAAA', 512);
    expect(parsed).toEqual({ description: '手指轻抚黑色皮草领口特写', tags: ['特写', '皮草'] });
    expect(request).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(request.mock.calls[0][1]?.body));
    const secondBody = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(firstBody.model).toBe('qwen-vl-plus');
    expect(firstBody.response_format).toEqual({ type: 'json_object' });
    expect(secondBody.response_format).toBeUndefined();
    expect(secondBody.messages[1].content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/jpeg;base64,AAAA' }
    });
  });

  it('plans scenes via external text model and rejects vision calls when vision is disabled', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            scenes: [{ id: 'scene-001', keywords: ['咖啡萃取', '浓缩液'], pexelsQuery: 'espresso extraction close up' }]
          })
        }
      }]
    }));
    const client = new ExternalLlmClient({
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      visionEnabled: false,
      request
    });
    const draft = createDraftEditPlan({ id: 'ext-plan', script: '现磨咖啡的浓郁油脂。', voiceId: 'vivian' });
    const intents = await client.plan(draft);
    expect(intents.get('scene-001')).toEqual({
      keywords: ['咖啡萃取', '浓缩液'],
      pexelsQuery: 'espresso extraction close up'
    });
    await expect(client.json('sys', {}, undefined, 'data:image/jpeg;base64,AAAA')).rejects.toThrow(/未开启视觉识图/);
  });
});
