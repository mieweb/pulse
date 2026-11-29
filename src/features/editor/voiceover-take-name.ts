import type { VoiceoverTake } from '@/db/schema';

export function voiceoverTakeName(take: Pick<VoiceoverTake, 'name' | 'sequence'>) {
  return take.name ?? `Take ${take.sequence}`;
}
