import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { copyText } from '../../lib/clipboard';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES, parseAmount } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { EmptyState } from '../../components/EmptyState';
import { CardSkeleton } from '../../components/Loading';
import { keys } from '../portfolio/api';
import type { Property, Unit } from '../portfolio/types';
import { Badge } from '../portfolio/ui';
import { resizeImage } from '../stays/resizeImage';
import { uploadFile, useAuthedBlobUrl } from '../uploads/api';
import { vacancyErrorMessage, vacancyKeys } from './api';
import {
  addOneDayIso,
  COMMON_VACANCY_FEATURES,
  daysOpenText,
  formatMoveInCosts,
  VACANCY_CLOSE_REASON,
  VACANCY_STATUS,
} from './rules';
import type { VacancyDetail, VacancyPhoto, VacancyShare } from './types';

const sectionStyle = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: '0.75rem',
  padding: '1.15rem',
  display: 'grid',
  gap: '0.9rem',
} as const;

const nextStepStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.6rem' } as const;

function VacancyPhotoTile({
  photo,
  index,
  total,
  canEdit,
  onMove,
  onRemove,
}: {
  photo: VacancyPhoto;
  index: number;
  total: number;
  canEdit: boolean;
  onMove: (from: number, to: number) => void;
  onRemove: (uploadId: string) => void;
}) {
  const thumb = useAuthedBlobUrl(`/uploads/${photo.uploadId}/content`);
  return (
    <div
      style={{
        border: '1px solid var(--border)',
        borderRadius: '0.5rem',
        overflow: 'hidden',
        background: 'var(--card)',
      }}
    >
      <div style={{ aspectRatio: '4/3', background: 'var(--secondary)', position: 'relative' }}>
        {thumb.status === 'ready' ? (
          <img
            src={thumb.url}
            alt={photo.caption ?? `Vacancy photo ${index + 1}`}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: '100%',
              color: 'var(--text-muted)',
              fontSize: '0.75rem',
            }}
          >
            Photo {index + 1}
          </div>
        )}
        {index === 0 ? (
          <span
            style={{
              position: 'absolute',
              top: '0.4rem',
              left: '0.4rem',
              background: 'var(--primary)',
              color: 'var(--primary-foreground)',
              fontSize: '0.7rem',
              fontWeight: 600,
              padding: '0.15rem 0.45rem',
              borderRadius: '999px',
            }}
          >
            Cover
          </span>
        ) : null}
      </div>
      {canEdit ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            padding: '0.35rem 0.45rem',
            gap: '0.25rem',
          }}
        >
          <div style={{ display: 'flex', gap: '0.25rem' }}>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={index === 0}
              onClick={() => onMove(index, index - 1)}
              aria-label="Move photo left"
            >
              ←
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={index === total - 1}
              onClick={() => onMove(index, index + 1)}
              aria-label="Move photo right"
            >
              →
            </button>
          </div>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            onClick={() => onRemove(photo.uploadId)}
          >
            Remove
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ShareBox({ vacancyId }: { vacancyId: string }) {
  const toast = useToast();
  const [copiedKind, setCopiedKind] = useState<'link' | 'text' | null>(null);
  const share = useQuery({
    queryKey: vacancyKeys.share(vacancyId),
    queryFn: () => api.get<DataEnvelope<VacancyShare>>(`/vacancies/${vacancyId}/share`).then((r) => r.data),
  });

  const copy = async (kind: 'link' | 'text', value: string) => {
    try {
      await copyText(value);
      setCopiedKind(kind);
      setTimeout(() => setCopiedKind(null), 2000);
    } catch {
      toast.failed('Could not copy automatically. Select the text and copy it.');
    }
  };

  if (share.isPending) {
    return <p className="ad__muted">Preparing share link…</p>;
  }
  if (share.isError || !share.data) {
    return (
      <p className="ad__error" role="alert">
        {vacancyErrorMessage(share.error)}
      </p>
    );
  }

  const s = share.data;
  return (
    <section style={sectionStyle}>
      <div>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Share this vacancy</h3>
        <p className="ad__muted" style={{ margin: 0, fontSize: '0.85rem' }}>
          Send the short link or pre-formatted message on WhatsApp or Facebook.
        </p>
      </div>
      <div
        style={{
          padding: '0.75rem',
          borderRadius: '0.5rem',
          background: 'var(--secondary)',
          fontSize: '0.88rem',
          lineHeight: 1.45,
          wordBreak: 'break-word',
        }}
      >
        {s.text}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <button
          type="button"
          className="nx-btn nx-btn--sm nx-btn--primary"
          onClick={() => void copy('link', s.shortUrl)}
        >
          {copiedKind === 'link' ? 'Link copied ✓' : 'Copy link'}
        </button>
        <button
          type="button"
          className="nx-btn nx-btn--sm"
          onClick={() => void copy('text', s.text)}
        >
          {copiedKind === 'text' ? 'Text copied ✓' : 'Copy text'}
        </button>
        <a href={s.whatsappUrl} target="_blank" rel="noreferrer" className="nx-btn nx-btn--sm">
          WhatsApp ↗
        </a>
        <a href={s.facebookUrl} target="_blank" rel="noreferrer" className="nx-btn nx-btn--sm">
          Facebook ↗
        </a>
        <a href={s.url} target="_blank" rel="noreferrer" className="nx-btn nx-btn--sm">
          Open page ↗
        </a>
      </div>
    </section>
  );
}

