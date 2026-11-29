import { a4, footer } from '../../../common/pdf/pdf.js';
import { compareItems, type InspectionItem } from './inspection-rules.js';

const CONDITION_TEXT: Record<string, string> = {
  GOOD: 'Good',
  FAIR: 'Fair',
  POOR: 'Poor',
  DAMAGED: 'Damaged',
};

/** Keeps user-supplied strings within Windows-1252 (WinAnsiEncoding) for built-in Helvetica. */
function winAnsi(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0x3f;
    if (
      (code >= 0x20 && code <= 0x7e) ||
      code === 0x0a ||
      code === 0x09 ||
      (code >= 0xa0 && code <= 0xff) ||
      code === 0x2022 || // •
      code === 0x2013 || // –
      code === 0x2014 || // —
      code === 0x2018 || // ‘
      code === 0x2019 || // ’
      code === 0x201c || // “
      code === 0x201d // ”
    ) {
      out += ch;
    } else {
      out += '?';
    }
  }
  return out;
}

/** Formats a UTC timestamp in Africa/Nairobi (UTC+3) as `YYYY-MM-DD HH:mm`. */
export function formatNairobiDateTime(at: Date): string {
  const nairobi = new Date(at.getTime() + 3 * 3600_000);
  const y = nairobi.getUTCFullYear().toString().padStart(4, '0');
  const m = (nairobi.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = nairobi.getUTCDate().toString().padStart(2, '0');
  const hh = nairobi.getUTCHours().toString().padStart(2, '0');
  const mm = nairobi.getUTCMinutes().toString().padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export interface InspectionSignaturePdf {
  typedName: string;
  sentTo: string;
  signedAt: Date;
  witnessedBy: string;
  ip: string | null;
  contentSha256: string;
  /** When the number the code went to was put on the tenant's record. */
  phoneOnFileSince?: Date | null;
  drawnSignaturePng?: Buffer | null;
}

export interface InspectionPdfInput {
  organization: string;
  kind: 'MOVE_IN' | 'MOVE_OUT';
  inspectedOn: string;
  inspectorName: string | null;
  notes: string | null;
  tenantName: string;
  unit: string;
  property: string;
  acknowledgedAt: Date | null;
  items: InspectionItem[];
  moveInItems?: InspectionItem[];
  signature?: InspectionSignaturePdf | null;
}

/** One-page-per-section inspection report. pdfkit Helvetica: WinAnsi text only. */
export async function renderInspectionPdf(i: InspectionPdfInput): Promise<Buffer> {
  const title = i.kind === 'MOVE_IN' ? 'Move-in inspection' : 'Move-out inspection';
  const { doc, bytes, left, right } = a4(title, winAnsi(i.organization));
  const bottomLimit = doc.page.height - 95;

  const ensureSpace = (needed: number) => {
    if (doc.y + needed > bottomLimit) {
      footer(doc, title);
      doc.addPage();
      doc.y = 54;
    }
  };

  doc.moveDown(2);
  doc.font('Helvetica-Bold').fontSize(16).text(title, left);
  doc.font('Helvetica').fontSize(10).moveDown(0.4);
  doc.text(winAnsi(i.organization));
  doc.text(winAnsi(`${i.property}, unit ${i.unit} - tenant ${i.tenantName}`));
  doc.text(
    winAnsi(`Inspected on ${i.inspectedOn}${i.inspectorName ? ` by ${i.inspectorName}` : ''}`),
  );
  if (i.signature) {
    doc.text(
      winAnsi(
        `Signed by ${i.signature.typedName} on ${formatNairobiDateTime(i.signature.signedAt).slice(0, 10)}`,
      ),
    );
  } else {
    doc.text(
      i.acknowledgedAt
        ? `Acknowledged by the tenant on ${i.acknowledgedAt.toISOString().slice(0, 10)}`
        : 'Not yet acknowledged by the tenant',
    );
  }
  doc.moveDown();

  const hasMoveInColumn = i.kind === 'MOVE_OUT' && Boolean(i.moveInItems?.length);
  const moveInByKey = new Map<string, string>();
  const worseKeys = new Set<string>();
  if (hasMoveInColumn && i.moveInItems) {
    for (const m of i.moveInItems) {
      moveInByKey.set(m.area.trim().toLowerCase(), m.condition);
    }
    for (const row of compareItems(i.moveInItems, i.items)) {
      if (row.worse) worseKeys.add(row.area.trim().toLowerCase());
    }
  }

  if (hasMoveInColumn) {
    const colArea = left;
    const colMoveIn = left + 145;
    const colCond = left + 225;
    const colNote = left + 330;
    const wArea = 140;
    const wMoveIn = 75;
    const wCond = 100;
    const wNote = right - colNote;

    doc.font('Helvetica-Bold').text('Area', colArea, doc.y, { continued: false });
    const headY = doc.y - doc.currentLineHeight();
    doc.text('At move-in', colMoveIn, headY);
    doc.text('Condition', colCond, headY);
    doc.text('Note', colNote, headY);
    doc
      .moveTo(left, doc.y + 2)
      .lineTo(right, doc.y + 2)
      .stroke();
    doc.font('Helvetica').moveDown(0.5);

    for (const item of i.items) {
      const areaKey = item.area.trim().toLowerCase();
      const was = moveInByKey.get(areaKey);
      const isWorse = worseKeys.has(areaKey);
      const areaText = winAnsi(item.area);
      const moveInText = was ? (CONDITION_TEXT[was] ?? was) : '-';
      const condBase = CONDITION_TEXT[item.condition] ?? item.condition;
      const condText = isWorse ? `${condBase} (worse)` : condBase;
      const note = winAnsi(
        [
          item.note?.trim(),
          item.photoUploadIds.length ? `${item.photoUploadIds.length} photo(s)` : '',
        ]
          .filter(Boolean)
          .join(' - ') || '-',
      );

      const rowHeight = Math.max(
        doc.heightOfString(areaText, { width: wArea }),
        doc.heightOfString(moveInText, { width: wMoveIn }),
        doc.heightOfString(condText, { width: wCond }),
        doc.heightOfString(note, { width: wNote }),
      );
      ensureSpace(rowHeight + 8);
      const y = doc.y;
      doc.text(areaText, colArea, y, { width: wArea });
      doc.text(moveInText, colMoveIn, y, { width: wMoveIn });
      doc.text(condText, colCond, y, { width: wCond });
      doc.text(note, colNote, y, { width: wNote });
      doc.y = y + rowHeight + 4;
    }
  } else {
    const colArea = left;
    const colCond = left + 200;
    const colNote = left + 290;
    const wArea = 190;
    const wCond = 85;
    const wNote = right - colNote;

    doc.font('Helvetica-Bold').text('Area', colArea, doc.y, { continued: false });
    const headY = doc.y - doc.currentLineHeight();
    doc.text('Condition', colCond, headY);
    doc.text('Note', colNote, headY);
    doc
      .moveTo(left, doc.y + 2)
      .lineTo(right, doc.y + 2)
      .stroke();
    doc.font('Helvetica').moveDown(0.5);

    for (const item of i.items) {
      const areaText = winAnsi(item.area);
      const condText = CONDITION_TEXT[item.condition] ?? item.condition;
      const note = winAnsi(
        [
          item.note?.trim(),
          item.photoUploadIds.length ? `${item.photoUploadIds.length} photo(s)` : '',
        ]
          .filter(Boolean)
          .join(' - ') || '-',
      );
      const rowHeight = Math.max(
        doc.heightOfString(areaText, { width: wArea }),
        doc.heightOfString(condText, { width: wCond }),
        doc.heightOfString(note, { width: wNote }),
      );
      ensureSpace(rowHeight + 8);
      const y = doc.y;
      doc.text(areaText, colArea, y, { width: wArea });
      doc.text(condText, colCond, y, { width: wCond });
      doc.text(note, colNote, y, { width: wNote });
      doc.y = y + rowHeight + 4;
    }
  }

  if (i.notes?.trim()) {
    const notesText = winAnsi(i.notes.trim());
    ensureSpace(doc.heightOfString(notesText, { width: right - left }) + 28);
    doc.moveDown(0.6).font('Helvetica-Bold').text('Notes', left);
    doc.font('Helvetica').text(notesText, left, doc.y, { width: right - left });
  }

  if (i.signature) {
    const sig = i.signature;
    ensureSpace(sig.drawnSignaturePng ? 175 : 115);
    doc.moveDown(0.8);
    doc.moveTo(left, doc.y).lineTo(right, doc.y).stroke();
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').fontSize(11).text('Signature', left);
    doc.font('Helvetica').fontSize(9.5).moveDown(0.3);
    doc.text(winAnsi(`Tenant on record: ${i.tenantName}`), left, doc.y, { width: right - left });
    doc.text(winAnsi(`Typed name: ${sig.typedName}`), left, doc.y, { width: right - left });
    if (sig.drawnSignaturePng) {
      doc.moveDown(0.3);
      const imgY = doc.y;
      doc.image(sig.drawnSignaturePng, left, imgY, { fit: [180, 54] });
      doc.y = imgY + 60;
    }
    doc.text(
      winAnsi(
        `Confirmed with a code sent by SMS to ${sig.sentTo} on ${formatNairobiDateTime(sig.signedAt)} (Nairobi)`,
      ),
      left,
      doc.y,
      { width: right - left },
    );
    if (sig.phoneOnFileSince) {
      doc.text(
        `That number has been on the tenant's record since ${formatNairobiDateTime(sig.phoneOnFileSince).slice(0, 10)}`,
        left,
        doc.y,
        { width: right - left },
      );
    }
    doc.text(winAnsi(`Witnessed by ${sig.witnessedBy}`), left, doc.y, { width: right - left });
    doc.text(winAnsi(`Device IP: ${sig.ip ?? 'unknown'}`), left, doc.y, { width: right - left });
    doc.fontSize(8.5).text(`Content SHA-256: ${sig.contentSha256}`, left, doc.y, {
      width: right - left,
    });
  }

  footer(doc, title);
  doc.end();
  return bytes;
}
