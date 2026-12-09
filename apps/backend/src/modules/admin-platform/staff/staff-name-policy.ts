/**
 * PD-028 A (owner decision 2026-12-09, corrected the same day): every Hatly staff action keeps recording the exact person, but the
 * person's NAME is shown only "downwards" inside the admin panel:
 *  - the Super Admin sees every staff member's name;
 *  - a staff member sees the names of staff at LOWER levels (Admin > Ops supervisor > Ops team), and their own;
 *  - anyone else — a colleague of the same or a higher level, a store, a driver, a customer — sees "Hatly".
 * A staff action therefore reads "Hatly – <name>" or "Hatly"; the API sends that text ready to show.
 * Names of people who are not Hatly staff (store staff, drivers, customers) are not affected.
 *
 * One function so every screen applies the same rule; it costs one small query per response (the actors on that page).
 */

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;

export const STAFF_RANK = { SUPER_ADMIN: 4, ADMIN: 3, OPS_SUPERVISOR: 2, OPS_TEAM: 1 } as const;

export interface NameViewer {
  id: string;
  role: string;
}

const STAFF_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);

/** What a staff action shows when the name is hidden. Screens in Arabic show it as "هاتلي". */
export const HATLY_LABEL = 'Hatly';

/** "Hatly – <name>" (the owner's wording, PD-028 A); just "Hatly" without a name. */
export function staffLabel(name: string | null | undefined): string {
  return name ? `${HATLY_LABEL} – ${name}` : HATLY_LABEL;
}

/** The rank of a Hatly staff account (0 for anyone else). A staff account without a level is an Admin (accounts created before levels). */
export function staffRank(role: string | null | undefined, level: string | null | undefined): number {
  if (role === 'SUPER_ADMIN') return STAFF_RANK.SUPER_ADMIN;
  if (role !== 'ADMIN') return 0;
  return (STAFF_RANK as Record<string, number>)[level ?? 'ADMIN'] ?? STAFF_RANK.ADMIN;
}

/** The pure rule, for tests and for callers that already know both ranks. */
export function staffNameVisible(viewer: { id: string; rank: number } | null, actor: { id: string; role: string | null; rank: number }): boolean {
  if (!actor.role || !STAFF_ROLES.has(actor.role)) return true; // not Hatly staff: unaffected
  if (!viewer || viewer.rank === 0) return false;
  if (viewer.rank === STAFF_RANK.SUPER_ADMIN) return true;
  if (viewer.id === actor.id) return true;
  return actor.rank < viewer.rank;
}

/**
 * Loads the actors' roles/levels (and the viewer's) and returns `(actorUserId, name) => label` for this viewer: a staff member's
 * action becomes "Hatly – <name>" or "Hatly"; anyone else's name is returned unchanged.
 * A null/unknown actor id returns the name unchanged (system actions have no person).
 */
export async function staffNameFilter(
  query: Query,
  viewer: NameViewer | null | undefined,
  actorIds: Array<string | null | undefined>,
): Promise<(actorUserId: string | null | undefined, name?: string | null) => string | null> {
  const ids = [...new Set(actorIds.filter((x): x is string => !!x))];
  const lookup = viewer?.id ? [...new Set([...ids, viewer.id])] : ids;
  const rows: Array<{ id: string; role: string; staff_level: string | null; full_name?: string | null }> = lookup.length
    ? await query(`SELECT id, role::text AS role, staff_level, full_name FROM users WHERE id = ANY($1::uuid[])`, [lookup])
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const v = viewer?.id ? byId.get(viewer.id) : undefined;
  // The viewer's level comes from the database; if their row cannot be read, only the Super Admin role is trusted (fail closed).
  const viewerRank = viewer ? (v ? staffRank(v.role, v.staff_level) : viewer.role === 'SUPER_ADMIN' ? STAFF_RANK.SUPER_ADMIN : 0) : 0;
  const viewerCtx = viewer ? { id: viewer.id, rank: viewerRank } : null;
  // `name` omitted = the person's own name from the users table.
  return (actorUserId, name) => {
    if (!actorUserId) return name ?? null;
    const a = byId.get(actorUserId);
    if (!a) return name ?? null;
    if (!STAFF_ROLES.has(a.role)) return name === undefined ? (a.full_name ?? null) : name;
    const shown = name === undefined ? (a.full_name ?? null) : name;
    return staffNameVisible(viewerCtx, { id: a.id, role: a.role, rank: staffRank(a.role, a.staff_level) }) ? staffLabel(shown) : HATLY_LABEL;
  };
}

/**
 * The same filter for the current request's caller (set by the permissions guard). Outside a request — or before sign-in — no
 * viewer is known and every staff name is hidden (fail closed).
 */
export function staffNameFilterForRequest(
  query: Query,
  context: { get(): { viewer?: NameViewer | null } | undefined } | null | undefined,
  actorIds: Array<string | null | undefined>,
): ReturnType<typeof staffNameFilter> {
  return staffNameFilter(query, context?.get()?.viewer ?? null, actorIds);
}

/** Replaces `nameKey` on each row (whose actor id is `idKey`) with what this viewer may see. Mutates and returns the rows. */
export async function hideStaffNames<T extends Record<string, any>>(
  query: Query,
  context: { get(): { viewer?: NameViewer | null } | undefined } | null | undefined,
  rows: T[],
  pairs: Array<[idKey: string, nameKey: string]>,
): Promise<T[]> {
  if (!rows.length) return rows;
  const ids = rows.flatMap((r) => pairs.map(([idKey]) => r[idKey] as string | null | undefined));
  const nameOf = await staffNameFilterForRequest(query, context, ids);
  for (const r of rows) for (const [idKey, nameKey] of pairs) if (r[idKey]) (r as any)[nameKey] = nameOf(r[idKey], r[nameKey] ?? null);
  return rows;
}

/** The same rule in SQL, for exports: `actor` and `viewer` are aliases of `users` rows (the viewer row may be missing → hidden). */
export function staffNameSql(actor: string, viewer: string): string {
  const rank = (u: string) =>
    `(CASE WHEN ${u}.role::text = 'SUPER_ADMIN' THEN 4 WHEN ${u}.role::text <> 'ADMIN' THEN 0 WHEN ${u}.staff_level = 'OPS_SUPERVISOR' THEN 2 WHEN ${u}.staff_level = 'OPS_TEAM' THEN 1 ELSE 3 END)`;
  const named = `'${HATLY_LABEL} – ' || ${actor}.full_name`;
  return `(CASE WHEN ${actor}.id IS NULL OR ${actor}.role::text NOT IN ('ADMIN', 'SUPER_ADMIN') THEN ${actor}.full_name
    WHEN ${viewer}.id IS NULL THEN '${HATLY_LABEL}'
    WHEN ${viewer}.role::text = 'SUPER_ADMIN' OR ${viewer}.id = ${actor}.id THEN ${named}
    WHEN ${rank(actor)} < ${rank(viewer)} THEN ${named} ELSE '${HATLY_LABEL}' END)`;
}
