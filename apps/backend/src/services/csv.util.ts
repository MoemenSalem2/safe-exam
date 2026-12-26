import { parse } from 'csv-parse/sync';

const FORMULA_PREFIX_CHARS = new Set(['=', '+', '-', '@', '\t', '\r']);

/**
 * Escapes a single cell for RFC 4180 CSV output and neutralizes spreadsheet
 * formula injection by prefixing dangerous leading characters with a single quote.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  let str =
    value instanceof Date
      ? value.toISOString()
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);

  if (str.length > 0 && FORMULA_PREFIX_CHARS.has(str[0])) {
    str = `'${str}`;
  }

  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

export function serializeCsv(
  headers: readonly string[],
  rows: ReadonlyArray<readonly unknown[]>
): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const dataLines = rows.map(row => row.map(escapeCsvCell).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

export interface ParsedCsvResult<T extends Record<string, string>> {
  records: T[];
  headers: string[];
}

export function parseCsvStrict<T extends Record<string, string> = Record<string, string>>(
  input: string | Buffer,
  options?: { maxRows?: number }
): ParsedCsvResult<T> {
  const content = typeof input === 'string' ? input : input.toString('utf8');
  const maxRows = options?.maxRows ?? 5000;
  let capturedHeaders: string[] = [];

  const records = parse(content, {
    bom: true,
    columns: (headers: string[]) => {
      capturedHeaders = headers.map(h => h.trim());
      return capturedHeaders;
    },
    skip_empty_lines: true,
    trim: true,
    relax_quotes: false,
    relax_column_count: false,
    to: maxRows,
  }) as unknown as T[];

  return {
    records,
    headers: capturedHeaders,
  };
}
