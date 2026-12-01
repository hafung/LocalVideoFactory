import type { EditPlan, Scene } from '../../shared/edit-plan.js';
import type { ExternalLlmTestResult } from '../../shared/types.js';
import {
  extractJsonObject,
  parseSceneIntents,
  SCENE_PLANNER_SYSTEM_PROMPT,
  type ContentModel,
  type SceneSearchIntent
} from './scene-planner.js';

export interface ExternalLlmRuntimeConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  visionModel?: string;
  visionEnabled?: boolean;
  request?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Normalizes an OpenAI-compatible chat API base URL so users can paste
 * `http://127.0.0.1:11434`, `http://127.0.0.1:11434/v1`,
 * `https://dashscope.aliyuncs.com/compatible-mode/v1`, or the full `/chat/completions` URL.
 */
export function normalizeExternalLlmBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('请填写外部 LLM / VLM API 地址（例如 http://127.0.0.1:11434/v1）');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('LLM API 地址格式无效，请以 http:// 或 https:// 开头');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('LLM API 地址仅支持 http:// 或 https://');
  }
  parsed.search = '';
  parsed.hash = '';
  let pathname = parsed.pathname.replace(/\/+$/u, '');
  if (pathname.endsWith('/chat/completions')) {
    pathname = pathname.slice(0, -'/chat/completions'.length);
  }
  if (!pathname) pathname = '/v1';
  parsed.pathname = pathname;
  return parsed.href.replace(/\/+$/u, '');
}

function authHeaders(apiKey?: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (apiKey?.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;
  return headers;
}

function extractModelIds(payload: unknown): string[] {
  const seen = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) seen.add(value.trim());
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      for (const field of ['id', 'name', 'model']) {
        if (typeof record[field] === 'string' && record[field].trim()) {
          seen.add(record[field].trim());
          break;
        }
      }
    }
  };
  if (Array.isArray(payload)) {
    for (const item of payload) add(item);
  } else if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of ['data', 'models']) {
      if (Array.isArray(record[key])) {
        for (const item of record[key] as unknown[]) add(item);
      }
    }
  }
  return [...seen].slice(0, 200);
}

async function readErrorBody(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  if (!text) return `HTTP ${response.status}`;
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; detail?: string; message?: string };
    const message = typeof parsed.error === 'string'
      ? parsed.error
      : parsed.error?.message ?? parsed.detail ?? parsed.message;
    if (message) return `HTTP ${response.status}：${message}`;
  } catch { /* plain text error */ }
  return `HTTP ${response.status}：${text.slice(0, 200)}`;
}

function extractAssistantText(payload: unknown): string {
  const choices = (payload as { choices?: Array<{ message?: { content?: unknown } }> })?.choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(part => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''))
      .join('');
  }
  return '';
}

interface ChatCompletionOptions {
  model: string;
  messages: unknown[];
  temperature: number;
  maxTokens: number;
  jsonMode?: boolean;
  signal?: AbortSignal;
}

