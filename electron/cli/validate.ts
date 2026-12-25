import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { EditPlanSchema } from '../../shared/edit-plan.js';
import { CustomWorkspaceManifestSchema, TimelineDocumentSchema } from '../../shared/cli-contract.js';
import { resolveCliEnvironment, type CliEnvironment } from './runtime.js';

export interface ValidationReport {
  ok: boolean;
  targetType: 'workspace' | 'edit-plan';
  targetPath: string;
  width?: number;
  height?: number;
  durationMs?: number;
  hasAudio?: boolean;
  timelines?: Record<string, number>;
  errors: string[];
  warnings: string[];
}

export interface ValidateOptions {
  target: string;
  runtimeCheck?: boolean;
  env?: Partial<CliEnvironment>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

export function mimeForPath(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

export async function startWorkspaceServer(rootDir: string): Promise<{ url: string; close: () => Promise<void> }> {
  const root = path.resolve(rootDir);
  const server = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rel = decodeURIComponent(requestUrl.pathname).replace(/^\/+/u, '') || 'index.html';
      const resolved = path.resolve(root, rel);
      const relative = path.relative(root, resolved);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }
      const info = await stat(resolved).catch(() => undefined);
      if (!info?.isFile()) {
        if (rel === 'favicon.ico') {
          res.statusCode = 204;
          res.end();
          return;
        }
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      const mime = mimeForPath(resolved);
      const data = await readFile(resolved);
      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(data.length - 1, Number(match[2])) : data.length - 1;
          if (start <= end && start < data.length) {
            res.statusCode = 206;
            res.setHeader('Content-Type', mime);
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Range', `bytes ${start}-${end}/${data.length}`);
            res.setHeader('Content-Length', String(end - start + 1));
            res.end(data.subarray(start, end + 1));
            return;
          }
        }
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', mime);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', String(data.length));
      res.end(data);
    } catch {
      res.statusCode = 500;
      res.end('Internal error');
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('无法启动本地静态校验服务');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve()))
  };
}

