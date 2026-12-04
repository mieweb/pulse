import { useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { setDraftDescription } from '@/db/drafts';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { useTheme } from '@/hooks/use-theme';
import { userMessage } from '@/utils/user-message';

export function DescriptionSheet({
  draftId,
  initial,
  generated,
  needsSpeechModel,
  screenCapture,
  onClose,
}: {
  draftId: string;
  initial: string | null;
  generated: boolean;
  needsSpeechModel: boolean;
  screenCapture?: ScreenCapturePort;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  const input = useRef<TextInput>(null);
  const [text, setText] = useState(initial ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const close = () => {
    Keyboard.dismiss();
    onClose();
  };
  const cancel = () => {
    if (!saving.current) close();
  };
  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await setDraftDescription(draftId, text);
      close();
    } catch (cause) {
      setError(userMessage(cause, 'Couldn’t save the description. Try again.', 'edit description'));
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal
      visible
      transparent
      animationType="none"
      onShow={() => input.current?.focus()}
      onRequestClose={cancel}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.overlay, { paddingTop: insets.top }]}
        accessibilityViewIsModal
        onAccessibilityEscape={cancel}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.background, paddingBottom: Math.max(12, insets.bottom) },
          ]}>
          <ScrollView
            style={styles.body}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.fields}>
            <Text accessibilityRole="header" style={[styles.heading, { color: theme.text }]}>
              Project description
            </Text>
            <TextInput
              ref={input}
              testID="editor.description.input"
              accessibilityLabel="Project description"
              multiline
              value={text}
              onChangeText={setText}
              editable={!busy}
              style={[
                styles.input,
                { color: theme.text, backgroundColor: theme.backgroundElement },
              ]}
            />
            {generated && (
              <Text style={{ color: theme.textSecondary }}>
                This description follows your audio edits. Save to keep this wording.
              </Text>
            )}
            {needsSpeechModel && !text.trim() && (
              <Text style={{ color: theme.textSecondary }}>
                For an automatic description, cancel and choose a speech model in Captions.
              </Text>
            )}
            {!!error && (
              <Text accessibilityRole="alert" style={{ color: theme.text }}>
                {error}
              </Text>
            )}
          </ScrollView>
          <View style={styles.actions}>
            <PrimaryButton
              testID="editor.description.cancel"
              variant="card"
              label="Cancel"
              disabled={busy}
              onPress={cancel}
              style={styles.action}
            />
            <PrimaryButton
              testID="editor.description.save"
              label="Save"
              disabled={busy}
              busy={busy}
              onPress={save}
              style={styles.action}
            />
          </View>
        </View>
        {stopBar}
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.45)' },
  sheet: {
    flexShrink: 1,
    paddingTop: 16,
    paddingHorizontal: 16,
    gap: 12,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
  },
  body: { flexGrow: 0, flexShrink: 1 },
  fields: { gap: 10 },
  heading: { fontWeight: '600', fontSize: 18 },
  input: {
    fontSize: 17,
    minHeight: 84,
    maxHeight: 156,
    borderRadius: 10,
    padding: 12,
    textAlignVertical: 'top',
  },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1 },
});
