import { streamMediaFile } from '../media/stream.js';

export function streamTalkSource(file: URL, request: Request): Promise<Response> {
  return streamMediaFile(file, request, 'video/mp4');
}
