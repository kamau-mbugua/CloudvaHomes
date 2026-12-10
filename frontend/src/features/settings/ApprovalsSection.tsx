import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import type { Organization } from '../../lib/auth/types';
import { useToast } from '../../lib/useToast';
import {
  APPROVAL_RULE_META,
  approvalStaffWarning,
  describeApprovalRule,
  minAmountToInput,
  parseApprovalMinInput,
  visibleApprovalRuleKinds,
  type ApprovalRuleKind,
  type ApprovalRuleSummary,
} from '../approvals/approvalRules';
import { keys, settingsErrorMessage } from './api';

const approvalRuleKeys = {
  all: ['approval-rules'] as const,
};

export function ApprovalsSection({ org, canEdit }: { org: Organization; canEdit: boolean }) {
  const kinds = visibleApprovalRuleKinds(org.kind);
  const rulesQuery = useQuery({
    queryKey: approvalRuleKeys.all,
    queryFn: () => api.get<DataEnvelope<ApprovalRuleSummary[]>>('/approval-rules').then((r) => r.data),
    enabled: kinds.length > 0,
  });

  if (kinds.length === 0) return null;

  const byKind = new Map((rulesQuery.data ?? []).map((item) => [item.kind, item]));

  return (
    <section className="fm__section" aria-label="Approvals">
      <h2>Approvals</h2>
      <p>
        Require a second team member before money goes out. Leave the amount blank (or 0) to
        require a second person for every one, or set a minimum amount in KES.
      </p>
      {rulesQuery.isError ? (
        <p className="ad__error" role="alert">{settingsErrorMessage(rulesQuery.error)}</p>
      ) : null}
      {rulesQuery.isPending ? (
        <p className="ad__muted">Loading approval rules…</p>
      ) : (
        <div className="fm__stack">
          {kinds.map((kind) => {
            const summary = byKind.get(kind) ?? {
              kind,
              rule: null,
              peopleWhoCanApprove: 0,
              peopleWhoCanRelease: 0,
            };
            const stateKey = `${kind}:${summary.rule ? summary.rule.minAmount : 'off'}`;
            return (
              <ApprovalRuleRow
                key={stateKey}
                summary={summary}
                canEdit={canEdit}
              />
            );
          })}
        </div>
      )}
      {!canEdit ? (
        <p className="ad__muted">Your role can view these approval rules but not change them.</p>
      ) : null}
    </section>
  );
}

function ApprovalRuleRow({
  summary,
  canEdit,
}: {
  summary: ApprovalRuleSummary;
  canEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const meta = APPROVAL_RULE_META[summary.kind];
  const savedOn = summary.rule !== null;
  const savedInput = minAmountToInput(summary.rule?.minAmount);

  const [enabled, setEnabled] = useState(savedOn);
  const [amountInput, setAmountInput] = useState(savedInput);
  const [error, setError] = useState<string | null>(null);

  const isAmountless = summary.kind === 'BOOKS_UNLOCK';
  const parsed = parseApprovalMinInput(amountInput);
  const dirty =
    enabled !== savedOn ||
    (!isAmountless && enabled && parsed.ok && parsed.minAmount !== (summary.rule?.minAmount ?? 0)) ||
    (!isAmountless && enabled && !parsed.ok && amountInput !== savedInput);

  const save = useMutation({
    mutationFn: async (next: { kind: ApprovalRuleKind; enabled: boolean; minAmount: number }) => {
      if (next.enabled) {
        return api.put<DataEnvelope<ApprovalRuleSummary>>(`/approval-rules/${next.kind}`, {
          minAmount: next.minAmount,
        });
      }
      return api.delete(`/approval-rules/${next.kind}`);
    },
    onSuccess: async () => {
      setError(null);
      toast.saved(`${meta.title} approval rule updated.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: approvalRuleKeys.all }),
        queryClient.invalidateQueries({ queryKey: keys.organization }),
      ]);
    },
    onError: (caught) => {
      toast.failed(settingsErrorMessage(caught));
    },
  });

  const warning = approvalStaffWarning(summary);

  const applySave = () => {
    if (!enabled) {
      setError(null);
      save.mutate({ kind: summary.kind, enabled: false, minAmount: 0 });
      return;
    }
    if (isAmountless) {
      setError(null);
      save.mutate({ kind: summary.kind, enabled: true, minAmount: 0 });
      return;
    }
    const check = parseApprovalMinInput(amountInput);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setError(null);
    save.mutate({ kind: summary.kind, enabled: true, minAmount: check.minAmount });
  };

  return (
    <div className="tf__option" style={{ display: 'block', marginBottom: '0.75rem' }}>
      <label className="tm__toggle">
        <input
          type="checkbox"
          checked={enabled}
          disabled={!canEdit || save.isPending}
          onChange={(e) => {
            setEnabled(e.target.checked);
            setError(null);
          }}
        />
        <span>
          <strong>{meta.title}</strong>
          <span className="ad__muted">{meta.description}</span>
          <span className="hint">
            {describeApprovalRule(summary.rule)} ·{' '}
            {summary.peopleWhoCanApprove === 1
              ? '1 person can approve'
              : `${summary.peopleWhoCanApprove} people can approve`}
          </span>
        </span>
      </label>

      {enabled && !isAmountless ? (
        <div className="fm__grid" style={{ marginTop: '0.75rem' }}>
          <div className={`fld ${error ? 'is-bad' : ''}`}>
            <label htmlFor={`approval-min-${summary.kind}`}>
              For amounts of KES and above
            </label>
            <input
              id={`approval-min-${summary.kind}`}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0 (every one)"
              value={amountInput}
              disabled={!canEdit || save.isPending}
              aria-invalid={Boolean(error)}
              onChange={(e) => {
                setAmountInput(e.target.value);
                setError(null);
              }}
            />
            {error ? (
              <span className="fld__err" role="alert">{error}</span>
            ) : (
              <span className="hint">Leave blank or 0 to require a second person for every one.</span>
            )}
          </div>
        </div>
      ) : null}

      {warning ? (
        <p className="ad__warn" role="status" style={{ marginTop: '0.5rem' }}>
          {warning}
        </p>
      ) : null}

      {canEdit && dirty ? (
        <div className="pg-actions" style={{ marginTop: '0.75rem' }}>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={save.isPending}
            onClick={() => {
              setEnabled(savedOn);
              setAmountInput(savedInput);
              setError(null);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={save.isPending}
            onClick={applySave}
          >
            {save.isPending ? 'Saving…' : 'Save rule'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
