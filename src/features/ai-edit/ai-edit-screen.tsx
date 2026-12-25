import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { useScreenFocused } from '@/core/navigation/focus';
import { useToast } from '@/features/toast/toast-provider';
import { useTheme } from '@/hooks/use-theme';
import { userMessage } from '@/utils/user-message';

import { AiEditGuide } from './ai-edit-guide';
import { isAiEditingEnabled } from './enabled';
import {
  runProjectCut,
  type ProjectCutDestination,
  type ProjectCutOptions,
} from './run-project-cut';
import { DEFAULT_CUE_AFTER_MS, DEFAULT_CUE_BEFORE_MS, DEFAULT_CUE_WORD } from './project-plan';

const PROJECT_MODES = [
  {
    id: 'narration',
    label: 'Narration only',
    description:
      'Keep the picture wherever a narration take plays. Use only the narration as audio.',
  },
  {
    id: 'cue',
    label: 'Spoken cue',
    description:
      'Keep a clip around each cue in the saved captions. Review the timing against the picture.',
  },
] as const;

function paddingMs(input: string, label: string): number {
  const ms = Number(input);
  if (!/^\d+$/.test(input.trim()) || !Number.isSafeInteger(ms))
    throw new Error(`Enter the time ${label} the cue in whole milliseconds, such as 500.`);
  return ms;
}

type Props = {
  draftId: string;
  onClose: () => void;
  onResult: (draftId: string, destination: ProjectCutDestination, durationMs: number) => void;
};

