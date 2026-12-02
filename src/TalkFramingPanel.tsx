import { useState } from 'react';
import { defaultTalkPresenter, type TalkFraming, type TalkPresenterCorner, type TalkPresenterShape } from '../shared/talking-head';

export function TalkFramingPanel({ framing, disabled, apply }: { framing: TalkFraming; disabled: boolean; apply: (value: TalkFraming) => void }) {
  const [draft, setDraft] = useState(framing);
  const change = (value: Partial<TalkFraming>) => setDraft(previous => ({ ...previous, ...value }));
  const presenter = draft.presenter ?? defaultTalkPresenter;
  const changePresenter = (patch: Partial<typeof presenter>) => change({ presenter: { ...presenter, ...patch } });
  const custom = draft.aspect !== 'source';
  return <details className="talk-framing">
    <summary>画幅、取景与讲解画中画</summary>
    <label className="talk-field">成片画幅<select value={draft.aspect} disabled={disabled}
      onChange={event => change({ aspect: event.target.value as TalkFraming['aspect'] })}>
      <option value="source">原片画幅</option><option value="9:16">9:16 竖屏</option>
      <option value="16:9">16:9 横屏</option><option value="1:1">1:1 方形</option>
    </select></label>
    <label className="talk-check">
      <input type="checkbox" checked={presenter.enabled} disabled={disabled}
        onChange={event => changePresenter({ enabled: event.target.checked })}/>
      知识讲解画中画（主画面动态图文 + 角落口播小窗）
    </label>
    {presenter.enabled && <>
      <label className="talk-field">口播小窗停靠位<select aria-label="口播小窗停靠位" value={presenter.corner} disabled={disabled}
        onChange={event => changePresenter({ corner: event.target.value as TalkPresenterCorner })}>
        <option value="bottom-right">右下角</option>
        <option value="top-right">右上角</option>
        <option value="bottom-left">左下角</option>
        <option value="top-left">左上角</option>
      </select></label>
      <label className="talk-field">小窗形状<select aria-label="口播小窗形状" value={presenter.shape} disabled={disabled}
        onChange={event => changePresenter({ shape: event.target.value as TalkPresenterShape })}>
        <option value="rounded">圆角卡片</option>
        <option value="circle">圆形头像</option>
      </select></label>
      <label className="talk-field">小窗大小 {presenter.size}%<input aria-label="口播小窗大小" type="range" min="18" max="46" value={presenter.size} disabled={disabled}
        onChange={event => changePresenter({ size: Number(event.target.value) })}/></label>
    </>}
    {!presenter.enabled && custom && <label className="talk-field">取景方式<select value={draft.layout} disabled={disabled}
      onChange={event => change({ layout: event.target.value as TalkFraming['layout'] })}>
      <option value="fit">保留完整画面</option><option value="crop">填满画幅，手动取景</option>
    </select></label>}
    {(presenter.enabled || (custom && draft.layout === 'crop')) && <>
      <label className="talk-field">人物水平居中 {draft.x}%<input type="range" min="0" max="100" value={draft.x} disabled={disabled}
        onChange={event => change({ x: Number(event.target.value) })}/></label>
      <label className="talk-field">人物垂直居中 {draft.y}%<input type="range" min="0" max="100" value={draft.y} disabled={disabled}
        onChange={event => change({ y: Number(event.target.value) })}/></label>
    </>}
    <button className="talk-primary" disabled={disabled || JSON.stringify(framing) === JSON.stringify(draft)} onClick={() => apply(draft)}>应用布局与取景</button>
  </details>;
}
