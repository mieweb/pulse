import { Platform, StyleSheet, Text, View } from 'react-native';
import type { BeatWarning } from '@/core/tutor';
import { WARNING_TARGET } from './timeline-geometry';

export type TutorCue = { hook: boolean; warning: BeatWarning };

export function cueDescription(cue?: TutorCue) {
  if (!cue) return '';
  const status = cue.warning === 'long' ? ', long beat' : cue.warning ? ', review length' : '';
  return (cue.hook ? ', hook' : '') + status;
}

// Touches belong to Sortable on Cards and the strip's tap gesture on Tracks.
// Keep the lesson a separate action from selecting a beat for editing.
export function warningButton(label: string, title: string | null, onOpen: () => void) {
  return {
    accessible: true,
    accessibilityRole: 'button' as const,
    accessibilityLabel: `Why shorter? Beat ${label}${title ? ', ' + title : ''}`,
    accessibilityHint: 'Plays the brevity lesson.',
    onAccessibilityTap: onOpen,
    accessibilityActions: Platform.OS === 'android' ? [{ name: 'activate' }] : undefined,
    onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) => {
      if (nativeEvent.actionName === 'activate') onOpen();
    },
  };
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
  const trackWarning = !cards && !!cue?.warning;
  return (
    <View
      style={[styles.stack, trackWarning && styles.trackWarning]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {(cards || !title || trackWarning) && (
        <View style={[styles.badge, tone, trackWarning && styles.trackButton]}>
          <Text
            style={styles.text}
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            adjustsFontSizeToFit>
            {marker}
            {(cards || !title) && label}
            {cue?.warning && ' ▶︎'}
          </Text>
        </View>
      )}
      {!!title && (
        <Text
          style={[styles.text, styles.title, !cards && !trackWarning && tone]}
          numberOfLines={cards ? 2 : 1}
          maxFontSizeMultiplier={1}>
          {!cards && !trackWarning && marker}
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
  trackWarning: { flexDirection: 'row', gap: 2 },
  trackButton: { width: WARNING_TARGET, maxWidth: '100%' },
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
    flexShrink: 1,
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
