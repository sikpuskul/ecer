import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile from 'write-excel-file/browser';
import {
  AWARD_BULK_MAX_ROWS,
  BulkAwardRowSchema,
  type AwardDynamicField,
  type BulkAwardRow,
} from '@shared/schemas/awards';
import { sanitizeSpreadsheetCell } from '@shared/utils/csv-awards';

export interface ExcelColumnSpec {
  key: string;
  label: string;
  example: string;
  required: boolean;
}

/**
 * Builds the exact ordered Excel columns for a selected award template's placeholders.
 */
export function buildAwardExcelColumns(dynamicFields: AwardDynamicField[]): ExcelColumnSpec[] {
  const columns: ExcelColumnSpec[] = [];
  const seen = new Set<string>();

  const addCol = (key: string, label: string, example: string, required: boolean) => {
    const normalized = key.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    columns.push({ key: normalized, label, example, required });
  };

  // Ensure recipient name column is always first
  const hasNameField = dynamicFields.some((f) =>
    ['nama', 'nama_lengkap', 'name', 'full_name'].includes(f.sourceKey.toLowerCase()),
  );
  if (!hasNameField) {
    addCol('nama_lengkap', 'Nama Lengkap (Wajib)', 'dr. Siti Aminah', true);
  }

  // Add every dynamic placeholder from the Google Docs template
  for (const field of dynamicFields) {
    const k = field.sourceKey.toLowerCase();
    const isName = ['nama', 'nama_lengkap', 'name', 'full_name'].includes(k);
    addCol(
      k,
      isName ? `${field.label} (Wajib)` : field.label,
      isName
        ? 'dr. Siti Aminah'
        : k.includes('kategori') || k.includes('peran')
          ? 'Narasumber'
          : k.includes('instansi') || k.includes('unit')
            ? 'Puskesmas Sumbermanjing Kulon'
            : `Contoh ${field.label}`,
      isName,
    );
  }

  // Helpful standard optional columns if not already in template
  if (!seen.has('kategori_penghargaan') && !seen.has('peran')) {
    addCol('kategori_penghargaan', 'Kategori Penghargaan (Opsional)', 'Narasumber', false);
  }
  if (!seen.has('email')) {
    addCol('email', 'Email Penerima (Opsional)', 'contoh@email.com', false);
  }

  return columns;
}

/**
 * Exports a dynamic .xlsx template formatted as Text so NIK/NIP/codes never corrupt.
 */
export async function downloadDynamicAwardExcelTemplate(
  templateName: string,
  dynamicFields: AwardDynamicField[],
): Promise<void> {
  const cols = buildAwardExcelColumns(dynamicFields);

  const headerRow = cols.map((c) => ({
    value: c.key,
    fontWeight: 'bold' as const,
    backgroundColor: '#D9EBE0',
    color: '#123F38',
    type: String,
  }));

  const exampleRow = cols.map((c) => ({
    value: c.example,
    type: String,
  }));

  const guideRows = [
    [
      { value: 'Nama Kolom (Header)', fontWeight: 'bold' as const, type: String },
      { value: 'Keterangan', fontWeight: 'bold' as const, type: String },
      { value: 'Wajib?', fontWeight: 'bold' as const, type: String },
    ],
    ...cols.map((c) => [
      { value: c.key, type: String },
      { value: c.label, type: String },
      { value: c.required ? 'Ya' : 'Opsional', type: String },
    ]),
    [
      { value: 'CATATAN', fontWeight: 'bold' as const, type: String },
      {
        value: `Jangan mengubah nama header pada Sheet "Data Penerima". Maksimal ${AWARD_BULK_MAX_ROWS} baris per batch import.`,
        type: String,
      },
      { value: '-', type: String },
    ],
  ];

  const safeSlug = templateName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  await writeXlsxFile([
    {
      sheet: 'Data Penerima',
      data: [headerRow, exampleRow],
      columns: cols.map(() => ({ width: 26 })),
    },
    {
      sheet: 'Panduan',
      data: guideRows,
      columns: [{ width: 26 }, { width: 55 }, { width: 12 }],
    },
  ]).toFile(`template-piagam-${safeSlug || 'ecer'}.xlsx`);
}

