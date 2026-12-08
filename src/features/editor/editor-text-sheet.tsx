import { useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { saveProjectDetails, setBeatTitle, type ProjectDetailsChanges } from '@/db/drafts';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { useTheme } from '@/hooks/use-theme';
import { beatDisplayName } from '@/utils/beat-name';
import { DRAFT_NAME_MAX_LENGTH, dropSplitSurrogate } from '@/utils/draft-name';
import { userMessage } from '@/utils/user-message';

type Beat = { segmentId: string; label: string; title: string | null };
export type EditorTextField = { draftId: string } & (
  | {
      kind: 'project-details';
      focus: 'title' | 'description';
      name: string | null;
      fallback: string;
      description: string | null;
      generated: boolean;
      beats: Beat[];
    }
  | { kind: 'beat-title'; segmentId: string; label: string; initial: string | null }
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
  const project = field.kind === 'project-details' ? field : undefined;
  const testID = `editor.${field.kind}`;
  const theme = useTheme();
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [keepDescription, setKeepDescription] = useState(false);
  const [beatEdits, setBeatEdits] = useState(() => new Map<string, string>());
  const quickTitle =
    field.kind === 'beat-title' ? (beatEdits.get(field.segmentId) ?? field.initial ?? '') : '';
  const heading =
    field.kind === 'beat-title'
      ? quickTitle.trim()
        ? 'Beat title'
        : `${beatDisplayName(field.label)} title`
      : 'Project details';
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const inputs = useRef<(TextInput | null)[]>([]);
  const scroll = useRef<ScrollView>(null);
  const frames = useRef<{ y: number; height: number }[]>([]);
  const viewport = useRef(0);
  const offset = useRef(0);
  const [focused, setFocused] = useState(project?.focus === 'description' ? 1 : 0);
  const fieldCount = project ? 2 + project.beats.length : 1;
  const originalDescription = project?.description ?? '';
  const descriptionChanged =
    description !== originalDescription && description.trim() !== originalDescription;

  // Keep the field's label and text together when the keyboard leaves only a few rows visible.
  const reveal = (index: number) => {
    const frame = frames.current[index];
    if (!frame || !viewport.current) return;
    const first = frame.y;
    const last = first + Math.min(frame.height, viewport.current) - viewport.current;
    const y = Math.max(0, last, Math.min(first, offset.current));
    if (Math.abs(y - offset.current) > 1) scroll.current?.scrollTo({ y, animated: false });
  };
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
      if (field.kind === 'beat-title') {
        const edit = beatEdits.get(field.segmentId);
        if (edit !== undefined && edit !== (field.initial ?? '')) {
          await setBeatTitle(field.draftId, field.segmentId, edit);
        }
      } else {
        const changes: ProjectDetailsChanges = {};
        const title = dropSplitSurrogate(name).trim() || null;
        if (name !== (field.name ?? '') && title !== field.name) changes.name = title;
        if (descriptionChanged || keepDescription) changes.description = description;
        changes.beatTitles = field.beats.flatMap(({ segmentId, title }) => {
          const edit = beatEdits.get(segmentId);
          return edit !== undefined && edit !== (title ?? '') && (edit.trim() || null) !== title
            ? [{ segmentId, title: edit }]
            : [];
        });
        await saveProjectDetails(field.draftId, changes);
      }
      close();
    } catch (cause) {
      setError(
        userMessage(
          cause,
          `Couldn’t save the ${heading.toLowerCase()}. Try again.`,
          'edit project',
        ),
      );
      saving.current = false;
      setBusy(false);
    }
  };

  function inputRow(
    index: number,
    label: string,
    id: string,
    value: string,
    change: (text: string) => void,
    placeholder?: string,
  ) {
    const multiline = !!project && index === 1;
    const next = index + 1 < fieldCount;
    return (
      <View
        key={id}
        style={styles.field}
        onLayout={({ nativeEvent }) => {
          frames.current[index] = nativeEvent.layout;
        }}>
        {project && index < 2 && <Text style={[styles.label, { color: theme.text }]}>{label}</Text>}
        <TextInput
          ref={(input) => {
            inputs.current[index] = input;
          }}
          testID={id}
          accessibilityLabel={label}
          placeholder={placeholder}
          placeholderTextColor={theme.textSecondary}
          multiline={multiline}
          maxLength={project && index === 0 ? DRAFT_NAME_MAX_LENGTH : undefined}
          returnKeyType={multiline ? 'default' : next ? 'next' : 'done'}
          onSubmitEditing={
            multiline
              ? undefined
              : next
                ? () => inputs.current[index + 1]?.focus()
                : project
                  ? undefined
                  : save
          }
          onFocus={() => {
            setFocused(index);
            reveal(index);
          }}
          value={value}
          onChangeText={change}
          editable={!busy}
          style={[
            styles.input,
            multiline && styles.description,
            { color: theme.text, backgroundColor: theme.backgroundElement },
          ]}
        />
      </View>
    );
  }

  const updateBeat = (id: string, value: string) =>
    setBeatEdits((edits) => new Map(edits).set(id, value));
  return (
    <Modal
      visible
      transparent
      animationType="none"
      onShow={() => inputs.current[focused]?.focus()}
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
            ref={scroll}
            style={styles.body}
            keyboardShouldPersistTaps="handled"
            onLayout={({ nativeEvent }) => {
              viewport.current = nativeEvent.layout.height;
              reveal(focused);
            }}
            onScroll={({ nativeEvent }) => {
              offset.current = nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
            contentContainerStyle={styles.fields}>
            <Text accessibilityRole="header" style={[styles.heading, { color: theme.text }]}>
              {heading}
            </Text>
            {field.kind === 'beat-title' ? (
              inputRow(0, heading, 'editor.beat-title.input', quickTitle, (text) =>
                updateBeat(field.segmentId, text),
              )
            ) : (
              <>
                {inputRow(
                  0,
                  'Project title',
                  'editor.project-title.input',
                  name,
                  setName,
                  field.fallback,
                )}
                {inputRow(
                  1,
                  'Description',
                  'editor.description.input',
                  description,
                  setDescription,
                )}
                {!descriptionChanged && (field.generated || field.description === null) && (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: keepDescription }}
                    onPress={() => setKeepDescription(!keepDescription)}
                    style={styles.keepDescription}>
                    <Icon
                      name={keepDescription ? 'checkmark.circle.fill' : 'circle'}
                      size={20}
                      tintColor={theme.textSecondary}
                    />
                    <Text style={[styles.option, { color: theme.textSecondary }]}>
                      {field.generated
                        ? 'Keep this wording when the audio changes'
                        : 'Keep description blank'}
                    </Text>
                  </Pressable>
                )}
                {needsSpeechModel && !description.trim() && !keepDescription && (
                  <Text style={{ color: theme.textSecondary }}>
                    Choose a speech model in Captions to generate a description.
                  </Text>
                )}
                {field.beats.length > 0 && (
                  <Text accessibilityRole="header" style={[styles.heading, { color: theme.text }]}>
                    Beats
                  </Text>
                )}
                {field.beats.map((beat, i) => {
                  const value = beatEdits.get(beat.segmentId) ?? beat.title ?? '';
                  const fallback = beatDisplayName(beat.label);
                  return inputRow(
                    i + 2,
                    value.trim() ? 'Beat title' : `${fallback} title`,
                    `editor.project-details.beat.${beat.segmentId}`,
                    value,
                    (text) => updateBeat(beat.segmentId, text),
                    value.trim() ? undefined : fallback,
                  );
                })}
              </>
            )}
          </ScrollView>
          {!!error && (
            <Text accessibilityRole="alert" style={{ color: theme.text }}>
              {error}
            </Text>
          )}
          <View style={styles.actions}>
            {project &&
              ([-1, 1] as const).map((step) => {
                const target = focused + step;
                const disabled = busy || target < 0 || target >= fieldCount;
                return (
                  <Pressable
                    key={step}
                    accessibilityRole="button"
                    accessibilityLabel={step < 0 ? 'Previous field' : 'Next field'}
                    accessibilityState={{ disabled }}
                    disabled={disabled}
                    style={styles.step}
                    onPress={() => inputs.current[target]?.focus()}>
                    <Icon
                      name={step < 0 ? 'chevron.up' : 'chevron.down'}
                      size={18}
                      tintColor={disabled ? theme.textSecondary : theme.text}
                    />
                  </Pressable>
                );
              })}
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
    paddingTop: 14,
    paddingHorizontal: 12,
    gap: 8,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
  },
  body: { flexGrow: 0, flexShrink: 1 },
  fields: { gap: 12, paddingBottom: 4 },
  field: { gap: 4 },
  heading: { fontWeight: '700', fontSize: 19 },
  label: { fontWeight: '600', fontSize: 15 },
  input: {
    fontSize: 17,
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  description: { minHeight: 72, maxHeight: 144, textAlignVertical: 'top' },
  keepDescription: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  option: { flexShrink: 1 },
  actions: { flexDirection: 'row', alignItems: 'stretch', gap: 4 },
  step: { width: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  action: { flex: 1, paddingHorizontal: 4 },
});