function isAdvertisable(u: Unit): boolean {
  return u.status === 'ACTIVE' && (u.occupancy === 'VACANT' || u.occupancy === 'NOTICE');
}

function freeUnitsLabel(p: Property): string {
  if (p.vacantCount + p.noticeCount === 0) return 'all occupied';
  return [p.vacantCount ? `${p.vacantCount} vacant` : '', p.noticeCount ? `${p.noticeCount} on notice` : '']
    .filter(Boolean)
    .join(', ');
}

function defaultAvailableForUnit(u: Unit | undefined): string {
  if (u?.occupancy === 'NOTICE' && u.currentTenancy?.endDate) {
    return addOneDayIso(u.currentTenancy.endDate);
  }
  return todayInNairobi();
}

function VacancyForm({
  existing,
  properties,
  initialUnit,
}: {
  existing: VacancyDetail | null;
  properties: Property[];
  initialUnit: Unit | null;
}) {
  const isNew = !existing;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('vacancies:update');
  const canSeeApplicants = useCan('applicants:view');
  const canEdit = canUpdate && existing?.status !== 'CLOSED';
  const fileRef = useRef<HTMLInputElement | null>(null);

  const defaultUnit = initialUnit && isAdvertisable(initialUnit) ? initialUnit : undefined;

  const [propertyId, setPropertyId] = useState(
    initialUnit?.property.id ?? properties.find((p) => p.vacantCount + p.noticeCount > 0)?.id ?? properties[0]?.id ?? '',
  );
  const property = properties.find((p) => p.id === propertyId);
  const propertyUnitsQuery = useQuery({
    queryKey: [...keys.units, 'for-vacancy', propertyId],
    queryFn: () =>
      api
        .get<PageEnvelope<Unit>>('/units', { propertyId, status: 'ACTIVE', pageSize: 100 })
        .then((r) => r.data),
    enabled: isNew && Boolean(propertyId),
  });
  const propertyUnits = propertyUnitsQuery.data ?? [];
  const freeUnitCount = propertyUnits.filter(isAdvertisable).length;

  const [unitId, setUnitId] = useState(existing?.unit.id ?? defaultUnit?.id ?? '');
  const [title, setTitle] = useState(
    existing?.title ?? (defaultUnit ? `Unit ${defaultUnit.number} — ${defaultUnit.property.name}` : ''),
  );
  const [description, setDescription] = useState(existing?.description ?? '');
  const [rentMajor, setRentMajor] = useState(
    existing
      ? String(existing.rentAmount / 100)
      : defaultUnit
        ? String(defaultUnit.rentAmount / 100)
        : '',
  );
  const [availableFrom, setAvailableFrom] = useState(
    existing?.availableFrom ?? defaultAvailableForUnit(defaultUnit),
  );
  const [bedrooms, setBedrooms] = useState(
    existing?.bedrooms !== null && existing?.bedrooms !== undefined ? String(existing.bedrooms) : '',
  );
  const [bathrooms, setBathrooms] = useState(
    existing?.bathrooms !== null && existing?.bathrooms !== undefined ? String(existing.bathrooms) : '',
  );
  const [furnished, setFurnished] = useState(existing?.furnished ?? false);
  const [features, setFeatures] = useState<string[]>(existing?.features ?? []);
  const [customFeature, setCustomFeature] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [siteUnpublishedHint, setSiteUnpublishedHint] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [notifyWaitlist, setNotifyWaitlist] = useState(true);

  const waitlistMatchesQuery = useQuery({
    queryKey: vacancyKeys.waitlistMatches(existing?.id ?? 'none'),
    queryFn: () =>
      api
        .get<DataEnvelope<{ count: number }>>(`/vacancies/${existing?.id}/waitlist-matches`)
        .then((r) => r.data),
    enabled: Boolean(existing && existing.status === 'DRAFT'),
  });
  const waitlistCount = waitlistMatchesQuery.data?.count ?? 0;

  const onPickUnit = (nextId: string) => {
    setUnitId(nextId);
    const picked = propertyUnits.find((u) => u.id === nextId);
    if (picked) {
      setRentMajor(String(picked.rentAmount / 100));
      setAvailableFrom(defaultAvailableForUnit(picked));
      if (!title.trim() || title.startsWith('Unit ')) {
        setTitle(`Unit ${picked.number} — ${picked.property.name}`);
      }
    }
  };

  const toggleFeature = (item: string) => {
    setFeatures((cur) => (cur.includes(item) ? cur.filter((f) => f !== item) : cur.length < 20 ? [...cur, item] : cur));
  };

  const addCustomFeature = () => {
    const cleaned = customFeature.trim().slice(0, 40);
    if (!cleaned) return;
    if (!features.some((f) => f.toLowerCase() === cleaned.toLowerCase()) && features.length < 20) {
      setFeatures((cur) => [...cur, cleaned]);
    }
    setCustomFeature('');
  };

  const invalidateAll = async (id: string) => {
    await queryClient.invalidateQueries({ queryKey: vacancyKeys.all });
    await queryClient.invalidateQueries({ queryKey: vacancyKeys.detail(id) });
    await queryClient.invalidateQueries({ queryKey: vacancyKeys.share(id) });
    await queryClient.invalidateQueries({ queryKey: vacancyKeys.waitlistMatches(id) });
  };

  const saveMutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      if (isNew) {
        return api.post<DataEnvelope<VacancyDetail>>('/vacancies', body);
      }
      return api.patch<DataEnvelope<VacancyDetail>>(`/vacancies/${existing.id}`, body);
    },
    onSuccess: async (res) => {
      toast.saved(isNew ? 'Vacancy draft created. Add photos and publish when ready.' : 'Vacancy saved.');
      await invalidateAll(res.data.id);
      if (isNew) {
        navigate(`/app/vacancies/${res.data.id}`, { replace: true });
      }
    },
  });

  const savePhotosMutation = useMutation({
    mutationFn: (uploadIds: string[]) =>
      api.put<DataEnvelope<VacancyDetail>>(`/vacancies/${existing?.id}/photos`, { uploadIds }),
    onSuccess: async (res) => {
      await invalidateAll(res.data.id);
    },
    onError: (err) => toast.failed(vacancyErrorMessage(err)),
  });

  const publishMutation = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<VacancyDetail>>(`/vacancies/${existing?.id}/publish`, {
        notifyWaitlist,
      }),
    onSuccess: async (res) => {
      setSiteUnpublishedHint(false);
      toast.saved('Vacancy published on your public site.');
      await invalidateAll(res.data.id);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'SITE_NOT_PUBLISHED') {
        setSiteUnpublishedHint(true);
      }
      toast.failed(vacancyErrorMessage(err));
    },
  });

  const unpublishMutation = useMutation({
    mutationFn: () => api.post<DataEnvelope<VacancyDetail>>(`/vacancies/${existing?.id}/unpublish`, {}),
    onSuccess: async (res) => {
      toast.saved('Vacancy moved back to draft.');
      await invalidateAll(res.data.id);
    },
    onError: (err) => toast.failed(vacancyErrorMessage(err)),
  });

  const withdrawMutation = useMutation({
    mutationFn: () => api.post<DataEnvelope<VacancyDetail>>(`/vacancies/${existing?.id}/withdraw`, {}),
    onSuccess: async (res) => {
      setConfirmWithdraw(false);
      toast.saved('Vacancy withdrawn.');
      await invalidateAll(res.data.id);
    },
    onError: (err) => toast.failed(vacancyErrorMessage(err)),
  });

  const handleUploadPhotos = async (files: FileList | null) => {
    if (!existing || !files || files.length === 0) return;
    const room = Math.max(0, 15 - existing.photos.length);
    if (room === 0) {
      toast.failed('A vacancy can have up to 15 photos.');
      return;
    }
    const picked = Array.from(files).slice(0, room);
    setUploadingPhotos(true);
    try {
      const uploadedIds: string[] = [];
      for (const f of picked) {
        const resized = await resizeImage(f, 1600, 0.82);
        const named = new File([resized], f.name.replace(/\.[^.]+$/, '.jpg'), {
          type: 'image/jpeg',
        });
        const up = await uploadFile('VACANCY_PHOTO', named);
        uploadedIds.push(up.id);
      }
      if (uploadedIds.length > 0) {
        const nextIds = [...existing.photos.map((p) => p.uploadId), ...uploadedIds];
        await savePhotosMutation.mutateAsync(nextIds);
        toast.saved(`${uploadedIds.length} ${uploadedIds.length === 1 ? 'photo' : 'photos'} added.`);
      }
    } catch (err) {
      toast.failed(vacancyErrorMessage(err));
    } finally {
      setUploadingPhotos(false);
    }
  };

  const movePhoto = (from: number, to: number) => {
    if (!existing) return;
    const ids = existing.photos.map((p) => p.uploadId);
    const [moved] = ids.splice(from, 1);
    if (!moved) return;
    ids.splice(to, 0, moved);
    savePhotosMutation.mutate(ids);
  };

  const removePhoto = (uploadId: string) => {
    if (!existing) return;
    const ids = existing.photos.map((p) => p.uploadId).filter((id) => id !== uploadId);
    savePhotosMutation.mutate(ids);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (isNew && !unitId) {
      setLocalError('Choose the property and the vacant or on-notice unit to advertise.');
      return;
    }
    if (title.trim().length < 3) {
      setLocalError('Enter a title of at least 3 characters.');
      return;
    }
    const parsedRent = parseAmount(rentMajor);
    if (!parsedRent.ok) {
      setLocalError(parsedRent.error);
      return;
    }
    const parsedBedrooms = bedrooms.trim() === '' ? null : Number(bedrooms);
    const parsedBathrooms = bathrooms.trim() === '' ? null : Number(bathrooms);

    saveMutation.mutate({
      ...(isNew ? { unitId } : {}),
      title: title.trim(),
      description: description.trim() || null,
      rentAmount: parsedRent.minor,
      availableFrom,
      bedrooms: parsedBedrooms,
      bathrooms: parsedBathrooms,
      furnished,
      features,
    });
  };

  const errMsg =
    localError ?? (saveMutation.isError ? vacancyErrorMessage(saveMutation.error) : null);
  const moveInSummary = existing ? formatMoveInCosts(existing.moveInCosts) : null;

  return (
    <div style={{ display: 'grid', gap: '1.25rem', padding: '0.25rem 0' }}>
      {existing ? (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
            <Badge table={VACANCY_STATUS} value={existing.status} />
            {existing.status === 'CLOSED' && existing.closeReason ? (
              <span className="ad__muted" style={{ fontSize: '0.85rem' }}>
                ({VACANCY_CLOSE_REASON[existing.closeReason]})
              </span>
            ) : null}
            <span className="ad__muted" style={{ fontSize: '0.85rem' }}>
              · Unit {existing.unit.number}, {existing.property.name} ·{' '}
              {daysOpenText(existing.daysOpen, existing.status)}
            </span>
          </div>

          {canEdit ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.65rem' }}>
              {existing.status === 'DRAFT' ? (
                <>
                  {waitlistCount > 0 ? (
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        fontSize: '0.84rem',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={notifyWaitlist}
                        onChange={(e) => setNotifyWaitlist(e.target.checked)}
                      />
                      <span>
                        Text the {waitlistCount === 1 ? '1 person' : `${waitlistCount} people`}{' '}
                        waiting for a home like this
                      </span>
                    </label>
                  ) : null}
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm nx-btn--primary"
                    disabled={publishMutation.isPending}
                    onClick={() => publishMutation.mutate()}
                  >
                    {publishMutation.isPending ? 'Publishing…' : 'Publish'}
                  </button>
                </>
              ) : null}
              {existing.status === 'PUBLISHED' ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={unpublishMutation.isPending}
                  onClick={() => unpublishMutation.mutate()}
                >
                  {unpublishMutation.isPending ? 'Unpublishing…' : 'Unpublish'}
                </button>
              ) : null}
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={withdrawMutation.isPending}
                onClick={() => setConfirmWithdraw(true)}
              >
                Withdraw
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {siteUnpublishedHint ? (
        <div className="ad__callout ad__callout--warn" role="alert">
          <p>Publish your public site first, in Settings → Public site.</p>
          <Link to="/app/settings/site" className="nx-btn nx-btn--sm">
            Open public site settings
          </Link>
        </div>
      ) : null}

      {existing?.status === 'PUBLISHED' ? <ShareBox vacancyId={existing.id} /> : null}

      {existing && canSeeApplicants ? (
        <section style={sectionStyle}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Enquiries & viewings</h3>
              <p className="ad__muted" style={{ margin: '0.2rem 0 0', fontSize: '0.86rem' }}>
                <strong>{existing.openEnquiriesCount ?? 0}</strong> open{' '}
                {existing.openEnquiriesCount === 1 ? 'applicant' : 'applicants'} ·{' '}
                <strong>{existing.bookedViewingsCount ?? 0}</strong> booked{' '}
                {existing.bookedViewingsCount === 1 ? 'viewing' : 'viewings'}
              </p>
            </div>
            <Link
              to={`/app/applicants?vacancyId=${existing.id}`}
              className="nx-btn nx-btn--sm"
            >
              View applicants
            </Link>
          </div>
        </section>
      ) : null}

      <form onSubmit={submit} style={{ display: 'grid', gap: '1.15rem' }}>
        <section style={sectionStyle}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>Vacancy details</h3>

          {isNew && properties.length === 0 ? (
            <div style={nextStepStyle}>
              <span className="ad__muted">Add a property and its units before advertising a vacancy.</span>
              <Link className="nx-btn nx-btn--sm" to="/app/properties">
                Go to properties
              </Link>
            </div>
          ) : null}

          {isNew && properties.length > 0 ? (
            <div style={{ display: 'grid', gap: '0.6rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.9rem' }}>
                <div className="au__field">
                  <div className="au__labelrow">
                    <label htmlFor="vac-property">Property</label>
                  </div>
                  <select
                    id="vac-property"
                    className="au__input"
                    value={propertyId}
                    disabled={!canEdit}
                    onChange={(e) => {
                      setPropertyId(e.target.value);
                      setUnitId('');
                    }}
                  >
                    {properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({freeUnitsLabel(p)})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="au__field">
                  <div className="au__labelrow">
                    <label htmlFor="vac-unit">Unit</label>
                  </div>
                  <select
                    id="vac-unit"
                    className="au__input"
                    value={unitId}
                    disabled={!canEdit || propertyUnitsQuery.isPending || freeUnitCount === 0}
                    onChange={(e) => onPickUnit(e.target.value)}
                  >
                    <option value="">
                      {propertyUnitsQuery.isPending
                        ? 'Loading units…'
                        : freeUnitCount === 0
                          ? 'No vacant units'
                          : 'Choose a unit'}
                    </option>
                    {propertyUnits.map((u) => (
                      <option key={u.id} value={u.id} disabled={!isAdvertisable(u)}>
                        Unit {u.number} · {u.occupancy === 'VACANT' ? 'Vacant' : u.occupancy === 'NOTICE' ? 'On notice' : 'Occupied'}{' '}
                        · {formatKES(u.rentAmount)}/mo
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {propertyUnitsQuery.isError ? (
                <p className="au__error" role="alert" style={{ margin: 0 }}>
                  Couldn’t load this property’s units. {vacancyErrorMessage(propertyUnitsQuery.error)}
                </p>
              ) : propertyUnitsQuery.isSuccess && freeUnitCount === 0 && property ? (
                <div style={nextStepStyle}>
                  <span className="ad__muted">
                    {propertyUnits.length === 0
                      ? `${property.name} has no units yet. Add one on the property page.`
                      : `Every unit in ${property.name} is occupied. Give notice on a tenancy, or add a unit, on the property page.`}
                  </span>
                  <Link className="nx-btn nx-btn--sm" to={`/app/properties/${property.id}`}>
                    Open {property.name}
                  </Link>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="vac-title">Title</label>
            </div>
            <input
              id="vac-title"
              className="au__input"
              type="text"
              maxLength={100}
              placeholder="e.g. Bright 2-bedroom apartment in Kilimani"
              value={title}
              disabled={!canEdit}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>

          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="vac-desc">Description</label>
            </div>
            <textarea
              id="vac-desc"
              className="au__input"
              rows={4}
              maxLength={3000}
              placeholder="Describe the layout, natural light, nearby amenities and house terms…"
              value={description}
              disabled={!canEdit}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <div className="au__field">
              <div className="au__labelrow">
                <label htmlFor="vac-rent">Monthly rent (KES)</label>
              </div>
              <input
                id="vac-rent"
                className="au__input"
                type="number"
                min={0}
                step="any"
                value={rentMajor}
                disabled={!canEdit}
                onChange={(e) => setRentMajor(e.target.value)}
                required
              />
            </div>

            <div className="au__field">
              <div className="au__labelrow">
                <label htmlFor="vac-available">Available from</label>
              </div>
              <input
                id="vac-available"
                className="au__input"
                type="date"
                value={availableFrom}
                disabled={!canEdit}
                onChange={(e) => setAvailableFrom(e.target.value)}
                required
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <div className="au__field">
              <div className="au__labelrow">
                <label htmlFor="vac-beds">Bedrooms (0 = studio)</label>
              </div>
              <input
                id="vac-beds"
                className="au__input"
                type="number"
                min={0}
                max={20}
                placeholder="Optional"
                value={bedrooms}
                disabled={!canEdit}
                onChange={(e) => setBedrooms(e.target.value)}
              />
            </div>

            <div className="au__field">
              <div className="au__labelrow">
                <label htmlFor="vac-baths">Bathrooms</label>
              </div>
              <input
                id="vac-baths"
                className="au__input"
                type="number"
                min={0}
                max={20}
                placeholder="Optional"
                value={bathrooms}
                disabled={!canEdit}
                onChange={(e) => setBathrooms(e.target.value)}
              />
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 500 }}>
            <input
              type="checkbox"
              checked={furnished}
              disabled={!canEdit}
              onChange={(e) => setFurnished(e.target.checked)}
            />
            Furnished
          </label>

          <div className="au__field">
            <div className="au__labelrow">
              <span>Features ({features.length}/20)</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
              {COMMON_VACANCY_FEATURES.map((item) => {
                const active = features.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    disabled={!canEdit}
                    className="nx-btn nx-btn--sm"
                    style={{
                      background: active ? 'var(--primary)' : undefined,
                      color: active ? 'var(--primary-foreground)' : undefined,
                    }}
                    onClick={() => toggleFeature(item)}
                  >
                    {item}
                  </button>
                );
              })}
              {features
                .filter((f) => !(COMMON_VACANCY_FEATURES as readonly string[]).includes(f))
                .map((item) => (
                  <button
                    key={item}
                    type="button"
                    disabled={!canEdit}
                    className="nx-btn nx-btn--sm"
                    style={{
                      background: 'var(--primary)',
                      color: 'var(--primary-foreground)',
                    }}
                    onClick={() => toggleFeature(item)}
                  >
                    {item} ×
                  </button>
                ))}
            </div>
            {canEdit ? (
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
                <input
                  type="text"
                  className="au__input"
                  maxLength={40}
                  placeholder="Add another feature (max 40 chars)…"
                  value={customFeature}
                  onChange={(e) => setCustomFeature(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomFeature();
                    }
                  }}
                />
                <button type="button" className="nx-btn nx-btn--sm" onClick={addCustomFeature}>
                  Add
                </button>
              </div>
            ) : null}
          </div>
        </section>

        {errMsg ? (
          <p className="au__error" role="alert">
            {errMsg}
          </p>
        ) : null}

        {canEdit ? (
          <div>
            <button
              type="submit"
              className="nx-btn nx-btn--primary"
              disabled={saveMutation.isPending}
            >
              {saveMutation.isPending
                ? 'Saving…'
                : isNew
                  ? 'Create vacancy draft'
                  : 'Save changes'}
            </button>
          </div>
        ) : null}
      </form>

      {existing ? (
        <>
          <section style={sectionStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1rem' }}>
                  Photos ({existing.photos.length}/15)
                </h3>
                <p className="ad__muted" style={{ margin: 0, fontSize: '0.82rem' }}>
                  Add at least one photo to publish. The first photo is the cover image.
                </p>
              </div>
              {canEdit ? (
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      void handleUploadPhotos(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={uploadingPhotos || savePhotosMutation.isPending || existing.photos.length >= 15}
                    onClick={() => fileRef.current?.click()}
                  >
                    {uploadingPhotos ? 'Uploading…' : 'Upload photos'}
                  </button>
                </>
              ) : null}
            </div>

            {existing.photos.length === 0 ? (
              <p className="ad__muted" style={{ margin: 0 }}>
                No photos uploaded yet.
              </p>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                  gap: '0.75rem',
                }}
              >
                {existing.photos.map((photo, idx) => (
                  <VacancyPhotoTile
                    key={photo.uploadId}
                    photo={photo}
                    index={idx}
                    total={existing.photos.length}
                    canEdit={canEdit}
                    onMove={movePhoto}
                    onRemove={removePhoto}
                  />
                ))}
              </div>
            )}
          </section>

          {moveInSummary ? (
            <section style={sectionStyle}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1rem' }}>Move-in costs preview</h3>
                <p className="ad__muted" style={{ margin: 0, fontSize: '0.82rem' }}>
                  Calculated from {existing.property.name}’s active move-in charge rules at{' '}
                  {formatKES(existing.rentAmount)} monthly rent · Available {formatDay(existing.availableFrom)}.
                </p>
              </div>
              {moveInSummary.lines.length === 0 ? (
                <p className="ad__muted" style={{ margin: 0 }}>
                  No move-in charges configured for this property.
                </p>
              ) : (
                <div style={{ display: 'grid', gap: '0.4rem' }}>
                  {moveInSummary.lines.map((line, i) => (
                    <div
                      key={`${line.description}:${i}`}
                      style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem' }}
                    >
                      <span>
                        {line.description}
                        {line.refundable ? (
                          <span className="ad__muted" style={{ fontSize: '0.8rem' }}>
                            {' '}
                            (refundable)
                          </span>
                        ) : null}
                      </span>
                      <strong>{line.amountText}</strong>
                    </div>
                  ))}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      borderTop: '1px solid var(--border)',
                      paddingTop: '0.5rem',
                      marginTop: '0.25rem',
                      fontWeight: 700,
                    }}
                  >
                    <span>Total due before moving in</span>
                    <span>{moveInSummary.totalText}</span>
                  </div>
                </div>
              )}
            </section>
          ) : null}
        </>
      ) : null}

      {confirmWithdraw && existing ? (
        <ConfirmDialog
          what={`vacancy "${existing.title}"`}
          consequence="It will be removed from your public site and closed as withdrawn."
          verb="Withdraw vacancy"
          busy={withdrawMutation.isPending}
          onConfirm={() => withdrawMutation.mutate()}
          onClose={() => setConfirmWithdraw(false)}
        />
      ) : null}
    </div>
  );
}

export function VacancyEditorPage() {
  const { vacancyId } = useParams();
  const [params] = useSearchParams();
  const isNew = !vacancyId || vacancyId === 'new';
  const initialUnitId = params.get('unitId') ?? '';

  const detailQuery = useQuery({
    queryKey: vacancyKeys.detail(vacancyId ?? 'new'),
    queryFn: () =>
      api.get<DataEnvelope<VacancyDetail>>(`/vacancies/${vacancyId}`).then((r) => r.data),
    enabled: !isNew,
  });

  const propertiesQuery = useQuery({
    queryKey: ['properties', 'for-vacancy'],
    queryFn: () =>
      api.get<PageEnvelope<Property>>('/properties', { status: 'ACTIVE', pageSize: 100 }).then((r) => r.data),
    enabled: isNew,
  });

  const initialUnitQuery = useQuery({
    queryKey: [...keys.units, initialUnitId],
    queryFn: () => api.get<DataEnvelope<Unit>>(`/units/${initialUnitId}`).then((r) => r.data),
    enabled: isNew && Boolean(initialUnitId),
  });

  if (!isNew && detailQuery.isPending) return <CardSkeleton count={2} />;
  if (isNew && (propertiesQuery.isPending || (initialUnitId && initialUnitQuery.isPending))) {
    return <CardSkeleton count={1} />;
  }

  if (!isNew && (detailQuery.isError || !detailQuery.data)) {
    return (
      <EmptyState
        title="Vacancy not found"
        detail={vacancyErrorMessage(detailQuery.error)}
        action={
          <Link to="/app/vacancies" className="nx-btn nx-btn--sm">
            Back to vacancies
          </Link>
        }
      />
    );
  }

  if (isNew && propertiesQuery.isError) {
    return (
      <EmptyState
        title="Couldn’t load your properties"
        detail={vacancyErrorMessage(propertiesQuery.error)}
        action={
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => void propertiesQuery.refetch()}>
            Try again
          </button>
        }
      />
    );
  }

  return (
    <VacancyForm
      key={detailQuery.data?.id ?? `new:${initialUnitId}`}
      existing={isNew ? null : (detailQuery.data ?? null)}
      properties={propertiesQuery.data ?? []}
      initialUnit={initialUnitQuery.data ?? null}
    />
  );
}
