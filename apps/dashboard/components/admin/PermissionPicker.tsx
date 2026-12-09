'use client';

import { groupPermissions } from '../../lib/admin/permission-catalog';
import { useLang } from '../../lib/ui/lang';

/**
 * The one permission checklist (PD-028 review): grouped, in the screen's language, a short description under each name, and
 * "select group". Used by the staff permissions dialog and the role-template editor so both always offer the same thing.
 */
export function PermissionPicker({ codes, selected, onChange }: { codes: readonly string[]; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  const { t } = useLang();
  const flip = (list: string[], on: boolean) => {
    const n = new Set(selected);
    for (const c of list) if (on) n.add(c); else n.delete(c);
    onChange(n);
  };
  return (
    <div className="max-h-[60vh] space-y-3 overflow-y-auto pe-1" data-testid="permission-groups">
      {groupPermissions(codes).map((g) => {
        const all = g.items.every((i) => selected.has(i.code));
        return (
          <fieldset key={g.key} className="rounded-lg border border-gray-200 p-2">
            <legend className="flex items-center gap-2 px-1 text-sm font-semibold text-gray-900">
              {t(...g.title)}
              <span className="text-xs font-normal text-gray-500">({g.items.filter((i) => selected.has(i.code)).length}/{g.items.length})</span>
              <button type="button" className="text-xs font-normal text-hatly-orange underline" onClick={() => flip(g.items.map((i) => i.code), !all)}>
                {all ? t('Clear group', 'إلغاء المجموعة') : t('Select group', 'تحديد المجموعة')}
              </button>
            </legend>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {g.items.map((i) => (
                <label key={i.code} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-gray-50" title={i.code}>
                  <input type="checkbox" className="mt-1" checked={selected.has(i.code)} onChange={() => flip([i.code], !selected.has(i.code))} />
                  <span>
                    <span className="block text-sm font-medium text-gray-800">{t(...i.name)}</span>
                    {i.description[0] && <span className="block text-xs text-gray-500">{t(...i.description)}</span>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

/** Permission codes as their plain names, in the screen's language. */
export function PermissionNames({ codes }: { codes: readonly string[] }) {
  const { t } = useLang();
  return (
    <span className="flex flex-wrap gap-1">
      {groupPermissions(codes).flatMap((g) => g.items).map((i) => <span key={i.code} title={i.code} className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-700">{t(...i.name)}</span>)}
    </span>
  );
}