export interface ExcelAwardParseResult {
  headers: string[];
  rows: BulkAwardRow[];
  errors: Array<{ line: number; message: string }>;
}

/**
 * Reads an uploaded .xlsx file, sanitizes all cells against formula injection,
 * enforces max 100 rows, and captures every dynamic column into customFields.
 */
export async function parseAwardExcelFile(file: File): Promise<ExcelAwardParseResult> {
  const rawRows = await readSheet(file);
  if (!rawRows || rawRows.length < 2) {
    return {
      headers: [],
      rows: [],
      errors: [
        { line: 1, message: 'File Excel harus memiliki baris header dan minimal 1 baris data.' },
      ],
    };
  }

  const headers = rawRows[0]!.map((cell) =>
    String(cell ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_'),
  );

  const nameIdx = headers.findIndex((h) =>
    ['nama_lengkap', 'nama', 'recipient_name', 'name', 'full_name'].includes(h),
  );
  if (nameIdx === -1) {
    return {
      headers,
      rows: [],
      errors: [
        {
          line: 1,
          message:
            'Header Excel wajib memuat kolom "nama_lengkap" atau "nama". Gunakan tombol Unduh Template Excel.',
        },
      ],
    };
  }

  const dataRows = rawRows
    .slice(1)
    .filter((r) => r.some((cell) => String(cell ?? '').trim().length > 0));

  if (dataRows.length === 0) {
    return {
      headers,
      rows: [],
      errors: [{ line: 2, message: 'Tidak ada baris data yang terisi pada file Excel.' }],
    };
  }

  if (dataRows.length > AWARD_BULK_MAX_ROWS) {
    return {
      headers,
      rows: [],
      errors: [
        {
          line: AWARD_BULK_MAX_ROWS + 2,
          message: `Jumlah baris (${dataRows.length}) melebihi batas maksimal ${AWARD_BULK_MAX_ROWS} baris per batch.`,
        },
      ],
    };
  }

  const rows: BulkAwardRow[] = [];
  const errors: Array<{ line: number; message: string }> = [];

  dataRows.forEach((rawRow, idx) => {
    const lineNum = idx + 2;
    const customFields: Record<string, string> = {};

    headers.forEach((headerKey, colIdx) => {
      if (!headerKey) return;
      const cellVal = rawRow[colIdx];
      const strVal = cellVal === null || cellVal === undefined ? '' : String(cellVal);
      customFields[headerKey] = sanitizeSpreadsheetCell(strVal);
    });

    const recipientName = customFields[headers[nameIdx]!] ?? '';
    const awardCategory =
      customFields.kategori_penghargaan || customFields.kategori || customFields.peran || '';
    const institution = customFields.instansi || customFields.unit_kerja || '';
    const email = customFields.email || customFields.alamat_email || '';
    const notes = customFields.keterangan || customFields.catatan || '';

    const parsed = BulkAwardRowSchema.safeParse({
      recipientName,
      awardCategory,
      institution,
      email,
      notes,
      customFields,
    });

    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const fieldPath = issue?.path ?? [];
      const fieldMap: Record<string, string> = {
        recipientName: 'nama_lengkap',
        awardCategory: 'kategori_penghargaan',
        institution: 'instansi',
        email: 'email',
        notes: 'keterangan',
      };
      const fieldLabel =
        fieldPath[0] === 'customFields' && typeof fieldPath[1] === 'string'
          ? fieldPath[1]
          : typeof fieldPath[0] === 'string'
            ? (fieldMap[fieldPath[0]] ?? fieldPath[0])
            : '';
      const baseMsg = issue?.message ?? 'Format baris tidak valid.';
      errors.push({
        line: lineNum,
        message: fieldLabel ? `[${fieldLabel}] ${baseMsg}` : baseMsg,
      });
    } else {
      rows.push(parsed.data);
    }
  });

  return { headers: headers.filter(Boolean), rows, errors };
}
