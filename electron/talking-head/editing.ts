import { randomUUID } from 'node:crypto';
import { TalkProjectSchema, TalkUpdateSchema, mergeTalkRanges,
  type TalkProject, type TalkToken, type TalkCue, type TalkRange, type TalkCut, type TalkUpdate } from '../../shared/talking-head.js';

export function parseTalkSilence(log: string, durationMs: number): TalkRange[] {
  const ranges: TalkRange[] = [];
  let start: number | undefined;
  for (const match of log.matchAll(/silence_(start|end):\s*([\d.]+)/gu)) {
    const time = Math.min(durationMs, Math.max(0, Math.round(Number(match[2]) * 1000)));
    if (match[1] === 'start') start = time;
    else if (start !== undefined) { if (time > start) ranges.push({ startMs: start, endMs: time }); start = undefined; }
  }
  if (start !== undefined && durationMs > start) ranges.push({ startMs: start, endMs: durationMs });
  return mergeTalkRanges(ranges);
}

const punctuationOnly = /^[\p{P}\p{S}\s]+$/u;

export function talkCues(tokens: TalkToken[]): TalkCue[] {
  const cues: TalkCue[] = [];
  let batch: TalkToken[] = [];
  const appendToPrevious = (items: TalkToken[]) => {
    const last = cues.at(-1);
    if (!last || !items.length) return;
    const suffix = items.map(token => token.text).join('').trim();
    if (!suffix) return;
    last.text += suffix;
    last.originalText += suffix;
    last.endMs = Math.max(last.endMs, items.at(-1)!.endMs);
    last.tokens = [...last.tokens, ...items];
  };
  const flush = () => {
    if (!batch.length) return;
    const text = batch.map(token => token.text).join('').trim();
    if (text) {
      if (punctuationOnly.test(text)) appendToPrevious(batch);
      else cues.push({ id: `cue-${String(cues.length + 1).padStart(5, '0')}`, startMs: batch[0].startMs,
        endMs: batch.at(-1)!.endMs, originalText: text, text, tokens: batch });
    }
    batch = [];
  };
  for (const token of tokens) {
    const trimmed = token.text.trim();
    if (!trimmed) continue;
    if (punctuationOnly.test(trimmed)) {
      if (batch.length) {
        batch.push(token);
        if (/[。！？!?；;]$/u.test(trimmed)) flush();
      } else {
        appendToPrevious([token]);
      }
      continue;
    }
    const previous = batch.at(-1);
    if (previous && (token.startMs - previous.endMs > 550 || token.endMs - batch[0].startMs > 6500 ||
      Array.from(batch.map(item => item.text).join('') + token.text).length > 26)) flush();
    batch.push(token);
    if (/[。！？!?；;]$/u.test(trimmed)) flush();
  }
  flush(); return cues;
}

export function pauseCuts(project: Pick<TalkProject, 'source' | 'speech' | 'silence' | 'strength'>): TalkCut[] {
  // VAD alone cannot prove a pause is empty. Require independently measured silence.
  if (!project.speech.length || !project.silence.length) return [];
  const [threshold, keep] = { light: [1800, 700], natural: [1300, 500], tight: [1000, 380] }[project.strength];
  const protectedSpeech = mergeTalkRanges(project.speech.map(range => ({
    startMs: Math.max(0, range.startMs - 180), endMs: Math.min(project.source.durationMs, range.endMs + 220)
  })));
  const cuts: TalkCut[] = [];
  let cursor = 0;
  for (const next of [...protectedSpeech, { startMs: project.source.durationMs, endMs: project.source.durationMs }]) {
    for (const silence of project.silence) {
      const startMs = Math.max(cursor, silence.startMs), endMs = Math.min(next.startMs, silence.endMs);
      if (endMs - startMs < threshold) continue;
      const from = startMs + Math.ceil(keep / 2), to = endMs - Math.floor(keep / 2);
      cuts.push({ id: `pause-${startMs}-${endMs}`, startMs: from, endMs: to, kind: 'pause',
        reason: `语音边界和静音检测均显示此处无声；保留约 ${keep} 毫秒间隔`, applied: true, decided: false });
    }
    cursor = Math.max(cursor, next.endMs);
  }
  return cuts;
}

