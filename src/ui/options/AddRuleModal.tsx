/**
 * 规则新建 / 编辑弹窗：
 * - 支持新建与编辑双模式（编辑保留原规则 ID 与启停状态）；
 * - 禁用点击外部遮罩关闭，杜绝框选拖出或误触丢失正在编辑的内容；
 * - 显式右上角关闭按钮 + 底部取消按钮；按 Esc 若有未保存改动则二次确认。
 */
import { useEffect, useState } from 'react';
import { DETECTORS } from '../../core/detectors';
import { genId } from '../../core/presets';
import type { Rule, RuleType } from '../../core/types';
import { useI18n, type Messages } from '../../i18n';
import RuleForm from './RuleForm';

export type ModalRuleKind = RuleType | 'quickWord';

interface Props {
  initialType?: ModalRuleKind;
  initialRule?: Rule;
  title?: string;
  subtitle?: string;
  showTest?: boolean;
  onDelete?: () => void;
  onConfirm: (rule: Rule) => void;
  onCancel: () => void;
}

function ruleKind(rule: Rule): ModalRuleKind {
  return rule.quickWord ? 'quickWord' : rule.type;
}

function makeDraft(kind: ModalRuleKind): Rule {
  if (kind === 'quickWord') {
    return {
      id: genId(),
      type: 'keyword',
      quickWord: true,
      enabled: true,
      name: '',
      pattern: '',
      replacement: '',
      mode: 'stable',
      caseSensitive: false,
      wholeWord: false,
    };
  }
  const base: Rule = {
    id: genId(),
    type: kind,
    enabled: true,
    name: '',
    pattern: '',
    replacement: '',
    mode: 'fixed',
  };
  if (kind === 'builtin') {
    const det = DETECTORS.email;
    return {
      ...base,
      name: det.name,
      pattern: det.id,
      replacement: det.defaultReplacement,
      mode: 'numbered',
    };
  }
  if (kind === 'regex') return { ...base, regexFlags: 'g' };
  return base;
}

function cloneRule(rule: Rule): Rule {
  return {
    ...rule,
    ...(rule.maskKeep ? { maskKeep: { ...rule.maskKeep } } : {}),
  };
}

/** 确认前校验：返回错误文案或 null */
function validate(rule: Rule, opts: Messages['options']): string | null {
  if (!rule.name.trim()) return opts.errNameRequired;
  if (rule.type !== 'builtin' && !rule.pattern.trim()) return opts.errPatternRequired;
  if (rule.type === 'regex') {
    try {
      let flags = rule.regexFlags ?? 'g';
      if (!flags.includes('g')) flags += 'g';
      new RegExp(rule.pattern, flags);
    } catch (err) {
      return `${opts.errRegexInvalid}${(err as Error).message}`;
    }
  }
  if (rule.mode === 'fixed' && !rule.replacement.trim()) {
    return opts.errReplacementRequired;
  }
  if (rule.mode === 'numbered' && !rule.replacement.trim()) {
    return opts.errReplacementRequired;
  }
  return null;
}

