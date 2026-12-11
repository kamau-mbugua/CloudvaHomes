import { useState } from 'react';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useToast } from '../../lib/useToast';
import { staysErrorMessage } from './api';
import type { GuestIdDocument, StaffRegistrationView } from './types';

const DOC_LABEL: Record<GuestIdDocument, string> = {
  NATIONAL_ID: 'National ID',
  PASSPORT: 'Passport',
  OTHER: 'Other',
};

export function BookingRegistrationCardView({
  registration,
  canUpdateGuests,
  showingFullIds,
  loadingFullIds,
  onShowFullIds,
  onViewPhoto,
}: {
  registration: StaffRegistrationView | null;
  canUpdateGuests: boolean;
  showingFullIds?: boolean;
  loadingFullIds?: boolean;
  onShowFullIds?: () => void;
  onViewPhoto?: (personId: string) => void;
}) {
  return (
    <section className="fm__section">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <h2>Arrival details</h2>
        {registration && canUpdateGuests && !showingFullIds && onShowFullIds ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={loadingFullIds}
            onClick={onShowFullIds}
          >
            {loadingFullIds ? 'Loading…' : 'Show ID numbers'}
          </button>
        ) : null}
      </div>

      {!registration ? (
        <p className="ad__muted">Not yet filled in.</p>
      ) : (
        <>
          <p className="ad__muted" style={{ marginBottom: 8 }}>
            {registration.completedAt ? 'Done' : 'Not yet complete'}
            {registration.arrivalTime ? ` · Arrival ${registration.arrivalTime}` : ''}
            {registration.carPlate ? ` · Car ${registration.carPlate}` : ''}
          </p>
          {registration.people.length > 0 ? (
            <div className="ad__tablewrap">
              <table className="ad__table ad__table--compact">
                <thead>
                  <tr>
                    <th>Guest</th>
                    <th>Document</th>
                    <th>Nationality</th>
                    <th>ID number</th>
                    {canUpdateGuests ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {registration.people.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td>{p.document ? DOC_LABEL[p.document] : '—'}</td>
                      <td>{p.nationality ?? '—'}</td>
                      <td className="code">{p.idNumber ?? '—'}</td>
                      {canUpdateGuests ? (
                        <td style={{ textAlign: 'right' }}>
                          {p.hasPhoto && onViewPhoto ? (
                            <button
                              type="button"
                              className="nx-btn nx-btn--sm"
                              onClick={() => onViewPhoto(p.id)}
                            >
                              View photo
                            </button>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export function BookingRegistrationCard({
  bookingId,
  initialRegistration,
  canUpdateGuests,
}: {
  bookingId: string;
  initialRegistration: StaffRegistrationView | null;
  canUpdateGuests: boolean;
}) {
  const toast = useToast();
  const [fullReg, setFullReg] = useState<StaffRegistrationView | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);

  const handleShowFullIds = async () => {
    setLoadingFull(true);
    try {
      const res = await api.get<DataEnvelope<StaffRegistrationView | null>>(
        `/host/bookings/${encodeURIComponent(bookingId)}/registration`,
        { ids: 'full' },
      );
      setFullReg(res.data);
    } catch (err) {
      toast.failed(staysErrorMessage(err));
    } finally {
      setLoadingFull(false);
    }
  };

  const handleViewPhoto = async (personId: string) => {
    try {
      const blob = await api.blob(
        `/host/bookings/${encodeURIComponent(bookingId)}/registration/photos/${encodeURIComponent(personId)}`,
      );
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      toast.failed(staysErrorMessage(err));
    }
  };

  return (
    <BookingRegistrationCardView
      registration={fullReg ?? initialRegistration}
      canUpdateGuests={canUpdateGuests}
      showingFullIds={fullReg !== null}
      loadingFullIds={loadingFull}
      onShowFullIds={() => void handleShowFullIds()}
      onViewPhoto={(personId) => void handleViewPhoto(personId)}
    />
  );
}
