import { parseAllowedUrl } from './allowed-url';

// TimeHuddle builds its branch scheme from a readable slug (up to 28 characters) and
// the first ten hex characters of a hash of the app and server branch names.
const BUILD = /^timehuddle(?:-dev-([a-z0-9]+(?:-[a-z0-9]+)*)-[a-f0-9]{10})?$/;
const ID = '[A-Za-z0-9_-]{1,128}';
const WORKFLOW = new RegExp(
  `^/app/(?:tickets/(?!new(?:$|\\?))${ID}|tickets/new/${ID}|summaries/${ID})(?:\\?team=${ID})?$`,
);

/**
 * The exact URL shown for registration and later given to iOS. Check the wire spelling so
 * normalization cannot turn escaped delimiters or traversal into a different receiver route.
 * The only query value TimeHuddle needs to recover a project is its optional team ID.
 */
export function readNativeReturnUrl(
  raw: string | null | undefined,
  server: string | null | undefined,
): string | null {
  if (!raw || raw.length > 512 || /[^!-~]/.test(raw)) return null;
  // The full server mount scopes this registration and is shown on the confirmation sheet.
  // Refuse user info, encoded authorities, query strings and fragments (including empty ones).
  if (
    !server ||
    /\p{Cf}/u.test(server) ||
    !/^https?:\/\/[^/?#@%]+(?:\/[^?#]*)?$/.test(server) ||
    !parseAllowedUrl(server)
  ) {
    return null;
  }
  const target = /^([a-z0-9-]+):\/\/open(\/.*)$/.exec(raw);
  if (!target || !WORKFLOW.test(target[2])) return null;
  const build = BUILD.exec(target[1]);
  return build && (build[1]?.length ?? 0) <= 28 ? raw : null;
}
