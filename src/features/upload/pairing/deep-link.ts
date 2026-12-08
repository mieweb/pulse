import { CAMERA_WIDGET_URL } from '@/constants/camera-widget';
import { pairedServerBase } from '@/features/upload/core/allowed-url';
import {
  decodeCapabilityClaims,
  isVaultPairingCredential,
} from '@/features/upload/core/capability-token';
import { cleanDisplayText, codePointLength, cutToFit } from '@/utils/display-text';
import { DRAFT_NAME_MAX_LENGTH } from '@/utils/draft-name';

import { parseAllowedUrl } from './allowed-url';
import { readNativeReturnUrl } from './native-return';

// Bump when the pairing link shape changes incompatibly — a client that
// doesn't recognize `v` refuses the link outright instead of misparsing it.
const SUPPORTED_LINK_VERSION = '1';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type UploadDeepLink = {
  artifactId: string;
  /**
   * The full base URL to upload to — origin *plus* whatever path prefix the
   * operator mounted `pulsevault` at (e.g. `https://vault.example.org/pulsevault`),
   * not just the bare origin. Every route is `${server}/<path>` (`/capabilities`,
   * `/upload`, `/artifacts/:id`) — there is no separate "prefix" concept on the
   * client side, the server value already includes it.
   */
  server: string;
  token: string | null;
  /** Set when the link's token names the place its upload is for; absent on a plain link. */
  place?: LinkPlace;
};

/**
 * The place a link's upload is for (PROTOCOL.md §3.1). `ref` is the host's opaque key for the
 * place, read from the token's `ref` claim (the URL has no such param). The names and the return
 * URL are the link's own params: unsigned text from whoever built the link, cleaned for display
 * (`cleanDisplayText`) and never deciding where anything is uploaded.
 */
export type LinkPlace = {
  /** Pulse matches destinations and drafts on `(server, ref)`. */
  ref: string;
  /** What the host calls the place ("Team · Huddle"), ≤ 60 characters; `null` when not given. */
  label: string | null;
  /**
   * The name for a new draft made from this link ("Huddle update"): the link's `name` (≤ 80
   * characters), cut to what a draft's name takes. `null` = none.
   */
  name: string | null;
  /** Optional starting description for a new project opened from this place link. */
  description?: string;
  /** The host app's name ("TimeHuddle"), ≤ 30 characters. */
  app: string | null;
  /** The host page to go back to after the upload, as `readReturnUrl` accepts it. */
  returnUrl: string | null;
  /** Candidate for explicit registration, never authority to open the app on its own. */
  nativeReturnUrl?: string;
};

/** Caps on a link's hints (PROTOCOL.md §3.1), in characters: Unicode code points. */
const MAX_LABEL_LENGTH = 60;
const MAX_NAME_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_APP_LENGTH = 30;
const MAX_RETURN_URL_LENGTH = 512;

export type DeepLinkResult =
  | { ok: true; link: UploadDeepLink }
  | { ok: false; reason: 'unsupported-version' | 'invalid-link' };

export type VaultEnrollment = { server: string; pairingCode: string };

/** A reusable pairing must never be interpreted as a single-upload link, or vice versa. */
export function parsePairingLink(
  url: string,
  linkHost?: string | null,
): DeepLinkResult | { ok: true; enrollment: VaultEnrollment } {
  const query = pairingLinkParams(url, linkHost);
  if (query === null) return { ok: false, reason: 'invalid-link' };
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(query);
  } catch {
    return { ok: false, reason: 'invalid-link' };
  }
  if (params.get('v') !== SUPPORTED_LINK_VERSION)
    return { ok: false, reason: 'unsupported-version' };
  if (!params.has('pairingCode')) return parseArtifactLink(params);
  const pairingCode = params.get('pairingCode') ?? '';
  const server = pairedServerBase(params.get('server'));
  if (
    !server ||
    !isVaultPairingCredential(pairingCode) ||
    query.split('&').length !== 3 ||
    // iOS Launch Services can add a slash to an empty path when it opens the URL.
    (url.startsWith('pulsecam://')
      ? !/^pulsecam:\/\/\/?\?/.test(url)
      : url.split('#')[0].includes('?'))
  )
    return { ok: false, reason: 'invalid-link' };
  return { ok: true, enrollment: { server, pairingCode } };
}

/** A place's `label` as shown: one clean line of at most 60 characters, or `null`. */
export function cleanLabel(raw: string | null | undefined): string | null {
  return cleanDisplayText(raw, MAX_LABEL_LENGTH);
}

/** The host app's name as shown: one clean line of at most 30 characters, or `null`. */
export function cleanApp(raw: string | null | undefined): string | null {
  return cleanDisplayText(raw, MAX_APP_LENGTH);
}

/**
 * A link's `name` as a draft can carry it: cleaned and cut like the other hints (80 characters),
 * then to a draft name's own limit, which a text field counts in UTF-16 units. Both cuts fall
 * between whole characters, never through an emoji or an accent.
 */
function draftName(raw: string | null): string | null {
  const name = cleanDisplayText(raw, MAX_NAME_LENGTH);
  if (!name) return null;
  return cutToFit(name, (candidate) => candidate.length <= DRAFT_NAME_MAX_LENGTH).trim() || null;
}

