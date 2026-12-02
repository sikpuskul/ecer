import {
  STANDALONE_AWARD_EVENT_SLUG,
  type AwardDynamicField,
  type AwardTemplateOption,
} from '../../../shared/schemas/awards';
import type {
  PlaceholderMappingEntry,
  TemplateValidationStatus,
} from '../../../shared/schemas/templates';
import type { DocumentRow } from '../documents/repository';

function humanizePlaceholder(key: string): string {
  return key.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function extractDynamicFieldsFromMapping(
  mappingJson: string,
  placeholdersJson: string,
): AwardDynamicField[] {
  const fields: AwardDynamicField[] = [];
  const seen = new Set<string>();

  try {
    const mappings = JSON.parse(mappingJson) as PlaceholderMappingEntry[];
    if (Array.isArray(mappings) && mappings.length > 0) {
      for (const m of mappings) {
        if (m.source !== 'participant_input') continue;
        const sourceKey = (m.sourceKey || m.placeholder).trim().toLowerCase();
        if (!sourceKey || seen.has(sourceKey)) continue;
        seen.add(sourceKey);
        fields.push({
          key: m.placeholder.trim().toLowerCase(),
          sourceKey,
          label: humanizePlaceholder(m.placeholder),
        });
      }
      return fields;
    }
  } catch {
    // fall back to placeholders_json
  }

  try {
    const placeholders = JSON.parse(placeholdersJson) as string[];
    const autoSkipped = new Set([
      'qr_code',
      'nomor_sertifikat',
      'nomor_piagam',
      'nomor_dokumen',
      'tanggal_terbit',
      'nama_kegiatan',
      'tanggal_kegiatan',
      'lokasi_kegiatan',
      'penyelenggara',
    ]);
    for (const raw of placeholders) {
      const ph = String(raw).trim().toLowerCase();
      if (!ph || autoSkipped.has(ph) || seen.has(ph)) continue;
      seen.add(ph);
      fields.push({ key: ph, sourceKey: ph, label: humanizePlaceholder(ph) });
    }
  } catch {
    // ignore malformed json
  }

  return fields;
}

/**
 * Lists all active Google Docs templates with document_type = 'award' and their latest version
 * (no need to pre-link in Form Builder!).
 */
export async function listStandaloneAwardTemplates(db: D1Database): Promise<AwardTemplateOption[]> {
  const res = await db
    .prepare(
      `SELECT t.id AS template_id, t.name AS template_name,
              tv.id AS template_version_id, tv.version_number,
              tv.validation_status, tv.placeholders_json, tv.mapping_schema_json
       FROM templates t
       INNER JOIN template_versions tv ON tv.id = (
         SELECT tv2.id FROM template_versions tv2
         WHERE tv2.template_id = t.id
         ORDER BY tv2.version_number DESC
         LIMIT 1
       )
       WHERE t.is_active = 1 AND t.document_type = 'award'
       ORDER BY t.updated_at DESC`,
    )
    .all<{
      template_id: string;
      template_name: string;
      template_version_id: string;
      version_number: number;
      validation_status: TemplateValidationStatus;
      placeholders_json: string;
      mapping_schema_json: string;
    }>();

  return (res.results ?? []).map((r) => ({
    templateId: r.template_id,
    templateName: r.template_name,
    templateVersionId: r.template_version_id,
    versionNumber: Number(r.version_number ?? 1),
    validationStatus: r.validation_status,
    dynamicFields: extractDynamicFieldsFromMapping(r.mapping_schema_json, r.placeholders_json),
  }));
}

export async function findAwardTemplateVersionById(
  db: D1Database,
  templateVersionId: string,
): Promise<{
  templateId: string;
  templateName: string;
  templateVersionId: string;
  validationStatus: TemplateValidationStatus;
} | null> {
  const r = await db
    .prepare(
      `SELECT t.id AS template_id, t.name AS template_name,
              tv.id AS template_version_id, tv.validation_status
       FROM template_versions tv
       INNER JOIN templates t ON t.id = tv.template_id
       WHERE tv.id = ?1 AND t.is_active = 1 AND t.document_type = 'award'
       LIMIT 1`,
    )
    .bind(templateVersionId)
    .first<{
      template_id: string;
      template_name: string;
      template_version_id: string;
      validation_status: TemplateValidationStatus;
    }>();

  if (!r) return null;
  return {
    templateId: r.template_id,
    templateName: r.template_name,
    templateVersionId: r.template_version_id,
    validationStatus: r.validation_status,
  };
}

/**
 * Ensures the hidden internal container event exists for standalone awards (never visible publicly).
 */
export async function ensureStandaloneAwardEvent(
  db: D1Database,
  adminId: string,
): Promise<{ id: string; eventCode: string; title: string }> {
  const existing = await db
    .prepare(`SELECT id, event_code, title FROM events WHERE slug = ?1 LIMIT 1`)
    .bind(STANDALONE_AWARD_EVENT_SLUG)
    .first<{ id: string; event_code: string; title: string }>();

  if (existing) {
    return { id: existing.id, eventCode: existing.event_code, title: existing.title };
  }

  const cat = await db
    .prepare(
      `SELECT id FROM event_categories
       WHERE slug = 'penghargaan' OR is_active = 1
       ORDER BY CASE WHEN slug = 'penghargaan' THEN 0 ELSE 1 END
       LIMIT 1`,
    )
    .first<{ id: string }>();

  const eventId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const categoryId = cat?.id ?? 'cat-penghargaan';

  await db
    .prepare(
      `INSERT INTO events (
         id, category_id, slug, event_code, title, description, organizer, location,
         flyer_key, event_start_at, event_end_at, lifecycle_status,
         attendance_mode, issuance_mode, unique_key_field, search_key_field,
         email_config_json, retention_config_json, created_by, updated_by, created_at, updated_at
       ) VALUES (
         ?1, ?2, ?3, 'PIAGAM', 'Piagam Penghargaan Mandiri',
         'Container internal sistem untuk penerbitan piagam mandiri khusus admin.',
         'Puskesmas Sumbermanjing Kulon', '',
         NULL, ?4, ?4, 'draft',
         'open', 'auto', 'nama_lengkap', 'nama_lengkap',
         '{}', '{}', ?5, ?5, ?4, ?4
       )`,
    )
    .bind(eventId, categoryId, STANDALONE_AWARD_EVENT_SLUG, nowIso, adminId)
    .run();

  return { id: eventId, eventCode: 'PIAGAM', title: 'Piagam Penghargaan Mandiri' };
}

/**
 * Auto-links (or reuses) an active event_templates entry so admins don't need to link manually in Form Builder.
 */
export async function ensureAwardEventTemplateLink(
  db: D1Database,
  params: {
    eventId: string;
    templateVersionId: string;
    numberingRuleId: string;
    categoryName: string;
  },
): Promise<string> {
  const existing = await db
    .prepare(
      `SELECT id FROM event_templates
       WHERE event_id = ?1 AND template_version_id = ?2 AND numbering_rule_id = ?3 AND is_active = 1
       LIMIT 1`,
    )
    .bind(params.eventId, params.templateVersionId, params.numberingRuleId)
    .first<{ id: string }>();

  if (existing) return existing.id;

  const linkId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO event_templates (
         id, event_id, template_version_id, numbering_rule_id, category_name,
         eligibility_json, sort_order, is_active
       ) VALUES (?1, ?2, ?3, ?4, ?5, '{}', 0, 1)`,
    )
    .bind(
      linkId,
      params.eventId,
      params.templateVersionId,
      params.numberingRuleId,
      params.categoryName.slice(0, 80) || 'Piagam',
    )
    .run();

  return linkId;
}

export async function listAdminAwardRows(
  db: D1Database,
  params: { page: number; limit: number; eventId?: string; status?: string },
): Promise<{ rows: Array<DocumentRow & { event_slug: string }>; total: number }> {
  const conditions: string[] = [`d.document_type = 'award'`];
  const binds: unknown[] = [];

  if (params.eventId) {
    binds.push(params.eventId);
    conditions.push(`d.event_id = ?${binds.length}`);
  }
  if (params.status) {
    binds.push(params.status);
    conditions.push(`d.document_status = ?${binds.length}`);
  }

  const where = `WHERE ${conditions.join(' AND ')}`;
  const offset = (params.page - 1) * params.limit;

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS total FROM documents d ${where}`)
    .bind(...binds)
    .first<{ total: number }>();

  const rows = await db
    .prepare(
      `SELECT d.id, d.public_id, d.event_id, e.title AS event_title, e.slug AS event_slug,
              d.participant_id, d.event_template_id, d.template_version_id,
              d.numbering_rule_id, d.document_type, d.document_number,
              d.verification_code, d.issuance_key, d.recipient_data_encrypted,
              d.current_revision_id, d.document_status, d.issued_at,
              d.revoked_at, d.revoked_reason,
              (SELECT COUNT(*) FROM document_revisions r WHERE r.document_id = d.id) AS revision_count,
              d.created_at, d.updated_at
       FROM documents d
       INNER JOIN events e ON e.id = d.event_id
       ${where}
       ORDER BY d.created_at DESC
       LIMIT ?${binds.length + 1} OFFSET ?${binds.length + 2}`,
    )
    .bind(...binds, params.limit, offset)
    .all<DocumentRow & { event_slug: string }>();

  return {
    rows: rows.results ?? [],
    total: Number(countRow?.total ?? 0),
  };
}

export async function findParticipantsByIdsForEvent(
  db: D1Database,
  eventId: string,
  participantIds: string[],
): Promise<Array<{ id: string; encrypted_data: string }>> {
  if (participantIds.length === 0) return [];
  const placeholders = participantIds.map((_, idx) => `?${idx + 2}`).join(', ');
  const res = await db
    .prepare(
      `SELECT id, encrypted_data FROM participants
       WHERE event_id = ?1 AND id IN (${placeholders})`,
    )
    .bind(eventId, ...participantIds)
    .all<{ id: string; encrypted_data: string }>();

  return res.results ?? [];
}
