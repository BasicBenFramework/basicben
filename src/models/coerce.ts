/**
 * Reading form-style values the admin and the API send.
 *
 * A checkbox arrives as `true`, `1`, `'1'`, `'true'` or `'on'` depending on
 * who sent it; anything else is false.
 */
export const truthy = (value: unknown): boolean =>
  value === true || value === 1 || value === '1' || value === 'true' || value === 'on'
