import { ERROR_CODES } from '../../../shared/constants/api';
import {
  STANDALONE_AWARD_EVENT_SLUG,
  type AdminAwardItem,
  type BulkAwardRow,
  type CreateManualAwardInput,
  type ImportAwardsFromParticipantsInput,
} from '../../../shared/schemas/awards';
import { sanitizeSpreadsheetCell } from '../../../shared/utils/csv-awards';
import { buildSafeDocumentFilename } from '../../../shared/utils/numbering';
import type { WorkerEnv } from '../../env';
import { AppError } from '../../middleware/error-handler';
import {
  decryptSensitiveData,
  encryptSensitiveData,
  generateOpaqueToken,
} from '../../security/crypto';
import { insertAuditLog } from '../auth/repository';
import { findEventRowById } from '../events/repository';
import { allocateNextDocumentNumber, findNumberingRuleById } from '../numbering/repository';
import {
  ensureAwardEventTemplateLink,
  ensureStandaloneAwardEvent,
  findAwardTemplateVersionById,
  findParticipantsByIdsForEvent,
  listAdminAwardRows,
} from './repository';

function slugifyKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

async function resolveAwardIssuanceContext(
  db: D1Database,
  params: {
    eventId?: string | null;
    templateVersionId: string;
    numberingRuleId: string;
    adminId: string;
  },
): Promise<{
  eventId: string;
  eventCode: string;
  eventTemplateId: string;
  templateVersionId: string;
  numberingRuleId: string;
  templateName: string;
}> {
  const tpl = await findAwardTemplateVersionById(db, params.templateVersionId);
  if (!tpl) {
    throw new AppError(
      ERROR_CODES.NOT_FOUND,
      'Template piagam aktif tidak ditemukan. Pastikan tipe template adalah Piagam (award).',
      404,
    );
  }

  const rule = await findNumberingRuleById(db, params.numberingRuleId);
  if (!rule) {
    throw new AppError(ERROR_CODES.NOT_FOUND, 'Aturan penomoran tidak ditemukan.', 404);
  }

  let eventId: string;
  let eventCode: string;
  if (params.eventId) {
    const ev = await findEventRowById(db, params.eventId);
    if (!ev) {
      throw new AppError(
        ERROR_CODES.EVENT_NOT_FOUND,
        'Kegiatan yang dipilih tidak ditemukan.',
        404,
      );
    }
    eventId = ev.id;
    eventCode = ev.event_code;
  } else {
    const standalone = await ensureStandaloneAwardEvent(db, params.adminId);
    eventId = standalone.id;
    eventCode = standalone.eventCode;
  }

  const eventTemplateId = await ensureAwardEventTemplateLink(db, {
    eventId,
    templateVersionId: tpl.templateVersionId,
    numberingRuleId: rule.id,
    categoryName: tpl.templateName,
  });

  return {
    eventId,
    eventCode,
    eventTemplateId,
    templateVersionId: tpl.templateVersionId,
    numberingRuleId: rule.id,
    templateName: tpl.templateName,
  };
}

