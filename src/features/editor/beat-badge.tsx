import { StyleSheet, Text, View } from 'react-native';

/** A beat's stable number has priority when the thumbnail or timeline tile is narrow. */
export function BeatBadge({ label, title }: { label: string; title: string | null }) {
  return (
    <View
      style={styles.badge}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <Text style={styles.text} numberOfLines={1} maxFontSizeMultiplier={1}>
        {label}
      </Text>
      {!!title && (
        <Text style={[styles.text, styles.title]} numberOfLines={1} maxFontSizeMultiplier={1}>
          {' · '}
          {title}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    maxWidth: '100%',
    height: 18,
    flexDirection: 'row',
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
  title: { flexShrink: 1, fontWeight: '500' },
});
