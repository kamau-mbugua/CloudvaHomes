import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, STEP_UP_REQUIRED, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import type { PermissionGroup } from '../../lib/auth/types';
import { formatDateTime } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { Sheet } from '../../components/Sheet';
import { keys, settingsErrorMessage } from './api';
import {
  allOfferedScopeKeys,
  buildUpdateApiKeyPayload,
  defaultSelectedScopes,
  describeApiKeyScopes,
  formatKeyPrefix,
  publicApiDocsUrl,
  validateApiKeyForm,
  type ApiKeyItem,
  type IssuedApiKey,
} from './apiKeysRules';
import type { GroupState } from './permissionMatrix';
import { groupState, samePermissions, toggleGroup, toggleOne } from './permissionMatrix';

function isStepUpCancelled(error: unknown): boolean {
  return error instanceof ApiError && error.code === STEP_UP_REQUIRED;
}

export function ApiKeysSection({ isOwner }: { isOwner: boolean }) {
  if (!isOwner) return null;
  return <OwnerApiKeysPanel />;
}

function OwnerApiKeysPanel() {
  const queryClient = useQueryClient();
  const toast = useToast();

  const keysQuery = useQuery({
    queryKey: keys.apiKeys,
    queryFn: () => api.get<DataEnvelope<ApiKeyItem[]>>('/api-keys').then((r) => r.data),
  });

  const scopesQuery = useQuery({
    queryKey: keys.apiKeyScopes,
    queryFn: () => api.get<DataEnvelope<PermissionGroup[]>>('/api-keys/scopes').then((r) => r.data),
    staleTime: Infinity,
  });

  const [dialogTarget, setDialogTarget] = useState<'create' | ApiKeyItem | null>(null);
  const [rotatingKey, setRotatingKey] = useState<ApiKeyItem | null>(null);
  const [revokingKey, setRevokingKey] = useState<ApiKeyItem | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; secret: string } | null>(null);

  const rotateMutation = useMutation({
    mutationFn: (item: ApiKeyItem) =>
      api.post<DataEnvelope<IssuedApiKey>>(`/api-keys/${item.id}/rotate`, {}),
    onSuccess: async (res) => {
      setRotatingKey(null);
      setRevealedSecret({ name: res.data.name, secret: res.data.secret });
      toast.saved(`Rotated API key “${res.data.name}”.`);
      await queryClient.invalidateQueries({ queryKey: keys.apiKeys });
    },
    onError: (err) => {
      setRotatingKey(null);
      if (!isStepUpCancelled(err)) toast.failed(settingsErrorMessage(err));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (item: ApiKeyItem) => api.delete(`/api-keys/${item.id}`),
    onSuccess: async (_res, item) => {
      setRevokingKey(null);
      toast.saved(`Revoked API key “${item.name}”.`);
      await queryClient.invalidateQueries({ queryKey: keys.apiKeys });
    },
    onError: (err) => {
      setRevokingKey(null);
      if (!isStepUpCancelled(err)) toast.failed(settingsErrorMessage(err));
    },
  });

  const docsHref = publicApiDocsUrl(import.meta.env.VITE_API_BASE_URL);
  const items = keysQuery.data ?? [];
  const groups = scopesQuery.data ?? [];
  const activeCount = items.filter((k) => k.revokedAt === null).length;

  return (
    <section className="fm__section" aria-label="API keys">
      <div className="pm__head">
        <div>
          <h2>API keys</h2>
          <p>
            Connect accounting software or internal tools to the read-only KodiHQ Public API.{' '}
            <a href={docsHref} target="_blank" rel="noreferrer">
              Open API documentation
            </a>
          </p>
        </div>
        <button
          type="button"
          className="nx-btn nx-btn--primary nx-btn--sm"
          disabled={scopesQuery.isPending || activeCount >= 10}
          onClick={() => setDialogTarget('create')}
        >
          Create API key
        </button>
      </div>

      {activeCount >= 10 ? (
        <p className="hint">
          This organisation has reached the 10-key limit. Revoke an unused key before creating another.
        </p>
      ) : null}

      {keysQuery.isError ? (
        <p className="ad__error" role="alert">{settingsErrorMessage(keysQuery.error)}</p>
      ) : keysQuery.isPending ? (
        <p className="ad__muted">Loading API keys…</p>
      ) : items.length === 0 ? (
        <p className="ad__muted">No API keys yet.</p>
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Key</th>
                <th>Scopes</th>
                <th>Created by</th>
                <th>Created</th>
                <th>Last used</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const revoked = item.revokedAt !== null;
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.name}</strong>
                      {revoked ? (
                        <>
                          {' '}
                          <span className="ad__badge ad__badge--muted">Revoked</span>
                        </>
                      ) : null}
                    </td>
                    <td>
                      <code>{formatKeyPrefix(item.prefix)}</code>
                    </td>
                    <td>{describeApiKeyScopes(item.scopes, groups)}</td>
                    <td>{item.createdBy.name}</td>
                    <td>{formatDateTime(item.createdAt)}</td>
                    <td>{item.lastUsedAt ? formatDateTime(item.lastUsedAt) : 'Never'}</td>
                    <td className="num">
                      {!revoked ? (
                        <div style={{ display: 'inline-flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={scopesQuery.isPending}
                            onClick={() => setDialogTarget(item)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={rotateMutation.isPending}
                            onClick={() => setRotatingKey(item)}
                          >
                            Rotate
                          </button>
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm nx-btn--danger"
                            disabled={revokeMutation.isPending}
                            onClick={() => setRevokingKey(item)}
                          >
                            Revoke
                          </button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {dialogTarget !== null && groups.length > 0 ? (
        <ApiKeyFormDialog
          key={dialogTarget === 'create' ? 'create' : dialogTarget.id}
          existing={dialogTarget === 'create' ? null : dialogTarget}
          groups={groups}
          onClose={() => setDialogTarget(null)}
          onCreated={(issued) => {
            setDialogTarget(null);
            setRevealedSecret({ name: issued.name, secret: issued.secret });
          }}
          onUpdated={() => setDialogTarget(null)}
        />
      ) : null}

      {rotatingKey ? (
        <ConfirmDialog
          verb="Rotate"
          what={`the "${rotatingKey.name}" API key`}
          consequence="Every integration using the current secret will stop working immediately until you update it with the new key."
          busy={rotateMutation.isPending}
          onClose={() => setRotatingKey(null)}
          onConfirm={() => rotateMutation.mutate(rotatingKey)}
        />
      ) : null}

      {revokingKey ? (
        <ConfirmDialog
          verb="Revoke"
          what={`the "${revokingKey.name}" API key`}
          consequence="Every integration using this key will stop working immediately and permanently."
          busy={revokeMutation.isPending}
          onClose={() => setRevokingKey(null)}
          onConfirm={() => revokeMutation.mutate(revokingKey)}
        />
      ) : null}

      {revealedSecret ? (
        <SecretRevealDialog
          name={revealedSecret.name}
          secret={revealedSecret.secret}
          onClose={() => setRevealedSecret(null)}
        />
      ) : null}
    </section>
  );
}

function ApiKeyFormDialog({
  existing,
  groups,
  onClose,
  onCreated,
  onUpdated,
}: {
  existing: ApiKeyItem | null;
  groups: PermissionGroup[];
  onClose: () => void;
  onCreated: (issued: IssuedApiKey) => void;
  onUpdated: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const [name, setName] = useState(existing?.name ?? '');
  const [selected, setSelected] = useState<Set<string>>(() =>
    existing ? new Set(existing.scopes) : defaultSelectedScopes(groups),
  );
  const [errors, setErrors] = useState<{ name?: string; scopes?: string }>({});

  const allKeys = allOfferedScopeKeys(groups);
  const dirty = existing
    ? name.trim() !== existing.name || !samePermissions(selected, existing.scopes)
    : true;

  const save = useMutation({
    mutationFn: async () => {
      if (!existing) {
        const ordered = allKeys.filter((k) => selected.has(k));
        const res = await api.post<DataEnvelope<IssuedApiKey>>('/api-keys', {
          name: name.trim(),
          scopes: ordered,
        });
        return { kind: 'created' as const, issued: res.data };
      }
      const payload = buildUpdateApiKeyPayload(existing, name, selected, groups);
      const res = await api.patch<DataEnvelope<ApiKeyItem>>(`/api-keys/${existing.id}`, payload);
      return { kind: 'updated' as const, updated: res.data };
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: keys.apiKeys });
      if (result.kind === 'created') {
        toast.saved(`Created API key “${result.issued.name}”.`);
        onCreated(result.issued);
      } else {
        toast.saved(`Updated API key “${result.updated.name}”.`);
        onUpdated();
      }
    },
    onError: (err) => {
      if (isStepUpCancelled(err)) return;
      if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') {
        setErrors(err.fieldErrors);
        return;
      }
      toast.failed(settingsErrorMessage(err));
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const check = validateApiKeyForm(name, selected);
    setErrors(check);
    if (Object.keys(check).length > 0) return;
    save.mutate();
  };

  return (
    <Sheet
      title={existing ? `Edit ${existing.name}` : 'Create API key'}
      wide
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" disabled={save.isPending} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="api-key-form"
            className="nx-btn nx-btn--primary"
            disabled={!dirty || save.isPending}
          >
            {save.isPending ? 'Saving…' : existing ? 'Save changes' : 'Create key'}
          </button>
        </>
      }
    >
      <form id="api-key-form" onSubmit={submit} noValidate className="fm__stack">
        <div className={`fld ${errors.name ? 'is-bad' : ''}`}>
          <label htmlFor="api-key-name">Name</label>
          <input
            id="api-key-name"
            value={name}
            maxLength={60}
            autoComplete="off"
            placeholder="e.g. QuickBooks sync"
            disabled={save.isPending}
            aria-invalid={Boolean(errors.name)}
            onChange={(e) => {
              setName(e.target.value);
              setErrors((prev) => ({ ...prev, name: undefined }));
            }}
          />
          {errors.name ? <span className="fld__err" role="alert">{errors.name}</span> : null}
        </div>

        <ApiKeysScopeFieldsets
          groups={groups}
          selected={selected}
          disabled={save.isPending}
          error={errors.scopes}
          onChange={(next) => {
            setSelected(next);
            setErrors((prev) => ({ ...prev, scopes: undefined }));
          }}
        />
      </form>
    </Sheet>
  );
}

export function ApiKeysScopeFieldsets({
  groups,
  selected,
  disabled = false,
  error,
  onChange,
}: {
  groups: PermissionGroup[];
  selected: ReadonlySet<string>;
  disabled?: boolean;
  error?: string;
  onChange: (next: Set<string>) => void;
}) {
  const allKeys = allOfferedScopeKeys(groups);

  return (
    <div>
      <div className="pm__head">
        <div>
          <strong>Scopes</strong>
          <p className="pm__count">
            <span className="num">{selected.size}</span> of <span className="num">{allKeys.length}</span> selected
          </p>
        </div>
        {!disabled ? (
          <div className="pm__bulk">
            <button type="button" className="nx-btn nx-btn--sm" onClick={() => onChange(new Set(allKeys))}>
              Select all
            </button>
            <button type="button" className="nx-btn nx-btn--sm" onClick={() => onChange(new Set())}>
              Clear
            </button>
          </div>
        ) : null}
      </div>
      {error ? <p className="fld__err" role="alert">{error}</p> : null}

      <div className="pm">
        {groups.map((group) => {
          const groupKeys = group.permissions.map((p) => p.key);
          const state = groupState(selected, groupKeys);
          return (
            <fieldset key={group.group} className="pm__group" disabled={disabled}>
              <legend className="pm__legend">
                <ScopeGroupCheckbox
                  state={state}
                  label={group.label}
                  onToggle={() => onChange(toggleGroup(selected, groupKeys))}
                />
              </legend>
              <div className="pm__items">
                {group.permissions.map((perm) => (
                  <label key={perm.key} className="fld__check pm__item">
                    <input
                      type="checkbox"
                      checked={selected.has(perm.key)}
                      onChange={() => onChange(toggleOne(selected, perm.key))}
                    />
                    <span>
                      {perm.label}
                      {perm.access === 'write' ? (
                        <>
                          {' '}
                          <span className="ad__badge ad__badge--warn">Can make changes</span>
                        </>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}

function ScopeGroupCheckbox({
  state,
  label,
  onToggle,
}: {
  state: GroupState;
  label: string;
  onToggle: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);

  return (
    <label className="fld__check pm__grouplabel">
      <input
        ref={ref}
        type="checkbox"
        checked={state === 'all'}
        onChange={onToggle}
        aria-label={`All ${label} scopes`}
      />
      <span>{label}</span>
    </label>
  );
}

function SecretRevealDialog({
  name,
  secret,
  onClose,
}: {
  name: string;
  secret: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      toast.saved('API key copied to clipboard.');
    } catch {
      toast.failed('Could not copy automatically — select and copy the key manually.');
    }
  };

  return (
    <Sheet
      title={`API key for ${name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={() => void copySecret()}>
            {copied ? 'Copied' : 'Copy key'}
          </button>
          <button type="button" className="nx-btn nx-btn--primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="fm__stack">
        <p className="ad__callout ad__callout--warn" role="status">
          Copy this API key now and store it safely. <strong>You won’t see this again.</strong>
        </p>
        <div className="fld">
          <label htmlFor="revealed-api-key">Secret key</label>
          <input
            id="revealed-api-key"
            readOnly
            value={secret}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      </div>
    </Sheet>
  );
}
