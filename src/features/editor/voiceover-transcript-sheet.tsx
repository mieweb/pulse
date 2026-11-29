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
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import type { VoiceoverTake } from '@/db/schema';
import { setVoiceoverCaptionEdit, setVoiceoverPlaybackRate } from '@/db/voiceovers';
import { replaceWordText } from '@/features/transcription/caption-edits';
import { voiceoverSpan, voiceoverWords } from '@/features/transcription/compose';
import { OnDeviceAiSheet } from '@/features/transcription/on-device-ai-sheet';
import type { DraftCaptions } from '@/features/transcription/use-draft-captions';
import { useTheme } from '@/hooks/use-theme';
import { userMessage } from '@/utils/user-message';
import { trackDraftWrite } from './draft-writes';
import { formatTime } from './timeline-geometry';
import { CommandButton } from './editor-controls';
import { correctionTarget } from './voiceover-timing';

type Props = {
  takes: readonly VoiceoverTake[];
  position: number;
  preferredTakeId?: string;
  totalMs: number;
  captions: DraftCaptions;
  onClose: () => void;
  onCorrect: (takeId: string, at: number) => void;
};

export function VoiceoverTranscriptSheet({
  takes,
  position,
  preferredTakeId,
  totalMs,
  captions,
  onClose,
  onCorrect,
}: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [openingModels, setOpeningModels] = useState(false);
  const requestedModel = useRef(false);
  const { model, modelReady, download } = captions;
  useEffect(() => {
    if (openingModels || !requestedModel.current || !model) return;
    requestedModel.current = false;
    if (!modelReady) download();
  }, [openingModels, model, modelReady, download]);
  const [takeId, setTakeId] = useState(
    () =>
      takes.find((t) => t.id === preferredTakeId)?.id ??
      correctionTarget(takes, position)?.id ??
      takes.at(-1)?.id,
  );
  const [index, setIndex] = useState(0);
  const editSnapshot = useRef<{
    take: VoiceoverTake;
    wordIndex: number;
    words: NonNullable<ReturnType<typeof voiceoverWords>>['words'];
    modelId?: string;
  } | null>(null);
  const [input, setInput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const take = takes.find((t) => t.id === takeId);
  const ordinal = takes.findIndex((t) => t.id === takeId);
  const own = take && voiceoverWords(take, captions.model?.id ?? null);
  const span = take && voiceoverSpan(take, totalMs);
  const words = span
    ? (own?.words ?? [])
        .map((w, i) => ({
          text: w.text,
          i,
          at: span.offsetMs + Math.max(0, w.t0 * 10 - span.inMs) / span.speed,
          mid: (w.t0 + w.t1) * 5,
        }))
        .filter((w) => w.mid >= span.inMs && w.mid < span.outMs && w.at < totalMs)
    : [];
  const lastIndex = Math.max(0, words.length - 1);
  if (index > lastIndex) setIndex(lastIndex);
  const active = words[index];
  const changeTake = (i: number) => {
    setTakeId(takes[i]?.id);
    setIndex(0);
    setError('');
  };
  const change = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      if (!take) return;
      await trackDraftWrite(take.draftId, action());
      setInput(null);
      setError('');
    } catch (cause) {
      setError(userMessage(cause, 'Please try again.', 'edit narration'));
    } finally {
      setBusy(false);
    }
  };
  const saveWord = () => {
    const before = editSnapshot.current;
    if (!take || !before || input === null) return;
    if (
      take.id !== before.take.id ||
      take.trimEndMs !== before.take.trimEndMs ||
      captions.model?.id !== before.modelId ||
      take.transcriptWords !== before.take.transcriptWords
    ) {
      setInput(null);
      setError('This transcript changed. Select the word again.');
      return;
    }
    const edit = {
      file: take.filename,
      words: replaceWordText(before.words, before.wordIndex, input.trim()),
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
        <View
          style={[
            styles.root,
            styles.picker,
            {
              backgroundColor: theme.background,
              paddingTop: insets.top,
              paddingBottom: Math.max(insets.bottom, 12),
            },
          ]}
          onAccessibilityEscape={close}>
          <View style={styles.body}>
            <OnDeviceAiSheet onDismiss={close} />
          </View>
          <PrimaryButton variant="card" label="Back to transcript" onPress={close} />
        </View>
      ) : (
        <KeyboardAvoidingView
          behavior="padding"
          style={[styles.root, { backgroundColor: theme.background, paddingTop: insets.top + 8 }]}
          onAccessibilityEscape={close}>
          <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
              {input === null ? 'Narration transcript' : 'Edit word'}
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
                <TextInput
                  accessibilityLabel="Narration word"
                  autoFocus
                  value={input}
                  onChangeText={setInput}
                  editable={!busy}
                  onSubmitEditing={saveWord}
                  style={[
                    styles.input,
                    { backgroundColor: theme.backgroundElement, color: theme.text },
                  ]}
                />
              ) : (
                <>
                  {take && takes.length > 1 && (
                    <View style={styles.row}>
                      <CommandButton
                        icon={I18nManager.isRTL ? 'chevron.right' : 'chevron.left'}
                        label="Previous take"
                        disabled={ordinal <= 0 || busy}
                        onPress={() => changeTake(ordinal - 1)}
                      />
                      <Text style={{ color: theme.text }}>
                        Take {ordinal + 1}/{takes.length}
                      </Text>
                      <CommandButton
                        icon={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
                        label="Next take"
                        disabled={ordinal >= takes.length - 1 || busy}
                        onPress={() => changeTake(ordinal + 1)}
                      />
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
                            setInput(active.text);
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
              <PrimaryButton variant="card" label="Done" onPress={onClose} disabled={busy} />
            ) : (
              <View style={styles.row}>
                <PrimaryButton variant="card" label="Cancel" disabled={busy} onPress={close} />
                <PrimaryButton
                  variant="card"
                  label="Save word"
                  disabled={busy}
                  onPress={saveWord}
                />
              </View>
            )}
          </View>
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
  input: { fontSize: 18, padding: 10, borderRadius: 8 },
});
