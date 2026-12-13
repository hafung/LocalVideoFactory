import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import {
  defaultTalkPresenter,
  type TalkFraming,
  type TalkPresenterCorner,
  type TalkPresenterShape,
  type TalkPresenterTheme
} from '../shared/talking-head';

const PRESENTER_THEMES: Array<{ id: TalkPresenterTheme; label: string; dot: string }> = [
  { id: 'midnight', label: '深蓝科普', dot: '#38bdf8' },
  { id: 'whiteboard', label: '温暖白板', dot: '#e07a5f' },
  { id: 'obsidian', label: '极简深黑', dot: '#d9ff69' }
];

const ASPECT_OPTIONS: Array<{ id: TalkFraming['aspect']; label: string }> = [
  { id: 'source', label: '原片' },
  { id: '9:16', label: '9:16' },
  { id: '16:9', label: '16:9' },
  { id: '1:1', label: '1:1' }
];

export function TalkFramingPanel({
  framing,
  playbackRate,
  disabled,
  apply,
  onPlaybackRateChange
}: {
  framing: TalkFraming;
  playbackRate: number;
  disabled: boolean;
  apply: (value: TalkFraming) => void;
  onPlaybackRateChange: (rate: number) => void;
}) {
  const presenter = framing.presenter ?? defaultTalkPresenter;
  const [sizeDraft, setSizeDraft] = useState(presenter.size);
  const [xDraft, setXDraft] = useState(framing.x);
  const [yDraft, setYDraft] = useState(framing.y);
  const [showCrop, setShowCrop] = useState(false);

  useEffect(() => {
    setSizeDraft(presenter.size);
    setXDraft(framing.x);
    setYDraft(framing.y);
  }, [presenter.size, framing.x, framing.y]);

  const commit = (patch: Partial<TalkFraming>) => apply({ ...framing, ...patch });
  const commitPresenter = (patch: Partial<typeof presenter>) =>
    apply({ ...framing, presenter: { ...presenter, ...patch } });

  const customAspect = framing.aspect !== 'source';
  const canCrop = presenter.enabled || customAspect;

  return (
    <div className="talk-layout-bar" aria-label="画面布局与讲解画中画">
      <div className="talk-layout-row">
        <div className="talk-seg" role="group" aria-label="画面模式">
          <button
            type="button"
            aria-pressed={!presenter.enabled}
            disabled={disabled}
            onClick={() => presenter.enabled && commitPresenter({ enabled: false })}
          >
            全屏口播
          </button>
          <button
            type="button"
            aria-pressed={presenter.enabled}
            disabled={disabled}
            onClick={() => !presenter.enabled && commitPresenter({ enabled: true })}
          >
            讲解画中画
          </button>
        </div>

        <div className="talk-aspect-pills" role="group" aria-label="成片画幅">
          {ASPECT_OPTIONS.map(option => (
            <button
              key={option.id}
              type="button"
              aria-pressed={framing.aspect === option.id}
              disabled={disabled}
              onClick={() => framing.aspect !== option.id && commit({ aspect: option.id })}
            >
              {option.label}
            </button>
          ))}
        </div>

        <label className="talk-speed-inline" title="预览与导出（MP4 / SRT / ASS）同步使用该倍速">
          <span>倍速</span>
          <select
            aria-label="口播成片倍速"
            value={playbackRate}
            disabled={disabled}
            onChange={event => onPlaybackRateChange(Number(event.target.value))}
          >
            {[0.75, 1, 1.1, 1.15, 1.25, 1.5, 2].map(rate => (
              <option key={rate} value={rate}>{rate}×</option>
            ))}
          </select>
        </label>

        {canCrop && (
          <button
            type="button"
            className={`talk-crop-toggle ${showCrop ? 'is-open' : ''}`}
            disabled={disabled}
            title="微调人物取景位置"
            onClick={() => setShowCrop(open => !open)}
          >
            <SlidersHorizontal size={12} /> 取景
          </button>
        )}
      </div>

      {presenter.enabled && (
        <div className="talk-presenter-bar">
          <div className="talk-theme-pills" role="group" aria-label="讲解主画面主题">
            {PRESENTER_THEMES.map(theme => (
              <button
                key={theme.id}
                type="button"
                aria-pressed={(presenter.theme ?? 'midnight') === theme.id}
                disabled={disabled}
                onClick={() => (presenter.theme ?? 'midnight') !== theme.id && commitPresenter({ theme: theme.id })}
              >
                <span className="template-dot" style={{ background: theme.dot }} />
                <span>{theme.label}</span>
              </button>
            ))}
          </div>

          <div className="talk-pip-controls">
            <select
              aria-label="口播小窗停靠位"
              value={presenter.corner}
              disabled={disabled}
              onChange={event => commitPresenter({ corner: event.target.value as TalkPresenterCorner })}
            >
              <option value="bottom-right">右下角</option>
              <option value="top-right">右上角</option>
              <option value="bottom-left">左下角</option>
              <option value="top-left">左上角</option>
            </select>

            <select
              aria-label="口播小窗形状"
              value={presenter.shape}
              disabled={disabled}
              onChange={event => commitPresenter({ shape: event.target.value as TalkPresenterShape })}
            >
              <option value="rounded">圆角卡片</option>
              <option value="circle">圆形头像</option>
            </select>

            <label className="talk-inline-range">
              <span>小窗 {sizeDraft}%</span>
              <input
                aria-label="口播小窗大小"
                type="range"
                min="18"
                max="46"
                value={sizeDraft}
                disabled={disabled}
                onChange={event => setSizeDraft(Number(event.target.value))}
                onPointerUp={event => {
                  const next = Number(event.currentTarget.value);
                  if (next !== presenter.size) commitPresenter({ size: next });
                }}
                onKeyUp={event => {
                  if (event.key.startsWith('Arrow')) {
                    const next = Number(event.currentTarget.value);
                    if (next !== presenter.size) commitPresenter({ size: next });
                  }
                }}
              />
            </label>
          </div>
        </div>
      )}

      {showCrop && canCrop && (
        <div className="talk-crop-row">
          {!presenter.enabled && customAspect && (
            <select
              aria-label="取景方式"
              value={framing.layout}
              disabled={disabled}
              onChange={event => commit({ layout: event.target.value as TalkFraming['layout'] })}
            >
              <option value="fit">保留完整画面</option>
              <option value="crop">填满画幅裁切</option>
            </select>
          )}
          {(presenter.enabled || (customAspect && framing.layout === 'crop')) && (
            <>
              <label className="talk-inline-range">
                <span>水平 {xDraft}%</span>
                <input
                  aria-label="人物水平居中"
                  type="range"
                  min="0"
                  max="100"
                  value={xDraft}
                  disabled={disabled}
                  onChange={event => setXDraft(Number(event.target.value))}
                  onPointerUp={event => {
                    const next = Number(event.currentTarget.value);
                    if (next !== framing.x) commit({ x: next });
                  }}
                  onKeyUp={event => {
                    if (event.key.startsWith('Arrow')) {
                      const next = Number(event.currentTarget.value);
                      if (next !== framing.x) commit({ x: next });
                    }
                  }}
                />
              </label>
              <label className="talk-inline-range">
                <span>垂直 {yDraft}%</span>
                <input
                  aria-label="人物垂直居中"
                  type="range"
                  min="0"
                  max="100"
                  value={yDraft}
                  disabled={disabled}
                  onChange={event => setYDraft(Number(event.target.value))}
                  onPointerUp={event => {
                    const next = Number(event.currentTarget.value);
                    if (next !== framing.y) commit({ y: next });
                  }}
                  onKeyUp={event => {
                    if (event.key.startsWith('Arrow')) {
                      const next = Number(event.currentTarget.value);
                      if (next !== framing.y) commit({ y: next });
                    }
                  }}
                />
              </label>
            </>
          )}
        </div>
      )}
    </div>
  );
}