async function createAwardDocumentRecord(
  env: WorkerEnv,
  params: {
    eventId: string;
    eventCode: string;
    eventTemplateId: string;
    templateVersionId: string;
    numberingRuleId: string;
    templateName: string;
    participantId: string | null;
    issuanceKey: string;
    row: BulkAwardRow;
    adminId: string;
  },
): Promise<{ documentId: string; documentNumber: string; jobId: string; alreadyExisted: boolean }> {
  const db = env.DB!;
  if (!env.DATA_ENCRYPTION_KEY) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Kunci enkripsi data belum dikonfigurasi.', 500);
  }

  const existing = await db
    .prepare(`SELECT id, document_number FROM documents WHERE issuance_key = ?1 LIMIT 1`)
    .bind(params.issuanceKey)
    .first<{ id: string; document_number: string }>();

  if (existing) {
    return {
      documentId: existing.id,
      documentNumber: existing.document_number,
      jobId: '',
      alreadyExisted: true,
    };
  }

  const rule = await findNumberingRuleById(db, params.numberingRuleId);
  if (!rule) {
    throw new AppError(ERROR_CODES.NOT_FOUND, 'Aturan penomoran piagam tidak ditemukan.', 404);
  }

  const { documentNumber } = await allocateNextDocumentNumber(db, {
    rule,
    eventId: params.eventId,
    eventCode: params.eventCode,
  });

  const sanitizedCustom: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(params.row.customFields ?? {})) {
    const key = rawKey.trim().toLowerCase();
    if (!key) continue;
    sanitizedCustom[key] = sanitizeSpreadsheetCell(rawVal);
  }

  const cleanName = sanitizeSpreadsheetCell(
    params.row.recipientName || sanitizedCustom.nama_lengkap || sanitizedCustom.nama || '',
  );
  const cleanCategory = sanitizeSpreadsheetCell(
    params.row.awardCategory ||
      sanitizedCustom.kategori_penghargaan ||
      sanitizedCustom.peran ||
      params.templateName,
  );
  const cleanInstitution = sanitizeSpreadsheetCell(
    params.row.institution || sanitizedCustom.instansi || sanitizedCustom.unit_kerja || '',
  );
  const cleanNotes = sanitizeSpreadsheetCell(params.row.notes || sanitizedCustom.keterangan || '');
  const cleanEmail = (params.row.email || sanitizedCustom.email || '').trim().toLowerCase();

  const payloadObj: Record<string, string> = {
    ...sanitizedCustom,
    nama_lengkap: cleanName,
    nama: sanitizedCustom.nama || cleanName,
    kategori_penghargaan: cleanCategory,
    peran: sanitizedCustom.peran || cleanCategory,
    instansi: cleanInstitution,
    keterangan: cleanNotes,
    ...(cleanEmail ? { email: cleanEmail } : {}),
  };

  const encryptedData = await encryptSensitiveData(
    JSON.stringify(payloadObj),
    env.DATA_ENCRYPTION_KEY,
    'v1',
  );

  const documentId = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const publicId = generateOpaqueToken(16);
  const verificationCode = generateOpaqueToken(16);
  const filename = buildSafeDocumentFilename({
    documentType: 'award',
    recipientName: cleanName,
    documentNumber,
  });
  const nowIso = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        `INSERT INTO documents (
          id, public_id, event_id, participant_id, event_template_id, template_version_id,
          numbering_rule_id, document_type, document_number, verification_code, issuance_key,
          recipient_data_encrypted, current_revision_id, document_status,
          issued_at, revoked_at, revoked_reason, created_by, created_at, updated_at
        ) VALUES (
          ?1, ?2, ?3, ?4, ?5, ?6,
          ?7, 'award', ?8, ?9, ?10,
          ?11, NULL, 'queued',
          NULL, NULL, NULL, ?12, ?13, ?13
        )`,
      )
      .bind(
        documentId,
        publicId,
        params.eventId,
        params.participantId,
        params.eventTemplateId,
        params.templateVersionId,
        params.numberingRuleId,
        documentNumber,
        verificationCode,
        params.issuanceKey,
        encryptedData,
        params.adminId,
        nowIso,
      ),
    db
      .prepare(
        `INSERT INTO document_revisions (
          id, document_id, revision_number, template_version_id, data_snapshot_encrypted,
          drive_file_id, filename, mime_type, file_size, checksum, revision_status,
          created_by, created_at
        ) VALUES (?1, ?2, 1, ?3, ?4, NULL, ?5, 'application/pdf', 0, NULL, 'queued', ?6, ?7)`,
      )
      .bind(
        revisionId,
        documentId,
        params.templateVersionId,
        encryptedData,
        filename,
        params.adminId,
        nowIso,
      ),
    db
      .prepare(
        `INSERT INTO generation_jobs (
          id, document_id, revision_number, idempotency_key, job_status,
          attempts, max_attempts, next_attempt_at, lease_expires_at, claimed_by,
          error_code, safe_error_message, created_at, updated_at
        ) VALUES (?1, ?2, 1, ?3, 'queued', 0, 5, NULL, NULL, NULL, NULL, NULL, ?4, ?4)`,
      )
      .bind(jobId, documentId, `${documentId}:1`, nowIso),
  ]);

  return { documentId, documentNumber, jobId, alreadyExisted: false };
}

