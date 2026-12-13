'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLang } from '../../lib/ui/lang';

export type SearchableOption = { value: string; label: string; /** extra words matched by the search but not shown (e.g. the other language's name). */ keywords?: string };

/** Arabic search is forgiving: alef / taa marbuta / alef maqsura forms and diacritics are folded, case is ignored. */
function fold(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

/**
 * Owner 2026-12-13: a dropdown you can type into to filter a long list (stores, neighbourhoods). Works with the keyboard (↑ ↓ Enter Esc), in Arabic
 * (RTL) and English (LTR). `value` is the chosen option's value, '' when none; `emptyLabel` is shown for '' and offered as the first choice when
 * `allowEmpty`.
 */
export function SearchableSelect({
  value, onChange, options, placeholder, emptyLabel, allowEmpty = false, disabled, className = '', testId, ariaLabel,
}: {
  value: string; onChange: (value: string) => void; options: SearchableOption[]; placeholder?: string; emptyLabel?: string; allowEmpty?: boolean;
  disabled?: boolean; className?: string; testId?: string; ariaLabel?: string;
}) {
  const { t } = useLang();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = options.find((o) => o.value === value) ?? null;
  const shown = useMemo(() => {
    const q = fold(query);
    const matches = q ? options.filter((o) => fold(`${o.label} ${o.keywords ?? ''}`).includes(q)) : options;
    return allowEmpty && !q ? [{ value: '', label: emptyLabel ?? '—' }, ...matches] : matches;
  }, [options, query, allowEmpty, emptyLabel]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) { setOpen(false); setQuery(''); } };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => { setActive(0); }, [query, open]);

  const choose = (v: string) => { onChange(v); setOpen(false); setQuery(''); inputRef.current?.blur(); };

  return (
    <div ref={root} className="relative" data-testid={testId}>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
        disabled={disabled}
        autoComplete="off"
        value={open ? query : selected?.label ?? (value === '' && emptyLabel && allowEmpty ? emptyLabel : '')}
        placeholder={open ? (selected?.label ?? placeholder) : placeholder}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, Math.max(shown.length - 1, 0))); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
          else if (e.key === 'Enter') { if (open && shown[active]) { e.preventDefault(); choose(shown[active].value); } }
          else if (e.key === 'Escape') { if (open) { e.stopPropagation(); setOpen(false); setQuery(''); } }
          else if (e.key === 'Tab') { setOpen(false); setQuery(''); }
        }}
        className={`${className} pe-8`}
        data-testid={testId ? `${testId}-input` : undefined}
      />
      <svg viewBox="0 0 20 20" className="pointer-events-none absolute end-2.5 top-1/2 mt-0.5 h-4 w-4 -translate-y-1/2 text-gray-400" fill="currentColor" aria-hidden>
        <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4z" />
      </svg>
      {open && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-gray-200 bg-white py-1 text-sm shadow-lg">
          {shown.length === 0 ? (
            <li className="px-3 py-2 text-gray-500">{t('No match.', 'لا توجد نتائج.')}</li>
          ) : (
            shown.map((o, i) => (
              <li
                key={o.value || '__empty'}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={o.value === value}
                onMouseDown={(e) => { e.preventDefault(); choose(o.value); }}
                onMouseEnter={() => setActive(i)}
                className={`cursor-pointer px-3 py-2 ${i === active ? 'bg-orange-50' : ''} ${o.value === value ? 'font-semibold text-hatly-orangeDark' : ''} ${o.value === '' ? 'text-gray-500' : ''}`}
                data-testid={testId ? `${testId}-option` : undefined}
              >
                <bdi>{o.label}</bdi>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
