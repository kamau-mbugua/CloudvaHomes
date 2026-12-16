import { useRef, useState } from 'react';
import {
  insertMergeFieldAtCursor,
  LEASE_MERGE_FIELD_OPTIONS,
  LEASE_TEMPLATE_MAX_CLAUSES,
} from '../settings/leaseTemplateRules';

/**
 * Reusable numbered clause editor with merge-field insertion, add, remove and reorder controls.
 * Used by both LeaseTemplateEditorSheet (settings) and AddendaDialog (tenancies).
 */
export function ClauseListEditor({
  idPrefix,
  clauses,
  onChange,
  errors,
  disabled = false,
}: {
  idPrefix: string;
  clauses: string[];
  onChange: (next: string[]) => void;
  errors: Record<string, string>;
  disabled?: boolean;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const textareaRefs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const safeActive = Math.max(0, Math.min(activeIndex, Math.max(0, clauses.length - 1)));

  const insertField = (field: string) => {
    const idx = safeActive;
    const el = textareaRefs.current[idx];
    const current = clauses[idx] ?? '';
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const { text, cursor } = insertMergeFieldAtCursor(current, field, start, end);
    onChange(clauses.map((c, i) => (i === idx ? text : c)));
    requestAnimationFrame(() => {
      const nextEl = textareaRefs.current[idx];
      if (nextEl) {
        nextEl.focus();
        nextEl.setSelectionRange(cursor, cursor);
      }
    });
  };

  const moveClause = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= clauses.length) return;
    const next = [...clauses];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item!);
    onChange(next);
    setActiveIndex(target);
  };

  return (
    <>
      <div>
        <span className="fld__label">Insert merge field (into clause {safeActive + 1})</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.3rem' }}>
          {LEASE_MERGE_FIELD_OPTIONS.map((opt) => (
            <button
              key={opt.field}
              type="button"
              className="nx-btn nx-btn--sm"
              title={`Insert {{${opt.field}}}`}
              disabled={disabled}
              onClick={() => insertField(opt.field)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'grid', gap: '0.65rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="fld__label">
            Clauses ({clauses.length}/{LEASE_TEMPLATE_MAX_CLAUSES})
          </span>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={disabled || clauses.length >= LEASE_TEMPLATE_MAX_CLAUSES}
            onClick={() => {
              onChange([...clauses, '']);
              setActiveIndex(clauses.length);
            }}
          >
            Add clause
          </button>
        </div>
        {errors.clauses ? <p className="ad__error">{errors.clauses}</p> : null}

        {clauses.map((clause, idx) => (
          <div key={idx} className="fld">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <label htmlFor={`${idPrefix}-clause-${idx}`}>Clause {idx + 1}</label>
              <div className="bl__headbtns">
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={disabled || idx === 0}
                  onClick={() => moveClause(idx, -1)}
                >
                  Up
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={disabled || idx === clauses.length - 1}
                  onClick={() => moveClause(idx, 1)}
                >
                  Down
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={disabled || clauses.length <= 1}
                  onClick={() => onChange(clauses.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            </div>
            <textarea
              id={`${idPrefix}-clause-${idx}`}
              ref={(el) => {
                textareaRefs.current[idx] = el;
              }}
              rows={3}
              className="nx-input"
              disabled={disabled}
              value={clause}
              onFocus={() => setActiveIndex(idx)}
              onChange={(e) => {
                const val = e.target.value;
                onChange(clauses.map((c, i) => (i === idx ? val : c)));
              }}
            />
            {errors[`clauses[${idx}]`] ? (
              <p className="ad__error">{errors[`clauses[${idx}]`]}</p>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}
