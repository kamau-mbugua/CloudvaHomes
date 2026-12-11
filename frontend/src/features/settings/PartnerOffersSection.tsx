import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useToast } from '../../lib/useToast';
import { settingsErrorMessage } from './api';

export type FinancialProduct =
  | 'RENT_ADVANCE'
  | 'DEPOSIT_FINANCING'
  | 'CONTENTS_INSURANCE'
  | 'RENT_GUARANTEE_INSURANCE'
  | 'LANDLORD_FINANCING';

export interface OrgFinancialProductRow {
  product: FinancialProduct;
  partnerName: string;
  enabled: boolean;
  enabledAt: string | null;
  landlordRepayment?: 'DIRECT' | 'FROM_REMITTANCES';
  remittanceDeductions?: boolean;
  lenderPayments?: 'RECORDED' | 'MPESA';
}

const ORG_FINANCIAL_PRODUCTS_KEY = ['organization', 'financial-products'] as const;

function productTitle(product: FinancialProduct): string {
  if (product === 'LANDLORD_FINANCING') return 'Landlord financing';
  if (product === 'RENT_GUARANTEE_INSURANCE') return 'Rent guarantee';
  if (product === 'CONTENTS_INSURANCE') return 'Contents insurance';
  return product === 'DEPOSIT_FINANCING' ? 'Deposit financing' : 'Rent advance';
}

function productSavedMessage(product: FinancialProduct, enabled: boolean): string {
  if (product === 'LANDLORD_FINANCING') {
    return enabled
      ? 'Landlord financing turned on for your agency.'
      : 'Landlord financing turned off.';
  }
  if (product === 'RENT_GUARANTEE_INSURANCE') {
    return enabled
      ? 'Rent-guarantee cover turned on for your organisation.'
      : 'Rent-guarantee cover turned off.';
  }
  if (product === 'CONTENTS_INSURANCE') {
    return enabled
      ? 'Contents insurance offers turned on for your tenants.'
      : 'Contents insurance offers turned off.';
  }
  if (product === 'DEPOSIT_FINANCING') {
    return enabled
      ? 'Deposit financing offers turned on for your tenants.'
      : 'Deposit financing offers turned off.';
  }
  return enabled
    ? 'Rent advance offers turned on for your tenants.'
    : 'Rent advance offers turned off.';
}

export function PartnerOffersSettingsView({
  products,
  isOwner,
  orgKind,
  busy,
  onToggle,
}: {
  products: OrgFinancialProductRow[];
  isOwner: boolean;
  orgKind?: string;
  busy: boolean;
  onToggle: (
    product: FinancialProduct,
    enabled: boolean,
    remittanceDeductions?: boolean,
    lenderPayments?: 'RECORDED' | 'MPESA',
  ) => void;
}) {
  const visible = products.filter(
    (item) => item.product !== 'LANDLORD_FINANCING' || !orgKind || orgKind === 'AGENCY',
  );
  if (visible.length === 0) return null;

  return (
    <section className="fm__section">
      <h2>Partner offers</h2>
      <p>
        With partner offers, a licensed partner pays the rent or deposit and the tenant repays the
        partner. Your organisation never sees who asks.
      </p>
      {visible.map((item) => (
        <div key={item.product} style={{ display: 'grid', gap: 6 }}>
          <label className="tm__toggle">
            <input
              type="checkbox"
              checked={item.enabled}
              disabled={!isOwner || busy}
              onChange={(e) => onToggle(item.product, e.target.checked, item.remittanceDeductions)}
            />
            <span>
              <strong>
                {productTitle(item.product)} ({item.partnerName})
              </strong>
              <span className="ad__muted">
                {isOwner
                  ? 'Requires a confirmation code to turn on or off.'
                  : 'Only an organisation owner can change this setting.'}
              </span>
            </span>
          </label>
          {item.product === 'LANDLORD_FINANCING' &&
          item.enabled &&
          item.landlordRepayment === 'FROM_REMITTANCES' ? (
            <>
              <label className="tm__toggle" style={{ marginLeft: '1.5rem' }}>
                <input
                  type="checkbox"
                  checked={Boolean(item.remittanceDeductions)}
                  disabled={!isOwner || busy}
                  onChange={(e) => onToggle(item.product, true, e.target.checked)}
                />
                <span>
                  <strong>Repay advances from remittances</strong>
                  <span className="ad__muted">
                    Deduct lender-reported instalments from the landlord&rsquo;s rent remittances.
                    Turning this off stops new advances only; plans already running continue.
                  </span>
                </span>
              </label>
              {Boolean(item.remittanceDeductions) || item.lenderPayments === 'MPESA' ? (
                <label className="tm__toggle" style={{ marginLeft: '3rem' }}>
                  <input
                    type="checkbox"
                    checked={item.lenderPayments === 'MPESA'}
                    disabled={!isOwner || busy}
                    onChange={(e) =>
                      onToggle(
                        item.product,
                        true,
                        item.remittanceDeductions,
                        e.target.checked ? 'MPESA' : 'RECORDED',
                      )
                    }
                  />
                  <span>
                    <strong>Pay lenders automatically by M-Pesa</strong>
                    <span className="ad__muted">
                      Sends each deduction straight to the lender&rsquo;s M-Pesa paybill after the
                      remittance is paid. Your M-Pesa payout shortcode must be approved for B2B
                      PayBill with Safaricom.
                    </span>
                  </span>
                </label>
              ) : null}
            </>
          ) : null}
        </div>
      ))}
    </section>
  );
}

export function PartnerOffersSection({
  isOwner,
  orgKind,
}: {
  isOwner: boolean;
  orgKind?: string;
}) {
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
    mutationFn: (body: {
      product: FinancialProduct;
      enabled: boolean;
      remittanceDeductions?: boolean;
      lenderPayments?: 'RECORDED' | 'MPESA';
    }) =>
      api
        .put<DataEnvelope<OrgFinancialProductRow[]>>('/organization/financial-products', body, {
          stepUp: true,
        })
        .then((r) => r.data),
    onSuccess: async (rows, vars) => {
      queryClient.setQueryData(ORG_FINANCIAL_PRODUCTS_KEY, rows);
      toast.saved(productSavedMessage(vars.product, vars.enabled));
      await queryClient.invalidateQueries({ queryKey: ORG_FINANCIAL_PRODUCTS_KEY });
    },
    onError: (err) => toast.failed(settingsErrorMessage(err)),
  });

  const products = query.data ?? [];
  if (query.isPending || query.isError || products.length === 0) {
    return null;
  }

  return (
    <PartnerOffersSettingsView
      products={products}
      isOwner={isOwner}
      orgKind={orgKind}
      busy={toggle.isPending}
      onToggle={(product, enabled, remittanceDeductions, lenderPayments) =>
        toggle.mutate({
          product,
          enabled,
          ...(product === 'LANDLORD_FINANCING' && remittanceDeductions !== undefined
            ? { remittanceDeductions }
            : {}),
          ...(product === 'LANDLORD_FINANCING' && lenderPayments !== undefined
            ? { lenderPayments }
            : {}),
        })
      }
    />
  );
}
