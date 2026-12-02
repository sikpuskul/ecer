import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Ban,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Mail,
  Medal,
  RefreshCw,
  Upload,
  Users,
} from 'lucide-react';
import { DEFAULT_AWARD_CATEGORIES } from '@shared/schemas/awards';
import { formatJakartaDate } from '@shared/utils/jakarta-date';
import { ApiClientError } from '@/lib/api-client';
import {
  fetchNumberingRules,
  regenerateDocumentApi,
  revokeDocumentApi,
} from '@/features/certificates/api';
import { resendDocumentEmailApi } from '@/features/email/api';
import { fetchAdminEvents } from '@/features/events/api';
import { fetchAdminParticipants } from '@/features/public-dashboard/api';
import {
  bulkImportAwardsApi,
  createManualAwardApi,
  fetchAdminAwards,
  fetchAwardTemplateOptions,
  importAwardsFromParticipantsApi,
} from '../api';
import {
  downloadDynamicAwardExcelTemplate,
  parseAwardExcelFile,
  type ExcelAwardParseResult,
} from '../excel';

type IssueTab = 'manual' | 'excel' | 'participants';

export function AdminAwardsPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<IssueTab>('manual');
  const [selectedTemplateVersionId, setSelectedTemplateVersionId] = useState('');
  const [selectedRuleId, setSelectedRuleId] = useState('');
  const [selectedEventId, setSelectedEventId] = useState(''); // '' = Piagam Mandiri
  const [statusFilter, setStatusFilter] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Manual dynamic form state
  const [recipientName, setRecipientName] = useState('');
  const [awardCategory, setAwardCategory] = useState('');
  const [email, setEmail] = useState('');
  const [customValues, setCustomValues] = useState<Record<string, string>>({});

  // Excel bulk state
  const [excelFileName, setExcelFileName] = useState('');
  const [excelPreview, setExcelPreview] = useState<ExcelAwardParseResult | null>(null);

  // Participant import state
  const [selectedParticipantIds, setSelectedParticipantIds] = useState<string[]>([]);
  const [participantCategory, setParticipantCategory] = useState<string>(
    DEFAULT_AWARD_CATEGORIES[3],
  );
  const [participantNotes, setParticipantNotes] = useState('');

  const templatesQuery = useQuery({
    queryKey: ['admin', 'award-templates'],
    queryFn: fetchAwardTemplateOptions,
  });

  const rulesQuery = useQuery({
    queryKey: ['admin', 'numbering-rules'],
    queryFn: fetchNumberingRules,
  });

  const eventsQuery = useQuery({
    queryKey: ['admin', 'events-for-awards'],
    queryFn: () => fetchAdminEvents({ page: 1, limit: 100 }),
  });

  const awardsQuery = useQuery({
    queryKey: ['admin', 'awards', statusFilter],
    queryFn: () =>
      fetchAdminAwards({
        page: 1,
        limit: 30,
        status: statusFilter || undefined,
      }),
  });

  const selectedTemplate = useMemo(() => {
    const options = templatesQuery.data ?? [];
    if (!selectedTemplateVersionId && options.length > 0) return options[0]!;
    return options.find((o) => o.templateVersionId === selectedTemplateVersionId) ?? null;
  }, [templatesQuery.data, selectedTemplateVersionId]);

  const effectiveRuleId = useMemo(() => {
    const rules = rulesQuery.data ?? [];
    if (selectedRuleId) return selectedRuleId;
    const awardRule = rules.find((r) => r.documentType === 'award');
    return awardRule?.id ?? rules[0]?.id ?? '';
  }, [rulesQuery.data, selectedRuleId]);

  // Dynamic placeholders from the selected Google Docs template (excluding name/email which have dedicated fields)
  const extraDynamicFields = useMemo(() => {
    if (!selectedTemplate) return [];
    const dedicatedKeys = new Set(['nama', 'nama_lengkap', 'name', 'full_name', 'email']);
    return selectedTemplate.dynamicFields.filter(
      (f) => !dedicatedKeys.has(f.sourceKey.toLowerCase()),
    );
  }, [selectedTemplate]);

  const hasCategoryPlaceholder = useMemo(
    () =>
      extraDynamicFields.some((f) =>
        ['kategori_penghargaan', 'peran', 'kategori'].includes(f.sourceKey.toLowerCase()),
      ),
    [extraDynamicFields],
  );

  const participantsQuery = useQuery({
    queryKey: ['admin', 'award-participants', selectedEventId],
    queryFn: () =>
      fetchAdminParticipants({
        eventId: selectedEventId,
        page: 1,
        limit: 100,
      }),
    enabled: activeTab === 'participants' && Boolean(selectedEventId),
  });

  const manualMutation = useMutation({
    mutationFn: createManualAwardApi,
    onSuccess: (res) => {
      setFeedback({
        type: 'success',
        text: `Piagam berhasil diterbitkan dengan nomor ${res.documentNumber} dan masuk antrean PDF.`,
      });
      setRecipientName('');
      setEmail('');
      setCustomValues({});
      void queryClient.invalidateQueries({ queryKey: ['admin', 'awards'] });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Gagal menerbitkan piagam.',
      });
    },
  });

  const bulkMutation = useMutation({
    mutationFn: bulkImportAwardsApi,
    onSuccess: (res) => {
      setFeedback({
        type: 'success',
        text: `${res.issuedCount} piagam dari Excel berhasil diimport dan masuk antrean penerbitan PDF.`,
      });
      setExcelFileName('');
      setExcelPreview(null);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'awards'] });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Gagal melakukan bulk import piagam.',
      });
    },
  });

  const importParticipantsMutation = useMutation({
    mutationFn: importAwardsFromParticipantsApi,
    onSuccess: (res) => {
      setFeedback({
        type: 'success',
        text: `${res.issuedCount} piagam diterbitkan dari peserta terdaftar${res.skippedCount > 0 ? ` (${res.skippedCount} dilewati)` : ''}.`,
      });
      setSelectedParticipantIds([]);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'awards'] });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Gagal import piagam dari peserta.',
      });
    },
  });

  const regenMutation = useMutation({
    mutationFn: regenerateDocumentApi,
    onSuccess: () => {
      setFeedback({ type: 'success', text: 'Job regenerasi piagam berhasil dibuat.' });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'awards'] });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Gagal meregenerate piagam.',
      });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => revokeDocumentApi(id, reason),
    onSuccess: () => {
      setFeedback({ type: 'success', text: 'Piagam telah dicabut.' });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'awards'] });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Gagal mencabut piagam.',
      });
    },
  });

  const resendEmailMutation = useMutation({
    mutationFn: resendDocumentEmailApi,
    onSuccess: () => {
      setFeedback({ type: 'success', text: 'Email piagam dijadwalkan untuk dikirim.' });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Gagal mengirim email piagam.',
      });
    },
  });

  const handleManualSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTemplate || !effectiveRuleId) {
      setFeedback({
        type: 'error',
        text: 'Pilih Template Piagam dan Aturan Penomoran terlebih dahulu.',
      });
      return;
    }

    const mergedCategory =
      customValues.kategori_penghargaan ||
      customValues.peran ||
      customValues.kategori ||
      awardCategory ||
      selectedTemplate.templateName;

    manualMutation.mutate({
      templateVersionId: selectedTemplate.templateVersionId,
      numberingRuleId: effectiveRuleId,
      eventId: selectedEventId || null,
      recipientName: recipientName.trim(),
      awardCategory: mergedCategory.trim(),
      institution: (customValues.instansi || customValues.unit_kerja || '').trim(),
      email: email.trim(),
      notes: (customValues.keterangan || '').trim(),
      customFields: customValues,
    });
  };

  const handleExcelUpload = async (file: File | null) => {
    if (!file) return;
    setFeedback(null);
    setExcelFileName(file.name);
    try {
      const parsed = await parseAwardExcelFile(file);
      setExcelPreview(parsed);
    } catch {
      setExcelPreview({
        headers: [],
        rows: [],
        errors: [
          {
            line: 1,
            message:
              'Gagal membaca file Excel (.xlsx). Pastikan file valid dan tidak terproteksi password.',
          },
        ],
      });
    }
  };

  const handleDownloadExcelTemplate = async () => {
    if (!selectedTemplate) return;
    try {
      await downloadDynamicAwardExcelTemplate(
        selectedTemplate.templateName,
        selectedTemplate.dynamicFields,
      );
    } catch {
      setFeedback({ type: 'error', text: 'Gagal membuat file template Excel.' });
    }
  };

  const toggleParticipant = (id: string) => {
    setSelectedParticipantIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[var(--color-primary-forest)]">
          Manajemen Piagam Penghargaan
        </h1>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          Penerbitan piagam khusus administrator langsung dari template Google Docs tervalidasi —
          tanpa perlu membuat kegiatan publik. Form input &amp; template Excel (`.xlsx`) otomatis
          menyesuaikan seluruh placeholder pada template yang dipilih.
        </p>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border p-3.5 text-sm ${
            feedback.type === 'error'
              ? 'border-[var(--color-danger)]/20 bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
              : 'border-[var(--color-success)]/20 bg-[var(--color-success-bg)] text-[var(--color-success)]'
          }`}
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Issuance Panel */}
      <section className="rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-5">
        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'manual', label: 'Terbitkan Manual', icon: Medal },
              { id: 'excel', label: 'Import Excel (.xlsx)', icon: FileSpreadsheet },
              { id: 'participants', label: 'Import dari Peserta', icon: Users },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-md)] border px-3.5 text-xs font-semibold transition-colors ${
                  activeTab === tab.id
                    ? 'border-[var(--color-primary-green)] bg-[var(--color-accent-mint)]/50 text-[var(--color-primary-forest)]'
                    : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-canvas)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Core Selectors: Template Piagam + Aturan Penomoran + Kegiatan (Opsional) */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <div>
            <label
              htmlFor="awardTemplateSelect"
              className="block text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Template Piagam (Google Docs) <span className="text-[var(--color-danger)]">*</span>
            </label>
            {(templatesQuery.data ?? []).length === 0 ? (
              <p className="mt-1.5 rounded-[var(--radius-md)] border border-[var(--color-warning)]/25 bg-[var(--color-warning-bg)] p-2.5 text-xs text-[var(--color-warning)]">
                Belum ada template bertipe Piagam (award). Tambahkan di menu Template Docs.
              </p>
            ) : (
              <select
                id="awardTemplateSelect"
                value={selectedTemplate?.templateVersionId ?? ''}
                onChange={(e) => {
                  setSelectedTemplateVersionId(e.target.value);
                  setCustomValues({});
                  setExcelPreview(null);
                  setExcelFileName('');
                }}
                className="mt-1.5 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm"
              >
                {(templatesQuery.data ?? []).map((opt) => (
                  <option key={opt.templateVersionId} value={opt.templateVersionId}>
                    {opt.templateName} (v{opt.versionNumber} · {opt.dynamicFields.length}{' '}
                    placeholder)
                  </option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label
              htmlFor="awardRuleSelect"
              className="block text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Aturan Penomoran <span className="text-[var(--color-danger)]">*</span>
            </label>
            <select
              id="awardRuleSelect"
              value={effectiveRuleId}
              onChange={(e) => setSelectedRuleId(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm"
            >
              {(rulesQuery.data ?? []).length === 0 && (
                <option value="">Belum ada aturan penomoran</option>
              )}
              {(rulesQuery.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.formatPattern})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="awardEventSelect"
              className="block text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Tautkan Kegiatan{' '}
              <span className="text-[var(--color-text-secondary)]">(Opsional)</span>
            </label>
            <select
              id="awardEventSelect"
              value={selectedEventId}
              onChange={(e) => {
                setSelectedEventId(e.target.value);
                setSelectedParticipantIds([]);
              }}
              className="mt-1.5 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm"
            >
              <option value="">Piagam Mandiri (Tanpa Kegiatan)</option>
              {(eventsQuery.data?.items ?? []).map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title} ({ev.eventCode})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* TAB 1: DYNAMIC MANUAL FORM */}
        {activeTab === 'manual' && (
          <form onSubmit={handleManualSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="awardName" className="block text-xs font-semibold">
                Nama Penerima <span className="text-[var(--color-danger)]">*</span>
              </label>
              <input
                id="awardName"
                type="text"
                required
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                placeholder="dr. Budi Santoso"
                className="mt-1 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] px-3 text-sm"
              />
            </div>

            {!hasCategoryPlaceholder && (
              <div>
                <label htmlFor="awardCategory" className="block text-xs font-semibold">
                  Kategori Penghargaan / Peran
                </label>
                <input
                  id="awardCategory"
                  type="text"
                  list="award-category-suggestions"
                  value={awardCategory}
                  onChange={(e) => setAwardCategory(e.target.value)}
                  placeholder="Contoh: Narasumber / Kader Teladan"
                  className="mt-1 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] px-3 text-sm"
                />
              </div>
            )}

            <datalist id="award-category-suggestions">
              {DEFAULT_AWARD_CATEGORIES.map((cat) => (
                <option key={cat} value={cat} />
              ))}
            </datalist>

            {/* Dynamically rendered fields matching every custom placeholder in the template */}
            {extraDynamicFields.map((field) => (
              <div key={field.sourceKey}>
                <label
                  htmlFor={`dyn-${field.sourceKey}`}
                  className="block text-xs font-semibold text-[var(--color-text-primary)]"
                >
                  {field.label}{' '}
                  <span className="font-mono font-normal text-[var(--color-text-secondary)]">
                    ({`{{${field.key}}}`})
                  </span>
                </label>
                <input
                  id={`dyn-${field.sourceKey}`}
                  type="text"
                  list={
                    ['kategori_penghargaan', 'peran', 'kategori'].includes(
                      field.sourceKey.toLowerCase(),
                    )
                      ? 'award-category-suggestions'
                      : undefined
                  }
                  value={customValues[field.sourceKey] ?? ''}
                  onChange={(e) =>
                    setCustomValues((prev) => ({ ...prev, [field.sourceKey]: e.target.value }))
                  }
                  placeholder={`Masukkan ${field.label.toLowerCase()}`}
                  className="mt-1 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] px-3 text-sm"
                />
              </div>
            ))}

            <div>
              <label htmlFor="awardEmail" className="block text-xs font-semibold">
                Email Penerima (Opsional — untuk kirim otomatis)
              </label>
              <input
                id="awardEmail"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nama@email.com"
                className="mt-1 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] px-3 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={manualMutation.isPending || !selectedTemplate || !effectiveRuleId}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-primary-green)] px-5 text-sm font-semibold text-[var(--color-surface)] hover:bg-[var(--color-primary-forest)] disabled:opacity-50"
              >
                <Medal className="h-4 w-4" aria-hidden="true" />
                <span>{manualMutation.isPending ? 'Menerbitkan...' : 'Terbitkan Piagam'}</span>
              </button>
            </div>
          </form>
        )}

        {/* TAB 2: DYNAMIC EXCEL (.xlsx) IMPORT & TEMPLATE EXPORT */}
        {activeTab === 'excel' && (
          <div className="space-y-4">
            <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-4 space-y-3">
              <p className="text-xs text-[var(--color-text-secondary)]">
                Unduh template Excel yang kolomnya otomatis disesuaikan dengan seluruh placeholder
                pada template <strong>{selectedTemplate?.templateName ?? '-'}</strong>. Isi data
                (maks. 100 baris/batch) lalu unggah kembali.
              </p>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!selectedTemplate}
                  onClick={() => void handleDownloadExcelTemplate()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--color-primary-green)] bg-[var(--color-surface)] px-4 text-xs font-semibold text-[var(--color-primary-forest)] hover:bg-[var(--color-accent-mint)]/40 disabled:opacity-50"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Unduh Template Excel (.xlsx)</span>
                </button>

                <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-[var(--radius-md)] bg-[var(--color-primary-green)] px-4 text-xs font-semibold text-[var(--color-surface)] hover:bg-[var(--color-primary-forest)]">
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {excelFileName ? `File: ${excelFileName}` : 'Unggah File Excel (.xlsx)'}
                  </span>
                  <input
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className="hidden"
                    onChange={(e) => {
                      void handleExcelUpload(e.target.files?.[0] ?? null);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>

            {excelPreview && (
              <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-xs space-y-3">
                <p className="font-semibold text-[var(--color-primary-forest)]">
                  Pratinjau Excel: {excelPreview.rows.length} baris valid,{' '}
                  {excelPreview.errors.length} baris error
                </p>

                {excelPreview.errors.length > 0 && (
                  <ul className="list-disc pl-5 text-[var(--color-danger)] space-y-0.5">
                    {excelPreview.errors.slice(0, 8).map((err) => (
                      <li key={`${err.line}-${err.message}`}>
                        Baris {err.line}: {err.message}
                      </li>
                    ))}
                  </ul>
                )}

                {excelPreview.rows.length > 0 && (
                  <div className="max-h-56 overflow-auto rounded-[var(--radius-sm)] border border-[var(--color-border)]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[var(--color-canvas)] font-semibold">
                        <tr>
                          <th className="px-3 py-2">#</th>
                          {excelPreview.headers.map((h) => (
                            <th key={h} className="px-3 py-2 font-mono">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--color-border)]">
                        {excelPreview.rows.slice(0, 10).map((row, idx) => (
                          <tr key={`${row.recipientName}-${idx}`}>
                            <td className="px-3 py-1.5 text-[var(--color-text-secondary)]">
                              {idx + 1}
                            </td>
                            {excelPreview.headers.map((h) => (
                              <td key={h} className="px-3 py-1.5">
                                {row.customFields[h] ?? ''}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              disabled={
                bulkMutation.isPending ||
                !selectedTemplate ||
                !effectiveRuleId ||
                !excelPreview ||
                excelPreview.rows.length === 0 ||
                excelPreview.errors.length > 0
              }
              onClick={() => {
                if (!selectedTemplate || !effectiveRuleId || !excelPreview) return;
                bulkMutation.mutate({
                  templateVersionId: selectedTemplate.templateVersionId,
                  numberingRuleId: effectiveRuleId,
                  eventId: selectedEventId || null,
                  rows: excelPreview.rows,
                });
              }}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-primary-green)] px-5 text-sm font-semibold text-[var(--color-surface)] hover:bg-[var(--color-primary-forest)] disabled:opacity-50"
            >
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              <span>
                {bulkMutation.isPending
                  ? 'Mengimport...'
                  : `Import & Terbitkan (${excelPreview?.rows.length ?? 0} Baris)`}
              </span>
            </button>
          </div>
        )}

        {/* TAB 3: IMPORT FROM EVENT PARTICIPANTS */}
        {activeTab === 'participants' && (
          <div className="space-y-4">
            {!selectedEventId ? (
              <p className="rounded-[var(--radius-md)] border border-[var(--color-warning)]/25 bg-[var(--color-warning-bg)] p-3.5 text-xs text-[var(--color-warning)]">
                Pilih salah satu <strong>Kegiatan</strong> pada dropdown <em>Tautkan Kegiatan</em>{' '}
                di atas untuk menampilkan daftar peserta terdaftar.
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="partAwardCat" className="block text-xs font-semibold">
                      Kategori Penghargaan <span className="text-[var(--color-danger)]">*</span>
                    </label>
                    <input
                      id="partAwardCat"
                      type="text"
                      list="award-category-suggestions"
                      value={participantCategory}
                      onChange={(e) => setParticipantCategory(e.target.value)}
                      className="mt-1 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="partAwardNotes" className="block text-xs font-semibold">
                      Keterangan (Opsional)
                    </label>
                    <input
                      id="partAwardNotes"
                      type="text"
                      value={participantNotes}
                      onChange={(e) => setParticipantNotes(e.target.value)}
                      className="mt-1 min-h-[42px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] px-3 text-sm"
                    />
                  </div>
                </div>

                {participantsQuery.isPending ? (
                  <p className="text-xs text-[var(--color-text-secondary)]">
                    Memuat daftar peserta...
                  </p>
                ) : (participantsQuery.data?.items ?? []).length === 0 ? (
                  <p className="text-xs text-[var(--color-text-secondary)]">
                    Belum ada peserta terdaftar pada kegiatan ini.
                  </p>
                ) : (
                  <div className="max-h-60 divide-y divide-[var(--color-border)] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--color-border)]">
                    {(participantsQuery.data?.items ?? []).map((p) => {
                      const displayName = String(
                        p.data.nama_lengkap ?? p.data.nama ?? p.id.slice(0, 8),
                      );
                      const checked = selectedParticipantIds.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-xs hover:bg-[var(--color-canvas)]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleParticipant(p.id)}
                            className="h-4 w-4 accent-[var(--color-primary-green)]"
                          />
                          <span className="font-semibold text-[var(--color-text-primary)]">
                            {displayName}
                          </span>
                          <span className="text-[var(--color-text-secondary)]">
                            ({p.submissionStatus})
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  disabled={
                    importParticipantsMutation.isPending ||
                    !selectedTemplate ||
                    !effectiveRuleId ||
                    selectedParticipantIds.length === 0 ||
                    !participantCategory.trim()
                  }
                  onClick={() => {
                    if (!selectedTemplate || !effectiveRuleId || !selectedEventId) return;
                    importParticipantsMutation.mutate({
                      eventId: selectedEventId,
                      templateVersionId: selectedTemplate.templateVersionId,
                      numberingRuleId: effectiveRuleId,
                      participantIds: selectedParticipantIds,
                      awardCategory: participantCategory.trim(),
                      notes: participantNotes.trim(),
                      customFields: {},
                    });
                  }}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-primary-green)] px-5 text-sm font-semibold text-[var(--color-surface)] hover:bg-[var(--color-primary-forest)] disabled:opacity-50"
                >
                  <Users className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {importParticipantsMutation.isPending
                      ? 'Menerbitkan...'
                      : `Terbitkan untuk ${selectedParticipantIds.length} Peserta`}
                  </span>
                </button>
              </>
            )}
          </div>
        )}
      </section>

      {/* Issued Awards List */}
      <section className="rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-bold text-[var(--color-primary-forest)]">
            Daftar Piagam Terbit
          </h2>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter status piagam"
            className="min-h-[40px] rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs"
          >
            <option value="">Semua Status</option>
            <option value="ready">Ready</option>
            <option value="queued">Queued</option>
            <option value="processing">Processing</option>
            <option value="failed">Failed</option>
            <option value="revoked">Revoked</option>
          </select>
        </div>

        {awardsQuery.isPending ? (
          <p className="text-sm text-[var(--color-text-secondary)]">Memuat daftar piagam...</p>
        ) : (awardsQuery.data?.items ?? []).length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">
            Belum ada piagam penghargaan yang diterbitkan.
          </p>
        ) : (
          <div className="divide-y divide-[var(--color-border)]">
            {(awardsQuery.data?.items ?? []).map((award) => (
              <div
                key={award.id}
                className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold">{award.recipientName}</p>
                    <span className="rounded-full bg-[var(--color-accent-mint)] px-2.5 py-0.5 text-xs font-semibold text-[var(--color-primary-forest)]">
                      {award.awardCategory}
                    </span>
                    <span className="rounded-full bg-[var(--color-canvas)] px-2.5 py-0.5 font-mono text-xs">
                      {award.documentNumber}
                    </span>
                    <span className="text-xs text-[var(--color-text-secondary)]">
                      {award.documentStatus} · rev {award.revisionCount}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                    {award.eventTitle}
                    {award.institution ? ` · ${award.institution}` : ''} · Terbit:{' '}
                    {formatJakartaDate(award.issuedAt, true)}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <a
                    href={`/verifikasi/${encodeURIComponent(award.verificationCode)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-md)] border border-[var(--color-border)] px-2.5 text-xs font-semibold hover:bg-[var(--color-canvas)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>QR</span>
                  </a>

                  {award.documentStatus === 'ready' && (
                    <>
                      <a
                        href={`/api/v1/admin/documents/${encodeURIComponent(award.id)}/download`}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-md)] bg-[var(--color-primary-green)] px-3 text-xs font-semibold text-[var(--color-surface)] hover:bg-[var(--color-primary-forest)]"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>PDF</span>
                      </a>
                      <button
                        type="button"
                        disabled={resendEmailMutation.isPending}
                        onClick={() => resendEmailMutation.mutate(award.id)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-md)] border border-[var(--color-border)] px-2.5 text-xs font-semibold hover:bg-[var(--color-canvas)]"
                      >
                        <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Email</span>
                      </button>
                    </>
                  )}

                  {award.documentStatus !== 'revoked' && (
                    <>
                      <button
                        type="button"
                        disabled={regenMutation.isPending}
                        onClick={() => regenMutation.mutate(award.id)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-md)] border border-[var(--color-border)] px-2.5 text-xs font-semibold hover:bg-[var(--color-canvas)]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Regen</span>
                      </button>
                      <button
                        type="button"
                        disabled={revokeMutation.isPending}
                        onClick={() => {
                          const reason = window.prompt(
                            `Masukkan alasan pencabutan piagam ${award.documentNumber} (min. 5 karakter):`,
                          );
                          if (reason && reason.trim().length >= 5) {
                            revokeMutation.mutate({ id: award.id, reason: reason.trim() });
                          }
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-md)] border border-[var(--color-border)] px-2.5 text-xs font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)]"
                      >
                        <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cabut</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
