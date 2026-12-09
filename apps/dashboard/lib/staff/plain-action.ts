/**
 * Plain wording for a recorded admin or store action. "PATCH /api/v1/admin/vendors/:id/branches/:branchId" → "Changed: vendors ›
 * branches" — the audit log keeps the exact route in its details.
 */
export function plainAction(action: string, t: (en: string, ar: string) => string): string {
  const m = /^(POST|PUT|PATCH|DELETE) (\S+)$/.exec(action ?? '');
  if (!m) return action;
  const verb = { POST: t('Did', 'نفّذ'), PUT: t('Changed', 'عدّل'), PATCH: t('Changed', 'عدّل'), DELETE: t('Deleted', 'حذف') }[m[1] as 'POST'];
  const words = m[2].split('/').filter((x) => x && x !== 'admin' && x !== 'vendor' && x !== 'api' && x !== 'v1' && !x.startsWith(':')).map((x) => x.replace(/-/g, ' '));
  return `${verb}: ${words.join(' › ')}`;
}

/** "is_available" → "is available". */
export function plainField(field: string): string {
  return field.replace(/_/g, ' ');
}
