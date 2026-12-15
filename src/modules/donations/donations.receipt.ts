// fontkit shapes Bangla/Devanagari with generator code compiled for regenerator.
import 'regenerator-runtime/runtime.js';
import { readFile } from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';

const FONT_DIR = new URL('../../../assets/fonts/', import.meta.url);
const fontFile = (text: string) =>
  /[ঀ-৿]/.test(text) ? 'NotoSansBengali-Regular.ttf' : /[ऀ-ॿ]/.test(text) ? 'NotoSansDevanagari-Regular.ttf' : 'NotoSans-Regular.ttf';

export interface ReceiptData {
  receiptNo: string;
  paidAt: Date;
  donor: string;
  campaign: string;
  beneficiary: string;
  registrationInfo: string | null;
  amount: string;
  /** How it was paid, e.g. "bKash". */
  method: string;
  transactionId: string | null;
  /** The app (organisation) issuing it. */
  issuer: string;
}

/** A5 donation receipt (each line in the font for its script). */
export function receiptPdf(r: ReceiptData): Promise<Buffer> {
  return simpleReceiptPdf({
    title: `${r.issuer} donation receipt ${r.receiptNo}`,
    heading: 'Donation receipt',
    rows: [
      ['Receipt no.', r.receiptNo],
      ['Date', r.paidAt.toISOString().slice(0, 10)],
      ['Donor', r.donor],
      ['Campaign', r.campaign],
      ['Beneficiary', r.beneficiary],
      ['Registration', r.registrationInfo],
      ['Amount', r.amount],
      ['Paid via', r.method],
      ['Transaction', r.transactionId],
    ],
    thanks: 'Thank you for your generosity.',
  });
}

export interface SimpleReceipt {
  /** PDF document title. */
  title: string;
  heading: string;
  /** Label and value; rows without a value are left out. */
  rows: [string, string | null | undefined][];
  thanks: string;
}

/** An A5 receipt: brand, heading, labelled rows and a thank-you line (each line in the font for its script). */
export async function simpleReceiptPdf(r: SimpleReceipt): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(r.title);
  const fonts = new Map<string, PDFFont>();
  const font = async (text: string) => {
    const file = fontFile(text);
    if (!fonts.has(file)) fonts.set(file, await pdf.embedFont(await readFile(new URL(file, FONT_DIR)), { subset: true }));
    return fonts.get(file)!;
  };
  const page = pdf.addPage([420, 595]);
  const { width, height } = page.getSize();
  const saffron = rgb(0.85, 0.45, 0.1);
  const ink = rgb(0.15, 0.12, 0.1);
  const grey = rgb(0.45, 0.45, 0.45);
  page.drawRectangle({ x: 18, y: 18, width: width - 36, height: height - 36, borderColor: saffron, borderWidth: 1.5 });

  let y = height - 70;
  const line = async (text: string, size: number, color = ink, gap = 22) => {
    page.drawText(text, { x: 40, y, size, font: await font(text), color, maxWidth: width - 80 });
    y -= gap;
  };
  const row = async (label: string, value: string) => {
    page.drawText(label, { x: 40, y, size: 9, font: await font(label), color: grey });
    page.drawText(value, { x: 150, y, size: 11, font: await font(value), color: ink, maxWidth: width - 190 });
    y -= 24;
  };
  await line('Upasona', 22, saffron, 26);
  await line(r.heading, 15, ink, 34);
  for (const [label, value] of r.rows) if (value) await row(label, value);
  y -= 16;
  await line(r.thanks, 12, saffron);
  page.drawText('Issued electronically by Upasona; no signature is required.', { x: 40, y: 40, size: 8, font: await font('x'), color: grey });
  return Buffer.from(await pdf.save());
}
