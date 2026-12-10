import { useParams } from 'react-router-dom';

export function SimulatedPartnerPage() {
  const { referralId } = useParams();
  const paymentReference = referralId
    ? `SIM-${referralId.replace(/-/g, '').slice(-8).toUpperCase()}`
    : null;

  return (
    <main className="pg pg-narrow" style={{ padding: '2rem 1rem' }}>
      <section className="ag__card">
        <h1>Simulated partner</h1>
        <p>
          This is a simulated financial partner page for development and testing on KodiHQ. No real
          loan, advance or money movement takes place here.
        </p>
        {referralId ? (
          <>
            <p className="ad__muted">
              Referral id: <span className="code">{referralId}</span>
            </p>
            <p>
              Simulated payment reference: <strong className="code">{paymentReference}</strong>.
              Nothing pays this automatically — record a payment for the tenant with that reference
              to link it.
            </p>
          </>
        ) : null}
      </section>
    </main>
  );
}
