'use client';

import { useEffect, useState } from 'react';
import { Button, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

/** Owner decision 2026-12-02: which subcategories (filters under the store's section) this store is listed in — editable here. */
export function BranchSubcategories({ branchId, sectorId }: { branchId: string; sectorId: string | null | undefined }) {
  const { t } = useLang();
  const toast = useToast();
  const subs = useApi<Array<{ id: string; name: string; nameAr: string | null; isActive: boolean }>>(sectorId ? '/admin/subcategories' : null, { sectorId: sectorId ?? '' });
  const current = useApi<{ subcategoryIds: string[] }>(sectorId ? `/admin/vendor-branches/${branchId}/subcategories` : null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (current.data) setPicked(current.data.subcategoryIds); }, [current.data]);
  if (!sectorId || !subs.data || subs.data.length === 0) return null;
  const changed = [...picked].sort().join() !== [...(current.data?.subcategoryIds ?? [])].sort().join();
  return (
    <div className="mt-3" data-testid="branch-subcategories">
      <p className="text-sm font-medium text-gray-700">{t('Subcategories (filters customers can use)', 'الأقسام الفرعية (فلاتر يستخدمها العملاء)')}</p>
      <div className="mt-1 flex flex-wrap gap-3 text-sm">
        {subs.data.map((s) => (
          <label key={s.id} className="flex items-center gap-1.5">
            <input type="checkbox" checked={picked.includes(s.id)} onChange={() => setPicked((p) => (p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id]))} />
            {s.name}{s.nameAr ? <bdi dir="rtl" className="text-gray-500"> · {s.nameAr}</bdi> : null}{!s.isActive && <span className="text-xs text-gray-400"> ({t('off', 'موقوف')})</span>}
          </label>
        ))}
      </div>
      <Button
        size="sm"
        className="mt-2"
        disabled={!changed}
        loading={busy}
        onClick={async () => {
          setBusy(true); setError(null);
          try { await send('patch', `/admin/vendor-branches/${branchId}/subcategories`, { subcategoryIds: picked }); toast.push('success', t('Saved.', 'تم الحفظ.')); current.reload(); }
          catch (e) { setError(apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.'))); }
          finally { setBusy(false); }
        }}
      >{t('Save subcategories', 'حفظ الأقسام الفرعية')}</Button>
      {error && <p role="alert" className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
  );
}