export function fillerSuggestions(tokens: TalkToken[], durationMs: number): TalkCut[] {
  return tokens.flatMap((token, index) => {
    // No semantic claim: even an isolated "嗯" can be a meaningful answer.
    if (!/^[嗯呃额啊]+[，。！？,.!?]*$/u.test(token.text.trim()) || token.endMs - token.startMs > 1600) return [];
    const startMs = Math.max(tokens[index - 1]?.endMs ?? 0, token.startMs - 25);
    const endMs = Math.min(tokens[index + 1]?.startMs ?? durationMs, token.endMs + 25);
    if (endMs <= startMs) return [];
    return [{ id: `filler-${index}-${token.startMs}`, startMs, endMs, kind: 'filler' as const,
      reason: `疑似口头语「${token.text.trim()}」；也可能有表达意义，时间边界需试听确认`, applied: false, decided: false }];
  });
}

function findSilenceCutEdge(
  project: Pick<TalkProject, 'silence' | 'speech'>,
  targetMs: number,
  lowMs: number,
  highMs: number,
  fallbackMs: number
): number {
  if (highMs <= lowMs) return fallbackMs;
  let best: number | undefined;
  let bestDist = Infinity;
  for (const silence of project.silence) {
    const start = Math.max(lowMs, silence.startMs);
    const end = Math.min(highMs, silence.endMs);
    if (end - start < 40) continue;
    const midpoint = Math.round((start + end) / 2);
    if (project.speech.some(range => midpoint >= range.startMs && midpoint < range.endMs)) continue;
    const dist = Math.abs(midpoint - targetMs);
    if (dist < bestDist) {
      bestDist = dist;
      best = midpoint;
    }
  }
  return best ?? fallbackMs;
}

/**
 * Computes a clean acoustic cut range for a single cue.
 * - Against a kept neighbor: protects the neighbor's consonant/vowel boundary and snaps to a silence midpoint.
 * - Against an adjacent removed cue: meets at the exact inter-cue gap midpoint so merged cuts leave zero micro-blips,
 *   while restoring either cue individually leaves the other cleanly snapped.
 */
export function snapCueCutRange(
  project: Pick<TalkProject, 'source' | 'cues' | 'silence' | 'speech'>,
  cueIndex: number,
  adjacentRemovedBefore = false,
  adjacentRemovedAfter = false
): TalkRange {
  const cue = project.cues[cueIndex];
  const prev = project.cues[cueIndex - 1];
  const next = project.cues[cueIndex + 1];
  const durationMs = project.source.durationMs;

  let startMs: number;
  if (adjacentRemovedBefore && prev) {
    startMs = prev.endMs < cue.startMs ? Math.round((prev.endMs + cue.startMs) / 2) : cue.startMs;
  } else if (!prev) {
    const low = Math.max(0, cue.startMs - 450);
    startMs = findSilenceCutEdge(project, cue.startMs, low, cue.startMs, Math.max(0, cue.startMs - 40));
  } else {
    const gap = cue.startMs - prev.endMs;
    if (gap <= 20) {
      startMs = cue.startMs;
    } else {
      const safeLow = Math.min(cue.startMs, prev.endMs + Math.min(80, Math.floor(gap * 0.45)));
      startMs = findSilenceCutEdge(project, cue.startMs, safeLow, cue.startMs, Math.max(safeLow, cue.startMs - 35));
    }
  }

  let endMs: number;
  if (adjacentRemovedAfter && next) {
    endMs = cue.endMs < next.startMs ? Math.round((cue.endMs + next.startMs) / 2) : cue.endMs;
  } else if (!next) {
    const high = Math.min(durationMs, cue.endMs + 450);
    endMs = findSilenceCutEdge(project, cue.endMs, cue.endMs, high, Math.min(durationMs, cue.endMs + 40));
  } else {
    const gap = next.startMs - cue.endMs;
    if (gap <= 20) {
      endMs = cue.endMs;
    } else {
      const safeHigh = Math.max(cue.endMs, next.startMs - Math.min(80, Math.floor(gap * 0.45)));
      endMs = findSilenceCutEdge(project, cue.endMs, cue.endMs, safeHigh, Math.min(safeHigh, cue.endMs + 35));
    }
  }

  startMs = Math.max(0, Math.min(durationMs - 1, startMs));
  endMs = Math.max(startMs + 1, Math.min(durationMs, endMs));
  if (endMs <= startMs) return { startMs: cue.startMs, endMs: cue.endMs };
  return { startMs, endMs };
}

