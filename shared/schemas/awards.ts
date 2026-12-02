import { z } from 'zod';
import type { DocumentStatus } from './documents';
import type { TemplateValidationStatus } from './templates';

export const AWARD_BULK_MAX_ROWS = 100;

export const STANDALONE_AWARD_EVENT_SLUG = '__internal-piagam-mandiri__';

export const DEFAULT_AWARD_CATEGORIES = [
  'Narasumber',
  'Moderator',
  'Panitia',
  'Peserta Terbaik',
  'Juara 1',
  'Juara 2',
  'Juara 3',
  'Kontributor',
] as const;

export interface AwardDynamicField {
  key: string;
  label: string;
  sourceKey: string;
}

export const CustomFieldsSchema = z
  .record(
    z.string().trim().min(1).max(64),
    z.string().trim().max(500, 'Nilai kolom maksimal 500 karakter.'),
  )
  .optional()
  .default({});

export const BulkAwardRowSchema = z.object({
  recipientName: z
    .string()
    .trim()
    .min(2, 'Nama penerima minimal 2 karakter.')
    .max(160, 'Nama penerima maksimal 160 karakter.'),
  awardCategory: z
    .string()
    .trim()
    .max(500, 'Kategori penghargaan maksimal 500 karakter.')
    .optional()
    .default(''),
  institution: z.string().trim().max(160, 'Instansi maksimal 160 karakter.').optional().default(''),
  email: z
    .string()
    .trim()
    .email('Format email tidak valid.')
    .max(160, 'Email maksimal 160 karakter.')
    .optional()
    .or(z.literal('')),
  notes: z.string().trim().max(300, 'Catatan maksimal 300 karakter.').optional().default(''),
  customFields: CustomFieldsSchema,
});

export type BulkAwardRow = z.infer<typeof BulkAwardRowSchema>;

export const CreateManualAwardSchema = BulkAwardRowSchema.extend({
  templateVersionId: z.string().min(1, 'Template piagam wajib dipilih.'),
  numberingRuleId: z.string().min(1, 'Aturan penomoran wajib dipilih.'),
  eventId: z.string().trim().min(1).optional().nullable(),
});

export type CreateManualAwardInput = z.infer<typeof CreateManualAwardSchema>;

export const BulkImportAwardsSchema = z.object({
  templateVersionId: z.string().min(1, 'Template piagam wajib dipilih.'),
  numberingRuleId: z.string().min(1, 'Aturan penomoran wajib dipilih.'),
  eventId: z.string().trim().min(1).optional().nullable(),
  rows: z
    .array(BulkAwardRowSchema)
    .min(1, 'Minimal 1 baris data penerima.')
    .max(AWARD_BULK_MAX_ROWS, `Maksimal ${AWARD_BULK_MAX_ROWS} baris per batch import.`),
});

export type BulkImportAwardsInput = z.infer<typeof BulkImportAwardsSchema>;

export const ImportAwardsFromParticipantsSchema = z.object({
  eventId: z.string().min(1, 'Kegiatan wajib dipilih untuk import dari peserta.'),
  templateVersionId: z.string().min(1, 'Template piagam wajib dipilih.'),
  numberingRuleId: z.string().min(1, 'Aturan penomoran wajib dipilih.'),
  participantIds: z
    .array(z.string().min(1))
    .min(1, 'Pilih minimal 1 peserta.')
    .max(AWARD_BULK_MAX_ROWS, `Maksimal ${AWARD_BULK_MAX_ROWS} peserta per batch.`),
  awardCategory: z
    .string()
    .trim()
    .min(2, 'Kategori penghargaan wajib diisi.')
    .max(500, 'Kategori penghargaan maksimal 500 karakter.'),
  notes: z.string().trim().max(300).optional().default(''),
  customFields: CustomFieldsSchema,
});

export type ImportAwardsFromParticipantsInput = z.infer<typeof ImportAwardsFromParticipantsSchema>;

export interface AwardTemplateOption {
  templateId: string;
  templateName: string;
  templateVersionId: string;
  versionNumber: number;
  validationStatus: TemplateValidationStatus;
  dynamicFields: AwardDynamicField[];
}

export interface AdminAwardItem {
  id: string;
  publicId: string;
  eventId: string;
  eventTitle: string;
  isStandalone: boolean;
  documentNumber: string;
  verificationCode: string;
  recipientName: string;
  awardCategory: string;
  institution: string;
  documentStatus: DocumentStatus;
  issuedAt: string | null;
  revokedAt: string | null;
  revisionCount: number;
  createdAt: string;
}
