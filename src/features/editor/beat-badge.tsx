import { StyleSheet, Text, View } from 'react-native';
import type { BeatWarning } from '@/core/tutor';

export type TutorCue = { hook: boolean; warning: BeatWarning };

export function cueDescription(cue?: TutorCue) {
  if (!cue) return '';
  const status = cue.warning === 'long' ? ', long beat' : cue.warning ? ', review length' : '';
  return (cue.hook ? ', hook' : '') + status;
}

/** Cards identify both the numbered beat and its title. A track tile has room for one label. */
export function BeatBadge({
  label,
  title,
  cue,
  cards = false,
}: {
  label: string;
  title: string | null;
  cue?: TutorCue;
  cards?: boolean;
}) {
  const marker = (cue?.hook ? '★ ' : '') + (cue?.warning ? '! ' : '') || null;
  const tone =
    cue?.warning === 'long' ? styles.long : cue?.warning ? styles.review : cue?.hook && styles.hook;
  return (
    <View
      style={styles.stack}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {(cards || !title) && (
        <View style={[styles.badge, tone]}>
          <Text style={styles.text} numberOfLines={1} maxFontSizeMultiplier={1}>
            {marker}
            {label}
          </Text>
        </View>
      )}
      {!!title && (
        <Text
          style={[styles.text, styles.title, !cards && tone]}
          numberOfLines={cards ? 2 : 1}
          maxFontSizeMultiplier={1}>
          {!cards && marker}
          {title}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  long: { backgroundColor: '#b61e2b' },
  review: { backgroundColor: '#895000' },
  hook: { backgroundColor: '#165b67' },
  stack: { maxWidth: '100%', alignItems: 'center' },
  badge: {
    maxWidth: '100%',
    height: 18,
    minWidth: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { color: '#fff', fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  title: {
    lineHeight: 14,
    includeFontPadding: false,
    maxWidth: '100%',
    paddingHorizontal: 2,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: 'rgba(0,0,0,0.78)',
    textAlign: 'center',
    fontWeight: '500',
  },
});
