import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { useToast } from '../../lib/useToast';
import { Sheet } from '../../components/Sheet';
import {
  insertMergeFieldAtCursor,
  LEASE_MERGE_FIELD_OPTIONS,
  LEASE_TEMPLATE_MAX_CLAUSES,
  type LeaseTemplate,
  validateLeaseTemplateForm,
} from './leaseTemplateRules';

const LEASE_TEMPLATES_KEY = ['lease-templates'] as const;

export function LeaseTemplatesSection({ canEdit }: { canEdit: boolean }) {
  const canView = useCan('tenancies:view');
  const queryClient = useQueryClient();
  const toast = useToast();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<
    | { mode: 'create'; initialClauses: string[] }
    | { mode: 'edit'; template: LeaseTemplate }
    | null
  >(null);
  const [loadingBuiltIn, setLoadingBuiltIn] = useState(false);

  const listQuery = useQuery({
    queryKey: [...LEASE_TEMPLATES_KEY, { includeArchived: showArchived }],
    enabled: canView || canEdit,
    queryFn: () =>
      api
        .get<DataEnvelope<LeaseTemplate[]>>(
          '/lease-templates',
          showArchived ? { includeArchived: 'true' } : undefined,
        )
        .then((r) => r.data),
  });

  const makeDefault = useMutation({
    mutationFn: (id: string) =>
      api.post<DataEnvelope<LeaseTemplate>>(`/lease-templates/${encodeURIComponent(id)}/default`, {}),
    onSuccess: async () => {
      toast.saved('Default lease template updated.');
      await queryClient.invalidateQueries({ queryKey: LEASE_TEMPLATES_KEY });
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const archive = useMutation({
    mutationFn: (id: string) =>
      api.post<DataEnvelope<LeaseTemplate>>(`/lease-templates/${encodeURIComponent(id)}/archive`, {}),
    onSuccess: async () => {
      toast.saved('Lease template archived.');
      await queryClient.invalidateQueries({ queryKey: LEASE_TEMPLATES_KEY });
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  if (!canView && !canEdit) return null;

  const startFromBuiltIn = async () => {
    setLoadingBuiltIn(true);
    try {
      const res = await api.get<DataEnvelope<{ clauses: string[] }>>('/lease-templates/built-in');
      setEditing({ mode: 'create', initialClauses: res.data.clauses });
    } catch (err) {
      toast.failed(errorMessage(err));
    } finally {
      setLoadingBuiltIn(false);
    }
  };

  const templates = listQuery.data ?? [];

  return (
    <section className="fm__section" aria-label="Lease templates">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>Lease templates</h2>
        {canEdit ? (
          <div className="ad__rowbtns">
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={loadingBuiltIn}
              onClick={() => void startFromBuiltIn()}
            >
              {loadingBuiltIn ? 'Loading…' : 'Start from the built-in clauses'}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm nx-btn--primary"
              onClick={() => setEditing({ mode: 'create', initialClauses: [''] })}
            >
              New template
            </button>
          </div>
        ) : null}
      </div>
      <p>
        Write your organisation&apos;s own numbered lease clauses with automatic merge fields.
        Tenancies with no template use the organisation default, or KodiHQ&apos;s built-in clauses
        when no default is set.
      </p>

      <label className="chk" style={{ marginBottom: '0.6rem' }}>
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)}
        />
        <span>Show archived templates</span>
      </label>

      {listQuery.isPending ? <p className="ad__sub">Loading lease templates…</p> : null}
      {listQuery.isError ? (
        <p className="ad__error" role="alert">
          {errorMessage(listQuery.error)}
        </p>
      ) : null}

      {!listQuery.isPending && templates.length === 0 ? (
        <p className="ad__muted">
          No lease templates yet. Leases currently use KodiHQ&apos;s built-in clauses.
        </p>
      ) : null}

      {templates.length > 0 ? (
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="ag__card"
              style={{
                padding: '0.75rem 0.9rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>{tpl.name}</strong>
                  {tpl.isDefault ? <span className="ad__badge ad__badge--ok">Default</span> : null}
                  {tpl.archivedAt ? (
                    <span className="ad__badge ad__badge--neutral">Archived</span>
                  ) : null}
                </div>
                <span className="ad__sub">
                  {tpl.clauseCount} {tpl.clauseCount === 1 ? 'clause' : 'clauses'}
                </span>
              </div>
              {canEdit && !tpl.archivedAt ? (
                <div className="ad__rowbtns">
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => setEditing({ mode: 'edit', template: tpl })}
                  >
                    Edit
                  </button>
                  {!tpl.isDefault ? (
                    <>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={makeDefault.isPending}
                        onClick={() => makeDefault.mutate(tpl.id)}
                      >
                        Make default
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={archive.isPending}
                        onClick={() => archive.mutate(tpl.id)}
                      >
                        Archive
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {!canEdit ? (
        <p className="ad__muted" style={{ marginTop: '0.5rem' }}>
          Your role can view lease templates but not change them.
        </p>
      ) : null}

      {editing ? (
        <LeaseTemplateEditorSheet
          mode={editing.mode}
          template={editing.mode === 'edit' ? editing.template : null}
          initialClauses={editing.mode === 'create' ? editing.initialClauses : editing.template.clauses}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

function LeaseTemplateEditorSheet({
  mode,
  template,
  initialClauses,
  onClose,
}: {
  mode: 'create' | 'edit';
  template: LeaseTemplate | null;
  initialClauses: string[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(template?.name ?? '');
  const [clauses, setClauses] = useState<string[]>(
    initialClauses.length > 0 ? [...initialClauses] : [''],
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const textareaRefs = useRef<(HTMLTextAreaElement | null)[]>([]);

  const save = useMutation({
    mutationFn: (body: { name: string; clauses: string[] }) =>
      mode === 'edit' && template
        ? api.patch<DataEnvelope<LeaseTemplate>>(
            `/lease-templates/${encodeURIComponent(template.id)}`,
            body,
          )
        : api.post<DataEnvelope<LeaseTemplate>>('/lease-templates', body),
    onSuccess: async () => {
      toast.saved(mode === 'edit' ? 'Lease template updated.' : 'Lease template created.');
      await queryClient.invalidateQueries({ queryKey: LEASE_TEMPLATES_KEY });
      onClose();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const insertField = (field: string) => {
    const idx = Math.max(0, Math.min(activeIndex, clauses.length - 1));
    const el = textareaRefs.current[idx];
    const current = clauses[idx] ?? '';
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const { text, cursor } = insertMergeFieldAtCursor(current, field, start, end);
    setClauses((prev) => prev.map((c, i) => (i === idx ? text : c)));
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
    setClauses((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item!);
      return next;
    });
    setActiveIndex(target);
  };

  const submit = () => {
    const check = validateLeaseTemplateForm({ name, clauses });
    if (!check.ok) {
      const map: Record<string, string> = {};
      for (const e of check.errors) {
        if (!map[e.field]) map[e.field] = e.message;
      }
      setErrors(map);
      return;
    }
    setErrors({});
    save.mutate(check.value);
  };

  return (
    <Sheet
      title={mode === 'edit' ? 'Edit lease template' : 'New lease template'}
      onClose={onClose}
    >
      <div style={{ display: 'grid', gap: '0.85rem' }}>
        <div className="fld">
          <label htmlFor="lt-name">Template name</label>
          <input
            id="lt-name"
            className="nx-input"
            value={name}
            maxLength={80}
            placeholder="e.g. Standard Residential Lease"
            onChange={(e) => {
              setName(e.target.value);
              setErrors((prev) => ({ ...prev, name: '' }));
            }}
          />
          {errors.name ? <p className="ad__error">{errors.name}</p> : null}
        </div>

        <div>
          <span className="fm__label">Insert merge field (into clause {activeIndex + 1})</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.3rem' }}>
            {LEASE_MERGE_FIELD_OPTIONS.map((opt) => (
              <button
                key={opt.field}
                type="button"
                className="nx-btn nx-btn--sm"
                title={`Insert {{${opt.field}}}`}
                onClick={() => insertField(opt.field)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gap: '0.65rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="fm__label">Clauses ({clauses.length}/{LEASE_TEMPLATE_MAX_CLAUSES})</span>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={clauses.length >= LEASE_TEMPLATE_MAX_CLAUSES}
              onClick={() => {
                setClauses((prev) => [...prev, '']);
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
                <label htmlFor={`lt-clause-${idx}`}>Clause {idx + 1}</label>
                <div className="ad__rowbtns">
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={idx === 0}
                    onClick={() => moveClause(idx, -1)}
                  >
                    Up
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={idx === clauses.length - 1}
                    onClick={() => moveClause(idx, 1)}
                  >
                    Down
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={clauses.length <= 1}
                    onClick={() => setClauses((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              </div>
              <textarea
                id={`lt-clause-${idx}`}
                ref={(el) => {
                  textareaRefs.current[idx] = el;
                }}
                rows={3}
                className="nx-input"
                value={clause}
                onFocus={() => setActiveIndex(idx)}
                onChange={(e) => {
                  const val = e.target.value;
                  setClauses((prev) => prev.map((c, i) => (i === idx ? val : c)));
                }}
              />
              {errors[`clauses[${idx}]`] ? (
                <p className="ad__error">{errors[`clauses[${idx}]`]}</p>
              ) : null}
            </div>
          ))}
        </div>

        <div className="sh__foot">
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            disabled={save.isPending}
            onClick={submit}
          >
            {save.isPending ? 'Saving…' : 'Save template'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
