import { StyleSheet, Text, View } from 'react-native';

/** Only the Timeline keeps a numbered badge above a named beat. */
export function BeatBadge({
  label,
  title,
  timeline = false,
}: {
  label: string;
  title: string | null;
  timeline?: boolean;
}) {
  return (
    <View
      style={styles.stack}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {(timeline || !title) && (
        <View style={styles.badge}>
          <Text style={styles.text} numberOfLines={1} maxFontSizeMultiplier={1}>
            {label}
          </Text>
        </View>
      )}
      {!!title && (
        <Text
          style={[styles.text, styles.title]}
          numberOfLines={timeline ? 1 : 2}
          maxFontSizeMultiplier={1}>
          {title}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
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
    maxWidth: '100%',
    paddingHorizontal: 2,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: 'rgba(0,0,0,0.78)',
    textAlign: 'center',
    fontWeight: '500',
  },
});
