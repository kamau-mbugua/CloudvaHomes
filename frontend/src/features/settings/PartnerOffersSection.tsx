import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useToast } from '../../lib/useToast';
import { settingsErrorMessage } from './api';

export interface OrgFinancialProductRow {
  product: 'RENT_ADVANCE';
  partnerName: string;
  enabled: boolean;
  enabledAt: string | null;
}

const ORG_FINANCIAL_PRODUCTS_KEY = ['organization', 'financial-products'] as const;

export function PartnerOffersSection({ isOwner }: { isOwner: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const query = useQuery({
    queryKey: ORG_FINANCIAL_PRODUCTS_KEY,
    queryFn: () =>
      api
        .get<DataEnvelope<OrgFinancialProductRow[]>>('/organization/financial-products')
        .then((r) => r.data),
  });

  const toggle = useMutation({
    mutationFn: (body: { product: 'RENT_ADVANCE'; enabled: boolean }) =>
      api
        .put<DataEnvelope<OrgFinancialProductRow[]>>('/organization/financial-products', body, {
          stepUp: true,
        })
        .then((r) => r.data),
    onSuccess: async (rows, vars) => {
      queryClient.setQueryData(ORG_FINANCIAL_PRODUCTS_KEY, rows);
      toast.saved(
        vars.enabled
          ? 'Rent advance offers turned on for your tenants.'
          : 'Rent advance offers turned off.',
      );
      await queryClient.invalidateQueries({ queryKey: ORG_FINANCIAL_PRODUCTS_KEY });
    },
    onError: (err) => toast.failed(settingsErrorMessage(err)),
  });

  const products = query.data ?? [];
  if (query.isPending || query.isError || products.length === 0) {
    return null;
  }

  return (
    <section className="fm__section">
      <h2>Partner offers</h2>
      <p>
        With rent advance, a licensed partner pays the rent and the tenant repays the partner.
        Your organisation never sees who asks.
      </p>
      {products.map((item) => (
        <label key={item.product} className="tm__toggle">
          <input
            type="checkbox"
            checked={item.enabled}
            disabled={!isOwner || toggle.isPending}
            onChange={(e) => toggle.mutate({ product: item.product, enabled: e.target.checked })}
          />
          <span>
            <strong>Rent advance ({item.partnerName})</strong>
            <span className="ad__muted">
              {isOwner
                ? 'Requires a confirmation code to turn on or off.'
                : 'Only an organisation owner can change this setting.'}
            </span>
          </span>
        </label>
      ))}
    </section>
  );
}