export function isCueCut(project: Pick<TalkProject, 'cuts'>, cue: Pick<TalkCue, 'id' | 'startMs' | 'endMs'>): boolean {
  if (project.cuts.some(cut => cut.applied && cut.cueId === cue.id)) return true;
  const cueLen = cue.endMs - cue.startMs;
  if (cueLen <= 0) return false;
  const applied = mergeTalkRanges(project.cuts.filter(cut => cut.applied && cut.kind !== 'pause'));
  let covered = 0;
  for (const range of applied) {
    const overlap = Math.min(cue.endMs, range.endMs) - Math.max(cue.startMs, range.startMs);
    if (overlap > 0) covered += overlap;
  }
  return covered / cueLen >= 0.85;
}

export function clearAiPolishCuts(cuts: readonly TalkCut[]): TalkCut[] {
  const next: TalkCut[] = [];
  for (const cut of cuts) {
    if (cut.origin === 'ai') {
      if (cut.kind === 'filler' && !cut.cueId) {
        next.push({ ...cut, applied: false, decided: false, origin: 'auto' });
      }
      // Drop AI-created cue cuts.
      continue;
    }
    next.push(cut);
  }
  return next;
}

export function updateTalkProject(input: TalkProject, update: TalkUpdate): TalkProject {
  const change = TalkUpdateSchema.parse(update);
  if (change.revision !== input.revision) throw new Error('工程已更新，请重新载入后再修改');
  let project: TalkProject = structuredClone(input);
  if (change.clearAiPolish) {
    project.cuts = clearAiPolishCuts(project.cuts);
  }
  if (change.strength && change.strength !== project.strength) {
    project.strength = change.strength;
    const protectedCuts = project.cuts.filter(cut => cut.kind !== 'pause' || cut.decided);
    project.cuts = [...protectedCuts, ...pauseCuts(project).filter(cut => !protectedCuts.some(other =>
      other.startMs < cut.endMs && other.endMs > cut.startMs))];
  }
  if (change.captions) project.captions = change.captions;
  if (change.audio) project.audio = change.audio;
  if (change.framing) project.framing = change.framing;
  if (change.playbackRate !== undefined) project.playbackRate = change.playbackRate;
  const edited = new Set<string>();
  for (const edit of change.edits ?? []) {
    if (edited.has(edit.cueId)) throw new Error('同一字幕不能重复修改');
    edited.add(edit.cueId);
    const cue = project.cues.find(cue => cue.id === edit.cueId);
    if (!cue) throw new Error('字幕不存在');
    cue.text = edit.text.replace(/\r\n?/gu, '\n');
  }
  for (const decision of change.cutDecisions ?? []) {
    const cut = project.cuts.find(cut => cut.id === decision.cutId);
    if (!cut) throw new Error('剪辑记录不存在');
    cut.applied = decision.applied; cut.decided = true;
  }
  if (change.cueToggle) {
    const cueIndex = project.cues.findIndex(item => item.id === change.cueToggle!.cueId);
    if (cueIndex < 0) throw new Error('字幕不存在');
    const cue = project.cues[cueIndex];
    if (change.cueToggle.removed) {
      const existing = project.cuts.find(cut => cut.cueId === cue.id);
      if (existing) {
        existing.applied = true;
        existing.decided = true;
      } else {
        const prev = project.cues[cueIndex - 1];
        const next = project.cues[cueIndex + 1];
        const range = snapCueCutRange(
          project,
          cueIndex,
          prev ? isCueCut(project, prev) : false,
          next ? isCueCut(project, next) : false
        );
        project.cuts.push({
          ...range,
          id: randomUUID(),
          kind: 'manual',
          origin: 'manual',
          cueId: cue.id,
          applied: true,
          decided: true,
          reason: '手动剪除本句，可随时恢复'
        });
      }
    } else {
      const cueLen = Math.max(1, cue.endMs - cue.startMs);
      for (const cut of project.cuts) {
        if (!cut.applied || cut.kind === 'pause') continue;
        const overlap = Math.min(cue.endMs, cut.endMs) - Math.max(cue.startMs, cut.startMs);
        if (cut.cueId === cue.id || overlap / cueLen >= 0.5) {
          cut.applied = false;
          cut.decided = true;
        }
      }
    }
  }
  if (change.manualCut) {
    if (change.manualCut.endMs > project.source.durationMs) throw new Error('剪辑超出原片时长');
    project.cuts.push({ ...change.manualCut, id: randomUUID(), kind: 'manual', origin: 'manual',
      applied: true, decided: true, reason: '手动删除的音视频片段，可恢复' });
  }
  if (change.overlays) project.overlays = change.overlays;
  project.revision++; project.updatedAt = new Date().toISOString();
  return TalkProjectSchema.parse(project);
}
