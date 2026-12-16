import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { useToast } from '../../lib/useToast';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { usePropertyOptions } from '../portfolio/api';
import {
  COMMON_AMENITIES,
  fromApiRules,
  staysErrorMessage,
  staysKeys,
  toApiRules,
  validateStayRules,
} from './api';
import { formatKES } from '../../lib/money';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { fromMinor, toMinorString } from './money';
import { LocationPicker } from './LocationPicker';
import type { StayLocation } from './location';
import { CalendarExport } from './CalendarExport';
import { CalendarFeeds } from './CalendarFeeds';
import { PhotoManager } from './PhotoManager';
import { RulesFields } from './RulesFields';
import { formatSeasonSummary } from './seasons';
import { bookingTimeToDraft, parseBookingTimeForm } from './bookingTime';
import { SeasonsSheet } from './SeasonsSheet';
import { SpecialPricesSheet } from './SpecialPricesSheet';
import {
  REVIEW_REPORT_REASON_LABELS,
  type HostListingReviewsResponse,
  type Listing,
  type ReviewReportReason,
  type StayRules,
} from './types';

function ListingEditorForm({
  existing,
  defaultPropertyId,
}: {
  existing: Listing | null;
  defaultPropertyId: string;
}) {
  const isNew = !existing;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();

  const canCreate = useCan('listings:create');
  const canUpdate = useCan('listings:update');
  const canDelete = useCan('listings:delete');
  const canEdit = isNew ? canCreate : canUpdate;

  const properties = usePropertyOptions(true);

  const [propertyId, setPropertyId] = useState(existing?.propertyId ?? defaultPropertyId);
  const [unitNumber, setUnitNumber] = useState(existing?.unit.number ?? '');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [area, setArea] = useState(existing?.area ?? '');
  const [location, setLocation] = useState<StayLocation | null>(() =>
    existing?.location
      ? {
          address: existing.location.address,
          lat: existing.location.lat,
          lng: existing.location.lng,
          placeId: existing.location.placeId,
        }
      : null,
  );
  const [description, setDescription] = useState(existing?.description ?? '');
  const [bedrooms, setBedrooms] = useState(existing?.bedrooms ?? 1);
  const [bathrooms, setBathrooms] = useState(existing?.bathrooms ?? 1);
  const [maxGuests, setMaxGuests] = useState(existing?.maxGuests ?? 2);
  const [minNights, setMinNights] = useState(existing?.minNights ?? 1);
  const [fillGapNights, setFillGapNights] = useState(existing?.fillGapNights ?? false);
  const [amenities, setAmenities] = useState<string[]>(existing?.amenities ?? []);
  const [nightlyKes, setNightlyKes] = useState(
    existing ? fromMinor(existing.nightlyPrice) : '',
  );
  const [weekendKes, setWeekendKes] = useState(
    existing?.weekendPrice ? fromMinor(existing.weekendPrice) : '',
  );
  const [cleaningKes, setCleaningKes] = useState(
    existing ? fromMinor(existing.cleaningFee) : '0',
  );
  const [monthlyDiscountPct, setMonthlyDiscountPct] = useState(
    existing?.monthlyDiscountBps ? Math.round(existing.monthlyDiscountBps / 100) : 0,
  );
  const initialBookingTime = bookingTimeToDraft(existing);
  const [lastMinuteDays, setLastMinuteDays] = useState(initialBookingTime.lastMinuteDays);
  const [lastMinutePct, setLastMinutePct] = useState(initialBookingTime.lastMinutePct);
  const [earlyBirdDays, setEarlyBirdDays] = useState(initialBookingTime.earlyBirdDays);
  const [earlyBirdPct, setEarlyBirdPct] = useState(initialBookingTime.earlyBirdPct);
  const [extraGuestKes, setExtraGuestKes] = useState(
    existing?.extraGuestFee ? fromMinor(existing.extraGuestFee) : '0',
  );
  const [guestsIncluded, setGuestsIncluded] = useState(
    existing?.guestsIncluded ? String(existing.guestsIncluded) : '',
  );
  const [weeklyDiscountPct, setWeeklyDiscountPct] = useState(
    existing?.weeklyDiscountBps ? Math.round(existing.weeklyDiscountBps / 100) : 0,
  );
  const [houseManual, setHouseManual] = useState(existing?.houseManual ?? '');
  /** Phase 22: blank = keep the current code; `null` = remove it. */
  const [accessCode, setAccessCode] = useState<string | null>('');
  const [shownCode, setShownCode] = useState<string | null>(null);
  const [checkInInstructions, setCheckInInstructions] = useState(
    existing?.checkInInstructions ?? '',
  );
  const [useDefaultRules, setUseDefaultRules] = useState(
    existing ? existing.rulesOverride === null : true,
  );
  const [rulesOverride, setRulesOverride] = useState<StayRules>(() =>
    fromApiRules(existing?.rulesOverride),
  );
  const [published, setPublished] = useState(existing?.published ?? false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [specialPricesOpen, setSpecialPricesOpen] = useState(false);
  const [seasonsOpen, setSeasonsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggleAmenity = (item: string) => {
    setAmenities((cur) => (cur.includes(item) ? cur.filter((x) => x !== item) : [...cur, item]));
  };

  const save = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      if (isNew) {
        return api.post<DataEnvelope<Listing>>('/host/listings', body);
      }
      return api.patch<DataEnvelope<Listing>>(`/host/listings/${existing.id}`, body);
    },
    onSuccess: async (res) => {
      toast.saved(isNew ? 'Listing created.' : 'Listing saved.');
      await queryClient.invalidateQueries({ queryKey: staysKeys.listings });
      await queryClient.invalidateQueries({ queryKey: staysKeys.listing(res.data.id) });
      if (isNew) {
        navigate(`/app/listings/${res.data.id}`, { replace: true });
      }
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/host/listings/${existing?.id}`),
    onSuccess: async () => {
      toast.saved('Listing deleted.');
      await queryClient.invalidateQueries({ queryKey: staysKeys.listings });
      navigate('/app/listings', { replace: true });
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    if (isNew && !propertyId) {
      setLocalError('Choose a property.');
      return;
    }
    const nightlyMinor = toMinorString(nightlyKes);
    if (!nightlyMinor || BigInt(nightlyMinor) <= 0n) {
      setLocalError('Enter a whole-shilling nightly price.');
      return;
    }
    let weekendMinor: string | null = null;
    if (weekendKes.trim() !== '') {
      weekendMinor = toMinorString(weekendKes);
      if (!weekendMinor || BigInt(weekendMinor) <= 0n) {
        setLocalError('Weekend price must be in whole shillings.');
        return;
      }
    }
    const cleaningMinor = cleaningKes.trim() === '' ? '0' : toMinorString(cleaningKes);
    if (!cleaningMinor) {
      setLocalError('Cleaning fee must be in whole shillings.');
      return;
    }

    const extraGuestMinor = extraGuestKes.trim() === '' ? '0' : toMinorString(extraGuestKes);
    if (!extraGuestMinor) {
      setLocalError('Extra-guest fee must be in whole shillings.');
      return;
    }
    const included = guestsIncluded.trim() === '' ? null : Number(guestsIncluded);
    if (included !== null && (!Number.isInteger(included) || included < 1 || included > maxGuests)) {
      setLocalError(`Guests included must be between 1 and ${maxGuests}, or empty for all.`);
      return;
    }

    const bookingTime = parseBookingTimeForm({
      lastMinuteDays,
      lastMinutePct,
      earlyBirdDays,
      earlyBirdPct,
    });
    if (!bookingTime.ok) {
      setLocalError(bookingTime.errors[0].message);
      return;
    }

    if (!useDefaultRules) {
      const ruleErr = validateStayRules(rulesOverride);
      if (ruleErr) {
        setLocalError(ruleErr);
        return;
      }
    }

    if (location && location.address.trim().length < 3) {
      setLocalError('Add the address guests see for the location, or remove the location.');
      return;
    }

    const payload: Record<string, unknown> = {
      ...(isNew ? { propertyId } : {}),
      unitNumber: unitNumber.trim(),
      title: title.trim(),
      area: area.trim() || null,
      location: location ? { ...location, address: location.address.trim() } : null,
      description: description.trim() || null,
      bedrooms,
      bathrooms,
      maxGuests,
      minNights,
      fillGapNights,
      amenities,
      nightlyPrice: nightlyMinor,
      weekendPrice: weekendMinor,
      cleaningFee: cleaningMinor,
      weeklyDiscountBps: weeklyDiscountPct > 0 ? weeklyDiscountPct * 100 : null,
      monthlyDiscountBps: monthlyDiscountPct > 0 ? monthlyDiscountPct * 100 : null,
      lastMinuteDays: bookingTime.values.lastMinuteDays,
      lastMinuteBps: bookingTime.values.lastMinuteBps,
      earlyBirdDays: bookingTime.values.earlyBirdDays,
      earlyBirdBps: bookingTime.values.earlyBirdBps,
      extraGuestFee: extraGuestMinor,
      guestsIncluded: included,
      checkInInstructions: checkInInstructions.trim() || null,
      houseManual: houseManual.trim() || null,
      ...(accessCode === null ? { accessCode: null } : accessCode.trim() ? { accessCode: accessCode.trim() } : {}),
      rulesOverride: useDefaultRules ? null : toApiRules(rulesOverride),
      published,
    };
    save.mutate(payload);
  };

  const errMsg = localError ?? (save.isError ? staysErrorMessage(save.error) : null);

  return (
    <div style={{ display: 'grid', gap: '1.5rem' }}>
      <form onSubmit={submit} style={{ display: 'grid', gap: '1.25rem' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-property">Property</label>
            </div>
            <select
              id="listing-property"
              className="au__input"
              value={propertyId}
              disabled={!isNew || !canEdit}
              onChange={(e) => setPropertyId(e.target.value)}
              required
            >
              <option value="">Choose a property…</option>
              {(properties.data?.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.code})
                </option>
              ))}
            </select>
          </div>

          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-unit">Unit number or code</label>
            </div>
            <input
              id="listing-unit"
              className="au__input"
              type="text"
              placeholder="e.g. A1 or Cottage 2"
              value={unitNumber}
              disabled={!canEdit}
              onChange={(e) => setUnitNumber(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="au__field">
          <div className="au__labelrow">
            <label htmlFor="listing-title">Listing title</label>
          </div>
          <input
            id="listing-title"
            className="au__input"
            type="text"
            placeholder="e.g. Sunny 1BR in Kilimani"
            value={title}
            disabled={!canEdit}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </div>

        <div className="au__field">
          <div className="au__labelrow">
            <label htmlFor="listing-area">Neighbourhood / area (shown to guests)</label>
          </div>
          <input
            id="listing-area"
            className="au__input"
            type="text"
            placeholder="e.g. Kilimani, Nairobi"
            value={area}
            disabled={!canEdit}
            onChange={(e) => setArea(e.target.value)}
          />
        </div>

        <LocationPicker value={location} onChange={setLocation} disabled={!canEdit} />

        <div className="au__field">
          <div className="au__labelrow">
            <label htmlFor="listing-desc">Description</label>
          </div>
          <textarea
            id="listing-desc"
            className="au__input"
            rows={3}
            placeholder="Tell guests what makes this unit special…"
            value={description}
            disabled={!canEdit}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem' }}>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-bedrooms">Bedrooms</label>
            </div>
            <input
              id="listing-bedrooms"
              className="au__input"
              type="number"
              min={0}
              max={30}
              value={bedrooms}
              disabled={!canEdit}
              onChange={(e) => setBedrooms(Number(e.target.value))}
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-bathrooms">Bathrooms</label>
            </div>
            <input
              id="listing-bathrooms"
              className="au__input"
              type="number"
              min={1}
              max={30}
              value={bathrooms}
              disabled={!canEdit}
              onChange={(e) => setBathrooms(Number(e.target.value))}
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-guests">Max guests</label>
            </div>
            <input
              id="listing-guests"
              className="au__input"
              type="number"
              min={1}
              max={50}
              value={maxGuests}
              disabled={!canEdit}
              onChange={(e) => setMaxGuests(Number(e.target.value))}
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-minnights">Min nights</label>
            </div>
            <input
              id="listing-minnights"
              className="au__input"
              type="number"
              min={1}
              max={365}
              value={minNights}
              disabled={!canEdit}
              onChange={(e) => setMinNights(Number(e.target.value))}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem' }}>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-nightly">Nightly price (KES)</label>
            </div>
            <input
              id="listing-nightly"
              className="au__input"
              type="text"
              inputMode="numeric"
              placeholder="e.g. 4500"
              value={nightlyKes}
              disabled={!canEdit}
              onChange={(e) => setNightlyKes(e.target.value)}
              required
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-weekend">Weekend Fri/Sat (KES)</label>
            </div>
            <input
              id="listing-weekend"
              className="au__input"
              type="text"
              inputMode="numeric"
              placeholder="Optional"
              value={weekendKes}
              disabled={!canEdit}
              onChange={(e) => setWeekendKes(e.target.value)}
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-cleaning">Cleaning fee (KES)</label>
            </div>
            <input
              id="listing-cleaning"
              className="au__input"
              type="text"
              inputMode="numeric"
              value={cleaningKes}
              disabled={!canEdit}
              onChange={(e) => setCleaningKes(e.target.value)}
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-discount">7+ night discount (%)</label>
            </div>
            <input
              id="listing-discount"
              className="au__input"
              type="number"
              min={0}
              max={90}
              value={weeklyDiscountPct}
              disabled={!canEdit}
              onChange={(e) => setWeeklyDiscountPct(Number(e.target.value))}
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-monthly">28+ night discount (%)</label>
            </div>
            <input
              id="listing-monthly"
              className="au__input"
              type="number"
              min={0}
              max={90}
              value={monthlyDiscountPct}
              disabled={!canEdit}
              onChange={(e) => setMonthlyDiscountPct(Number(e.target.value))}
            />
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'grid', gap: '0.6rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
              <div className="au__field">
                <div className="au__labelrow">
                  <label htmlFor="listing-lm-days">Last-minute: Days before check-in (or fewer)</label>
                </div>
                <input
                  id="listing-lm-days"
                  className="au__input"
                  type="number"
                  min={0}
                  max={30}
                  step={1}
                  placeholder="0–30"
                  value={lastMinuteDays}
                  disabled={!canEdit}
                  onChange={(e) => setLastMinuteDays(e.target.value)}
                />
              </div>
              <div className="au__field">
                <div className="au__labelrow">
                  <label htmlFor="listing-lm-pct">Last-minute: Price change (%)</label>
                </div>
                <input
                  id="listing-lm-pct"
                  className="au__input"
                  type="number"
                  step="any"
                  placeholder="e.g. -15"
                  value={lastMinutePct}
                  disabled={!canEdit}
                  onChange={(e) => setLastMinutePct(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
              <div className="au__field">
                <div className="au__labelrow">
                  <label htmlFor="listing-eb-days">Early-bird: Days before check-in (or more)</label>
                </div>
                <input
                  id="listing-eb-days"
                  className="au__input"
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  placeholder="1–365"
                  value={earlyBirdDays}
                  disabled={!canEdit}
                  onChange={(e) => setEarlyBirdDays(e.target.value)}
                />
              </div>
              <div className="au__field">
                <div className="au__labelrow">
                  <label htmlFor="listing-eb-pct">Early-bird: Price change (%)</label>
                </div>
                <input
                  id="listing-eb-pct"
                  className="au__input"
                  type="number"
                  step="any"
                  placeholder="e.g. -10"
                  value={earlyBirdPct}
                  disabled={!canEdit}
                  onChange={(e) => setEarlyBirdPct(e.target.value)}
                />
              </div>
            </div>
            <p className="ad__sub" style={{ margin: 0 }}>
              Changes the price by how far ahead the guest books. Leave empty for no change.
            </p>
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-included">Guests the price covers</label>
            </div>
            <input
              id="listing-included"
              className="au__input"
              type="number"
              min={1}
              max={maxGuests}
              placeholder="All"
              value={guestsIncluded}
              disabled={!canEdit}
              onChange={(e) => setGuestsIncluded(e.target.value)}
            />
          </div>
          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="listing-extra">Extra guest, per night (KES)</label>
            </div>
            <input
              id="listing-extra"
              className="au__input"
              type="text"
              inputMode="numeric"
              value={extraGuestKes}
              disabled={!canEdit || guestsIncluded.trim() === ''}
              onChange={(e) => setExtraGuestKes(e.target.value)}
            />
          </div>
        </div>

        <div className="au__field">
          <label className="fld__check">
            <input
              type="checkbox"
              checked={fillGapNights}
              disabled={!canEdit}
              onChange={(e) => setFillGapNights(e.target.checked)}
            />
            <span>Let guests book gap nights</span>
          </label>
          <p className="ad__sub" style={{ margin: '0.2rem 0 0' }}>
            A stay that exactly fills the gap between two bookings can be shorter than the minimum.
          </p>
        </div>

        <div className="au__field">
          <div className="au__labelrow">
            <label>Amenities</label>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
            {COMMON_AMENITIES.map((item) => {
              const active = amenities.includes(item);
              return (
                <button
                  key={item}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => toggleAmenity(item)}
                  className="nx-btn nx-btn--sm"
                  style={{
                    background: active ? 'var(--primary)' : 'var(--card)',
                    color: active ? 'var(--primary-foreground)' : 'var(--text-secondary)',
                    borderColor: active ? 'var(--primary)' : 'var(--border)',
                  }}
                >
                  {item}
                </button>
              );
            })}
          </div>
        </div>

        <div className="au__field">
          <div className="au__labelrow">
            <label htmlFor="listing-checkin-info">
              Check-in instructions (shared only with confirmed guests)
            </label>
          </div>
          <textarea
            id="listing-checkin-info"
            className="au__input"
            rows={2}
            placeholder="Gate code, keybox code, Wi-Fi password, caretaker contact…"
            value={checkInInstructions}
            disabled={!canEdit}
            onChange={(e) => setCheckInInstructions(e.target.value)}
          />
        </div>

        <div className="au__field">
          <div className="au__labelrow">
            <label htmlFor="listing-manual">House manual (shown to confirmed guests)</label>
          </div>
          <textarea
            id="listing-manual"
            className="au__input"
            rows={4}
            maxLength={5000}
            placeholder="Wi-Fi name and password, how the shower and gas work, house rules, local tips…"
            value={houseManual}
            disabled={!canEdit}
            onChange={(e) => setHouseManual(e.target.value)}
          />
        </div>

        <div className="au__field">
          <div className="au__labelrow">
            <label htmlFor="listing-access-code">Door or lockbox code</label>
          </div>
          <input
            id="listing-access-code"
            className="au__input"
            type="text"
            autoComplete="off"
            maxLength={40}
            placeholder={existing?.hasAccessCode && accessCode !== null ? 'Saved — type a new code to change it' : 'e.g. 4829#'}
            value={accessCode ?? ''}
            disabled={!canEdit}
            onChange={(e) => setAccessCode(e.target.value)}
          />
          <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            Stored encrypted. Guests see it on their booking page only from check-in day, once the balance is paid.
            {existing?.hasAccessCode && accessCode !== null ? (
              <>
                {' '}
                {shownCode ? <strong className="num">Current code: {shownCode}</strong> : (
                  <button type="button" className="nx-btn nx-btn--sm" disabled={!canEdit}
                    onClick={() => void api.get<DataEnvelope<{ accessCode: string | null }>>(`/host/listings/${existing.id}/access-code`).then((r) => setShownCode(r.data.accessCode ?? ''))}>
                    Show current code
                  </button>
                )}{' '}
                <button type="button" className="nx-btn nx-btn--sm" disabled={!canEdit} onClick={() => setAccessCode(null)}>Remove code</button>
              </>
            ) : accessCode === null ? ' The code will be removed when you save.' : null}
          </p>
        </div>

        <div
          style={{
            border: '1px solid var(--border)',
            borderRadius: '0.5rem',
            padding: '1rem',
            display: 'grid',
            gap: '0.75rem',
          }}
        >
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 500 }}>
            <input
              type="checkbox"
              checked={useDefaultRules}
              disabled={!canEdit}
              onChange={(e) => setUseDefaultRules(e.target.checked)}
            />
            Use my default booking & cancellation rules
          </label>
          {!useDefaultRules ? (
            <RulesFields value={rulesOverride} onChange={setRulesOverride} disabled={!canEdit} />
          ) : null}
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 500 }}>
          <input
            type="checkbox"
            checked={published}
            disabled={!canEdit}
            onChange={(e) => setPublished(e.target.checked)}
          />
          Published on my booking site
        </label>

        {errMsg ? (
          <p className="au__error" role="alert">
            {errMsg}
          </p>
        ) : null}

        {canEdit ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            {!isNew && canDelete ? (
              <button
                type="button"
                className="nx-btn nx-btn--danger"
                onClick={() => setConfirmDelete(true)}
              >
                Delete listing
              </button>
            ) : (
              <span />
            )}
            <button type="submit" className="nx-btn nx-btn--primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : isNew ? 'Create listing' : 'Save changes'}
            </button>
          </div>
        ) : null}
      </form>

      {existing ? (
        <>
          <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: 0 }} />
          <PhotoManager listing={existing} canEdit={canEdit} />

          <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: 0 }} />
          <CalendarExport listingId={existing.id} canEdit={canEdit} />

          <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: 0 }} />
          <CalendarFeeds listingId={existing.id} canEdit={canUpdate} />

          <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: 0 }} />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '0.95rem' }}>
                Special date prices ({existing.specialPrices.length})
              </h3>
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                {existing.specialPrices.length === 0
                  ? 'No holiday or seasonal price overrides configured.'
                  : existing.specialPrices
                      .map(
                        (sp) =>
                          `${sp.fromDate} to ${sp.toDate}: ${formatKES(Number(sp.nightlyPrice))}${sp.label ? ` (${sp.label})` : ''}`,
                      )
                      .join(' · ')}
              </p>
            </div>
            {canEdit ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                onClick={() => setSpecialPricesOpen(true)}
              >
                Manage special prices
              </button>
            ) : null}
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: 0 }} />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '0.95rem' }}>
                Seasons ({existing.seasons.length})
              </h3>
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                {existing.seasons.length === 0
                  ? 'No recurring yearly seasons configured.'
                  : existing.seasons
                      .map((s) => formatSeasonSummary(s, formatKES))
                      .join(' · ')}
              </p>
            </div>
            {canEdit ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                onClick={() => setSeasonsOpen(true)}
              >
                Manage seasons
              </button>
            ) : null}
          </div>

          <HostListingReviewsPanel listingId={existing.id} canUpdate={canUpdate} />
        </>
      ) : null}

      {existing && specialPricesOpen ? (
        <SpecialPricesSheet listing={existing} onClose={() => setSpecialPricesOpen(false)} />
      ) : null}

      {existing && seasonsOpen ? (
        <SeasonsSheet listing={existing} onClose={() => setSeasonsOpen(false)} />
      ) : null}

      {existing && confirmDelete ? (
        <ConfirmDialog
          what={`"${existing.title}"`}
          busy={remove.isPending}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => remove.mutate()}
        />
      ) : null}
    </div>
  );
}

export function ListingEditorPage() {
  const { listingId } = useParams<{ listingId: string }>();
  const isNew = !listingId || listingId === 'new';

  const properties = usePropertyOptions(true);
  const detail = useQuery({
    queryKey: staysKeys.listing(listingId ?? 'new'),
    queryFn: () => api.get<DataEnvelope<Listing>>(`/host/listings/${listingId}`),
    enabled: !isNew,
  });

  if (!isNew && detail.isPending) {
    return <p style={{ padding: '1rem', color: 'var(--text-muted)' }}>Loading listing…</p>;
  }

  const existing = detail.data?.data ?? null;
  const defaultPropertyId = properties.data?.data?.[0]?.id ?? '';

  return (
    <ListingEditorForm
      key={existing ? `${existing.id}:${existing.updatedAt}` : `new:${defaultPropertyId}`}
      existing={existing}
      defaultPropertyId={defaultPropertyId}
    />
  );
}

function HostListingReviewsPanel({
  listingId,
  canUpdate,
}: {
  listingId: string;
  canUpdate: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = [...staysKeys.listing(listingId), 'reviews'] as const;

  const reviewsQuery = useQuery({
    queryKey,
    queryFn: () => api.get<DataEnvelope<HostListingReviewsResponse>>(`/host/listings/${listingId}/reviews`),
  });

  const saveReply = useMutation({
    mutationFn: ({ reviewId, text }: { reviewId: string; text: string }) =>
      api.put(`/host/reviews/${reviewId}/reply`, { text }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      toast.saved('Reply saved.');
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  const reportReview = useMutation({
    mutationFn: ({
      reviewId,
      reason,
      note,
    }: {
      reviewId: string;
      reason: ReviewReportReason;
      note: string | null;
    }) => api.post(`/host/reviews/${reviewId}/report`, { reason, note }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      toast.saved('Reported to KodiHQ.');
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  if (reviewsQuery.isPending) {
    return (
      <section className="card" style={{ padding: '1rem' }}>
        <h2 style={{ margin: 0, fontSize: '1rem' }}>Reviews</h2>
        <p style={{ margin: '0.5rem 0 0', color: 'var(--text-muted)' }}>Loading reviews…</p>
      </section>
    );
  }

  const data = reviewsQuery.data?.data;
  if (!data) return null;

  return (
    <HostListingReviewsSection
      reviews={data}
      canUpdate={canUpdate}
      saving={saveReply.isPending || reportReview.isPending}
      onSaveReply={(reviewId, text) => saveReply.mutateAsync({ reviewId, text })}
      onReportReview={(reviewId, reason, note) =>
        reportReview.mutateAsync({ reviewId, reason, note })
      }
    />
  );
}

const REPORT_REASONS = Object.entries(REVIEW_REPORT_REASON_LABELS) as Array<
  [ReviewReportReason, string]
>;

export function HostListingReviewsSection({
  reviews,
  canUpdate,
  saving = false,
  onSaveReply,
  onReportReview,
}: {
  reviews: HostListingReviewsResponse;
  canUpdate: boolean;
  saving?: boolean;
  onSaveReply?: (reviewId: string, text: string) => Promise<unknown>;
  onReportReview?: (
    reviewId: string,
    reason: ReviewReportReason,
    note: string | null,
  ) => Promise<unknown>;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [reportingId, setReportingId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState<ReviewReportReason>('NOT_A_GUEST');
  const [reportNote, setReportNote] = useState('');

  const countLabel = reviews.count === 1 ? '1 review' : `${reviews.count} reviews`;
  const summary =
    reviews.count === 0
      ? 'No reviews yet'
      : reviews.average !== null
        ? `★ ${reviews.average.toFixed(1)} · ${countLabel}`
        : countLabel;

  async function submit(reviewId: string, e: FormEvent) {
    e.preventDefault();
    if (!onSaveReply || !draft.trim()) return;
    await onSaveReply(reviewId, draft.trim());
    setEditingId(null);
    setDraft('');
  }

  async function submitReport(reviewId: string, e: FormEvent) {
    e.preventDefault();
    if (!onReportReview) return;
    if (reportReason === 'OTHER' && !reportNote.trim()) return;
    await onReportReview(reviewId, reportReason, reportNote.trim() || null);
    setReportingId(null);
    setReportNote('');
  }

  return (
    <section
      style={{
        background: 'var(--card)',
        border: '1px solid var(--border)',
        borderRadius: '0.75rem',
        padding: '1rem 1.25rem',
        display: 'grid',
        gap: '0.75rem',
      }}
    >
      <div>
        <h2 style={{ margin: 0, fontSize: '1rem' }}>Reviews</h2>
        <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
          {summary}
        </p>
      </div>

      {reviews.items.map((r) => {
        const modState = r.moderationState;
        const isRemoved = modState === 'REMOVED';

        return (
          <div
            key={r.id}
            style={{
              borderTop: '1px solid var(--border)',
              paddingTop: '0.75rem',
              display: 'grid',
              gap: '0.35rem',
              opacity: isRemoved ? 0.6 : 1,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div>
                <strong>{r.guestFirstName}</strong> · {r.month} ·{' '}
                <Link to={`/app/bookings/${r.bookingId}`}>{r.bookingCode}</Link>
              </div>
              <strong>★ {r.overall.toFixed(1)}</strong>
            </div>
            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              Cleanliness {r.cleanliness}/5 · Accuracy {r.accuracy}/5 · Location {r.location}/5 · Value{' '}
              {r.value}/5
            </div>
            {r.comment ? <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{r.comment}</p> : null}

            {modState === 'REPORTED' ? (
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Reported to KodiHQ on {r.reportedAt ? formatDay(todayInNairobi(new Date(r.reportedAt))) : '—'}:{' '}
                {r.reportReason ? REVIEW_REPORT_REASON_LABELS[r.reportReason] : '—'}
              </p>
            ) : modState === 'KEPT' ? (
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                KodiHQ kept this review{r.decisionNote ? `: ${r.decisionNote}` : '.'}
              </p>
            ) : isRemoved ? (
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Removed by KodiHQ{r.decisionNote ? `: ${r.decisionNote}` : '.'}
              </p>
            ) : null}

            {r.hostReply && editingId !== r.id ? (
              <div
                style={{
                  paddingLeft: '0.75rem',
                  borderLeft: '2px solid var(--border)',
                  marginTop: '0.25rem',
                }}
              >
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                  Your reply
                </div>
                <p style={{ margin: '0.15rem 0 0', whiteSpace: 'pre-line' }}>{r.hostReply}</p>
              </div>
            ) : null}

            {canUpdate && !isRemoved && editingId === r.id ? (
              <form onSubmit={(e) => void submit(r.id, e)} style={{ display: 'grid', gap: '0.5rem' }}>
                <textarea
                  className="au__input"
                  rows={3}
                  maxLength={1000}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Write a public reply to this review…"
                />
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    type="submit"
                    className="nx-btn nx-btn--primary nx-btn--sm"
                    disabled={saving || !draft.trim()}
                  >
                    {saving ? 'Saving…' : 'Save reply'}
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={saving}
                    onClick={() => {
                      setEditingId(null);
                      setDraft('');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : canUpdate && reportingId === r.id ? (
              <form
                onSubmit={(e) => void submitReport(r.id, e)}
                style={{ display: 'grid', gap: '0.5rem', marginTop: '0.25rem' }}
              >
                <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                  KodiHQ will check it against the booking site rules. Reviews are only removed when
                  they break them.
                </p>
                <select
                  className="au__input"
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value as ReviewReportReason)}
                >
                  {REPORT_REASONS.map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
                <textarea
                  className="au__input"
                  rows={2}
                  maxLength={500}
                  value={reportNote}
                  onChange={(e) => setReportNote(e.target.value)}
                  placeholder={
                    reportReason === 'OTHER'
                      ? 'Explain why you are reporting this review (required)…'
                      : 'Optional note for KodiHQ…'
                  }
                />
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    type="submit"
                    className="nx-btn nx-btn--primary nx-btn--sm"
                    disabled={saving || (reportReason === 'OTHER' && !reportNote.trim())}
                  >
                    {saving ? 'Sending…' : 'Send report'}
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={saving}
                    onClick={() => {
                      setReportingId(null);
                      setReportNote('');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : canUpdate && !isRemoved ? (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => {
                    setReportingId(null);
                    setEditingId(r.id);
                    setDraft(r.hostReply ?? '');
                  }}
                >
                  {r.hostReply ? 'Edit reply' : 'Reply'}
                </button>
                {modState === 'NONE' ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => {
                      setEditingId(null);
                      setReportingId(r.id);
                      setReportReason('NOT_A_GUEST');
                      setReportNote('');
                    }}
                  >
                    Report to KodiHQ
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
