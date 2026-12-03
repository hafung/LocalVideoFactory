/**
 * `@hyperframes/player` ships a stylized tilted play triangle SVG and a preview-only speed menu
 * (which does not affect exported MP4/audio/subtitles). Normalize both preview players consistently.
 */
const CENTERED_PLAY_PATH =
  'M7 4.5a1.5 1.5 0 0 1 2.3-1.27l11.25 7.5a1.5 1.5 0 0 1 0 2.54l-11.25 7.5A1.5 1.5 0 0 1 7 19.5v-15Z';

export function patchHyperframesPlayer(player: HTMLElement | null, hideBuiltInSpeed = true): () => void {
  if (!player) return () => undefined;
  let speedStyle: HTMLStyleElement | undefined;
  const apply = () => {
    const root = player.shadowRoot;
    if (!root) return false;
    const playIcon = root.querySelector<SVGSVGElement>('.hfp-play-btn .hfp-ico-play svg');
    if (playIcon) {
      playIcon.setAttribute('viewBox', '0 0 24 24');
      playIcon.querySelector('path')?.setAttribute('d', CENTERED_PLAY_PATH);
    }
    if (hideBuiltInSpeed && !speedStyle) {
      speedStyle = document.createElement('style');
      speedStyle.textContent = '.hfp-speed-wrap{display:none}';
      root.appendChild(speedStyle);
    }
    return Boolean(playIcon);
  };

  if (apply()) {
    return () => { speedStyle?.remove(); };
  }
  const root = player.shadowRoot;
  if (!root) return () => undefined;
  const observer = new MutationObserver(() => {
    if (apply()) observer.disconnect();
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    speedStyle?.remove();
  };
}
