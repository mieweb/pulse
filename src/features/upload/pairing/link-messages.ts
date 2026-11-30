import type { ReturnTo } from '@/features/upload/core/types';
import { hasNonAsciiHost, shortHost } from '@/utils/format';

import { readReturnUrl } from './deep-link';

/**
 * The one way Pulse says a place needs a new link (its link expired, was refused, or was used up
 * by an upload that started): by the place's label when it has one, else by the server's host.
 * "A new link", as the upload manager's own messages say: a link is one upload, so the one that
 * was opened before won't do.
 */
export function openNewLink(from: { label?: string | null; host: string }): string {
  return from.label
    ? `Open a new link for ${from.label} to upload.`
    : `Open a new link from ${from.host} to upload.`;
}

type ToastText = { title: string; message: string };

/**
 * A link for a place is being checked with its server, which the recorder waits for (the server
 * is asked whether it speaks this app's protocol and accepts the link, at most a few seconds).
 * Says so, and with which server.
 */
export function placeCheckingToast(from: { label?: string | null; host: string }): ToastText {
  return { title: from.label ?? 'Opening the link', message: `Checking with ${from.host}…` };
}

/**
 * A link for a place was paired and its recorder is up. The place's label is the link's own word
 * for it and isn't signed, and no sheet asked about a trusted server: so the toast always says
 * which server the video goes to.
 */
export function placeOpenedToast(opts: {
  label: string | null;
  host: string;
  draftOpen: boolean;
  trustNotSaved?: boolean;
}): ToastText {
  return {
    title: opts.label ?? `Connected to ${opts.host}`,
    message:
      (opts.draftOpen
        ? `Your draft is open. It uploads to ${opts.host}.`
        : `Record, then upload to ${opts.host}.`) +
      (opts.trustNotSaved ? ' Pulse couldn’t save “Don’t ask again”.' : ''),
  };
}

/** A link for a place whose token had already expired when it was opened. */
export function linkExpiredToast(from: { label?: string | null; host: string }): ToastText {
  return { title: 'This link has expired', message: openNewLink(from) };
}

/** A link for a place whose server didn't accept its token. */
export function linkRefusedToast(from: { label?: string | null; host: string }): ToastText {
  return {
    title: 'Couldn’t use this link',
    message: `${from.host} didn’t accept it. ${openNewLink(from)}`,
  };
}

/**
 * "Connect & allow return" was chosen, but the server didn't confirm the link's place (no answer
 * in time, or no status route). Nothing was saved, so the same link can be opened again; a server
 * that can't confirm it at all still pairs without the return.
 */
export function returnUnconfirmedToast(host: string): ToastText {
  return {
    title: 'Couldn’t allow return',
    message: `${host} didn’t confirm this link. Open it again to retry, or connect without return.`,
  };
}

/** The link was paired, but its recorder couldn't be opened. */
export function recorderFailedToast(host: string): ToastText {
  return {
    title: 'Couldn’t open the recorder',
    message: `The link is saved: record from Home, then upload to ${host}.`,
  };
}

/** The explicit browser action names the verified URL host, independently of the link's app hint. */
export function webReturn(
  returnTo: ReturnTo | null | undefined,
): { url: string; label: string; unusualHost: boolean } | null {
  const target = readReturnUrl(returnTo?.url);
  if (!target) return null;
  return {
    url: target.url,
    label: `Open in browser · ${shortHost(target.host)}`,
    unusualHost: hasNonAsciiHost(target.host) || /(^|\.)xn--/i.test(target.host),
  };
}