export async function issueManualAward(
  env: WorkerEnv,
  params: { input: CreateManualAwardInput; adminId: string; requestId: string },
): Promise<{ documentId: string; documentNumber: string; jobId: string }> {
  const db = env.DB!;
  const ctx = await resolveAwardIssuanceContext(db, {
    eventId: params.input.eventId,
    templateVersionId: params.input.templateVersionId,
    numberingRuleId: params.input.numberingRuleId,
    adminId: params.adminId,
  });

  const issuanceKey = `award:manual:${ctx.eventId}:${ctx.eventTemplateId}:${crypto.randomUUID()}`;
  const result = await createAwardDocumentRecord(env, {
    ...ctx,
    participantId: null,
    issuanceKey,
    row: params.input,
    adminId: params.adminId,
  });

  await insertAuditLog(db, {
    adminId: params.adminId,
    actorType: 'admin',
    action: 'award.issued',
    entityType: 'document',
    entityId: result.documentId,
    changeSummary: {
      eventId: ctx.eventId,
      awardCategory: params.input.awardCategory || ctx.templateName,
      documentNumber: result.documentNumber,
    },
    requestId: params.requestId,
  });

  return {
    documentId: result.documentId,
    documentNumber: result.documentNumber,
    jobId: result.jobId,
  };
}

export async function bulkImportAwards(
  env: WorkerEnv,
  params: {
    eventId?: string | null;
    templateVersionId: string;
    numberingRuleId: string;
    rows: BulkAwardRow[];
    adminId: string;
    requestId: string;
  },
): Promise<{ issuedCount: number; jobIds: string[] }> {
  const db = env.DB!;
  const ctx = await resolveAwardIssuanceContext(db, {
    eventId: params.eventId,
    templateVersionId: params.templateVersionId,
    numberingRuleId: params.numberingRuleId,
    adminId: params.adminId,
  });

  const jobIds: string[] = [];
  for (const row of params.rows) {
    const issuanceKey = `award:bulk:${ctx.eventId}:${ctx.eventTemplateId}:${crypto.randomUUID()}`;
    const created = await createAwardDocumentRecord(env, {
      ...ctx,
      participantId: null,
      issuanceKey,
      row,
      adminId: params.adminId,
    });
    if (created.jobId) jobIds.push(created.jobId);
  }

  await insertAuditLog(db, {
    adminId: params.adminId,
    actorType: 'admin',
    action: 'award.bulk_import',
    entityType: 'event',
    entityId: ctx.eventId,
    changeSummary: { issuedCount: jobIds.length },
    requestId: params.requestId,
  });

  return { issuedCount: jobIds.length, jobIds };
}