export function parseHtmlMetadata(html: string): {
  compositionId?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
  audioSrc?: string;
  localRefs: string[];
  externalUrls: string[];
} {
  const compMatch = html.match(/data-composition-id=["']([^"']+)["']/iu);
  const durMatch = html.match(/data-duration=["']([0-9.]+)["']/iu);
  const widthMatch = html.match(/data-width=["'](\d+)["']/iu);
  const heightMatch = html.match(/data-height=["'](\d+)["']/iu);
  const audioMatch = html.match(/<audio\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/iu);

  const localRefs = new Set<string>();
  const externalUrls = new Set<string>();
  const attrRegex = /\b(?:src|href)=["']([^"']+)["']/giu;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(html)) !== null) {
    const ref = match[1].trim();
    if (!ref || ref.startsWith('#') || ref.startsWith('data:') || ref.startsWith('javascript:')) continue;
    if (/^https?:\/\//iu.test(ref)) {
      externalUrls.add(ref);
    } else {
      localRefs.add(ref.split(/[?#]/u)[0]);
    }
  }

  return {
    compositionId: compMatch?.[1],
    durationSec: durMatch ? Number(durMatch[1]) : undefined,
    width: widthMatch ? Number(widthMatch[1]) : undefined,
    height: heightMatch ? Number(heightMatch[1]) : undefined,
    hasAudio: Boolean(audioMatch) || /<audio\b/iu.test(html),
    audioSrc: audioMatch?.[1],
    localRefs: [...localRefs],
    externalUrls: [...externalUrls]
  };
}

export async function validateTarget(options: ValidateOptions): Promise<ValidationReport> {
  const resolved = path.resolve(options.target);
  const info = await stat(resolved).catch(() => undefined);
  if (!info) {
    return {
      ok: false,
      targetType: resolved.endsWith('.json') ? 'edit-plan' : 'workspace',
      targetPath: resolved,
      errors: [`目标路径不存在：${resolved}`],
      warnings: []
    };
  }

  if (info.isFile() && resolved.toLowerCase().endsWith('.json')) {
    const errors: string[] = [];
    const warnings: string[] = [];
    try {
      const raw = JSON.parse(await readFile(resolved, 'utf8'));
      const plan = EditPlanSchema.parse(raw);
      const baseDir = path.dirname(resolved);
      if (plan.narration.audioPath && !existsSync(plan.narration.audioPath)) {
        errors.push(`旁白音频文件不存在：${plan.narration.audioPath}`);
      }
      for (const scene of plan.scenes) {
        if (scene.visual.type === 'custom-html' && scene.visual.customHtml) {
          if (scene.visual.customHtml.htmlFile) {
            const htmlPath = path.isAbsolute(scene.visual.customHtml.htmlFile)
              ? scene.visual.customHtml.htmlFile
              : path.resolve(baseDir, scene.visual.customHtml.htmlFile);
            if (!existsSync(htmlPath)) errors.push(`自定义分镜 ${scene.id} 引用的 htmlFile 不存在：${htmlPath}`);
          }
          for (const [key, assetPath] of Object.entries(scene.visual.customHtml.assets ?? {})) {
            const resolvedAsset = path.isAbsolute(assetPath) ? assetPath : path.resolve(baseDir, assetPath);
            if (!existsSync(resolvedAsset)) errors.push(`自定义分镜 ${scene.id} 资源 ${key} 不存在：${resolvedAsset}`);
          }
        }
      }
      return {
        ok: errors.length === 0,
        targetType: 'edit-plan',
        targetPath: resolved,
        width: plan.canvas.width,
        height: plan.canvas.height,
        durationMs: plan.narration.durationMs ?? plan.narration.estimatedDurationMs,
        hasAudio: Boolean(plan.narration.audioPath),
        errors,
        warnings
      };
    } catch (error) {
      return {
        ok: false,
        targetType: 'edit-plan',
        targetPath: resolved,
        errors: [error instanceof Error ? error.message : String(error)],
        warnings
      };
    }
  }

  const workspace = info.isDirectory() ? resolved : path.dirname(resolved);
  const indexPath = path.join(workspace, 'index.html');
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!existsSync(indexPath)) {
    return {
      ok: false,
      targetType: 'workspace',
      targetPath: workspace,
      errors: [`工作区缺少入口文件：${indexPath}`],
      warnings
    };
  }

  const html = await readFile(indexPath, 'utf8');
  const meta = parseHtmlMetadata(html);
  if (!meta.compositionId) errors.push('index.html 缺少根元素 data-composition-id 属性');
  if (!meta.durationSec || !Number.isFinite(meta.durationSec) || meta.durationSec <= 0) {
    errors.push('index.html 缺少有效的正数 data-duration（秒）属性');
  }
  if (!meta.width || !meta.height) {
    warnings.push('建议在根元素声明 data-width 和 data-height（例如 1080 × 1920）');
  }
  if (!existsSync(path.join(workspace, 'hyperframe.runtime.iife.js'))) {
    warnings.push('工作区尚未包含 hyperframe.runtime.iife.js（渲染前会自动补齐）');
  }
  if (!existsSync(path.join(workspace, 'gsap.min.js'))) {
    warnings.push('工作区尚未包含 gsap.min.js（渲染前会自动补齐）');
  }

  for (const ref of meta.localRefs) {
    const filePath = path.resolve(workspace, ref);
    const relative = path.relative(workspace, filePath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      errors.push(`禁止引用工作区外部相对路径：${ref}`);
    } else if (!existsSync(filePath)) {
      errors.push(`index.html 引用的本地资源不存在：${ref}`);
    }
  }

  for (const url of meta.externalUrls) {
    warnings.push(`检测到外部网络资源 ${url}，离线严格渲染模式可能会被 CSP 拦截`);
  }

  const projectJsonPath = path.join(workspace, 'project.json');
  if (existsSync(projectJsonPath)) {
    try {
      CustomWorkspaceManifestSchema.parse(JSON.parse(await readFile(projectJsonPath, 'utf8')));
    } catch (error) {
      errors.push(`project.json 格式无效：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const timelineJsonPath = path.join(workspace, 'timeline.json');
  if (existsSync(timelineJsonPath)) {
    try {
      TimelineDocumentSchema.parse(JSON.parse(await readFile(timelineJsonPath, 'utf8')));
    } catch (error) {
      warnings.push(`timeline.json 格式校验未通过：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let timelines: Record<string, number> | undefined;
  if (options.runtimeCheck && errors.length === 0) {
    const env = resolveCliEnvironment(options.env);
    if (!env.chromePath) {
      warnings.push('未找到无头浏览器，已跳过运行时校验');
    } else {
      const server = await startWorkspaceServer(workspace);
      const browser = await puppeteer.launch({
        executablePath: env.chromePath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
        timeout: 25_000
      });
      try {
        const page = await browser.newPage();
        await page.setViewport({ width: meta.width ?? 1080, height: meta.height ?? 1920 });
        page.on('pageerror', err => errors.push(`页面脚本异常：${err instanceof Error ? err.message : String(err)}`));
        page.on('console', msg => {
          if (msg.type() === 'error') errors.push(`控制台错误：${msg.text()}`);
        });
        await page.goto(`${server.url}/index.html`, { waitUntil: 'networkidle0', timeout: 20_000 });
        timelines = await page.evaluate(() => {
          const map = (window as unknown as { __timelines?: Record<string, { duration?: () => number }> }).__timelines ?? {};
          const out: Record<string, number> = {};
          for (const [key, tl] of Object.entries(map)) {
            out[key] = typeof tl?.duration === 'function' ? Number(tl.duration().toFixed(3)) : 0;
          }
          return out;
        });
        if (!Object.keys(timelines).length) {
          errors.push('运行时未发现任何注册在 window.__timelines 上的 GSAP 时间轴');
        }
      } finally {
        await browser.close();
        await server.close();
      }
    }
  }

  return {
    ok: errors.length === 0,
    targetType: 'workspace',
    targetPath: workspace,
    width: meta.width,
    height: meta.height,
    durationMs: meta.durationSec ? Math.round(meta.durationSec * 1000) : undefined,
    hasAudio: meta.hasAudio,
    ...(timelines ? { timelines } : {}),
    errors,
    warnings
  };
}
