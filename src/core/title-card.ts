import { Buffer } from 'buffer';

import { checkedTitleCardJpeg, TITLE_CARD_MAX_BYTES } from './title-card-jpeg';

type Picture = { kind: 'image'; jpegBase64: string };
export type TitleCardChoice = Picture | { kind: 'frame'; timeMs: number };
export type ResolvedTitleCard = TitleCardChoice | { kind: 'cut' };

/** As for narration, split descendants share a source clock. A hold starts a new clock. */
export type StoredTitleCard =
  Picture | { kind: 'frame'; lineage: string; sourceMs: number; holdAtMs?: number };

const finiteTime = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;

/** Only a compact source reference or the exact, metadata-free JPEG may travel in a project. */
export function validTitleCard(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 4 * Math.ceil(TITLE_CARD_MAX_BYTES / 3) + 64)
    return false;
  try {
    const card = JSON.parse(raw) as StoredTitleCard;
    if (card.kind === 'image')
      return (
        typeof card.jpegBase64 === 'string' &&
        checkedTitleCardJpeg(Buffer.from(card.jpegBase64, 'base64')).toString('base64') ===
          card.jpegBase64 &&
        JSON.stringify({ kind: card.kind, jpegBase64: card.jpegBase64 }) === raw
      );
    return (
      card.kind === 'frame' &&
      typeof card.lineage === 'string' &&
      /^(?:original:)?[\w-]{1,128}$/.test(card.lineage) &&
      finiteTime(card.sourceMs) &&
      (card.holdAtMs === undefined || (finiteTime(card.holdAtMs) && card.holdAtMs > 0)) &&
      JSON.stringify({
        kind: card.kind,
        lineage: card.lineage,
        sourceMs: card.sourceMs,
        holdAtMs: card.holdAtMs,
      }) === raw
    );
  } catch {
    return false;
  }
}
