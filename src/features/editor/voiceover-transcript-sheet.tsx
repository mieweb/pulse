import { useEffect, useRef, useState } from 'react';
import {
  I18nManager,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { voiceoverParts } from '@/core/media/voiceover-placement';
import type { VoiceoverTake } from '@/db/schema';
import {
  renameVoiceoverTake,
  setVoiceoverCaptionEdit,
  setVoiceoverPlaybackRate,
} from '@/db/voiceovers';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { replaceWordText } from '@/features/transcription/caption-edits';
import { voiceoverSpan, voiceoverWords } from '@/features/transcription/compose';
import { OnDeviceAiSheet } from '@/features/transcription/on-device-ai-sheet';
import type { DraftCaptions } from '@/features/transcription/use-draft-captions';
import { useTheme } from '@/hooks/use-theme';
import { userMessage } from '@/utils/user-message';
import { TranscriptConfirmation } from './transcript-confirmation';
import { trackAtomicDraftWrite } from './draft-writes';
import { formatTime } from './timeline-geometry';
import { CommandButton } from './editor-controls';
import { takeAtPlayhead } from './voiceover-timing';
import { voiceoverTakeName } from './voiceover-take-name';

type Props = {
  takes: readonly VoiceoverTake[];
  position: number;
  preferredTakeId?: string;
  totalMs: number;
  captions: DraftCaptions;
  /** The Pulse app's screen recording: a live take's Stop shows at the sheet's foot. */
  screenCapture?: ScreenCapturePort;
  onEditCaption: (takeId: string, value: string, prior: string | null) => Promise<void>;
  onClose: () => void;
  onCorrect: (takeId: string, at: number) => void;
};

export function VoiceoverTranscriptSheet({
  takes,
  position,
  preferredTakeId,
  totalMs,
  captions,
  onEditCaption,
  screenCapture,
  onClose,
  onCorrect,
}: Props) {
  const theme = useTheme();
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  const [openingModels, setOpeningModels] = useState(false);
  const requestedModel = useRef(false);
  const { model, modelReady, download } = captions;
  useEffect(() => {
    if (openingModels || !requestedModel.current || !model) return;
    requestedModel.current = false;
    if (!modelReady) download();
  }, [openingModels, model, modelReady, download]);
  const [takeId, setTakeId] = useState(preferredTakeId);
  const [index, setIndex] = useState(0);
  const editSnapshot = useRef<{
    take: VoiceoverTake;
    wordIndex: number;
    words: NonNullable<ReturnType<typeof voiceoverWords>>['words'];
    modelId?: string;
  } | null>(null);
  const [input, setInput] = useState<
    | { kind: 'word' | 'name'; text: string }
    | { kind: 'delete'; take: VoiceoverTake; modelId?: string }
    | null
  >(null);
  const [save, setSave] = useState<{ busy: boolean; error: string } | null>(null);
  const busy = save?.busy ?? false;
  const error = save?.error;
  const take =
    takes.find((t) => t.id === takeId) ??
    takes.find((t) => t.id === preferredTakeId) ??
    takeAtPlayhead(takes, position) ??
    takes.at(-1);
  const ordinal = take ? takes.indexOf(take) : -1;
  // Undo or the live query can remove the selected take while the sheet is already open.
  // Discard its form before the replacement take can receive a keyboard or button event.
  if (take?.id !== takeId) {
    setTakeId(take?.id);
    setIndex(0);
    setInput(null);
    setSave(null);
  }
  const takeName = take ? voiceoverTakeName(take) : '';
  const own = take && voiceoverWords(take, captions.model?.id ?? null);
  const words =
    take && own
      ? voiceoverParts(take).flatMap((part) => {
          const span = voiceoverSpan(part, totalMs);
          return own.words.flatMap((w, i) => {
            const mid = (w.t0 + w.t1) * 5;
            if (mid < span.inMs || mid >= span.outMs) return [];
            return [
              {
                text: w.text,
                i,
                at: span.offsetMs + Math.max(0, w.t0 * 10 - span.inMs) / span.speed,
              },
            ];
          });
        })
      : [];
  const lastIndex = Math.max(0, words.length - 1);
  if (index > lastIndex) setIndex(lastIndex);
  const active = words[index];
  const changeTake = (i: number) => {
    setTakeId(takes[i]?.id);
    setIndex(0);
    setSave(null);
  };
  const saveForm = async (action: () => Promise<void>) => {
    if (busy || !take) return;
    const pending = { busy: true, error: '' };
    setSave(pending);
    try {
      await action();
      // A save for a removed take can finish while the person edits the replacement take.
      setInput((current) => (current === input ? null : current));
      setSave((current) => (current === pending ? null : current));
    } catch (cause) {
      const error = userMessage(cause, 'Please try again.', 'edit narration');
      setSave((current) => (current === pending ? { busy: false, error } : current));
    }
  };
  const change = (action: () => Promise<void>) =>
    take && saveForm(() => trackAtomicDraftWrite(take.draftId, action));
  const saveInput = () => {
    if (!take || !input) return;
    if (input.kind === 'delete') {
      const before = input.take;
      if (
        take.id !== before.id ||
        take.filename !== before.filename ||
        take.captionEdit !== before.captionEdit ||
        take.transcriptWords !== before.transcriptWords ||
        captions.model?.id !== input.modelId
      ) {
        setInput(null);
        setSave({ busy: false, error: 'The transcript changed. Review its words again.' });
        return;
      }
      // The editor commits this caption edit and its Undo step in one tracked write.
      void saveForm(() =>
        onEditCaption(
          take.id,
          JSON.stringify({ file: take.filename, words: [] }),
          before.captionEdit,
        ),
      );
      return;
    }
    if (input.kind === 'name') {
      if (input.text.trim() === takeName) {
        setInput(null);
        return;
      }
      void change(() => renameVoiceoverTake(take.draftId, take.id, input.text));
      return;
    }
    const before = editSnapshot.current;
    if (!before) return;
    if (
      take.id !== before.take.id ||
      take.trimEndMs !== before.take.trimEndMs ||
      !words.some((word) => word.i === before.wordIndex) ||
      captions.model?.id !== before.modelId ||
      take.transcriptWords !== before.take.transcriptWords
    ) {
      setInput(null);
      setSave({ busy: false, error: 'This transcript changed. Select the word again.' });
      return;
    }
    const edit = {
      file: take.filename,
      words: replaceWordText(before.words, before.wordIndex, input.text.trim()),
    };
    void change(() =>
      setVoiceoverCaptionEdit(take.draftId, take.id, JSON.stringify(edit), before.take.captionEdit),
    );
  };
  const close = () => {
    if (openingModels) {
      setOpeningModels(false);
      return;
    }
    if (!busy) {
      if (input !== null) setInput(null);
      else onClose();
    }
  };
  const status = !take
    ? 'Record a take to see its transcript.'
    : own?.failed
      ? 'Transcription failed.'
      : own?.edited && own.words.length === 0
        ? 'Transcript deleted from this take.'
        : own
          ? 'No speech in this part of the take.'
          : !captions.model
            ? 'Choose an on-device speech model.'
            : captions.downloadProgress !== null
              ? `Downloading model · ${Math.round(captions.downloadProgress * 100)}%`
              : !captions.modelReady
                ? 'Download the selected speech model.'
                : 'Transcribing narration…';
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={close}>
      {openingModels ? (
        <View style={[styles.root, { backgroundColor: theme.background }]}>
          <View
            style={[
              styles.root,
              styles.picker,
              { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 12) },
            ]}
            onAccessibilityEscape={close}>
            <View style={styles.body}>
              <OnDeviceAiSheet onDismiss={close} />
            </View>
            <PrimaryButton variant="card" label="Back to transcript" onPress={close} />
          </View>
          {stopBar}
        </View>
      ) : input?.kind === 'delete' ? (
        <TranscriptConfirmation
          screenCapture={screenCapture}
          title="Delete transcript?"
          message={`Delete all transcript words for ${takeName}? Your recording stays in the Pulse.`}
          confirmLabel="Delete transcript"
          icon="trash"
          busy={busy}
          error={error}
          onConfirm={saveInput}
          onCancel={close}
        />
      ) : (
        <KeyboardAvoidingView
          behavior="padding"
          style={[styles.root, { backgroundColor: theme.background, paddingTop: insets.top + 8 }]}
          onAccessibilityEscape={close}>
          <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
              {input === null
                ? 'Narration transcript'
                : input.kind === 'name'
                  ? 'Rename take'
                  : 'Edit word'}
            </Text>
            {input === null && (
              <ScrollView
                style={styles.body}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.words}>
                {words.map((w, n) => (
                  <Pressable
                    key={w.i}
                    onPress={() => setIndex(n)}
                    disabled={input !== null || busy}
                    accessibilityRole="button"
                    accessibilityState={{ selected: w.i === active?.i }}
                    style={[
                      styles.word,
                      w.i === active?.i && { backgroundColor: theme.backgroundElement },
                    ]}>
                    <Text style={{ color: theme.text, fontSize: 18 }}>{w.text}</Text>
                  </Pressable>
                ))}
                {words.length === 0 && <Text style={{ color: theme.text }}>{status}</Text>}
              </ScrollView>
            )}
            <ScrollView
              keyboardShouldPersistTaps="handled"
              style={input === null ? styles.actions : styles.body}
              contentContainerStyle={[styles.footer, input !== null && styles.editBody]}>
              {!!error && (
                <Text accessibilityRole="alert" style={{ color: theme.text }}>
                  {error}
                </Text>
              )}
              {!!captions.downloadError && (
                <Text accessibilityRole="alert" style={{ color: theme.text }}>
                  {captions.downloadError}
                </Text>
              )}
              {input !== null ? (
                <>
                  {input.kind === 'name' && (
                    <Text style={{ color: theme.textSecondary }}>
                      Clear the name to use the original take number.
                    </Text>
                  )}
                  <TextInput
                    accessibilityLabel={input.kind === 'name' ? 'Take name' : 'Narration word'}
                    testID={input.kind === 'name' ? 'voiceover.name' : undefined}
                    autoFocus
                    selectTextOnFocus={input.kind === 'name'}
                    value={input.text}
                    onChangeText={(text) => setInput({ ...input, text })}
                    editable={!busy}
                    returnKeyType="done"
                    onSubmitEditing={saveInput}
                    style={[
                      styles.input,
                      { backgroundColor: theme.backgroundElement, color: theme.text },
                    ]}
                  />
                </>
              ) : (
                <>
                  {take && (
                    <View style={styles.row}>
                      {takes.length > 1 && (
                        <CommandButton
                          icon={I18nManager.isRTL ? 'chevron.right' : 'chevron.left'}
                          label="Previous take"
                          disabled={ordinal <= 0 || busy}
                          onPress={() => changeTake(ordinal - 1)}
                        />
                      )}
                      <PrimaryButton
                        variant="card"
                        label={takeName}
                        accessibilityLabel={`Rename ${takeName}`}
                        icon="pencil"
                        testID="voiceover.rename"
                        style={styles.takeName}
                        disabled={busy}
                        onPress={() => {
                          setSave(null);
                          setInput({ kind: 'name', text: takeName });
                        }}
                      />
                      {takes.length > 1 && (
                        <CommandButton
                          icon={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
                          label="Next take"
                          disabled={ordinal >= takes.length - 1 || busy}
                          onPress={() => changeTake(ordinal + 1)}
                        />
                      )}
                    </View>
                  )}
                  {active && (
                    <>
                      <View style={styles.row}>
                        <CommandButton
                          icon={I18nManager.isRTL ? 'chevron.right' : 'chevron.left'}
                          label="Previous word"
                          disabled={index <= 0 || busy}
                          onPress={() => setIndex(index - 1)}
                        />
                        <Text numberOfLines={2} style={[styles.selection, { color: theme.text }]}>
                          {active.text} · {formatTime(active.at)}
                        </Text>
                        <CommandButton
                          icon={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
                          label="Next word"
                          disabled={index >= words.length - 1 || busy}
                          onPress={() => setIndex(index + 1)}
                        />
                      </View>
                      <View style={styles.row}>
                        <PrimaryButton
                          variant="card"
                          label="Edit word"
                          disabled={busy}
                          onPress={() => {
                            if (!take || !own) return;
                            editSnapshot.current = {
                              take,
                              wordIndex: active.i,
                              words: own.words,
                              modelId: captions.model?.id,
                            };
                            setInput({ kind: 'word', text: active.text });
                          }}
                        />
                        <PrimaryButton
                          variant="card"
                          label="Retake from word"
                          disabled={busy}
                          onPress={() => {
                            if (take) onCorrect(take.id, active.at);
                          }}
                        />
                      </View>
                    </>
                  )}
                  {take && !own && !captions.model && (
                    <PrimaryButton
                      variant="card"
                      label="Choose speech model"
                      onPress={() => {
                        requestedModel.current = true;
                        setOpeningModels(true);
                      }}
                    />
                  )}
                  {take &&
                    !own &&
                    captions.model &&
                    !captions.modelReady &&
                    captions.downloadProgress === null && (
                      <PrimaryButton
                        variant="card"
                        label="Download speech model"
                        onPress={captions.download}
                      />
                    )}
                  {own?.failed && (
                    <PrimaryButton
                      variant="card"
                      label="Retry transcription"
                      onPress={captions.retry}
                    />
                  )}
                  {take?.captionEdit && (
                    <PrimaryButton
                      variant="card"
                      label="Restore original words"
                      disabled={busy}
                      onPress={() =>
                        void change(() =>
                          setVoiceoverCaptionEdit(take.draftId, take.id, null, take.captionEdit),
                        )
                      }
                    />
                  )}
                  {take && take.playbackRate > 1 && (
                    <PrimaryButton
                      variant="card"
                      label={`Restore original speed (${take.playbackRate.toFixed(2)}×)`}
                      disabled={busy}
                      onPress={() =>
                        void change(() => setVoiceoverPlaybackRate(take.draftId, take.id, 1))
                      }
                    />
                  )}
                </>
              )}
            </ScrollView>
            {input === null ? (
              <View style={styles.bottomActions}>
                {take && active && (
                  <PrimaryButton
                    variant="card"
                    label="Delete transcript"
                    icon="trash"
                    disabled={busy}
                    onPress={() => {
                      setSave(null);
                      setInput({ kind: 'delete', take, modelId: captions.model?.id });
                    }}
                  />
                )}
                <PrimaryButton variant="card" label="Done" onPress={onClose} disabled={busy} />
              </View>
            ) : (
              <View style={styles.row}>
                <PrimaryButton variant="card" label="Cancel" disabled={busy} onPress={close} />
                <PrimaryButton
                  variant="card"
                  label={input.kind === 'name' ? 'Save name' : 'Save word'}
                  testID={input.kind === 'name' ? 'voiceover.name.save' : undefined}
                  disabled={busy}
                  onPress={saveInput}
                />
              </View>
            )}
          </View>
          {stopBar}
        </KeyboardAvoidingView>
      )}
    </Modal>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1 },
  picker: { paddingHorizontal: 12 },
  sheet: { flex: 1, paddingHorizontal: 16 },
  actions: { maxHeight: '51%', flexGrow: 0 },
  bottomActions: { gap: 6 },
  editBody: { flexGrow: 1, justifyContent: 'flex-end' },
  title: { fontSize: 22, fontWeight: '600', marginBottom: 12 },
  body: { flex: 1 },
  words: { flexDirection: 'row', flexWrap: 'wrap', gap: 2 },
  word: { padding: 4, borderRadius: 6 },
  footer: { gap: 6, paddingVertical: 4 },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  selection: { flexShrink: 1, textAlign: 'center' },
  takeName: { flex: 1 },
  input: { fontSize: 18, padding: 10, borderRadius: 8 },
});
