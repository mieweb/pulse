import { StyleSheet, Text, View } from 'react-native';

/** Cards identify both the numbered beat and its title. A track tile has room for one label. */
export function BeatBadge({
  label,
  title,
  cards = false,
}: {
  label: string;
  title: string | null;
  cards?: boolean;
}) {
  return (
    <View
      style={styles.stack}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {(cards || !title) && (
        <View style={styles.badge}>
          <Text style={styles.text} numberOfLines={1} maxFontSizeMultiplier={1}>
            {label}
          </Text>
        </View>
      )}
      {!!title && (
        <Text
          style={[styles.text, styles.title]}
          numberOfLines={cards ? 2 : 1}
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