export function AiEditScreen({ draftId, onClose, onResult }: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const details = useRef<ScrollView>(null);
  const focused = useScreenFocused();
  const { showToast } = useToast();
  const [mode, setMode] = useState<ProjectCutOptions['mode']>('narration');
  const [cue, setCue] = useState<string>(DEFAULT_CUE_WORD);
  const [before, setBefore] = useState(String(DEFAULT_CUE_BEFORE_MS));
  const [after, setAfter] = useState(String(DEFAULT_CUE_AFTER_MS));
  const [typing, setTyping] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideButton = useRef<View>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const enabled = isAiEditingEnabled();
  const selectedMode = PROJECT_MODES.find((option) => option.id === mode)!;
  const busy = progress !== null;
  const dismissKeyboard = useCallback(() => {
    // Applying a cut unmounts the focused field before Android can send onBlur.
    setTyping(false);
    Keyboard.dismiss();
  }, []);
  const start = useCallback(
    async (destination: ProjectCutDestination) => {
      if (active.current || !isAiEditingEnabled()) return;
      dismissKeyboard();
      const controller = new AbortController();
      active.current = controller;
      setError(null);
      try {
        const updateProgress = (message: string) => {
          if (!controller.signal.aborted && mounted.current) setProgress(message);
        };
        const options: ProjectCutOptions =
          mode === 'narration'
            ? { mode }
            : {
                mode,
                cue: cue.trim(),
                beforeMs: paddingMs(before, 'before'),
                afterMs: paddingMs(after, 'after'),
              };
        const result = await runProjectCut(
          draftId,
          updateProgress,
          controller.signal,
          options,
          destination,
        );
        if (!controller.signal.aborted && mounted.current) {
          showToast({
            kind: 'success',
            title:
              destination === 'current'
                ? 'Edit applied. Undo restores your project.'
                : 'Edited copy created',
            message: `${result.clipCount} ${result.clipCount === 1 ? 'clip' : 'clips'} · ${(result.durationMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} s`,
          });
          onResult(result.draftId, destination, result.durationMs);
        }
      } catch (cause) {
        if (!mounted.current) return;
        const message = controller.signal.aborted
          ? 'AI editing stopped. Keep Pulse open and try again.'
          : userMessage(cause, 'Couldn’t create the AI cut. Please try again.', 'AI edit');
        setError(message);
        AccessibilityInfo.announceForAccessibility(message);
      } finally {
        if (active.current === controller) active.current = null;
        if (mounted.current) setProgress(null);
      }
    },
    [after, before, cue, dismissKeyboard, draftId, mode, onResult, showToast],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!focused) active.current?.abort();
  }, [focused]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') active.current?.abort();
    });
    return () => subscription.remove();
  }, []);

  const close = () => {
    active.current?.abort();
    Keyboard.dismiss();
    onClose();
  };

  return (
    <KeyboardAvoidingView
      key={fontScale}
      style={[styles.root, { backgroundColor: theme.background, paddingTop: insets.top }]}
      behavior="padding">
      <ScrollView
        ref={details}
        style={styles.root}
        contentContainerStyle={styles.content}
        onContentSizeChange={error ? () => details.current?.scrollToEnd() : undefined}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag">
        <View style={styles.titleRow}>
          <Icon name="sparkles" size={30} tintColor={theme.text} />
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
            AI edit
          </Text>
        </View>
        <View style={styles.options}>
          {!enabled ? (
            <Text testID="ai-edit.status" style={[styles.status, { color: theme.text }]}>
              AI edit is unavailable in this build.
            </Text>
          ) : busy ? (
            <View style={styles.working}>
              <ActivityIndicator size="large" color={theme.text} />
              <Text
                accessibilityLiveRegion="polite"
                testID="ai-edit.status"
                style={[styles.status, { color: theme.text }]}>
                {progress}
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.section}>
                <Text accessibilityRole="header" style={[styles.label, { color: theme.text }]}>
                  {selectedMode.label}
                </Text>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.detail, { color: theme.textSecondary }]}>
                  {selectedMode.description}
                </Text>
              </View>
              {mode === 'cue' && (
                <View style={styles.section}>
                  <Text style={[styles.label, { color: theme.text }]}>Cue word</Text>
                  <TextInput
                    testID="ai-edit.cue"
                    accessibilityLabel="Cue word"
                    value={cue}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    onFocus={() => setTyping(true)}
                    onBlur={() => setTyping(false)}
                    onChangeText={(text) => {
                      setCue(text);
                      setError(null);
                    }}
                    style={[
                      styles.field,
                      { color: theme.text, backgroundColor: theme.backgroundElement },
                    ]}
                  />
                  <View style={styles.timingFields}>
                    {(['before', 'after'] as const).map((position) => {
                      const earlier = position === 'before';
                      const label = earlier ? 'Before cue (ms)' : 'After cue (ms)';
                      return (
                        <View key={position} style={styles.timingField}>
                          <Text style={[styles.label, { color: theme.text }]}>{label}</Text>
                          <TextInput
                            testID={`ai-edit.${position}`}
                            accessibilityLabel={`${earlier ? 'Time before' : 'Time after'} cue in milliseconds`}
                            keyboardType="number-pad"
                            selectTextOnFocus
                            value={earlier ? before : after}
                            onFocus={() => setTyping(true)}
                            onBlur={() => setTyping(false)}
                            onChangeText={(text) => {
                              (earlier ? setBefore : setAfter)(text);
                              setError(null);
                            }}
                            style={[
                              styles.field,
                              { color: theme.text, backgroundColor: theme.backgroundElement },
                            ]}
                          />
                        </View>
                      );
                    })}
                  </View>
                </View>
              )}
              {error && (
                <Text
                  accessibilityLiveRegion="polite"
                  testID="ai-edit.status"
                  style={[styles.status, { color: theme.text }]}>
                  {error}
                </Text>
              )}
            </>
          )}
        </View>
      </ScrollView>
      <View
        style={[
          styles.footer,
          { paddingBottom: Math.max(insets.bottom, 8), borderColor: theme.backgroundElement },
        ]}>
        {enabled && !busy && !typing && (
          <View style={styles.modes}>
            {PROJECT_MODES.map((option) => {
              const selected = option.id === mode;
              return (
                <Pressable
                  key={option.id}
                  testID={`ai-edit.mode.${option.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${option.label} edit mode`}
                  accessibilityHint={
                    selected && mode === 'cue'
                      ? 'Shows the cue word and clip timing fields.'
                      : undefined
                  }
                  accessibilityState={{ selected }}
                  onPress={() => {
                    if (selected && mode === 'cue') details.current?.scrollToEnd();
                    setMode(option.id);
                    setError(null);
                  }}
                  style={[
                    styles.mode,
                    { backgroundColor: selected ? theme.text : theme.backgroundElement },
                  ]}>
                  <Text
                    style={[styles.modeLabel, { color: selected ? theme.background : theme.text }]}>
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {enabled && !busy && (
          <PrimaryButton
            label="Apply to this project"
            testID="ai-edit.apply"
            accessibilityHint="Changes this timeline. Undo restores the previous edit."
            onPress={() => void start('current')}
          />
        )}
        {enabled && !busy && !typing && (
          <Pressable
            accessibilityRole="button"
            testID="ai-edit.create"
            style={styles.secondary}
            onPress={() => void start('copy')}>
            <Text style={[styles.buttonText, { color: theme.text }]}>Create edited copy</Text>
          </Pressable>
        )}
        <View style={styles.backRow}>
          <Pressable
            onPress={close}
            accessibilityRole="button"
            testID="ai-edit.close"
            style={styles.close}>
            <Text style={[styles.buttonText, { color: theme.textSecondary }]}>
              {busy ? 'Cancel' : 'Back to editor'}
            </Text>
          </Pressable>
          {enabled && !busy && !typing && (
            <Pressable
              ref={guideButton}
              accessibilityRole="button"
              testID="ai-edit.guide"
              style={styles.close}
              onPress={() => setGuideOpen(true)}>
              <Text style={[styles.buttonText, { color: theme.text }]}>AI edit guide</Text>
            </Pressable>
          )}
          {typing && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Dismiss keyboard"
              testID="ai-edit.dismiss-keyboard"
              style={styles.close}
              onPress={dismissKeyboard}>
              <Text style={[styles.buttonText, { color: theme.text }]}>Done</Text>
            </Pressable>
          )}
        </View>
      </View>
      <Modal
        visible={enabled && guideOpen}
        animationType="slide"
        onRequestClose={() => setGuideOpen(false)}
        onDismiss={() => {
          if (guideButton.current)
            AccessibilityInfo.sendAccessibilityEvent(guideButton.current, 'focus');
        }}>
        <AiEditGuide onClose={() => setGuideOpen(false)} />
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  close: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  content: { flexGrow: 1, gap: 24, paddingHorizontal: 24, paddingVertical: 16 },
  options: { flexGrow: 1, justifyContent: 'flex-end', gap: 16 },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 8,
  },
  secondary: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  modes: { gap: 4 },
  mode: {
    alignSelf: 'stretch',
    minHeight: 44,
    paddingHorizontal: 3,
    paddingVertical: 6,
    borderRadius: 12,
    justifyContent: 'center',
  },
  modeLabel: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
  backRow: { flexDirection: 'row', justifyContent: 'center' },
  field: {
    minHeight: 48,
    fontSize: 18,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  timingFields: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  timingField: { flexGrow: 1, flexBasis: 120, gap: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flexShrink: 1, fontSize: 30, fontWeight: '700' },
  detail: { fontSize: 15, lineHeight: 22 },
  section: { gap: 10 },
  label: { flexShrink: 1, fontSize: 16, fontWeight: '600' },
  working: { flexGrow: 1, minHeight: 200, justifyContent: 'center', alignItems: 'center', gap: 20 },
  status: { fontSize: 16, lineHeight: 23 },
  buttonText: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
});
