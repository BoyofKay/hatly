'use client';

import { useState } from 'react';
import { AdminSector, createSector, setSectorActive } from '../../lib/api/admin-sectors';
import { apiClient } from '../../lib/api/client';
import { apiErrorMessage } from '../../lib/api/errors';
import { localizeAdminFormMessage } from '../../lib/admin/form-messages';
import { EMPTY_SECTOR_FORM, SectorFormState, buildCreateSectorBody, buildUpdateSectorBody, suggestSlug } from '../../lib/sectors/sector-form';
import { useLang } from '../../lib/ui/lang';
import { Button, LabeledInput, Modal, useToast } from '../ui';

/**
 * One form for adding and editing a sector (PD-028 forms review): English name, Arabic name, slug, display order, shown on Home. On Edit the
 * slug is shown but fixed (the server never changes it — apps may refer to it); names and order are PATCHed, and "shown on Home" uses the
 * activate / deactivate endpoints, only when it changed.
 */
export function SectorFormModal({ sector, onClose, onSaved }: { sector?: AdminSector; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { t } = useLang();
  const toast = useToast();
  const editing = !!sector;
  const [form, setForm] = useState<SectorFormState>(() => sector
    ? { name: sector.name, nameAr: sector.nameAr ?? '', slug: sector.slug, sortOrder: String(sector.sortOrder ?? 0), active: sector.isActive }
    : EMPTY_SECTOR_FORM);
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (sector) {
      const v = buildUpdateSectorBody(form, sector);
      if (!v.ok) return setError(localizeAdminFormMessage(v.error, t));
      setBusy(true);
      try {
        if (Object.keys(v.body).length > 0) await apiClient.patch(`/admin/sectors/${sector.id}`, v.body);
        if (form.active !== sector.isActive) await setSectorActive(sector.id, form.active);
        toast.push('success', t('Sector saved.', 'تم حفظ القطاع.'));
        await onSaved();
      } catch (err) {
        setError(apiErrorMessage(err, t('Could not save the sector.', 'تعذّر حفظ القطاع.')));
      } finally {
        setBusy(false);
      }
      return;
    }
    const v = buildCreateSectorBody(form);
    if (!v.ok) return setError(localizeAdminFormMessage(v.error, t));
    setBusy(true);
    try {
      await createSector(v.body);
      toast.push('success', t('Sector created.', 'تم إنشاء القطاع.'));
      await onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, t('Failed to create the sector.', 'تعذّر إنشاء القطاع.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={editing ? t('Edit sector', 'تعديل القطاع') : t('New sector', 'قطاع جديد')}
      onClose={() => !busy && onClose()}
      footer={<>
        <Button onClick={onClose} disabled={busy}>{t('Cancel', 'إلغاء')}</Button>
        <Button variant="primary" type="submit" form="sector-form" loading={busy}>{editing ? t('Save', 'حفظ') : t('Create sector', 'إنشاء قطاع')}</Button>
      </>}
    >
      <form id="sector-form" data-testid="sector-form" onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <LabeledInput data-testid="sector-name" label={t('Name (EN)', 'الاسم بالإنجليزية')} required dir="ltr" value={form.name} placeholder="Restaurants" onChange={(e) => { const name = e.target.value; setForm((f) => ({ ...f, name, slug: editing || slugTouched ? f.slug : suggestSlug(name) })); }} />
          <LabeledInput data-testid="sector-name-ar" label={t('Name (AR)', 'الاسم بالعربية')} required dir="rtl" value={form.nameAr} placeholder="مطاعم" onChange={(e) => setForm((f) => ({ ...f, nameAr: e.target.value }))} />
          <LabeledInput
            data-testid="sector-slug"
            label={t('Slug (lowercase, hyphens)', 'المعرّف النصي (حروف إنجليزية صغيرة وشرطات)')}
            dir="ltr"
            value={form.slug}
            placeholder="restaurants"
            disabled={editing}
            hint={editing ? t('Fixed after creation: the apps refer to it.', 'ثابت بعد الإنشاء: التطبيقات تعتمد عليه.') : undefined}
            onChange={(e) => { setSlugTouched(true); setForm((f) => ({ ...f, slug: e.target.value })); }}
          />
          <LabeledInput data-testid="sector-order" label={t('Display order (lowest first)', 'ترتيب العرض (الأقل أولًا)')} inputMode="numeric" dir="ltr" value={form.sortOrder} onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))} />
        </div>
        <label className="flex min-h-[44px] items-center gap-2 text-sm">
          <input data-testid="sector-active" type="checkbox" checked={form.active} onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))} />
          <span>{t("Show on customers' Home (leave off until stores are assigned to it)", 'إظهار القطاع في الرئيسية للعملاء (اتركه غير مفعّل حتى تعيين المتاجر إليه)')}</span>
        </label>
        {error && <p data-testid="sector-form-error" role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </form>
    </Modal>
  );
}
