import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { useToast } from '../../lib/useToast';
import { Sheet } from '../../components/Sheet';
import { ClauseListEditor } from '../leases/ClauseListEditor';
import { type LeaseTemplate, validateLeaseTemplateForm } from './leaseTemplateRules';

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
          <div className="bl__headbtns">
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

      <label className="fld__check" style={{ marginBottom: '0.6rem' }}>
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
                <div className="bl__headbtns">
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
  const [errors, setErrors] = useState<Record<string, string>>({});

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

        <ClauseListEditor
          idPrefix="lt"
          clauses={clauses}
          onChange={setClauses}
          errors={errors}
          disabled={save.isPending}
        />

        <div className="nx-sheet__actions">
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
