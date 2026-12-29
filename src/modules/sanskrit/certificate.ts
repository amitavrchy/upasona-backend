// fontkit shapes Bangla/Devanagari with generator code compiled for regenerator.
import 'regenerator-runtime/runtime.js';
import { readFile } from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';

const FONT_DIR = new URL('../../../assets/fonts/', import.meta.url);

/** Pick the Noto font that covers the text's script (Bangla, Devanagari or Latin). */
function fontFile(text: string) {
  if (/[ঀ-৿]/.test(text)) return 'NotoSansBengali-Regular.ttf';
  if (/[ऀ-ॿ]/.test(text)) return 'NotoSansDevanagari-Regular.ttf';
  return 'NotoSans-Regular.ttf';
}

/** A4 landscape certificate with the recipient, test, score, date and a verification code. */
export async function certificatePdf(o: { app: string; name: string; title: string; score: number; code: string; issuedAt: Date; verifyUrl: string }): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${o.app} certificate ${o.code}`);
  const fonts = new Map<string, PDFFont>();
  const font = async (text: string) => {
    const file = fontFile(text);
    if (!fonts.has(file)) fonts.set(file, await pdf.embedFont(await readFile(new URL(file, FONT_DIR)), { subset: true }));
    return fonts.get(file)!;
  };

  const page = pdf.addPage([842, 595]);
  const { width, height } = page.getSize();
  const saffron = rgb(0.85, 0.45, 0.1);
  const ink = rgb(0.15, 0.12, 0.1);
  page.drawRectangle({ x: 24, y: 24, width: width - 48, height: height - 48, borderColor: saffron, borderWidth: 3 });
  page.drawRectangle({ x: 34, y: 34, width: width - 68, height: height - 68, borderColor: saffron, borderWidth: 0.8 });

  const center = async (text: string, y: number, size: number, color = ink) => {
    const f = await font(text);
    page.drawText(text, { x: (width - f.widthOfTextAtSize(text, size)) / 2, y, size, font: f, color });
  };
  await center(`${o.app} · Sanskrit`, height - 110, 18, saffron);
  await center('Certificate of Achievement', height - 160, 34);
  await center('This certifies that', height - 215, 14);
  await center(o.name, height - 265, 30, saffron);
  await center('has passed', height - 305, 14);
  await center(o.title, height - 345, 22);
  await center(`Score ${o.score}%  ·  ${o.issuedAt.toISOString().slice(0, 10)}`, height - 385, 13);
  await center(`Certificate ${o.code}  ·  verify at ${o.verifyUrl}`, 70, 10, rgb(0.4, 0.4, 0.4));
  return Buffer.from(await pdf.save());
}
