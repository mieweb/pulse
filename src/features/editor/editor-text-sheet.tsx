import { useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { setBeatTitle, setDraftDescription } from '@/db/drafts';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { useTheme } from '@/hooks/use-theme';
import { userMessage } from '@/utils/user-message';

export type EditorTextField = { draftId: string; initial: string | null } & (
  | { kind: 'description'; generated: boolean }
  | { kind: 'beat-title'; segmentId: string; label: string }
);

export function EditorTextSheet({
  field,
  needsSpeechModel,
  screenCapture,
  onClose,
}: {
  field: EditorTextField;
  needsSpeechModel: boolean;
  screenCapture?: ScreenCapturePort;
  onClose: () => void;
}) {
  const title = field.kind === 'beat-title' ? `Beat ${field.label} title` : 'Project description';
  const testID = `editor.${field.kind}`;
  const theme = useTheme();
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  const input = useRef<TextInput>(null);
  const [text, setText] = useState(field.initial ?? '');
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
      if (field.kind === 'beat-title') await setBeatTitle(field.draftId, field.segmentId, text);
      else await setDraftDescription(field.draftId, text);
      close();
    } catch (cause) {
      const subject = field.kind === 'beat-title' ? 'beat title' : 'description';
      setError(userMessage(cause, `Couldn’t save the ${subject}. Try again.`, `edit ${subject}`));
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
        behavior="padding"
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
              {title}
            </Text>
            <TextInput
              ref={input}
              testID={`${testID}.input`}
              accessibilityLabel={title}
              multiline={field.kind === 'description'}
              onSubmitEditing={field.kind === 'beat-title' ? save : undefined}
              value={text}
              onChangeText={setText}
              editable={!busy}
              style={[
                styles.input,
                field.kind === 'beat-title' && styles.titleInput,
                { color: theme.text, backgroundColor: theme.backgroundElement },
              ]}
            />
            {field.kind === 'description' && field.generated && (
              <Text style={{ color: theme.textSecondary }}>
                This description follows your audio edits. Save to keep this wording.
              </Text>
            )}
            {field.kind === 'description' && needsSpeechModel && !text.trim() && (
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
              testID={`${testID}.cancel`}
              variant="card"
              label="Cancel"
              disabled={busy}
              onPress={cancel}
              style={styles.action}
            />
            <PrimaryButton
              testID={`${testID}.save`}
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
  titleInput: { minHeight: 48, textAlignVertical: 'center' },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1 },
});
