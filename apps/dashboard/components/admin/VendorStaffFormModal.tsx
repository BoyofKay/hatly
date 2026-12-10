'use client';

import { useEffect, useState } from 'react';
import { VendorStaffMember, createVendorStaff } from '../../lib/api/admin-vendor-staff';
import { Vendor, VendorBranch, listVendorBranches } from '../../lib/api/admin-vendors';
import { apiClient } from '../../lib/api/client';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { Button, LabeledInput, LabeledSelect, Modal, useToast } from '../ui';

type StaffRole = 'VENDOR' | 'VENDOR_MANAGER';

/**
 * One form for adding and editing a store staff account (PD-028 forms review): name, sign-in phone, password, role, store and branch, in
 * that order. On Edit the password is not shown (use "Reset password" on the row) and the store is fixed: a person can be moved to another
 * branch of the same store only — another store needs a new account (the server refuses it too). Changing the phone, role or branch signs
 * the person out. Edit PATCHes `admin/vendor-staff/:id` with only what changed.
 */
export function VendorStaffFormModal({ member, vendors, onClose, onSaved }: {
  member?: VendorStaffMember;
  vendors: Vendor[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const { t } = useLang();
  const toast = useToast();
  const editing = !!member;
  const [fullName, setFullName] = useState(member?.fullName ?? '');
  const [phone, setPhone] = useState(member?.phone ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<StaffRole>(member?.role ?? 'VENDOR');
  const [vendorId, setVendorId] = useState(member?.vendorId ?? '');
  const [branchId, setBranchId] = useState(member?.vendorBranchId ?? '');
  const [branches, setBranches] = useState<VendorBranch[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!vendorId) { setBranches([]); return; }
    let live = true;
    listVendorBranches(vendorId).then((b) => { if (live) setBranches(b); }).catch(() => { if (live) setBranches([]); });
    return () => { live = false; };
  }, [vendorId]);

  const phoneOk = /^\+\d{8,15}$/.test(phone.trim());
  const ok = fullName.trim().length >= 2 && phoneOk && !!branchId && (editing || password.length >= 8);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!ok) return setError(!branchId ? t('Select a branch.', 'اختر فرعًا.') : !phoneOk ? t('Phone in international format, e.g. +201001234567', 'الهاتف بالصيغة الدولية مثل ‎+201001234567') : t('Fill in every required field.', 'املأ كل الحقول المطلوبة.'));
    setBusy(true);
    setError(null);
    try {
      if (member) {
        const body: Record<string, string> = {};
        if (fullName.trim() !== member.fullName) body.fullName = fullName.trim();
        if (phone.trim() !== member.phone) body.phone = phone.trim();
        if (role !== member.role) body.role = role;
        if (branchId !== member.vendorBranchId) body.vendorBranchId = branchId;
        if (Object.keys(body).length > 0) await apiClient.patch(`/admin/vendor-staff/${member.id}`, body);
        toast.push('success', t('Saved.', 'تم الحفظ.'));
      } else {
        const created = await createVendorStaff({ phone: phone.trim(), fullName: fullName.trim(), password, vendorBranchId: branchId, role });
        setPassword(''); // the password is never kept in state beyond this submission
        toast.push('success', t(`Staff account "${created.fullName}" created.`, `تم إنشاء حساب الموظف "${created.fullName}".`));
      }
      await onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, editing ? t('Could not save.', 'تعذّر الحفظ.') : t('Failed to create staff account.', 'تعذّر إنشاء حساب الموظف.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={editing ? t('Edit store staff member', 'تعديل موظف المتجر') : t('New staff account', 'حساب موظف جديد')}
      onClose={() => !busy && onClose()}
      footer={<>
        <Button onClick={onClose} disabled={busy}>{t('Cancel', 'إلغاء')}</Button>
        <Button variant="primary" type="submit" form="vs-form" loading={busy} disabled={!ok}>{editing ? t('Save', 'حفظ') : t('Create staff account', 'إنشاء الحساب')}</Button>
      </>}
    >
      <form id="vs-form" onSubmit={save} className="space-y-3">
        <LabeledInput label={t('Full name', 'الاسم الكامل')} required value={fullName} onChange={(e) => setFullName(e.target.value)} />
        <LabeledInput
          label={t('Phone (sign-in)', 'الهاتف (للدخول)')}
          required
          type="tel"
          dir="ltr"
          placeholder="+20..."
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          hint={editing ? t('Changing it signs the person out.', 'تغييره يُخرج الشخص من الحساب.') : t('International format, e.g. +201001234567', 'بالصيغة الدولية مثل ‎+201001234567')}
        />
        {editing ? (
          <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">{t('Password: use "Reset password" on the staff list to set a new one.', 'كلمة المرور: استخدم "إعادة تعيين كلمة المرور" في قائمة الموظفين لتعيين كلمة جديدة.')}</p>
        ) : (
          <LabeledInput label={t('Password', 'كلمة المرور')} required type="password" minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} hint={t('At least 8 characters. Used with the phone number to sign in to the dashboard — no OTP for staff accounts.', '8 أحرف على الأقل. تُستخدم مع رقم الهاتف لتسجيل الدخول — بدون رمز تحقق للموظفين.')} />
        )}
        <LabeledSelect label={t('Role', 'الدور')} value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
          <option value="VENDOR">{t('Operator — handles orders and stock', 'مشغّل — يدير الطلبات والمخزون')}</option>
          <option value="VENDOR_MANAGER">{t('Manager — also manages the branch and its team', 'مدير — يدير الفرع وفريقه أيضًا')}</option>
        </LabeledSelect>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <LabeledSelect label={t('Store', 'المتجر')} required value={vendorId} disabled={editing} onChange={(e) => { setVendorId(e.target.value); setBranchId(''); }}>
            <option value="">{t('Select a store...', 'اختر متجرًا...')}</option>
            {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            {editing && member && !vendors.some((v) => v.id === member.vendorId) && <option value={member.vendorId}>{member.vendorName}</option>}
          </LabeledSelect>
          <LabeledSelect label={t('Branch', 'الفرع')} required value={branchId} disabled={!vendorId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">{t('Select a branch...', 'اختر فرعًا...')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            {editing && member && !branches.some((b) => b.id === member.vendorBranchId) && <option value={member.vendorBranchId}>{member.vendorBranchName}</option>}
          </LabeledSelect>
        </div>
        {editing && <p className="text-xs text-gray-500">{t('The store cannot be changed; moving to another branch of this store signs the person out. For another store, create a new account.', 'لا يمكن تغيير المتجر؛ النقل لفرع آخر من نفس المتجر يُخرج الشخص من الحساب. لمتجر آخر أنشئ حسابًا جديدًا.')}</p>}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </form>
    </Modal>
  );
}
