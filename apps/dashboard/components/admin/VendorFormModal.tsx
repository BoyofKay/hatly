'use client';

import { useState } from 'react';
import { createVendor, updateVendor, type Vendor } from '../../lib/api/admin-vendors';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { Button, LabeledInput, Modal, useToast } from '../ui';

/**
 * One form for adding and editing a store (PD-028 forms review): English and Arabic name. Add POSTs `admin/vendors` (a new store always
 * starts inactive — the server decides that); Edit PATCHes `admin/vendors/:id` with only what changed. The logo and banner are uploaded
 * on the store page (owner 2026-12-10: no logo address field).
 */
export function VendorFormModal({ vendor, onClose, onSaved }: { vendor?: Vendor; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { t } = useLang();
  const toast = useToast();
  const editing = !!vendor;
  const [name, setName] = useState(vendor?.name ?? '');
  const [nameAr, setNameAr] = useState(vendor?.nameAr ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = name.trim().length > 0 && nameAr.trim().length > 0;

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    if (busy || !ok) return;
    setBusy(true);
    setError(null);
    try {
      if (vendor) {
        const body: { name?: string; nameAr?: string } = {};
        if (name.trim() !== vendor.name) body.name = name.trim();
        if (nameAr.trim() !== (vendor.nameAr ?? '')) body.nameAr = nameAr.trim();
        if (Object.keys(body).length > 0) await updateVendor(vendor.id, body);
        toast.push('success', t('Store saved.', 'تم حفظ المتجر.'));
      } else {
        await createVendor({ name: name.trim(), nameAr: nameAr.trim() });
        toast.push('success', t('Store created. It stays inactive until you activate it.', 'تم إنشاء المتجر. يبقى غير مفعّل حتى تفعّله.'));
      }
      await onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, editing ? t('Could not save the store.', 'تعذّر حفظ المتجر.') : t('Failed to create the store.', 'تعذّر إنشاء المتجر.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={editing ? t('Edit store', 'تعديل المتجر') : t('New store', 'متجر جديد')}
      onClose={() => !busy && onClose()}
      footer={<>
        <Button onClick={onClose} disabled={busy}>{t('Cancel', 'إلغاء')}</Button>
        <Button variant="primary" type="submit" form="vendor-form" loading={busy} disabled={!ok}>{editing ? t('Save', 'حفظ') : t('Create store', 'إنشاء المتجر')}</Button>
      </>}
    >
      <form id="vendor-form" onSubmit={save} className="space-y-3">
        <LabeledInput label={t('Name (English)', 'الاسم (بالإنجليزية)')} required dir="ltr" value={name} onChange={(e) => setName(e.target.value)} />
        <LabeledInput label={t('Name (Arabic)', 'الاسم (بالعربية)')} required dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        <p className="text-xs text-gray-500">{editing
          ? t('To change the logo or banner, open the store page.', 'لتغيير الشعار أو البانر افتح صفحة المتجر.')
          : t('The new store starts inactive until you activate it. Upload its logo and banner from the store page after creating it.', 'يبدأ المتجر الجديد غير مفعّل حتى تفعّله. ارفع الشعار والبانر من صفحة المتجر بعد إنشائه.')}</p>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </form>
    </Modal>
  );
}
