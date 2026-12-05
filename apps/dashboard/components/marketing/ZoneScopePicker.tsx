'use client';

import { useMemo, useState } from 'react';
import { useApi } from '../../lib/ui/api';
import { useLang } from '../../lib/ui/lang';

export type ZoneRef = { serviceAreaId: string; zoneNameAr: string };
type Village = { id: string; serviceAreaId: string; zoneName: string | null; zoneNameAr: string | null; name: string; nameAr: string };

/**
 * PD-024 (owner 2026-12-05): limit a discount / voucher to delivery zones — whole zones (every village in them, also ones added later)
 * and / or single villages. Nothing chosen = every zone. A village inside a chosen whole zone is already included.
 */
export function ZoneScopePicker({ zones, zoneIds, onChange }: { zones: ZoneRef[]; zoneIds: string[]; onChange: (zones: ZoneRef[], zoneIds: string[]) => void }) {
  const { t, locale: lang } = useLang();
  const list = useApi<Village[]>('/admin/delivery-zones');
  const groups = useMemo(() => {
    const m = new Map<string, { ref: ZoneRef; title: string; villages: Village[] }>();
    for (const v of list.data ?? []) {
      if (!v.zoneNameAr) continue; // an unclassified village can still be chosen below its own name
      const key = `${v.serviceAreaId}|${v.zoneNameAr}`;
      if (!m.has(key)) m.set(key, { ref: { serviceAreaId: v.serviceAreaId, zoneNameAr: v.zoneNameAr }, title: lang === 'ar' ? v.zoneNameAr : v.zoneName || v.zoneNameAr, villages: [] });
      m.get(key)!.villages.push(v);
    }
    return [...m.values()];
  }, [list.data, lang]);
  const isWhole = (r: ZoneRef) => zones.some((z) => z.serviceAreaId === r.serviceAreaId && z.zoneNameAr === r.zoneNameAr);
  const none = zones.length === 0 && zoneIds.length === 0;
  // Owner UAT 2026-12-05: the zone list stays hidden until "only some delivery zones" is ticked (already ticked when some are chosen).
  const [limited, setLimited] = useState(!none);

  return (
    <div className="sm:col-span-2" data-testid="promo-zones">
      <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
        <input
          type="checkbox"
          checked={limited}
          data-testid="promo-zones-limit"
          onChange={(e) => {
            setLimited(e.target.checked);
            if (!e.target.checked) onChange([], []); // unticked = every zone again
          }}
        />
        {t('Only for some delivery zones', 'لمناطق توصيل محددة فقط')}
      </label>
      {!limited && <p className="ms-6 mt-0.5 text-xs text-gray-500">{t('Every delivery zone.', 'كل مناطق التوصيل.')}</p>}
      {limited && (<>
      <p className="mb-1 mt-1 text-xs text-gray-500">
        {none
          ? t('Tick a whole zone or single villages.', 'اختر منطقة كاملة أو قرى بعينها.')
          : t('Only for delivery addresses in the ticked zones / villages (not for pickup).', 'فقط لعناوين التوصيل في المناطق / القرى المختارة (لا ينطبق على الاستلام).')}
      </p>
      <div className="max-h-56 overflow-y-auto rounded-lg border border-gray-200 p-2">
        {list.loading && <p className="text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>}
        {groups.map((g) => {
          const whole = isWhole(g.ref);
          return (
            <div key={`${g.ref.serviceAreaId}|${g.ref.zoneNameAr}`} className="py-1">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={whole}
                  onChange={(e) =>
                    onChange(
                      e.target.checked ? [...zones, g.ref] : zones.filter((z) => !(z.serviceAreaId === g.ref.serviceAreaId && z.zoneNameAr === g.ref.zoneNameAr)),
                      // villages of a whole zone are included already
                      e.target.checked ? zoneIds.filter((id) => !g.villages.some((v) => v.id === id)) : zoneIds,
                    )
                  }
                />
                <bdi>{g.title}</bdi> <span className="text-xs font-normal text-gray-500">{t('(whole zone)', '(المنطقة كاملة)')}</span>
              </label>
              <div className="ms-6">
                {g.villages.map((v) => (
                  <label key={v.id} className="flex items-center gap-2 py-0.5 text-sm">
                    <input
                      type="checkbox"
                      disabled={whole}
                      checked={whole || zoneIds.includes(v.id)}
                      onChange={(e) => onChange(zones, e.target.checked ? [...zoneIds, v.id] : zoneIds.filter((x) => x !== v.id))}
                    />
                    <bdi>{lang === 'ar' ? v.nameAr : v.name}</bdi>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      </>)}
    </div>
  );
}
