import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { ButtonPair } from '@/components/button-pair';
import { ThemedText } from '@/components/themed-text';
import { MaxTextScale } from '@/constants/theme';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { useTheme } from '@/hooks/use-theme';

export function TranscriptWordForm({
  word,
  screenCapture,
  busy,
  error,
  onSave,
  onCancel,
}: {
  word: string;
  screenCapture?: ScreenCapturePort;
  busy: boolean;
  error: string | null;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  const [text, setText] = useState(word);
  const replacement = text.trim();
  const canSave = !busy && !!replacement && replacement !== word.trim();
  const save = () => {
    if (canSave) onSave(replacement);
  };
  return (
    <Modal
      visible
      animationType="none"
      presentationStyle="fullScreen"
      onRequestClose={busy ? undefined : onCancel}>
      <KeyboardAvoidingView
        onAccessibilityEscape={busy ? undefined : onCancel}
        style={[styles.root, { backgroundColor: theme.groupedBackground }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View
          style={[
            styles.sheet,
            { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 12) },
          ]}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.fields}>
            <ThemedText type="title3" accessibilityRole="header">
              Edit caption word
            </ThemedText>
            <TextInput
              accessibilityLabel="Caption text"
              autoFocus
              selectTextOnFocus
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              value={text}
              onChangeText={setText}
              onSubmitEditing={save}
              returnKeyType="done"
              submitBehavior="submit"
              maxFontSizeMultiplier={MaxTextScale}
              style={[
                styles.input,
                { backgroundColor: theme.card, borderColor: theme.border, color: theme.text },
              ]}
            />
            {!!error && (
              <ThemedText accessibilityRole="alert" themeColor="warning">
                {error}
              </ThemedText>
            )}
          </ScrollView>
          <ButtonPair
            secondary={{
              label: 'Cancel',
              icon: 'xmark',
              variant: 'card',
              disabled: busy,
              onPress: onCancel,
            }}
            primary={{ label: 'Save', icon: 'checkmark', busy, disabled: !canSave, onPress: save }}
          />
        </View>
        {stopBar}
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  sheet: { flex: 1, paddingHorizontal: 16 },
  fields: { flexGrow: 1, justifyContent: 'flex-end', gap: 8, paddingVertical: 12 },
  input: {
    fontSize: 17,
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
  },
});
