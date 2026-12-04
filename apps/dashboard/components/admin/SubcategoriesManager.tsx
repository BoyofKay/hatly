'use client';

import { useState } from 'react';
import { Badge, Button, LabeledInput, Modal, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { SimpleEditModal } from './SimpleEditModal';
import { DeleteRecordButton } from './DeleteRecordButton';

interface Subcategory { id: string; sectorId: string; name: string; nameAr: string | null; sortOrder: number; isActive: boolean }

/**
 * Owner decision 2026-12-02 ("everything customers see must be manageable"): a section's subcategories — the filter row customers see
 * under a section — are created, edited, switched on/off and deleted here. Stores are put into them on each store's page.
 */
export function SubcategoriesManager({ sector, onClose }: { sector: { id: string; name: string; nameAr?: string | null }; onClose: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const list = useApi<Subcategory[]>('/admin/subcategories', { sectorId: sector.id });
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [editing, setEditing] = useState<Subcategory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = [...(list.data ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

  const run = async (fn: () => Promise<unknown>, ok: [string, string]) => {
    setBusy(true); setError(null);
    try { await fn(); toast.push('success', t(ok[0], ok[1])); list.reload(); }
    catch (e) { setError(apiErrorMessage(e, t('The change was refused.', 'لم يتم قبول التغيير.'))); }
    finally { setBusy(false); }
  };

  return (
    <Modal open wide title={t(`Subcategories — ${sector.name}`, `الأقسام الفرعية — ${sector.nameAr || sector.name}`)} onClose={onClose}>
      <p className="mb-3 text-xs text-gray-500">{t('Customers see active subcategories as filters under this section. Put stores into them from each store’s page (Section).', 'يرى العملاء الأقسام الفرعية النشطة كفلاتر داخل هذا القسم. أضف المتاجر إليها من صفحة كل متجر (القسم).')}</p>
      <ul className="divide-y rounded border" data-testid="subcategory-list">
        {!list.loading && rows.length === 0 && <li className="px-3 py-2 text-sm text-gray-500">{t('No subcategories yet.', 'لا توجد أقسام فرعية بعد.')}</li>}
        {rows.map((s) => (
          <li key={s.id} data-testid={`subcategory-${s.id}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span>{s.name}{s.nameAr ? <bdi dir="rtl" className="ms-2 text-gray-500">{s.nameAr}</bdi> : null} <span className="ms-2 text-xs text-gray-400">#{s.sortOrder}</span></span>
            <span className="flex items-center gap-2">
              <Badge tone={s.isActive ? 'green' : 'gray'}>{s.isActive ? t('Active', 'نشط') : t('Inactive', 'غير نشط')}</Badge>
              <Button size="sm" disabled={busy} onClick={() => run(() => send('patch', `/admin/subcategories/${s.id}/${s.isActive ? 'deactivate' : 'activate'}`), s.isActive ? ['Switched off.', 'تم الإيقاف.'] : ['Switched on.', 'تم التفعيل.'])}>{s.isActive ? t('Deactivate', 'إيقاف') : t('Activate', 'تفعيل')}</Button>
              <Button size="sm" onClick={() => setEditing(s)}>{t('Edit', 'تعديل')}</Button>
              <DeleteRecordButton path={`/admin/subcategories/${s.id}`} name={s.name} what={['Subcategory', 'القسم الفرعي']} consequence={['Stores in it stay in the section; they are only removed from this filter.', 'تبقى المتاجر في القسم؛ تُزال فقط من هذا الفلتر.']} onDeleted={() => list.reload()} />
            </span>
          </li>
        ))}
      </ul>
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || !nameAr.trim()) { setError(t('Enter the English and Arabic names.', 'أدخل الاسم بالإنجليزية والعربية.')); return; }
          void run(async () => { await send('post', '/admin/subcategories', { sectorId: sector.id, name: name.trim(), nameAr: nameAr.trim(), sortOrder: rows.length + 1 }); setName(''); setNameAr(''); }, ['Subcategory added.', 'تمت إضافة القسم الفرعي.']);
        }}
      >
        <LabeledInput label={t('Name (English)', 'الاسم (إنجليزي)')} value={name} onChange={(e) => setName(e.target.value)} />
        <LabeledInput label={t('Name (Arabic)', 'الاسم (عربي)')} dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        <Button type="submit" variant="primary" loading={busy}>{t('Add', 'إضافة')}</Button>
      </form>
      {error && <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {editing && (
        <SimpleEditModal
          title={['Edit subcategory', 'تعديل القسم الفرعي']}
          path={`/admin/subcategories/${editing.id}`}
          initial={editing as unknown as Record<string, unknown>}
          fields={[
            { key: 'name', label: ['Name (English)', 'الاسم (إنجليزي)'], required: true },
            { key: 'nameAr', label: ['Name (Arabic)', 'الاسم (عربي)'], dir: 'rtl' },
            { key: 'sortOrder', label: ['Display order (lowest first)', 'ترتيب العرض (الأقل أولًا)'], kind: 'int' },
          ]}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); list.reload(); }}
        />
      )}
    </Modal>
  );
}