export async function importAwardsFromParticipants(
  env: WorkerEnv,
  params: {
    input: ImportAwardsFromParticipantsInput;
    adminId: string;
    requestId: string;
  },
): Promise<{ issuedCount: number; skippedCount: number; jobIds: string[] }> {
  const db = env.DB!;
  if (!env.DATA_ENCRYPTION_KEY) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Kunci enkripsi data belum dikonfigurasi.', 500);
  }

  const ctx = await resolveAwardIssuanceContext(db, {
    eventId: params.input.eventId,
    templateVersionId: params.input.templateVersionId,
    numberingRuleId: params.input.numberingRuleId,
    adminId: params.adminId,
  });

  const participants = await findParticipantsByIdsForEvent(
    db,
    params.input.eventId,
    params.input.participantIds,
  );

  const jobIds: string[] = [];
  let skippedCount = 0;
  const catSlug = slugifyKey(params.input.awardCategory);

  for (const p of participants) {
    let data: Record<string, unknown> = {};
    try {
      const decrypted = await decryptSensitiveData(p.encrypted_data, {
        v1: env.DATA_ENCRYPTION_KEY,
      });
      data = JSON.parse(decrypted) as Record<string, unknown>;
    } catch {
      skippedCount += 1;
      continue;
    }

    const recipientName = String(data.nama_lengkap ?? data.nama ?? data.full_name ?? '').trim();
    if (recipientName.length < 2) {
      skippedCount += 1;
      continue;
    }

    // Carry forward all dynamic fields from participant registration + any admin customFields
    const inheritedCustomFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) {
      if (typeof v === 'string' || typeof v === 'number') {
        inheritedCustomFields[k.toLowerCase()] = String(v);
      }
    }
    for (const [k, v] of Object.entries(params.input.customFields ?? {})) {
      if (v.trim()) inheritedCustomFields[k.toLowerCase()] = v.trim();
    }

    const email = typeof data.email === 'string' ? data.email.trim() : '';
    const institution = String(data.instansi ?? data.unit_kerja ?? '').trim();

    const issuanceKey = `award:participant:${ctx.eventId}:${p.id}:${ctx.eventTemplateId}:${catSlug}`;
    const created = await createAwardDocumentRecord(env, {
      ...ctx,
      participantId: p.id,
      issuanceKey,
      row: {
        recipientName,
        awardCategory: params.input.awardCategory,
        institution,
        email,
        notes: params.input.notes ?? '',
        customFields: inheritedCustomFields,
      },
      adminId: params.adminId,
    });

    if (created.alreadyExisted) {
      skippedCount += 1;
    } else if (created.jobId) {
      jobIds.push(created.jobId);
    }
  }

  await insertAuditLog(db, {
    adminId: params.adminId,
    actorType: 'admin',
    action: 'award.import_from_participants',
    entityType: 'event',
    entityId: ctx.eventId,
    changeSummary: {
      issuedCount: jobIds.length,
      skippedCount,
      awardCategory: params.input.awardCategory,
    },
    requestId: params.requestId,
  });

  return { issuedCount: jobIds.length, skippedCount, jobIds };
}

export async function getAdminAwardsList(
  env: WorkerEnv,
  params: { page: number; limit: number; eventId?: string; status?: string },
): Promise<{ items: AdminAwardItem[]; total: number }> {
  const { rows, total } = await listAdminAwardRows(env.DB!, params);
  const items: AdminAwardItem[] = [];

  for (const row of rows) {
    let recipientName = '(Terenkripsi)';
    let awardCategory = '-';
    let institution = '';
    if (env.DATA_ENCRYPTION_KEY) {
      try {
        const plain = await decryptSensitiveData(row.recipient_data_encrypted, {
          v1: env.DATA_ENCRYPTION_KEY,
        });
        const parsed = JSON.parse(plain) as Record<string, unknown>;
        recipientName = String(parsed.nama_lengkap ?? parsed.nama ?? '(Tanpa Nama)');
        awardCategory = String(parsed.kategori_penghargaan ?? parsed.peran ?? '-');
        institution = String(parsed.instansi ?? '');
      } catch {
        recipientName = '(Gagal dekripsi)';
      }
    }

    const isStandalone = row.event_slug === STANDALONE_AWARD_EVENT_SLUG;
    items.push({
      id: row.id,
      publicId: row.public_id,
      eventId: row.event_id,
      eventTitle: isStandalone ? 'Piagam Mandiri' : row.event_title,
      isStandalone,
      documentNumber: row.document_number,
      verificationCode: row.verification_code,
      recipientName,
      awardCategory,
      institution,
      documentStatus: row.document_status,
      issuedAt: row.issued_at,
      revokedAt: row.revoked_at,
      revisionCount: Number(row.revision_count ?? 0),
      createdAt: row.created_at,
    });
  }

  return { items, total };
}
