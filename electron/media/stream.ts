import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const STREAMABLE_MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac'
};

export function mediaMimeType(file: URL | string): string | undefined {
  const filePath = file instanceof URL ? fileURLToPath(file) : file;
  return STREAMABLE_MIME_TYPES[path.extname(filePath).toLowerCase()];
}

export function isStreamableMedia(file: URL | string): boolean {
  return mediaMimeType(file) !== undefined;
}

export async function streamMediaFile(file: URL | string, request: Request, fallbackMime = 'application/octet-stream'): Promise<Response> {
  const filePath = file instanceof URL ? fileURLToPath(file) : file;
  const { size } = await stat(filePath);
  const contentType = mediaMimeType(filePath) ?? fallbackMime;
  const headers = new Headers({ 'Content-Type': contentType, 'Accept-Ranges': 'bytes' });
  const range = request.headers.get('range');
  let start = 0;
  let end = size > 0 ? size - 1 : 0;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(range.trim());
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    } else {
      start = size;
    }
    if (size === 0 || start > end || start >= size || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  const length = size === 0 ? 0 : end - start + 1;
  headers.set('Content-Length', String(length));
  const body = request.method === 'HEAD' || length === 0
    ? null
    : Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream<Uint8Array<ArrayBuffer>>;
  return new Response(body, { status: range ? 206 : 200, headers });
}