/**
 * A link's `return` URL when Pulse may offer it as the way back (PROTOCOL.md §3.1), with the host
 * it opens: at most 512 characters, `https://` (or `http://` to a private/dev origin, as `server`),
 * and no username or password — `https://app.example.org@evil.example/` reads as the first host
 * and opens the second. `null` for anything else, which is then ignored.
 */
export function readReturnUrl(
  raw: string | null | undefined,
): { url: string; host: string } | null {
  if (!raw || codePointLength(raw) > MAX_RETURN_URL_LENGTH) return null;
  const url = parseAllowedUrl(raw);
  if (!url || url.username !== '' || url.password !== '') return null;
  return { url: raw, host: url.host };
}

/** Path of the https pairing link on the link host (#252). */
export const PAIRING_LINK_PATH = '/pulse/open';

/**
 * The parameter string of a pairing link, or `null` when `url` isn't one. Two forms carry the
 * same parameters:
 * - `pulsecam://?<params>`: everything after `?`.
 * - `https://<linkHost>/pulse/open#<params>`: the Universal Link / App Link form (#252). The
 *   parameters ride in the fragment, so the link host never receives the token.
 *
 * Parsed by hand (not via expo-linking) so this stays a dependency-free pure function.
 */
export function pairingLinkParams(url: string, linkHost?: string | null): string | null {
  // The guide's public links share the original pairing scheme. Reserve only its
  // documented route and topic parameter so historical pairing links still work.
  if (url === CAMERA_WIDGET_URL || /^pulsecam:\/\/\/ios-setup(?:\?topic=[a-z-]+)?$/.test(url))
    return null;
  if (url.startsWith('pulsecam://')) {
    const queryIndex = url.indexOf('?');
    return queryIndex >= 0 ? url.slice(queryIndex + 1) : '';
  }
  if (!linkHost) return null;
  const match = /^https:\/\/([^/?#]+)(\/[^?#]*)?(?:\?[^#]*)?(?:#(.*))?$/i.exec(url);
  if (!match || match[1].toLowerCase() !== linkHost.toLowerCase()) return null;
  if ((match[2] ?? '').replace(/\/$/, '') !== PAIRING_LINK_PATH) return null;
  return match[3] ?? '';
}

/**
 * A token as a link may carry one: it is forwarded unchanged in a request header, so it is one
 * or more visible ASCII characters. Anything else — empty, or with a space, a control character
 * or a letter outside ASCII, which is what a damaged or wrongly encoded link leaves — can't be
 * forwarded at all.
 */
const USABLE_TOKEN = /^[\x21-\x7e]+$/;

/**
 * Parse and validate an upload pairing link, in either form `pairingLinkParams` takes. Rejects
 * anything the app can't safely act on — an unrecognized version, a malformed artifactId, a
 * server origin that isn't HTTPS (except the explicit localhost/private-IP dev allowance), a
 * token that can't be sent — rather than guessing. A token with a `ref` claim makes it a link for that place (`place`), with
 * the link's naming hints; without one it is a plain one-use upload, exactly as before.
 */
export function parseUploadDeepLink(url: string, linkHost?: string | null): DeepLinkResult {
  const result = parsePairingLink(url, linkHost);
  return result.ok && 'enrollment' in result ? { ok: false, reason: 'invalid-link' } : result;
}

function parseArtifactLink(params: URLSearchParams): DeepLinkResult {
  const param = (key: string): string | null => params.get(key);
  const artifactId = param('artifactId');
  if (!artifactId || !UUID_REGEX.test(artifactId)) {
    return { ok: false, reason: 'invalid-link' };
  }

  const rawServer = param('server');
  if (!rawServer || !parseAllowedUrl(rawServer)) return { ok: false, reason: 'invalid-link' };
  // Keep the full base URL (origin + path prefix), trailing slash stripped —
  // collapsing to just `.origin` would silently drop the prefix the operator
  // mounted pulsevault at, breaking every subsequent request.
  const server = rawServer.replace(/\/$/, '');

  // A link that has a token it can't use is damaged: it is never paired as if it had none,
  // to spend its upload on a refusal.
  const token = param('token');
  if (token !== null && !USABLE_TOKEN.test(token)) return { ok: false, reason: 'invalid-link' };

  // Any other param (e.g. `uploadUnit` from an older server) is ignored, not rejected (PROTOCOL §3).
  // The place this upload is for is read from the token's signed `ref` claim, never from the URL:
  // it decides which draft the recorder opens on. Without one (an older server, an opaque token,
  // no token) the link is a plain one-use upload, and its naming hints are ignored.
  const ref = token ? decodeCapabilityClaims(token)?.ref : undefined;
  if (!ref) return { ok: true, link: { artifactId, server, token } };

  const nativeParams = params.getAll('nativeReturn');
  const description = cleanDisplayText(param('description'), MAX_DESCRIPTION_LENGTH);
  const nativeReturnUrl =
    nativeParams.length === 1 ? readNativeReturnUrl(nativeParams[0], server) : null;
  return {
    ok: true,
    link: {
      artifactId,
      server,
      token,
      place: {
        ref,
        label: cleanLabel(param('label')),
        name: draftName(param('name')),
        ...(description && { description }),
        app: cleanApp(param('app')),
        // An unusable return URL is ignored, not a reason to refuse the link.
        returnUrl: readReturnUrl(param('return'))?.url ?? null,
        ...(nativeReturnUrl ? { nativeReturnUrl } : {}),
      },
    },
  };
}
