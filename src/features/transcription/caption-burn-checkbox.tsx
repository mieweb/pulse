import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { captionBurnQuery } from '@/db/callouts';
import { libraryNewerSchema } from '@/db/host-context';
import { useTheme } from '@/hooks/use-theme';
import {
  CAPTION_BURN_HINT,
  CAPTION_BURN_LABEL,
  useCaptionBurnPreference,
} from './use-caption-burn-preference';

export function CaptionBurnCheckbox({ draftId }: { draftId: string }) {
  const theme = useTheme();
  const { data: rows } = useLiveQuery(captionBurnQuery(draftId), [draftId]);
  const row = rows[0]?.id === draftId ? rows[0] : undefined;
  const preference = useCaptionBurnPreference(draftId, row?.enabled);
  const captionsOff = row?.captionsOff === true;
  const checked = !captionsOff && preference.enabled;
  const disabled =
    !row ||
    captionsOff ||
    preference.saving ||
    row.uploadStatus === 'uploading' ||
    libraryNewerSchema();
  const hint = captionsOff ? 'Turn on captions in Export to use this setting.' : CAPTION_BURN_HINT;

  return (
    <Pressable
      testID="captions.burnIn"
      accessibilityRole="checkbox"
      accessibilityLabel={CAPTION_BURN_LABEL}
      accessibilityHint={hint}
      accessibilityState={{ checked, disabled, busy: preference.saving }}
      disabled={disabled}
      onPress={preference.toggle}
      style={({ pressed }) => [styles.row, { opacity: disabled || pressed ? 0.6 : 1 }]}>
      <View
        style={[
          styles.box,
          {
            borderColor: checked ? theme.accent : theme.textSecondary,
            backgroundColor: checked ? theme.accent : 'transparent',
          },
        ]}>
        {checked && <Icon name="checkmark" size={15} tintColor={theme.onAccent} />}
      </View>
      <View style={styles.copy}>
        <ThemedText type="subheadlineEmphasized">{CAPTION_BURN_LABEL}</ThemedText>
        <ThemedText type="footnote" themeColor="textSecondary">
          {hint}
        </ThemedText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    maxWidth: '100%',
    paddingHorizontal: 12,
    paddingVertical: 5,
    gap: 10,
  },
  box: {
    width: 22,
    height: 22,
    borderWidth: 2,
    borderRadius: 5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  copy: { flexShrink: 1 },
});