async function requestChatCompletion(config: ExternalLlmRuntimeConfig, options: ChatCompletionOptions): Promise<string> {
  const baseUrl = normalizeExternalLlmBaseUrl(config.baseUrl);
  const fetcher = config.request ?? fetch;
  const timeoutMs = config.timeoutMs ?? 120_000;

  const send = async (withJsonMode: boolean) => {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error('外部 LLM / VLM 服务响应超时')), timeoutMs);
    const combinedSignal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
    try {
      const body: Record<string, unknown> = {
        model: options.model,
        temperature: options.temperature,
        max_tokens: options.maxTokens,
        messages: options.messages
      };
      if (withJsonMode) body.response_format = { type: 'json_object' };
      return await fetcher(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: authHeaders(config.apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        signal: combinedSignal
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await send(Boolean(options.jsonMode));
  // Some OpenAI-compatible gateways/VLMs reject response_format: json_object with HTTP 400/422.
  if (!response.ok && options.jsonMode && (response.status === 400 || response.status === 422)) {
    options.signal?.throwIfAborted();
    response = await send(false);
  }
  if (!response.ok) {
    throw new Error(`外部模型请求失败（${await readErrorBody(response)}）`);
  }
  const payload = await response.json();
  const content = extractAssistantText(payload);
  if (!content.trim()) throw new Error('外部模型返回内容为空');
  return content;
}

export async function testExternalLlmConnection(
  config: ExternalLlmRuntimeConfig,
  signal?: AbortSignal
): Promise<ExternalLlmTestResult> {
  const baseUrl = normalizeExternalLlmBaseUrl(config.baseUrl);
  const fetcher = config.request ?? fetch;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('连接外部 LLM / VLM 服务超时')), 15_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  let models: string[] = [];
  let modelsOk = false;
  try {
    const response = await fetcher(`${baseUrl}/models`, {
      headers: authHeaders(config.apiKey),
      signal: combinedSignal
    });
    if (response.ok) {
      modelsOk = true;
      models = extractModelIds(await response.json().catch(() => undefined));
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    // Some OpenAI-compatible providers do not expose /models; fall through to chat ping.
  } finally {
    clearTimeout(timer);
  }

  const targetModel = config.model.trim() || models[0];
  if (targetModel) {
    await requestChatCompletion(
      { ...config, timeoutMs: 25_000 },
      {
        model: targetModel,
        temperature: 0,
        maxTokens: 16,
        messages: [{ role: 'user', content: 'Reply OK' }],
        signal
      }
    );
    return {
      ok: true,
      models,
      message: models.length
        ? `连接成功，模型「${targetModel}」可用（共发现 ${models.length} 个模型）。`
        : `连接成功，模型「${targetModel}」响应正常。`
    };
  }
  if (modelsOk) {
    return { ok: true, models, message: '连接成功，请填写要使用的模型 ID。' };
  }
  throw new Error('请填写模型 ID 后再测试连接');
}

export class ExternalLlmClient implements ContentModel {
  constructor(private readonly config: ExternalLlmRuntimeConfig) {}

  get canUseVision(): boolean {
    return Boolean(this.config.visionEnabled || this.config.visionModel?.trim());
  }

  get modelIdentity(): string {
    const vision = this.config.visionModel?.trim() || this.config.model.trim();
    return `external-llm:${normalizeExternalLlmBaseUrl(this.config.baseUrl)}:${this.config.model.trim()}:${vision}`;
  }

  enableVision(): void {
    if (!this.canUseVision) {
      throw new Error('当前外部 LLM 未开启视觉识图支持，请在「创作设置」勾选视觉识图或填写识图模型 ID');
    }
  }

  disableVision(): void { /* Stateless HTTP client. */ }

  dispose(): void { /* Stateless HTTP client. */ }

  async json(
    system: string,
    data: unknown,
    signal?: AbortSignal,
    image?: string | string[],
    maxTokens = 2048
  ): Promise<unknown> {
    if (image) this.enableVision();
    const model = image
      ? (this.config.visionModel?.trim() || this.config.model.trim())
      : this.config.model.trim();
    if (!model) throw new Error('请在「创作设置」填写外部模型 ID');
    const images = image ? (Array.isArray(image) ? image : [image]) : [];
    const userContent = images.length
      ? [
          { type: 'text', text: JSON.stringify(data) },
          ...images.flatMap((url, index) => [
            ...(images.length > 1 ? [{ type: 'text', text: `Frame ${index}` }] : []),
            { type: 'image_url', image_url: { url } }
          ])
        ]
      : JSON.stringify(data);
    const content = await requestChatCompletion(this.config, {
      model,
      temperature: 0,
      maxTokens,
      jsonMode: true,
      signal,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userContent }
      ]
    });
    return extractJsonObject(content);
  }

  async plan(plan: EditPlan, signal?: AbortSignal): Promise<Map<string, SceneSearchIntent>> {
    const model = this.config.model.trim();
    if (!model) throw new Error('请在「创作设置」填写外部模型 ID');
    const result = new Map<string, SceneSearchIntent>();
    const batches: Scene[][] = [];
    for (const scene of plan.scenes) {
      let batch = batches.at(-1);
      if (!batch || batch.length >= 8 || batch.reduce((sum, item) => sum + item.script.length, 0) + scene.script.length > 2400) {
        batch = [];
        batches.push(batch);
      }
      batch.push(scene);
    }
    for (const batch of batches) {
      signal?.throwIfAborted();
      const sceneData = batch.map(scene => ({ id: scene.id, narration: scene.script.slice(0, 2400) }));
      const content = await requestChatCompletion(this.config, {
        model,
        temperature: 0.2,
        maxTokens: Math.min(2048, 256 + batch.length * 180),
        jsonMode: true,
        signal,
        messages: [
          { role: 'system', content: SCENE_PLANNER_SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify({ storyContext: plan.input.script.slice(0, 1000), scenes: sceneData }) }
        ]
      });
      for (const [id, intent] of parseSceneIntents(content, batch)) result.set(id, intent);
    }
    if (!result.size) throw new Error('外部模型没有返回有效的画面意图');
    return result;
  }
}
