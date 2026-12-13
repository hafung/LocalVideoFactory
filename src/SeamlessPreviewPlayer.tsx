import '@hyperframes/player';
import { useEffect, useRef, useState } from 'react';
import type { HyperframesPlayer } from '@hyperframes/player';
import { patchHyperframesPlayer } from './fix-player-icon';

type PlayerElement = HyperframesPlayer & {
  muted?: boolean;
  seek?: (seconds: number) => void;
  iframeElement?: HTMLIFrameElement;
};

interface SlotEntry {
  src?: string;
  key: number;
  width: number;
  height: number;
}

interface SwapState {
  active: 0 | 1;
  loading: 0 | 1 | null;
  slots: [SlotEntry, SlotEntry];
}

interface RestoreSnapshot {
  projectId?: string;
  time: number;
  muted?: boolean;
}

export interface SeamlessPreviewPlayerProps {
  src: string;
  projectId?: string;
  width: number;
  height: number;
  playerRef: React.MutableRefObject<HyperframesPlayer | null>;
  onError?: (message: string) => void;
  onReady?: () => void;
}

/**
 * Ping-pong double-buffered `<hyperframes-player>` host.
 * Keeps the previous frame frozen and visible while the updated preview loads its iframe,
 * decodes video/fonts, and seeks to the preserved playhead in a hidden standby slot,
 * then swaps instantaneously with zero black flash.
 */