export default function AddRuleModal({
  initialType,
  initialRule,
  title: customTitle,
  subtitle,
  showTest = true,
  onDelete,
  onConfirm,
  onCancel,
}: Props) {
  const { m, detectorName } = useI18n();
  const isEdit = initialRule != null;
  const [initialDraft] = useState<Rule>(() => {
    if (initialRule) return cloneRule(initialRule);
    const draft = makeDraft(initialType ?? 'keyword');
    if (draft.type === 'builtin') {
      draft.name = detectorName(draft.pattern) ?? draft.name;
    }
    return draft;
  });
  const [draft, setDraft] = useState<Rule>(() => cloneRule(initialDraft));
  const [touched, setTouched] = useState(false);
  const error = validate(draft, m.options);
  const isDirty = JSON.stringify(draft) !== JSON.stringify(initialDraft);

  const typeOptions: { value: ModalRuleKind; label: string }[] = [
    { value: 'keyword', label: m.options.ruleTypeKeyword },
    { value: 'regex', label: m.options.ruleTypeRegex },
    { value: 'builtin', label: m.options.ruleTypeBuiltin },
    { value: 'quickWord', label: m.options.ruleTypeQuickWord },
  ];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (!isDirty || window.confirm(m.options.closeUnsavedConfirm)) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDirty, onCancel, m.options.closeUnsavedConfirm]);

  function switchType(kind: ModalRuleKind) {
    if (ruleKind(draft) === kind) return;
    setDraft((prev) => {
      const next = makeDraft(kind);
      if (next.type === 'builtin') {
        next.name = detectorName(next.pattern) ?? next.name;
      }
      if (kind === 'quickWord') {
        const keyword = prev.type === 'keyword' ? prev.pattern : '';
        return {
          ...next,
          id: prev.id,
          enabled: prev.enabled,
          pattern: keyword,
          name: keyword.trim(),
          caseSensitive: prev.caseSensitive ?? false,
          wholeWord: prev.wholeWord ?? false,
        };
      }
      // 保留原 ID、启停状态与用户自定义名称
      const prevDefaultName =
        prev.type === 'builtin'
          ? (detectorName(prev.pattern) ?? DETECTORS[prev.pattern as keyof typeof DETECTORS]?.name)
          : prev.quickWord
            ? prev.pattern.trim()
            : undefined;
      const keepName = prev.name && prev.name !== prevDefaultName ? prev.name : next.name;
      return { ...next, id: prev.id, enabled: prev.enabled, name: keepName };
    });
  }

  const title = customTitle ?? (isEdit ? m.options.editRuleTitle : m.options.addRuleTitle);

  return (
    <div
      data-testid="add-rule-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-xl border border-[var(--vesper-border)] bg-white shadow-2xl ${
          showTest ? 'max-w-2xl' : 'max-w-xl'
        }`}
      >
        {/* 弹窗头部 */}
        <div className="flex items-center gap-3 border-b border-[var(--vesper-border)] px-5 py-3.5">
          <span className="text-base font-semibold text-black">{title}</span>
          <div className="ms-auto flex flex-wrap gap-1 text-xs">
            {typeOptions.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                className={`rounded-md px-3 py-1 transition-colors ${
                  ruleKind(draft) === value
                    ? 'bg-[var(--vesper-accent)] font-medium text-white'
                    : 'border border-[var(--vesper-border)] text-[var(--vesper-text-dim)] hover:border-black hover:text-[var(--vesper-text)]'
                }`}
                onClick={() => switchType(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-label={m.options.closeModal}
            title={m.options.closeModal}
            className="rounded-md p-1 text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-black"
            onClick={onCancel}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        {/* 表单与多行测试预览主体 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {subtitle && (
            <p className="mb-3 rounded-md border border-[var(--vesper-border)] bg-neutral-50 px-3 py-2 text-xs text-[var(--vesper-text-dim)]">
              {subtitle}
            </p>
          )}
          <RuleForm
            rule={draft}
            onChange={setDraft}
            showTest={showTest}
            nameError={touched && !draft.name.trim() ? m.options.errNameRequired : undefined}
          />
        </div>

        {/* 弹窗底部：校验错误 + 操作按钮 */}
        <div className="flex items-center justify-between gap-3 border-t border-[var(--vesper-border)] bg-neutral-50/70 px-5 py-3.5 text-sm">
          <div className="min-w-0 flex-1 text-xs text-red-600">{touched && error ? error : ''}</div>
          <div className="flex shrink-0 gap-2">
            {onDelete && (
              <button
                type="button"
                data-testid="delete-temp-rule-modal"
                className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-600 hover:border-red-500 hover:text-red-600"
                onClick={onDelete}
              >
                {m.common.delete}
              </button>
            )}
            <button
              type="button"
              className="rounded-md border border-[var(--vesper-border)] bg-white px-4 py-1.5 text-sm hover:border-black"
              onClick={onCancel}
            >
              {m.common.cancel}
            </button>
            <button
              type="button"
              data-testid="confirm-add-rule"
              className="rounded-md bg-[var(--vesper-accent)] px-4 py-1.5 text-sm font-medium text-white hover:bg-neutral-800"
              onClick={() => {
                setTouched(true);
                if (!error) onConfirm({ ...draft, name: draft.name.trim() });
              }}
            >
              {isEdit ? m.common.save : m.common.add}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
