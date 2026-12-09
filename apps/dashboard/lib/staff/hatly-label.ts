/**
 * PD-028 A: the API sends a Hatly staff action as "Hatly – <name>" (when this viewer may see the name) or just "Hatly".
 * Arabic screens show the brand as "هاتلي". Any other name (a store's staff, a driver) is returned unchanged.
 */
export function hatlyLabel(text: string | null | undefined, locale: string): string | null {
  if (!text) return null;
  if (locale !== 'ar') return text;
  return text.replace(/^Hatly(?=$| – )/, 'هاتلي');
}