export function SeamlessPreviewPlayer({
  src,
  projectId,
  width,
  height,
  playerRef,
  onError,
  onReady
}: SeamlessPreviewPlayerProps) {
  const nextKeyRef = useRef(2);
  const [state, setState] = useState<SwapState>(() => ({
    active: 0,
    loading: null,
    slots: [
      { src, key: 1, width, height },
      { src: undefined, key: 0, width, height }
    ]
  }));

  const slotRefs = useRef<[PlayerElement | null, PlayerElement | null]>([null, null]);
  const lastProjectIdRef = useRef(projectId);
  const restoreRef = useRef<RestoreSnapshot | undefined>(undefined);
  const onErrorRef = useRef(onError);
  const onReadyRef = useRef(onReady);
  onErrorRef.current = onError;
  onReadyRef.current = onReady;

  // Keep parent `playerRef` synced to the currently visible slot.
  useEffect(() => {
    playerRef.current = slotRefs.current[state.active];
  }, [state.active, state.slots[0].key, state.slots[1].key, playerRef]);

  // Trigger double-buffered standby load whenever `src` changes.
  useEffect(() => {
    setState(current => {
      const activeSlot = current.slots[current.active];
      if (activeSlot.src === src && current.loading === null) {
        return current;
      }
      if (current.loading !== null && current.slots[current.loading].src === src) {
        return current;
      }

      const activePlayer = slotRefs.current[current.active];
      const sameProject = Boolean(projectId && lastProjectIdRef.current === projectId);
      if (activePlayer) {
        try { activePlayer.pause(); } catch { /* Ignore pause before ready. */ }
        if (sameProject && Number.isFinite(activePlayer.currentTime)) {
          restoreRef.current = {
            projectId,
            time: activePlayer.currentTime,
            muted: typeof activePlayer.muted === 'boolean' ? activePlayer.muted : undefined
          };
        } else if (!sameProject) {
          restoreRef.current = undefined;
        }
      } else if (!sameProject) {
        restoreRef.current = undefined;
      }
      lastProjectIdRef.current = projectId;

      const standby: 0 | 1 = current.active === 0 ? 1 : 0;
      const nextSlots: [SlotEntry, SlotEntry] = [...current.slots] as [SlotEntry, SlotEntry];
      nextSlots[standby] = { src, key: nextKeyRef.current++, width, height };
      return { active: current.active, loading: standby, slots: nextSlots };
    });
  }, [src, projectId, width, height]);

  // Attach lifecycle hooks to the active slot (for initial mount & steady-state errors).
  const activeSlotKey = state.slots[state.active].key;
  useEffect(() => {
    const el = slotRefs.current[state.active];
    if (!el) return;
    playerRef.current = el;
    let readySeen = Number.isFinite(el.duration) && el.duration > 0;
    const cleanupPatch = patchHyperframesPlayer(el, true);
    const handleReady = () => {
      readySeen = true;
      el.playbackRate = 1;
      onReadyRef.current?.();
    };
    const handleError = (event: Event) => {
      const msg = (event as CustomEvent<{ message?: string }>).detail?.message ?? '预览加载失败';
      // Guard against stale cross-origin probe timeout after a valid timeline is already active.
      if ((readySeen || (Number.isFinite(el.duration) && el.duration > 0)) && msg.includes('Composition timeline not found')) {
        return;
      }
      onErrorRef.current?.(msg);
    };
    el.addEventListener('ready', handleReady);
    el.addEventListener('error', handleError);
    return () => {
      el.removeEventListener('ready', handleReady);
      el.removeEventListener('error', handleError);
      cleanupPatch();
    };
  }, [state.active, activeSlotKey, playerRef]);

  // Attach lifecycle hooks to the hidden standby slot and flip only after iframe load + video/font frame paint.
  const loadingSlot = state.loading;
  const loadingSlotKey = loadingSlot !== null ? state.slots[loadingSlot].key : 0;
  useEffect(() => {
    if (loadingSlot === null) return;
    const el = slotRefs.current[loadingSlot];
    if (!el) return;

    let cancelled = false;
    let iframeLoaded = false;
    let readySeen = false;
    let swapScheduled = false;
    let postLoadTimer = 0;
    let settleTimer = 0;
    let raf1 = 0;
    let raf2 = 0;
    const cleanupPatch = patchHyperframesPlayer(el, true);
    const iframe = el.iframeElement;

    const commitSwap = () => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(fallbackTimer);
      window.clearTimeout(postLoadTimer);
      window.clearTimeout(settleTimer);
      setState(current => {
        if (current.loading !== loadingSlot || current.slots[loadingSlot].key !== loadingSlotKey) {
          return current;
        }
        const outgoing: 0 | 1 = loadingSlot === 0 ? 1 : 0;
        const nextSlots: [SlotEntry, SlotEntry] = [...current.slots] as [SlotEntry, SlotEntry];
        nextSlots[outgoing] = { ...nextSlots[outgoing], src: undefined };
        return { active: loadingSlot, loading: null, slots: nextSlots };
      });
      playerRef.current = el;
      onReadyRef.current?.();
    };

    const maybeScheduleReveal = () => {
      if (cancelled || swapScheduled || !readySeen || !iframeLoaded) return;
      swapScheduled = true;
      window.clearTimeout(postLoadTimer);
      el.playbackRate = 1;
      let didSeek = false;
      const restore = restoreRef.current;
      if (restore && restore.projectId === projectId) {
        restoreRef.current = undefined;
        if (restore.muted !== undefined && typeof el.muted === 'boolean') {
          el.muted = restore.muted;
        }
        if (Number.isFinite(restore.time) && restore.time > 0.05) {
          const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : restore.time;
          const target = Math.min(restore.time, Math.max(0, duration - 0.1));
          if (typeof el.seek === 'function') el.seek(target);
          else el.currentTime = target;
          didSeek = true;
        }
      }
      // Give the iframe's <video> element time to decode & composite its frame before revealing.
      const settleMs = didSeek ? 180 : 90;
      settleTimer = window.setTimeout(() => {
        raf1 = window.requestAnimationFrame(() => {
          raf2 = window.requestAnimationFrame(commitSwap);
        });
      }, settleMs);
    };

    const handleIframeLoad = () => {
      if (cancelled) return;
      iframeLoaded = true;
      // Wait briefly for the post-load timeline re-announcement (20ms) so `_ready` is freshly set before seeking;
      // if an older cached preview already emitted ready pre-load, fall back after 60ms.
      postLoadTimer = window.setTimeout(maybeScheduleReveal, 60);
    };

    const handleReady = () => {
      if (cancelled) return;
      readySeen = true;
      el.playbackRate = 1;
      if (iframeLoaded) maybeScheduleReveal();
    };

    const handleError = (event: Event) => {
      if (cancelled) return;
      const msg = (event as CustomEvent<{ message?: string }>).detail?.message ?? '预览加载失败';
      if ((readySeen || (Number.isFinite(el.duration) && el.duration > 0)) && msg.includes('Composition timeline not found')) {
        return;
      }
      onErrorRef.current?.(msg);
      commitSwap();
    };

    const fallbackTimer = window.setTimeout(commitSwap, 3500);
    iframe?.addEventListener('load', handleIframeLoad, { once: true });
    el.addEventListener('ready', handleReady);
    el.addEventListener('error', handleError);

    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
      window.clearTimeout(postLoadTimer);
      window.clearTimeout(settleTimer);
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      iframe?.removeEventListener('load', handleIframeLoad);
      el.removeEventListener('ready', handleReady);
      el.removeEventListener('error', handleError);
      cleanupPatch();
    };
  }, [loadingSlot, loadingSlotKey, projectId, playerRef]);

  return (
    <div className="seamless-player-host">
      {([0, 1] as const).map(index => {
        const slot = state.slots[index];
        if (!slot.src) return null;
        const isActive = state.active === index;
        return (
          <hyperframes-player
            key={slot.key}
            ref={node => { slotRefs.current[index] = node as PlayerElement | null; }}
            src={slot.src}
            width={slot.width}
            height={slot.height}
            controls
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              opacity: isActive ? 1 : 0,
              zIndex: isActive ? 2 : 1,
              pointerEvents: isActive ? 'auto' : 'none'
            }}
          />
        );
      })}
    </div>
  );
}
