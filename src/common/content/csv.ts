import { parse } from 'csv-parse/sync';

/** CSV text → objects. Dotted headers become nested objects: "title.bn" → { title: { bn } }. */
export function parseCsv(text: string): Record<string, unknown>[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true, trim: true, bom: true }) as Record<string, string>[];
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [header, raw] of Object.entries(row)) {
      if (raw === '') continue;
      const value = coerce(raw);
      const path = header.split('.');
      let node = out;
      path.slice(0, -1).forEach((key) => {
        node = (node[key] ??= {}) as Record<string, unknown>;
      });
      node[path[path.length - 1]] = value;
    }
    return out;
  });
}

function coerce(raw: string): unknown {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if ((raw.startsWith('[') && raw.endsWith(']')) || (raw.startsWith('{') && raw.endsWith('}'))) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

/** Objects → CSV text, flattening nested objects into dotted headers. */
export function toCsv(rows: Record<string, unknown>[]): string {
  const flat = rows.map((r) => flatten(r));
  const headers = [...new Set(flat.flatMap((r) => Object.keys(r)))];
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v as string | number | boolean);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...flat.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

function flatten(obj: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) Object.assign(out, flatten(v as Record<string, unknown>, key));
    else out[key] = v;
  }
  return out;
}
