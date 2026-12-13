import { writeFile } from 'node:fs/promises';
import process from 'node:process';
import { SenseVoiceAdapter, verifySenseVoiceResources } from './sensevoice.js';

function requiredOption(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

async function runJob(adapter: SenseVoiceAdapter, audioPath: string, sourceMode: boolean) {
  if (sourceMode) {
    const result = await adapter.transcribeSpeech(audioPath);
    return { ...result, speechEndMs: result.speechSegments.at(-1)?.endMs };
  }
  const [tokens, speechEndMs] = await Promise.all([
    adapter.transcribe(audioPath),
    adapter.speechEndMs(audioPath)
  ]);
  return { tokens, speechEndMs };
}

interface ServeRequest {
  id?: string;
  audioPath?: string;
  sourceMode?: boolean;
  shutdown?: boolean;
}

async function serve(adapter: SenseVoiceAdapter): Promise<void> {
  if (!process.send) throw new Error('SenseVoice persistent worker requires IPC channel');
  const send = (payload: unknown) => {
    if (process.connected && process.send) process.send(payload);
  };
  await new Promise<void>(resolve => {
    let queue = Promise.resolve();
    const finish = () => {
      process.off('message', onMessage);
      process.off('disconnect', finish);
      resolve();
    };
    const onMessage = (raw: unknown) => {
      const msg = (raw && typeof raw === 'object' ? raw : {}) as ServeRequest;
      if (msg.shutdown) {
        queue = queue.finally(finish);
        return;
      }
      if (!msg.id || !msg.audioPath) return;
      const { id, audioPath, sourceMode = false } = msg;
      queue = queue.then(async () => {
        try {
          const result = await runJob(adapter, audioPath, sourceMode);
          send({ id, result });
        } catch (error) {
          send({ id, error: error instanceof Error ? error.message : String(error) });
        }
      });
    };
    process.on('message', onMessage);
    process.once('disconnect', finish);
    send({ ready: true });
  });
}

async function main(): Promise<void> {
  const resources = await verifySenseVoiceResources(requiredOption('--resources'));
  const adapter = new SenseVoiceAdapter(resources);
  if (process.argv.includes('--serve')) {
    await serve(adapter);
    return;
  }
  const audioPath = requiredOption('--audio');
  const resultPath = requiredOption('--result');
  const result = await runJob(adapter, audioPath, process.argv.includes('--source'));
  await writeFile(resultPath, `${JSON.stringify(result)}\n`, 'utf8');
}

try {
  await main();
  // sherpa-onnx has crashed during Electron main-process teardown on Windows.
  // This worker owns the native addon, and an explicit clean exit avoids
  // running native destructors inside the long-lived desktop process.
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
}
