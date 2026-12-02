import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay } from '../../lib/dates';
import { saveBlob } from '../../lib/files';
import { useToast } from '../../lib/useToast';
import { ConfirmDelete } from '../../components/ConfirmDelete';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { uploadErrorMessage, uploadFile } from '../uploads/api';
import { keys, portfolioErrorMessage, useEstateDocuments } from './api';
import {
  ESTATE_DOCUMENT_CATEGORY_OPTIONS,
  estateDocumentCategoryLabel,
  type EstateDocumentCategory,
} from './estate';
import { splitFormError } from './formErrors';
import { useForm } from './hooks';
import type { EstateDocument } from './types';
import { Field } from './ui';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EstateDocumentsTab({ propertyId }: { propertyId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canView = useCan('properties:view');
  const canUpdate = useCan('properties:update');
  const docs = useEstateDocuments(propertyId, canView);
  const [adding, setAdding] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: (doc: EstateDocument) => api.delete(`/estate-documents/${doc.id}`),
    onSuccess: async (_res, doc) => {
      toast.saved(`${doc.title} was deleted.`);
      await queryClient.invalidateQueries({ queryKey: keys.estateDocuments });
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  const openDoc = async (doc: EstateDocument) => {
    setOpeningId(doc.id);
    try {
      const blob = await api.blob(`/uploads/${doc.uploadId}/content`);
      const ext =
        doc.contentType === 'application/pdf'
          ? 'pdf'
          : doc.contentType === 'image/png'
            ? 'png'
            : doc.contentType === 'image/webp'
              ? 'webp'
              : 'jpg';
      const safeTitle = doc.title.replace(/[^A-Za-z0-9_-]+/g, '-');
      saveBlob(blob, `${safeTitle || 'document'}.${ext}`, blob.type || doc.contentType);
    } catch (error) {
      toast.failed(portfolioErrorMessage(error));
    } finally {
      setOpeningId(null);
    }
  };

  const rows = docs.data ?? [];

  return (
    <section className="fm__section">
      <div className="pf__sectionhead">
        <div>
          <h2>Shared documents</h2>
          <p className="ad__muted">
            AGM minutes, audited accounts, estate rules and notices visible to all current unit
            owners in their portal.
          </p>
        </div>
        {canUpdate ? (
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            onClick={() => setAdding(true)}
          >
            Upload document
          </button>
        ) : null}
      </div>

      {docs.isError ? (
        <p className="ad__error" role="alert">
          {portfolioErrorMessage(docs.error)}
        </p>
      ) : docs.isPending ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No shared documents yet"
          detail="Upload AGM minutes, audited accounts or estate rules so every current owner can read them."
          action={
            canUpdate ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--primary"
                onClick={() => setAdding(true)}
              >
                Upload document
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Category</th>
                <th>Uploaded</th>
                <th className="num">Size</th>
                <th className="ad__rowactions">
                  <span className="nx-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((doc) => (
                <tr key={doc.id}>
                  <td>
                    <strong>{doc.title}</strong>
                  </td>
                  <td>
                    <span className="ad__badge ad__badge--info">
                      {estateDocumentCategoryLabel(doc.category)}
                    </span>
                  </td>
                  <td>{formatDay(doc.createdAt.slice(0, 10))}</td>
                  <td className="num">{formatBytes(doc.size)}</td>
                  <td className="ad__rowactions">
                    <div>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={openingId === doc.id}
                        onClick={() => void openDoc(doc)}
                      >
                        {openingId === doc.id ? 'Opening…' : 'Open'}
                      </button>
                      {canUpdate ? (
                        <ConfirmDelete
                          what={doc.title}
                          consequence="Unit owners will no longer see this document in the portal."
                          busy={remove.isPending && remove.variables?.id === doc.id}
                          onConfirm={() => remove.mutate(doc)}
                        />
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {adding ? (
        <UploadEstateDocumentSheet propertyId={propertyId} onClose={() => setAdding(false)} />
      ) : null}
    </section>
  );
}

const DOC_FIELDS = ['title', 'category', 'uploadId'] as const;
type DocField = (typeof DOC_FIELDS)[number];

function UploadEstateDocumentSheet({
  propertyId,
  onClose,
}: {
  propertyId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<DocField>({
    title: '',
    category: 'AGM_MINUTES',
    uploadId: '',
  });
  const { values, errors, set } = form;
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: async (selectedFile: File) => {
      const uploaded = await uploadFile('ESTATE_DOCUMENT', selectedFile);
      return api.post<DataEnvelope<EstateDocument>>('/estate-documents', {
        propertyId,
        title: values.title.trim(),
        category: values.category as EstateDocumentCategory,
        uploadId: uploaded.id,
      });
    },
    onSuccess: async () => {
      toast.saved(`${values.title.trim()} was shared with unit owners.`);
      await queryClient.invalidateQueries({ queryKey: keys.estateDocuments });
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: DOC_FIELDS,
        describe: (err) => uploadErrorMessage(err, portfolioErrorMessage),
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const title = values.title.trim();
    const found: Partial<Record<DocField, string>> = {};
    if (title.length < 2 || title.length > 120) {
      found.title = 'Enter a title between 2 and 120 characters.';
    }
    if (!file) {
      setFileError('Choose a PDF or photo (up to 10 MB).');
    } else {
      setFileError(null);
    }
    form.setErrors(found);
    form.setGeneral(null);
    if (Object.keys(found).length > 0 || !file) return;
    create.mutate(file);
  };

  return (
    <Sheet
      title="Upload shared document"
      busy={create.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={create.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="estate-doc-form"
            className="nx-btn nx-btn--primary"
            disabled={create.isPending}
          >
            {create.isPending ? 'Uploading…' : 'Upload document'}
          </button>
        </>
      }
    >
      <form id="estate-doc-form" className="sheet-form" onSubmit={submit} noValidate>
        <div className="fm__grid sheet-grid">
          <Field id="ed-title" label="Title" wide error={errors.title}>
            <input
              id="ed-title"
              value={values.title}
              maxLength={120}
              placeholder="e.g. 2026 AGM Minutes"
              autoComplete="off"
              onChange={(e) => set('title', e.target.value)}
              aria-invalid={Boolean(errors.title)}
            />
          </Field>
          <Field id="ed-category" label="Category" error={errors.category}>
            <select
              id="ed-category"
              value={values.category}
              onChange={(e) => set('category', e.target.value)}
            >
              {ESTATE_DOCUMENT_CATEGORY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            id="ed-file"
            label="File (PDF or photo, up to 10 MB)"
            wide
            error={fileError ?? errors.uploadId}
            hint="Visible to every current owner of a unit on this property."
          >
            <input
              id="ed-file"
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setFileError(null);
              }}
            />
          </Field>
        </div>
        {form.general ? (
          <p className="nx-sheet__error" role="alert">
            {form.general}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
