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
  gateway: string;
  transactionId: string | null;
}

/** A5 donation receipt (each line in the font for its script). */
export async function receiptPdf(r: ReceiptData): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Upasona donation receipt ${r.receiptNo}`);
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
  await line('Donation receipt', 15, ink, 34);
  await row('Receipt no.', r.receiptNo);
  await row('Date', r.paidAt.toISOString().slice(0, 10));
  await row('Donor', r.donor);
  await row('Campaign', r.campaign);
  await row('Beneficiary', r.beneficiary);
  if (r.registrationInfo) await row('Registration', r.registrationInfo);
  await row('Amount', r.amount);
  await row('Paid via', r.gateway);
  if (r.transactionId) await row('Transaction', r.transactionId);
  y -= 16;
  await line('Thank you for your generosity.', 12, saffron);
  page.drawText('Issued electronically by Upasona; no signature is required.', { x: 40, y: 40, size: 8, font: await font('x'), color: grey });
  return Buffer.from(await pdf.save());
}
