/**
 * Public keys that releases are signed with. A release counts if one of them fits.
 * `node tools/release.ts keys <file>` writes the key here and into install.sh, see docs/RELEASING.md.
 *
 * STILL EMPTY: no key has been made yet. Until there is one, nothing is downloaded and nothing is installed from releases.
 */
export const RELEASE_KEYS: string[] = [];
