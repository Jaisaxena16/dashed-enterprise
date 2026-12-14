// Checks on what PUT /api/settings accepts, kept apart from the route so they can be tested.

/** The work folders from a request: a list of strings, otherwise a plain sentence to send back (400). */
export function rootsFromInput(value: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.some((r) => typeof r !== 'string')) {
    return { ok: false, error: 'Work folders must be a list of folder paths.' };
  }
  return { ok: true, value: value as string[] };
}
