/**
 * Why a clip was rejected on its way in (picker import, screen recording or `.pulse` unpack), from
 * the reason `conformToContract` (or the copy into the draft) threw. The native reasons are stable
 * wording (pulse-editor's Conform.swift / Conform.kt): a file with no readable picture, sound this
 * phone can't decode (rejected rather than imported silent), a damaged file whose frames the
 * decoder dropped (Android: "couldn't decode all of the video"; iOS: "Only … of the … video could
 * be decoded"), a full disk (ENOSPC, Cocoa's out-of-space error, AVFoundation's disk full).
 * Anything else is a conversion failure worth retrying.
 */
type ImportFailure = 'space' | 'unreadable' | 'sound' | 'damaged' | 'conversion';

function importFailureKind(why: string): ImportFailure {
  if (/ENOSPC|no space left|out of space|enough space|disk (is )?full|-11807/i.test(why)) {
    return 'space';
  }
  if (/no video stream|no media tracks|probe/i.test(why)) return 'unreadable';
  if (/sound can.t be read/i.test(why)) return 'sound';
  if (/couldn.t decode all of the video|video could be decoded/i.test(why)) return 'damaged';
  return 'conversion';
}

/** Whether a failure was the phone running out of space. */
export function isOutOfSpace(why: string): boolean {
  return importFailureKind(why) === 'space';
}

/**
 * What the import error says for a rejection. `screen`: a screen recording, whose alert offers
 * Try again (it isn't picked, so there's no other video to pick).
 */
export function importFailureCopy(why: string, from: 'picker' | 'screen' = 'picker'): string {
  switch (importFailureKind(why)) {
    case 'space':
      return from === 'screen'
        ? 'This phone is out of space. Free some up, then tap Try again.'
        : 'This phone is out of space. Free some up, then try again.';
    case 'unreadable':
      return 'That file isn’t a video Pulse can read.';
    case 'sound':
      return 'This phone can’t play that video’s sound, so Pulse can’t import it.';
    case 'damaged':
      return 'That video file is damaged: this phone can’t decode all of it.';
    case 'conversion':
      return from === 'screen'
        ? 'Pulse couldn’t convert it for the timeline.'
        : 'Pulse couldn’t convert it for the timeline. Try again, or pick another video.';
  }
}

/** The same reason as a short note, for a summary line ("2 clips skipped: damaged video"). */
export function importFailureNote(why: string): string {
  switch (importFailureKind(why)) {
    case 'space':
      return 'out of space';
    case 'unreadable':
      return 'not a video Pulse can read';
    case 'sound':
      return 'sound this phone can’t play';
    case 'damaged':
      return 'damaged video';
    case 'conversion':
      return 'couldn’t be converted';
  }
}

/**
 * Why an image couldn't be made into a clip, from pulse-editor `imageClip`'s stable wording: one
 * this phone can't decode (HEIC on an Android phone without a HEIF decoder), a file that's gone,
 * a full disk.
 */
export function imageFailureCopy(why: string): string {
  if (importFailureKind(why) === 'space') {
    return 'This phone is out of space. Free some up, then try again.';
  }
  if (/can.t be read on this device/i.test(why)) return 'This image can’t be read on this device.';
  if (/file is missing/i.test(why)) return 'The image’s file is missing.';
  return 'Pulse couldn’t make a clip from it. Try again, or pick another image.';
}

/** A write can fail after earlier clips have already joined the timeline. */
export function mediaBatchFailureTitle(total: number, added: number): string {
  if (added > 0) return `Added ${added} of ${total} clips`;
  return total === 1 ? 'Couldn’t add the clip' : 'Couldn’t add clips';
}

function nativeErrorCode(
  why: string,
  domain: 'PHPhotosErrorDomain' | 'NSURLErrorDomain' | 'NSCocoaErrorDomain',
): string | undefined {
  // A localized separator can start with a hyphen ("-Fehler"). Keep the code’s own sign.
  return new RegExp(String.raw`\b${domain}\b[^\d\n]{0,32}?(-?\d+)\b`).exec(why)?.[1];
}

/**
 * Before the iOS picker delivers the selection, Pulse knows neither its size nor which item
 * failed. Expo wraps NSError in UnexpectedException. Match the domain and code, independent of
 * the language of the surrounding message. A cancelled resource request needs no error.
 */
export function photosPickerFailure(
  why: string,
  checkingAccess = false,
): { title: string; message: string } | null {
  const code = nativeErrorCode(why, 'PHPhotosErrorDomain');
  switch (code) {
    case '3072':
      return null;
    case '3164': // Network access required, even on working Wi-Fi.
      return { title: 'Original is in iCloud', message: 'Download it in Photos, then try again.' };
    case '3201':
    case '3303':
      return {
        title: 'Photos can’t find the original',
        message: 'Check the item in Photos or pick another.',
      };
    case '3310':
    case '3311':
      return { title: 'Photos access is restricted', message: 'Check Photos access in Settings.' };
  }
  // Photos can also forward a timeout, lost connection or offline error from URL loading.
  const urlCode = nativeErrorCode(why, 'NSURLErrorDomain');
  if (code === '3169' || urlCode === '-1001' || urlCode === '-1005' || urlCode === '-1009') {
    return {
      title: 'Photos couldn’t download the original',
      message: 'Check your connection and try again.',
    };
  }
  if (
    code === '3305' ||
    isOutOfSpace(why) ||
    nativeErrorCode(why, 'NSCocoaErrorDomain') === '640'
  ) {
    return { title: 'Not enough storage', message: 'Free up space on this device and retry.' };
  }
  if (checkingAccess) {
    return { title: 'Couldn’t check Photos access', message: 'Check Photos access in Settings.' };
  }
  return {
    title: 'Photos couldn’t load the selection',
    message: 'Try one item that opens in Photos.',
  };
}

export function mediaStoppedMessage(total: number, added: number, skipped: number): string {
  const remaining = total - added - skipped;
  const counts = `${added} of ${total} added` + (skipped ? `, ${skipped} skipped` : '');
  return (
    `Pulse left the screen before the import finished (${counts}). ` +
    `Pick the last ${remaining === 1 ? 'item' : `${remaining} items`} again and keep Pulse open until it’s done.`
  );
}

export function mediaBatchNotice(
  items: readonly { type: 'image' | 'video' | 'unknown' }[],
  skipped: readonly { index: number; why: string }[],
): { kind: 'error' | 'warning'; title: string; message: string } | null {
  if (!skipped.length) return null;
  const { index, why } = skipped[0];
  const type = items[index].type;
  const message =
    type === 'image'
      ? imageFailureCopy(why)
      : type === 'video'
        ? importFailureCopy(why)
        : 'Pulse couldn’t identify this file as a video or photo.';
  if (items.length === 1) return { kind: 'error', title: 'Couldn’t add the clip', message };
  const others = skipped.slice(1).map((item) => item.index + 1);
  const firstFailure = `Skipped item ${index + 1}. ${message}`;
  return {
    kind: skipped.length === items.length ? 'error' : 'warning',
    title: `Added ${items.length - skipped.length} of ${items.length} clips`,
    message: others.length
      ? `${firstFailure} Also skipped ${others.length === 1 ? 'item' : 'items'} ${others.join(', ')}.`
      : firstFailure,
  };
}
