import { a4, footer, header, money, PDF_BRAND, type OrgHeader } from '../../common/pdf/pdf.js';
import type { OwnerFundStatement } from './owner-fund-statement.js';

const KIND_LABEL: Record<'CONTRIBUTION' | 'EXPENSE' | 'ADJUSTMENT', string> = {
  CONTRIBUTION: 'Contribution',
  EXPENSE: 'Expense',
  ADJUSTMENT: 'Adjustment',
};

export function renderOwnerFundStatementPdf(input: {
  statement: OwnerFundStatement;
  org: OrgHeader;
}): Promise<Buffer> {
  const { statement: s, org } = input;
  const title = `Fund statement — ${s.fund.name}`;
  const { doc, bytes, left, right } = a4(`${title} (${s.property.name})`, org.name);
  const width = right - left;

  const yAfterHeader = header(
    doc,
    org,
    title,
    [
      ['Property', `${s.property.name} (${s.property.code})`],
      ['Fund', s.fund.name],
      ['From', s.from],
      ['To', s.to],
    ],
    {
      label: s.closingBalance < 0n ? 'Overdrawn' : 'Estate Fund',
      tone: s.closingBalance < 0n ? 'warning' : 'neutral',
    },
  );

  const stripY = yAfterHeader;
  const stripH = 44;
  const kpis: [string, string][] = [
    ['OPENING BALANCE', `KES ${money(s.openingBalance)}`],
    ['CONTRIBUTIONS', `KES ${money(s.totals.contributions)}`],
    ['EXPENSES', `KES ${money(s.totals.expenses)}`],
    ['CLOSING BALANCE', `KES ${money(s.closingBalance)}`],
  ];
  const boxW = width / kpis.length;

  doc.save();
  doc
    .rect(left, stripY, width, stripH)
    .lineWidth(0.75)
    .fillAndStroke('#FFFFFF', PDF_BRAND.borderStrong);
  for (let i = 1; i < kpis.length; i++) {
    doc
      .moveTo(left + i * boxW, stripY)
      .lineTo(left + i * boxW, stripY + stripH)
      .lineWidth(0.5)
      .strokeColor(PDF_BRAND.border)
      .stroke();
  }
  doc.restore();

  for (let i = 0; i < kpis.length; i++) {
    const bx = left + i * boxW;
    doc
      .font('Helvetica-Bold')
      .fontSize(6.5)
      .fillColor(PDF_BRAND.muted)
      .text(kpis[i]![0], bx + 8, stripY + 9, { width: boxW - 16, lineBreak: false });
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .fillColor(PDF_BRAND.ink)
      .text(kpis[i]![1], bx + 8, stripY + 22, { width: boxW - 16, lineBreak: false });
  }

  const cols = {
    date: left + 6,
    kind: left + 68,
    desc: left + 144,
    amount: right - 144,
    bal: right - 72,
  };
  let y = stripY + stripH + 16;

  const drawTableHeader = () => {
    doc.save();
    doc.rect(left, y, width, 20).fill(PDF_BRAND.tableHeaderBg);
    doc.moveTo(left, y).lineTo(right, y).lineWidth(1).strokeColor(PDF_BRAND.ruleHeavy).stroke();
    doc
      .moveTo(left, y + 20)
      .lineTo(right, y + 20)
      .lineWidth(0.75)
      .strokeColor(PDF_BRAND.ruleHeavy)
      .stroke();
    doc.restore();
    doc.font('Helvetica-Bold').fontSize(8).fillColor(PDF_BRAND.tableHeaderFg);
    const ty = y + 6;
    doc.text('Date', cols.date, ty, { width: 58, lineBreak: false });
    doc.text('Type', cols.kind, ty, { width: 72, lineBreak: false });
    doc.text('Description', cols.desc, ty, {
      width: cols.amount - cols.desc - 6,
      lineBreak: false,
    });
    doc.text('Amount', cols.amount, ty, { width: 68, align: 'right', lineBreak: false });
    doc.text('Balance', cols.bal, ty, { width: 66, align: 'right', lineBreak: false });
    y += 20;
  };

  drawTableHeader();

  let rowIdx = 0;
  const row = (cells: [string, string, string, string, string], bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const descH = doc.heightOfString(cells[2], { width: cols.amount - cols.desc - 6 });
    const rowH = Math.max(descH + 9, 18);

    if (y + rowH > doc.page.height - 90) {
      footer(doc, undefined, s.fund.name);
      doc.addPage();
      y = 36;
      drawTableHeader();
    }

    if (bold) {
      doc.save();
      doc.rect(left, y, width, rowH).fill(PDF_BRAND.brandSoft);
      doc.restore();
    } else if (rowIdx % 2 === 1) {
      doc.save();
      doc.rect(left, y, width, rowH).fill(PDF_BRAND.tableZebraBg);
      doc.restore();
    }

    const ty = y + 5;
    doc
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(8)
      .fillColor(PDF_BRAND.ink);
    doc.text(cells[0], cols.date, ty, { width: 58, lineBreak: false });
    doc.text(cells[1], cols.kind, ty, { width: 72, lineBreak: false });
    doc.text(cells[2], cols.desc, ty, { width: cols.amount - cols.desc - 6 });
    doc.text(cells[3], cols.amount, ty, { width: 68, align: 'right', lineBreak: false });
    doc
      .font('Helvetica-Bold')
      .text(cells[4], cols.bal, ty, { width: 66, align: 'right', lineBreak: false });

    y += rowH;
    doc.save();
    doc.moveTo(left, y).lineTo(right, y).lineWidth(0.4).strokeColor(PDF_BRAND.border).stroke();
    doc.restore();
    rowIdx += 1;
  };

  row([s.from, '', 'Opening balance', '', money(s.openingBalance)]);
  for (const e of s.entries) {
    row([e.date, KIND_LABEL[e.kind], e.description, money(e.amount), money(e.balance)]);
  }
  row([s.to, '', 'Closing balance', '', money(s.closingBalance)], true);

  footer(doc, `${s.property.name} · ${s.fund.name}`, `${s.from} to ${s.to}`);
  doc.end();
  return bytes;
}
