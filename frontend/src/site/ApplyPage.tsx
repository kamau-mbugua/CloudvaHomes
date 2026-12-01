import { useEffect, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { checkUploadFile, RECEIPT_TYPES } from '../lib/files';
import {
  type PublicApplicationDocument,
  type PublicApplicationDocumentKind,
  type PublicApplicationView,
  type PublicIncomeRange,
  PublicSiteApiError,
  type PublicSiteData,
  publicSiteApi,
} from './api';
import {
  consentCopyFor,
  type GuestApplicationField,
  PUBLIC_DOCUMENT_KIND_OPTIONS,
  PUBLIC_INCOME_RANGE_OPTIONS,
  validateGuestApplicationForm,
} from './applicationRules';
import { formatMinorKES } from './booking';

interface ApplyPageProps {
  site: PublicSiteData;
}

const MAX_DOCS = 6;

export function ApplyPage({ site }: ApplyPageProps) {
  const { token = '' } = useParams();

  const [loadedToken, setLoadedToken] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [appData, setAppData] = useState<PublicApplicationView | null>(null);
  const [documents, setDocuments] = useState<PublicApplicationDocument[]>([]);
  const loading = loadedToken !== token;

  // Form fields
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [employer, setEmployer] = useState('');
  const [occupation, setOccupation] = useState('');
  const [incomeRange, setIncomeRange] = useState<PublicIncomeRange | ''>('');
  const [currentLandlordName, setCurrentLandlordName] = useState('');
  const [currentLandlordPhone, setCurrentLandlordPhone] = useState('');
  const [occupants, setOccupants] = useState('1');
  const [moveInDate, setMoveInDate] = useState('');
  const [consent, setConsent] = useState(false);

  // Upload state
  const [selectedKind, setSelectedKind] = useState<PublicApplicationDocumentKind>('ID_DOCUMENT');
  const [uploading, setUploading] = useState(false);
  const [removingDocId, setRemovingDocId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Submit & validation state
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<GuestApplicationField, string>>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    publicSiteApi
      .getApplication(token)
      .then((res) => {
        if (cancelled) return;
        setGone(false);
        setAppData(res);
        setDocuments(res.documents);
        if (res.firstName) {
          setFirstName((prev) => prev || res.firstName!);
        }
        document.title = `Apply for ${res.vacancy.title} · ${res.businessName}`;
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof PublicSiteApiError && err.status === 404) {
          setGone(true);
        } else {
          setGeneralError(err instanceof Error ? err.message : 'Could not load application.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadedToken(token);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const businessName = appData?.businessName || site.businessName;

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !token) return;

    setUploadError(null);
    if (documents.length >= MAX_DOCS) {
      setUploadError(`You can attach at most ${MAX_DOCS} documents.`);
      return;
    }

    const check = checkUploadFile(file, RECEIPT_TYPES);
    if (!check.ok) {
      setUploadError(check.error);
      return;
    }

    setUploading(true);
    try {
      const created = await publicSiteApi.uploadApplicationDocument(token, selectedKind, file);
      setDocuments((prev) => {
        const next = [...prev, created];
        if (selectedKind === 'ID_DOCUMENT') {
          setSelectedKind('PAYSLIP');
        }
        return next;
      });
      setFieldErrors((prev) => ({ ...prev, documents: undefined }));
    } catch (err) {
      if (err instanceof PublicSiteApiError && err.status === 404) {
        setGone(true);
      } else {
        setUploadError(err instanceof Error ? err.message : 'Could not upload document.');
      }
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveDoc = async (docId: string) => {
    if (!token) return;
    setRemovingDocId(docId);
    setUploadError(null);
    try {
      await publicSiteApi.deleteApplicationDocument(token, docId);
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
    } catch (err) {
      if (err instanceof PublicSiteApiError && err.status === 404) {
        setGone(true);
      } else {
        setUploadError(err instanceof Error ? err.message : 'Could not remove document.');
      }
    } finally {
      setRemovingDocId(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setGeneralError(null);

    const errs = validateGuestApplicationForm({
      firstName,
      lastName,
      email,
      idNumber,
      employer,
      occupation,
      incomeRange,
      currentLandlordName,
      currentLandlordPhone,
      occupants,
      moveInDate,
      consent,
      documents,
    });
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      await publicSiteApi.submitApplication(token, {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        idNumber: idNumber.trim(),
        ...(employer.trim() ? { employer: employer.trim() } : {}),
        ...(occupation.trim() ? { occupation: occupation.trim() } : {}),
        incomeRange: incomeRange as PublicIncomeRange,
        ...(currentLandlordName.trim() ? { currentLandlordName: currentLandlordName.trim() } : {}),
        ...(currentLandlordPhone.trim()
          ? { currentLandlordPhone: currentLandlordPhone.trim() }
          : {}),
        occupants: Number(occupants),
        ...(moveInDate.trim() ? { moveInDate: moveInDate.trim() } : {}),
        consent: true,
      });
      setSubmitted(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      if (err instanceof PublicSiteApiError) {
        if (err.status === 404) {
          setGone(true);
          return;
        }
        const serverFields: Partial<Record<GuestApplicationField, string>> = {};
        for (const d of err.details) {
          if (d.field === 'idDocument') serverFields.documents = d.message;
          else serverFields[d.field as GuestApplicationField] = d.message;
        }
        if (Object.keys(serverFields).length > 0) {
          setFieldErrors(serverFields);
        } else {
          setGeneralError(err.message);
        }
      } else {
        setGeneralError('Could not submit your application. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="site-container" style={{ maxWidth: '42rem', margin: '2.5rem auto' }}>
        <div className="site-loading" role="status">
          <span className="site-spinner" aria-hidden="true" />
          Loading application…
        </div>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="site-container" style={{ maxWidth: '40rem', margin: '2.5rem auto' }}>
        <section className="site-card" style={{ padding: '2rem', display: 'grid', gap: '0.85rem' }}>
          <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Application sent</h1>
          <p style={{ margin: 0 }}>
            Thank you{firstName.trim() ? `, ${firstName.trim()}` : ''}. {businessName} has received
            your rental application{appData ? ` for ${appData.vacancy.title}` : ''} and will get in
            touch after reviewing your details.
          </p>
          <div>
            <Link to="/rent" className="site-btn site-btn--secondary">
              Back to homes to rent
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (gone || !appData) {
    return (
      <div className="site-container" style={{ maxWidth: '40rem', margin: '2.5rem auto' }}>
        <section className="site-card" style={{ padding: '2rem', display: 'grid', gap: '0.85rem' }}>
          <h1 style={{ margin: 0, fontSize: '1.4rem' }}>Application link unavailable</h1>
          <p style={{ margin: 0 }}>
            {generalError ??
              `This link has expired or the application was already sent. Contact ${businessName}.`}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {site.contactPhone ? (
              <a href={`tel:${site.contactPhone}`} className="site-btn site-btn--primary">
                Call {site.contactPhone}
              </a>
            ) : null}
            <Link to="/rent" className="site-btn site-btn--secondary">
              View homes to rent
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const kindLabel = (kind: PublicApplicationDocumentKind) =>
    PUBLIC_DOCUMENT_KIND_OPTIONS.find((o) => o.value === kind)?.label ?? kind;

  return (
    <div className="site-container" style={{ maxWidth: '42rem', margin: '2rem auto' }}>
      <section className="site-card" style={{ padding: '1.5rem', display: 'grid', gap: '1.25rem' }}>
        <div>
          <span style={{ fontSize: '0.85rem', opacity: 0.75 }}>{appData.businessName}</span>
          <h1 style={{ margin: '0.2rem 0 0.35rem', fontSize: '1.5rem' }}>
            Rental application · {appData.vacancy.title}
          </h1>
          <p style={{ margin: 0, fontSize: '0.95rem', opacity: 0.85 }}>
            {appData.vacancy.propertyName} · {formatMinorKES(appData.vacancy.rentAmount)} / month
          </p>
        </div>

        {generalError ? (
          <div className="site-alert site-alert--error" role="alert">
            {generalError}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '1.1rem' }} noValidate>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(14rem, 1fr))',
              gap: '0.85rem',
            }}
          >
            <label className="site-field">
              <span>First name *</span>
              <input
                type="text"
                className="site-input"
                maxLength={80}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
              {fieldErrors.firstName ? (
                <small className="site-field__error">{fieldErrors.firstName}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Last name *</span>
              <input
                type="text"
                className="site-input"
                maxLength={80}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
              />
              {fieldErrors.lastName ? (
                <small className="site-field__error">{fieldErrors.lastName}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>National ID or passport number *</span>
              <input
                type="text"
                className="site-input"
                maxLength={32}
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
              />
              {fieldErrors.idNumber ? (
                <small className="site-field__error">{fieldErrors.idNumber}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Email (optional)</span>
              <input
                type="email"
                className="site-input"
                maxLength={160}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              {fieldErrors.email ? (
                <small className="site-field__error">{fieldErrors.email}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Monthly income (KES) *</span>
              <select
                className="site-input"
                value={incomeRange}
                onChange={(e) => setIncomeRange(e.target.value as PublicIncomeRange | '')}
              >
                <option value="">Select range…</option>
                {PUBLIC_INCOME_RANGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {fieldErrors.incomeRange ? (
                <small className="site-field__error">{fieldErrors.incomeRange}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Number of occupants (1–20) *</span>
              <input
                type="number"
                className="site-input"
                min={1}
                max={20}
                value={occupants}
                onChange={(e) => setOccupants(e.target.value)}
              />
              {fieldErrors.occupants ? (
                <small className="site-field__error">{fieldErrors.occupants}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Employer (optional)</span>
              <input
                type="text"
                className="site-input"
                maxLength={120}
                value={employer}
                onChange={(e) => setEmployer(e.target.value)}
              />
              {fieldErrors.employer ? (
                <small className="site-field__error">{fieldErrors.employer}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Occupation (optional)</span>
              <input
                type="text"
                className="site-input"
                maxLength={80}
                value={occupation}
                onChange={(e) => setOccupation(e.target.value)}
              />
              {fieldErrors.occupation ? (
                <small className="site-field__error">{fieldErrors.occupation}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Current landlord name (optional)</span>
              <input
                type="text"
                className="site-input"
                maxLength={80}
                value={currentLandlordName}
                onChange={(e) => setCurrentLandlordName(e.target.value)}
              />
              {fieldErrors.currentLandlordName ? (
                <small className="site-field__error">{fieldErrors.currentLandlordName}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Current landlord phone (optional)</span>
              <input
                type="tel"
                className="site-input"
                maxLength={20}
                placeholder="e.g. 0712 345 678"
                value={currentLandlordPhone}
                onChange={(e) => setCurrentLandlordPhone(e.target.value)}
              />
              {fieldErrors.currentLandlordPhone ? (
                <small className="site-field__error">{fieldErrors.currentLandlordPhone}</small>
              ) : null}
            </label>

            <label className="site-field">
              <span>Preferred move-in date (optional)</span>
              <input
                type="date"
                className="site-input"
                value={moveInDate}
                onChange={(e) => setMoveInDate(e.target.value)}
              />
              {fieldErrors.moveInDate ? (
                <small className="site-field__error">{fieldErrors.moveInDate}</small>
              ) : null}
            </label>
          </div>

          <fieldset
            style={{
              border: '1px solid rgba(15, 23, 42, 0.14)',
              borderRadius: '0.65rem',
              padding: '1rem',
              margin: 0,
              display: 'grid',
              gap: '0.75rem',
            }}
          >
            <legend style={{ fontWeight: 600, padding: '0 0.35rem' }}>
              Supporting documents ({documents.length}/{MAX_DOCS}) *
            </legend>
            <p style={{ margin: 0, fontSize: '0.88rem', opacity: 0.85 }}>
              Attach at least your ID or passport (JPEG, PNG, WebP or PDF, up to 10 MB each). You
              can also attach payslips or bank statements.
            </p>

            {documents.length < MAX_DOCS ? (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '0.6rem',
                  alignItems: 'flex-end',
                }}
              >
                <label className="site-field" style={{ minWidth: '12rem' }}>
                  <span>Document type</span>
                  <select
                    className="site-input"
                    value={selectedKind}
                    disabled={uploading}
                    onChange={(e) =>
                      setSelectedKind(e.target.value as PublicApplicationDocumentKind)
                    }
                  >
                    {PUBLIC_DOCUMENT_KIND_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="site-btn site-btn--secondary" style={{ cursor: 'pointer' }}>
                  {uploading ? 'Uploading…' : 'Choose file'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    disabled={uploading}
                    onChange={(e) => void handleFileChange(e)}
                    style={{ display: 'none' }}
                  />
                </label>
              </div>
            ) : null}

            {uploadError ? (
              <small className="site-field__error" role="alert">
                {uploadError}
              </small>
            ) : null}
            {fieldErrors.documents ? (
              <small className="site-field__error" role="alert">
                {fieldErrors.documents}
              </small>
            ) : null}

            {documents.length > 0 ? (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.4rem' }}>
                {documents.map((doc, idx) => (
                  <li
                    key={doc.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '0.45rem',
                      background: 'rgba(15, 23, 42, 0.04)',
                      fontSize: '0.9rem',
                    }}
                  >
                    <span>
                      {idx + 1}. <strong>{kindLabel(doc.kind)}</strong>
                    </span>
                    <button
                      type="button"
                      className="site-btn site-btn--secondary site-btn--sm"
                      disabled={removingDocId === doc.id || submitting}
                      onClick={() => void handleRemoveDoc(doc.id)}
                    >
                      {removingDocId === doc.id ? 'Removing…' : 'Remove'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </fieldset>

          <div style={{ display: 'grid', gap: '0.35rem' }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.6rem',
                fontSize: '0.9rem',
                lineHeight: 1.45,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                style={{ marginTop: '0.2rem' }}
              />
              <span>{consentCopyFor(appData.businessName)}</span>
            </label>
            {fieldErrors.consent ? (
              <small className="site-field__error" role="alert">
                {fieldErrors.consent}
              </small>
            ) : null}
          </div>

          <div>
            <button
              type="submit"
              className="site-btn site-btn--primary"
              disabled={submitting || uploading}
            >
              {submitting ? 'Submitting application…' : 'Submit'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
