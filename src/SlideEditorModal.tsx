import { useState } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import {
  deriveKnowledgeSlide,
  KNOWLEDGE_SLIDE_LAYOUTS,
  KnowledgeSlideSchema,
  type KnowledgeSlide,
  type KnowledgeSlideLayout
} from '../shared/templates';

const LAYOUT_LABELS: Record<KnowledgeSlideLayout, string> = {
  'title-card': '主题卡',
  'big-stat': '指标卡',
  'bullet-list': '要点清单',
  comparison: '对比卡',
  'process-steps': '步骤流程',
  'quote-callout': '金句卡'
};

interface SlideEditorModalProps {
  sceneNumber: number;
  script: string;
  initialSlide: KnowledgeSlide;
  autoSlide: () => KnowledgeSlide;
  busy: boolean;
  onClose: () => void;
  onSave: (slide: KnowledgeSlide) => Promise<void>;
}

export function SlideEditorModal({
  sceneNumber,
  script,
  initialSlide,
  autoSlide,
  busy,
  onClose,
  onSave
}: SlideEditorModalProps) {
  const [layout, setLayout] = useState<KnowledgeSlideLayout>(initialSlide.layout);
  const [kicker, setKicker] = useState(initialSlide.kicker ?? '');
  const [title, setTitle] = useState(initialSlide.title);
  const [subtitle, setSubtitle] = useState(initialSlide.subtitle ?? '');
  const [highlight, setHighlight] = useState(initialSlide.highlight ?? '');
  const [stat, setStat] = useState(initialSlide.stat ?? '');
  const [unit, setUnit] = useState(initialSlide.unit ?? '');
  const [items, setItems] = useState<string[]>(initialSlide.items?.length ? initialSlide.items : ['', '']);
  const [leftLabel, setLeftLabel] = useState(initialSlide.compare?.left.label ?? '常见误区');
  const [leftDetail, setLeftDetail] = useState(initialSlide.compare?.left.detail ?? '');
  const [rightLabel, setRightLabel] = useState(initialSlide.compare?.right.label ?? '核心做法');
  const [rightDetail, setRightDetail] = useState(initialSlide.compare?.right.detail ?? '');
  const [steps, setSteps] = useState<Array<{ label: string; detail: string }>>(
    initialSlide.steps?.length
      ? initialSlide.steps.map(step => ({ label: step.label, detail: step.detail ?? '' }))
      : [{ label: '步骤 1', detail: '' }, { label: '步骤 2', detail: '' }]
  );
  const [tagsText, setTagsText] = useState((initialSlide.tags ?? []).join('，'));
  const [error, setError] = useState('');

  function loadSlide(next: KnowledgeSlide) {
    setLayout(next.layout);
    setKicker(next.kicker ?? '');
    setTitle(next.title);
    setSubtitle(next.subtitle ?? '');
    setHighlight(next.highlight ?? '');
    setStat(next.stat ?? '');
    setUnit(next.unit ?? '');
    setItems(next.items?.length ? next.items : ['', '']);
    setLeftLabel(next.compare?.left.label ?? '常见误区');
    setLeftDetail(next.compare?.left.detail ?? '');
    setRightLabel(next.compare?.right.label ?? '核心做法');
    setRightDetail(next.compare?.right.detail ?? '');
    setSteps(
      next.steps?.length
        ? next.steps.map(step => ({ label: step.label, detail: step.detail ?? '' }))
        : [{ label: '步骤 1', detail: '' }, { label: '步骤 2', detail: '' }]
    );
    setTagsText((next.tags ?? []).join('，'));
    setError('');
  }

  function switchLayout(next: KnowledgeSlideLayout) {
    setLayout(next);
    setError('');
    if (next === 'bullet-list' && items.every(item => !item.trim())) {
      const clauses = script.split(/[，,。；;！？!?\n]+/u).map(part => part.trim()).filter(Boolean).slice(0, 3);
      setItems(clauses.length >= 2 ? clauses : [title || script.slice(0, 24), '补充要点']);
    }
    if (next === 'process-steps' && steps.every(step => !step.detail.trim())) {
      const clauses = script.split(/[，,。；;！？!?\n]+/u).map(part => part.trim()).filter(Boolean).slice(0, 3);
      if (clauses.length >= 2) {
        setSteps(clauses.map((detail, idx) => ({ label: `步骤 ${idx + 1}`, detail: detail.slice(0, 60) })));
      }
    }
    if (next === 'comparison' && !leftDetail.trim() && !rightDetail.trim()) {
      const clauses = script.split(/[，,。；;！？!?\n]+/u).map(part => part.trim()).filter(Boolean);
      setLeftDetail((clauses[0] ?? script).slice(0, 60));
      setRightDetail((clauses[1] ?? clauses[0] ?? script).slice(0, 60));
    }
    if (next === 'big-stat' && !stat.trim()) {
      const match = script.match(/\d+(?:\.\d+)?%?/u);
      setStat(match?.[0] ?? '100%');
    }
  }

  async function submit() {
    setError('');
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('请填写主标题');
      return;
    }
    const tags = tagsText
      .split(/[,，、;\s]+/u)
      .map(tag => tag.trim())
      .filter(Boolean)
      .slice(0, 4);

    const candidate: Record<string, unknown> = {
      layout,
      title: cleanTitle,
      ...(kicker.trim() ? { kicker: kicker.trim() } : {}),
      ...(subtitle.trim() ? { subtitle: subtitle.trim() } : {}),
      ...(highlight.trim() ? { highlight: highlight.trim() } : {}),
      ...(tags.length ? { tags } : {}),
      source: 'rule'
    };

    if (layout === 'big-stat') {
      if (!stat.trim()) { setError('指标卡请填写核心数字'); return; }
      candidate.stat = stat.trim();
      if (unit.trim()) candidate.unit = unit.trim();
    } else if (layout === 'bullet-list') {
      const validItems = items.map(item => item.trim()).filter(Boolean).slice(0, 4);
      if (validItems.length < 2) { setError('要点清单至少填写 2 条要点'); return; }
      candidate.items = validItems;
    } else if (layout === 'comparison') {
      if (!leftLabel.trim() || !leftDetail.trim() || !rightLabel.trim() || !rightDetail.trim()) {
        setError('对比卡请填写左右两侧的标题与内容');
        return;
      }
      candidate.compare = {
        left: { label: leftLabel.trim(), detail: leftDetail.trim() },
        right: { label: rightLabel.trim(), detail: rightDetail.trim() }
      };
    } else if (layout === 'process-steps') {
      const validSteps = steps
        .map(step => ({ label: step.label.trim(), ...(step.detail.trim() ? { detail: step.detail.trim() } : {}) }))
        .filter(step => Boolean(step.label))
        .slice(0, 4);
      if (validSteps.length < 2) { setError('步骤流程至少填写 2 个步骤'); return; }
      candidate.steps = validSteps;
    }

    const parsed = KnowledgeSlideSchema.safeParse(candidate);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '图文内容超出字数限制，请精简后重试');
      return;
    }
    try {
      await onSave(parsed.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Modal
      title={`编辑分镜 ${String(sceneNumber).padStart(2, '0')} 图文卡`}
      subtitle={script}
      close={() => { if (!busy) onClose(); }}
      wide
    >
      <div className="slide-editor">
        <div className="template-pill-row" role="radiogroup" aria-label="选择图文版式">
          {KNOWLEDGE_SLIDE_LAYOUTS.map(item => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={layout === item}
              className={`template-pill ${layout === item ? 'is-active' : ''}`}
              disabled={busy}
              onClick={() => switchLayout(item)}
            >
              <span>{LAYOUT_LABELS[item]}</span>
            </button>
          ))}
        </div>

        <div className="slide-editor-grid">
          <label>
            <span>角标（可选）</span>
            <input value={kicker} maxLength={28} disabled={busy} onChange={e => setKicker(e.target.value)} placeholder="例如：核心拆解"/>
          </label>
          <label>
            <span>主标题</span>
            <input value={title} maxLength={80} disabled={busy} onChange={e => setTitle(e.target.value)} placeholder="输入醒目主标题"/>
          </label>
        </div>

        {layout === 'big-stat' && (
          <div className="slide-editor-grid">
            <label>
              <span>核心数字</span>
              <input value={stat} maxLength={24} disabled={busy} onChange={e => setStat(e.target.value)} placeholder="如：10、95%"/>
            </label>
            <label>
              <span>单位（可选）</span>
              <input value={unit} maxLength={24} disabled={busy} onChange={e => setUnit(e.target.value)} placeholder="如：倍、秒、MB"/>
            </label>
          </div>
        )}

        {(layout === 'title-card' || layout === 'big-stat' || layout === 'quote-callout') && (
          <div className="slide-editor-grid">
            <label>
              <span>副标题（可选）</span>
              <input value={subtitle} maxLength={120} disabled={busy} onChange={e => setSubtitle(e.target.value)} placeholder="补充说明"/>
            </label>
            {layout !== 'big-stat' && (
              <label>
                <span>高亮关键词（可选）</span>
                <input value={highlight} maxLength={32} disabled={busy} onChange={e => setHighlight(e.target.value)} placeholder="主标题中需高亮的词"/>
              </label>
            )}
          </div>
        )}

        {(layout === 'title-card' || layout === 'quote-callout') && (
          <label className="slide-editor-full">
            <span>底部标签（逗号分隔，最多 4 个）</span>
            <input value={tagsText} maxLength={80} disabled={busy} onChange={e => setTagsText(e.target.value)} placeholder="例如：本地离线，无需独显"/>
          </label>
        )}

        {layout === 'bullet-list' && (
          <div className="slide-editor-list">
            <div className="slide-editor-list-head">
              <span>要点清单（2–4 条）</span>
              {items.length < 4 && (
                <button type="button" className="text-action" disabled={busy} onClick={() => setItems(cur => [...cur, ''])}>
                  <Plus size={13}/> 添加要点
                </button>
              )}
            </div>
            {items.map((item, idx) => (
              <div key={idx} className="slide-editor-row">
                <span className="slide-row-num">{String(idx + 1).padStart(2, '0')}</span>
                <input
                  value={item}
                  maxLength={60}
                  disabled={busy}
                  placeholder={`第 ${idx + 1} 条要点`}
                  onChange={e => setItems(cur => cur.map((v, i) => i === idx ? e.target.value : v))}
                />
                {items.length > 2 && (
                  <button type="button" className="preset-delete-btn" disabled={busy} aria-label="删除要点"
                    onClick={() => setItems(cur => cur.filter((_, i) => i !== idx))}>
                    <Trash2 size={13}/>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {layout === 'comparison' && (
          <div className="slide-editor-grid">
            <div className="slide-compare-box">
              <label>
                <span>左侧标题（A）</span>
                <input value={leftLabel} maxLength={24} disabled={busy} onChange={e => setLeftLabel(e.target.value)}/>
              </label>
              <label>
                <span>左侧内容</span>
                <textarea rows={2} value={leftDetail} maxLength={80} disabled={busy} onChange={e => setLeftDetail(e.target.value)}/>
              </label>
            </div>
            <div className="slide-compare-box">
              <label>
                <span>右侧标题（B · 强调）</span>
                <input value={rightLabel} maxLength={24} disabled={busy} onChange={e => setRightLabel(e.target.value)}/>
              </label>
              <label>
                <span>右侧内容</span>
                <textarea rows={2} value={rightDetail} maxLength={80} disabled={busy} onChange={e => setRightDetail(e.target.value)}/>
              </label>
            </div>
          </div>
        )}

        {layout === 'process-steps' && (
          <div className="slide-editor-list">
            <div className="slide-editor-list-head">
              <span>步骤流程（2–4 步）</span>
              {steps.length < 4 && (
                <button type="button" className="text-action" disabled={busy}
                  onClick={() => setSteps(cur => [...cur, { label: `步骤 ${cur.length + 1}`, detail: '' }])}>
                  <Plus size={13}/> 添加步骤
                </button>
              )}
            </div>
            {steps.map((step, idx) => (
              <div key={idx} className="slide-editor-row is-step">
                <span className="slide-row-num">{String(idx + 1).padStart(2, '0')}</span>
                <input
                  value={step.label}
                  maxLength={28}
                  disabled={busy}
                  placeholder="步骤名"
                  onChange={e => setSteps(cur => cur.map((v, i) => i === idx ? { ...v, label: e.target.value } : v))}
                />
                <input
                  value={step.detail}
                  maxLength={64}
                  disabled={busy}
                  placeholder="简短说明（可选）"
                  onChange={e => setSteps(cur => cur.map((v, i) => i === idx ? { ...v, detail: e.target.value } : v))}
                />
                {steps.length > 2 && (
                  <button type="button" className="preset-delete-btn" disabled={busy} aria-label="删除步骤"
                    onClick={() => setSteps(cur => cur.filter((_, i) => i !== idx))}>
                    <Trash2 size={13}/>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {error && <p className="field-error" role="alert">{error}</p>}

        <div className="slide-editor-footer">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => loadSlide(autoSlide())}>
            <RotateCcw size={14}/> 恢复自动排版
          </button>
          <button type="button" className="modal-primary" disabled={busy} onClick={() => void submit()}>
            {busy ? '正在刷新预览…' : '保存并刷新预览'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export { deriveKnowledgeSlide };
