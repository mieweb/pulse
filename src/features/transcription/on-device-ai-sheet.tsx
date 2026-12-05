import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DestructiveAction } from '@/components/destructive-action';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { SectionHeader } from '@/components/section-header';
import { SheetBody } from '@/components/sheet-body';
import { ThemedText } from '@/components/themed-text';
import { CardShadow, Opacity, Radius, Spacing } from '@/constants/theme';
import { selectedModelQuery, setSelectedModel } from '@/db/settings';
import { useToast } from '@/features/toast/toast-provider';
import { CaptionBurnCheckbox } from '@/features/transcription/caption-burn-checkbox';
import { useTheme } from '@/hooks/use-theme';
import { userMessage } from '@/utils/user-message';
import { haptics } from '@/utils/haptics';
import { tallSheetFits } from '@/utils/sheet-fit';

import { currentDeviceProfile } from './device-profile';
import { applyModelSelection, isModelReady } from './model-manager';
import {
  getModel,
  LARGE_MODEL_BYTES,
  modelCaveat,
  modelsFor,
  resolveSelectedModel,
  type WhisperModel,
} from './models';
import { useTranscriptionStatus } from './transcription-status';

const sizeMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(0)} MB`;

/** Parakeet's weights are NVIDIA's, licensed CC BY 4.0 (the Whisper models are MIT). */
const CC_BY_4_URL = 'https://creativecommons.org/licenses/by/4.0/';

/** Matches the active ring, so selecting a row doesn't shift the list. */
const RING_WIDTH = 1.5;

function statusLine(status: ReturnType<typeof useTranscriptionStatus>): string | null {
  switch (status.kind) {
    case 'deleting':
      return 'Removing previous model…';
    case 'downloading': {
      // Floored, so it never reads 100% while the download is still running.
      const pct =
        status.totalBytes > 0 ? Math.floor((status.bytesWritten / status.totalBytes) * 100) : 0;
      return `Downloading model… ${pct}%`;
    }
    case 'transcribing':
      return 'Generating captions…';
    default:
      return null;
  }
}

/**
 * The on-device AI sheet, opened from the editor's Captions tool (and its Model tool). Today it
 * holds a single section — Captions — but it's structured so future on-device features can slot in
 * as additional sections. Selecting a model persists the choice and frees the previous model's
 * weights/contexts (`applyModelSelection`); the editor downloads the new model once the sheet
 * closes, not the sheet — so selecting records intent without blocking on a download. A large model not on disk yet asks first, in the sheet itself. The active model can be
 * removed here to free disk. Same sheet style as the pairing and destinations sheets.
 *
 * No router: `onDismiss` takes the sheet down (the standalone route goes back).
 */
export function OnDeviceAiSheet({
  draftId,
  onDismiss,
}: {
  draftId?: string;
  onDismiss: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { data } = useLiveQuery(selectedModelQuery, []);
  // As captions read it: a retired or other-platform choice shows as the model it runs as.
  const selectedId = resolveSelectedModel(data[0]?.value, Platform.OS)?.id ?? null;
  const status = useTranscriptionStatus();
  const busy = statusLine(status);
  const { showToast } = useToast();
  const close = onDismiss;
  // Decided when the sheet opens, as its route options are (`tallSheetOptions`).
  const [listOverflows] = useState(() => !tallSheetFits());
  const scrolls = !!draftId || listOverflows;
  // A large model not on disk yet: the sheet asks first, in place of the list. Choosing it doesn't
  // download it here; the editor's Captions tool does (`downloadModel`).
  const [confirming, setConfirming] = useState<WhisperModel | null>(null);
  // A switch or removal under way. Each ends by closing the sheet, so a second tap while the first
  // is still saving would start another change and close twice, popping the screen underneath
  // too. Cleared only when a change fails and the sheet stays open.
  const changing = useRef(false);
  // A change can finish after the sheet was swiped away or closed: its close would then pop the
  // screen underneath, so it closes only while the sheet is still up.
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const closeIfOpen = () => {
    if (mounted.current) close();
  };

  // Only ever a different model (`choose` closes on the selected one): the selection changed.
  const select = async (id: string) => {
    if (changing.current) return;
    changing.current = true;
    haptics.tap();
    // The choice is saved first: if it can't be, the previous model stays selected and on disk,
    // and the sheet stays open saying so.
    const previous = selectedId;
    try {
      await setSelectedModel(id);
    } catch (e) {
      changing.current = false;
      showToast({
        kind: 'error',
        title: 'Couldn’t switch the model',
        message: userMessage(e, 'Try again.', 'select model'),
      });
      return;
    }
    // Free the previous model's contexts + delete other weights now; the new model itself is
    // downloaded by the editor's Captions tool (no background loop pulls it here). The sheet stays
    // up until that's done, so a reopened sheet can't start a second change over it. If it fails,
    // the previous model is selected again and the sheet stays open, so choosing again retries.
    try {
      await applyModelSelection(getModel(id));
    } catch (e) {
      await setSelectedModel(previous).catch(() => {});
      changing.current = false;
      showToast({
        kind: 'error',
        title: 'Couldn’t switch the model',
        message: userMessage(e, 'Try again.', 'switch model'),
      });
      return;
    }
    closeIfOpen();
  };

  const choose = (id: string) => {
    // Its close is already coming (see `changing`).
    if (changing.current) return;
    if (id === selectedId) {
      close();
      return;
    }
    // Warn before kicking off a large download that isn't already on disk (cellular/data cost).
    const model = getModel(id);
    if (model && model.approxBytes >= LARGE_MODEL_BYTES && !isModelReady(model)) {
      setConfirming(model);
      return;
    }
    void select(id);
  };

  const containerStyle = [styles.container, { paddingBottom: insets.bottom + Spacing.four }];

  // The sheet's close control, floating at the top right in both states (list and confirmation).
  const closeButton = (
    <Pressable
      onPress={close}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Close"
      style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
      <Icon name="xmark.circle.fill" size={28} tintColor={theme.textSecondary} />
    </Pressable>
  );

  // The selection is cleared first, so captions stop using the model; if it can't be, nothing
  // changed, the sheet stays open and the toast says so. Then its weights go from disk, and only
  // once they're gone does the sheet close. If they can't be freed, the model is selected again,
  // so Remove is still there to try once more.
  const removeModel = async (id: string) => {
    if (changing.current) return;
    changing.current = true;
    try {
      await setSelectedModel(null);
    } catch (e) {
      changing.current = false;
      showToast({
        kind: 'error',
        title: 'Couldn’t remove the model',
        message: userMessage(e, 'Try again.', 'remove model'),
      });
      return;
    }
    try {
      await applyModelSelection(null);
    } catch (e) {
      await setSelectedModel(id).catch(() => {});
      changing.current = false;
      showToast({
        kind: 'error',
        title: 'Couldn’t free the model’s space',
        message: userMessage(e, 'Try removing it again.', 'free model'),
      });
      return;
    }
    closeIfOpen();
  };

  if (confirming) {
    return (
      // Scrolls like the list when it wouldn't fit (large text), so the buttons stay reachable.
      <View collapsable={false} style={scrolls ? styles.fill : undefined}>
        <SheetBody
          scrolls={scrolls}
          style={[containerStyle, draftId && styles.projectConfirmation]}>
          <View style={styles.headerText}>
            <ThemedText type="title2">Use {confirming.label}?</ThemedText>
            <ThemedText type="body" themeColor="textSecondary">
              It’s about {sizeMb(confirming.approxBytes)}, downloaded when Pulse next makes
              captions. Use Wi-Fi to avoid cellular data charges.
            </ThemedText>
          </View>
          {/* The app's paired actions: side by side in one row, the choice on the right. */}
          <View style={styles.actions}>
            <PrimaryButton
              variant="card"
              label="Cancel"
              onPress={() => setConfirming(null)}
              style={styles.action}
            />
            <PrimaryButton
              label={`Use ${confirming.label}`}
              onPress={() => void select(confirming.id)}
              style={styles.action}
            />
          </View>
        </SheetBody>
        {closeButton}
      </View>
    );
  }

  return (
    // Project sheets keep their export setting reachable while the model list scrolls.
    // Model-only sheets size to the list when its content fits.
    <View collapsable={false} style={scrolls ? styles.fill : undefined}>
      <SheetBody
        scrolls={scrolls}
        style={draftId ? [styles.container, styles.projectList] : containerStyle}>
        <View style={styles.headerText}>
          <ThemedText type="title2">On-device AI</ThemedText>
          <ThemedText type="body" themeColor="textSecondary">
            Runs entirely on your phone. Nothing leaves it.
          </ThemedText>
        </View>

        {/* A card like the rows below it, so it reads as part of the sheet, not a hole in it. */}
        {busy && (
          <View style={[styles.status, { backgroundColor: theme.card }]}>
            <ActivityIndicator size="small" color={theme.accent} />
            <ThemedText type="footnote" themeColor="textSecondary">
              {busy}
            </ThemedText>
          </View>
        )}

        {/* First (and currently only) feature. Future on-device features slot in as new sections,
            each under the app's section header (as on About), with its note under the list like a
            grouped list's footer. */}
        <View style={styles.section}>
          <SectionHeader title="Captions" />

          {/* A plain list, not a ScrollView: iOS takes over a form sheet's first scroll view, which
            breaks its layout under `fitToContents`. The catalog is a handful of models. */}
          <View style={styles.list}>
            {modelsFor(Platform.OS).map((model) => {
              const active = model.id === selectedId;
              // Device-aware caveat (RAM floor / Android CPU-only inference) appended to the
              // model's base note — computed here, not in the catalog, so models.ts stays pure.
              const caveat = modelCaveat(model, currentDeviceProfile());
              return (
                <Pressable
                  key={model.id}
                  onPress={() => choose(model.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      backgroundColor: pressed ? theme.backgroundSelected : theme.card,
                      borderColor: active ? theme.accent : 'transparent',
                    },
                  ]}>
                  <View style={styles.rowText}>
                    <View style={styles.rowTitle}>
                      <ThemedText type="headline">{model.label}</ThemedText>
                      <ThemedText type="footnote" themeColor="textSecondary">
                        {model.name}
                      </ThemedText>
                    </View>
                    <ThemedText type="footnote" themeColor="textSecondary">
                      {model.note}
                      {caveat ? ` · ${caveat}` : ''} · {sizeMb(model.approxBytes)}
                    </ThemedText>
                  </View>
                  {active && (
                    <Icon
                      name="checkmark.circle.fill"
                      size={24}
                      tintColor={theme.accent}
                      scalesWithText
                    />
                  )}
                </Pressable>
              );
            })}
          </View>

          <ThemedText type="footnote" themeColor="textSecondary" style={styles.sectionNote}>
            Each clip is transcribed after you record it. Only the selected model stays on disk.
          </ThemedText>
          {/* The credit Parakeet's licence asks for: the work, its author, the licence, and the
              change made (ggml-org's quantized conversion is what's downloaded). */}
          <ThemedText type="footnote" themeColor="textSecondary" style={styles.sectionNote}>
            Parakeet is NVIDIA’s Parakeet TDT 0.6B v3, quantized by ggml-org, under{' '}
            <ThemedText
              type="footnote"
              themeColor="accent"
              accessibilityRole="link"
              onPress={() => void Linking.openURL(CC_BY_4_URL)}>
              CC BY 4.0
            </ThemedText>
            . Whisper is OpenAI’s, under the MIT licence.
          </ThemedText>
        </View>

        {/* The app's destructive text action, centred below the list. */}
        {selectedId && (
          <DestructiveAction
            label="Remove model & free up space"
            onPress={() => void removeModel(selectedId)}
          />
        )}
      </SheetBody>
      {draftId && (
        <View
          style={[
            styles.projectFooter,
            { paddingBottom: insets.bottom + Spacing.two, borderTopColor: theme.border },
          ]}>
          <CaptionBurnCheckbox draftId={draftId} />
          <PrimaryButton variant="card" label="Done" onPress={close} />
        </View>
      )}
      {closeButton}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.three,
    paddingTop: Spacing.five,
    paddingHorizontal: Spacing.four,
  },
  fill: { flex: 1 },
  projectList: { paddingBottom: Spacing.three },
  projectFooter: {
    paddingTop: Spacing.two,
    paddingHorizontal: Spacing.four,
    gap: Spacing.one,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  projectConfirmation: { flexGrow: 1, justifyContent: 'flex-end' },
  // Room on the right for the floating close button.
  headerText: { gap: Spacing.one, paddingRight: Spacing.five },
  close: { position: 'absolute', top: Spacing.five, right: Spacing.four },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Radius.card,
    borderCurve: 'continuous',
    ...CardShadow,
  },
  // Header, list and note spaced as About's sections are.
  section: { gap: Spacing.two },
  // Inset to the rows' content, as the section header is.
  sectionNote: { paddingHorizontal: Spacing.three },
  list: { gap: Spacing.two },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three - RING_WIDTH,
    borderRadius: Radius.card,
    borderCurve: 'continuous',
    borderWidth: RING_WIDTH,
    ...CardShadow,
  },
  rowText: { flex: 1, gap: Spacing.half },
  rowTitle: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two, flexWrap: 'wrap' },
  // A 20 pt line padded to 36 pt; with the hit slop, a 52 pt target. Only as wide as its label.
  actions: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.two },
  action: { flex: 1 },
  // The close and remove buttons are bare glyphs and text.
  pressed: { opacity: Opacity.pressedGlyph },
});
