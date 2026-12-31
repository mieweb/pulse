import {
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
} from 'expo-image-picker';
import { useRef, useState } from 'react';
import { Image, Platform, ScrollView, StyleSheet } from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';
import { ButtonPair } from '@/components/button-pair';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import type { TitleCardChoice, TitleCardLayout } from '@/db/title-card';
import { titleCardImage } from '@/features/export/title-card';
import { useToast } from '@/features/toast/toast-provider';
import { LessonPlayer } from '@/features/tutor/lessons';
import { deleteQuietly } from '@/utils/file-store';

import { saveTitleCard } from './persistent-editor-history';
import { formatTime } from './timeline-geometry';

export type TitleCardTarget = {
  getFrameMs: (() => number) | null;
  layout: TitleCardLayout;
  cutKey: string;
};

export function TitleCardSheet({
  draftId,
  target: { getFrameMs, layout, cutKey },
  saved,
  onClose,
}: {
  draftId: string;
  target: TitleCardTarget;
  saved: number | 'image' | 'cut' | null;
  onClose: () => void;
}) {
  const { showToast } = useToast();
  const [picture, setPicture] = useState<string>();
  const [error, setError] = useState<string>();
  const [operation, setOperation] = useState<'import' | 'save' | null>(null);
  const [lesson, setLesson] = useState(false);
  const saving = useRef(false);
  const busy = operation !== null;
  const close = () => {
    if (lesson) setLesson(false);
    else if (!saving.current) onClose();
  };

  const choosePhoto = async () => {
    setOperation('import');
    try {
      const result = await launchImageLibraryAsync({
        mediaTypes: ['images'],
        preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Compatible,
        shouldDownloadFromNetwork: Platform.OS === 'ios',
      });
      if (result.canceled) return;
      const { uri } = result.assets[0];
      try {
        setPicture(await titleCardImage(uri));
        setError(undefined);
      } finally {
        deleteQuietly(uri);
      }
    } catch {
      setError('Couldn’t open this photo. Choose another image.');
    } finally {
      setOperation(null);
    }
  };
  const save = async (choice: TitleCardChoice | null) => {
    if (busy || saving.current) return;
    saving.current = true;
    setOperation('save');
    try {
      await saveTitleCard(draftId, choice, layout, cutKey);
      onClose();
      showToast({ kind: 'success', title: choice ? 'Title card saved' : 'Title card cleared' });
    } catch {
      setError('Couldn’t save the title card. Close this sheet and try again.');
    } finally {
      saving.current = false;
      setOperation(null);
    }
  };

  const message =
    error ??
    (!picture && !getFrameMs
      ? 'Wait for the editor preview, then reopen Title card.'
      : !picture && saved === 'cut'
        ? 'Your saved frame was cut. Choose another picture or clear the card.'
        : 'Anyone with the preview link can see this picture.');
  return (
    <BottomActionSheet onClose={close}>
      {lesson ? (
        <LessonPlayer lesson="titleCard" onClose={close} closeLabel="Back to title card" />
      ) : (
        <>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
            <ThemedText type="headline" accessibilityRole="header" style={styles.center}>
              Title card
            </ThemedText>
            {picture ? (
              <Image
                accessible
                accessibilityLabel="Title card preview"
                source={{ uri: `data:image/jpeg;base64,${picture}` }}
                resizeMode="contain"
                style={styles.photo}
              />
            ) : typeof saved === 'number' || saved === 'image' ? (
              <ThemedText type="footnote" style={styles.center}>
                {saved === 'image' ? 'Current card: photo' : `Current card at ${formatTime(saved)}`}
              </ThemedText>
            ) : null}
            <ThemedText
              accessibilityLiveRegion="polite"
              type="footnote"
              themeColor="textSecondary"
              style={styles.center}>
              {message}
            </ThemedText>
            {!picture && (
              <ButtonPair
                secondary={{
                  label: 'Choose photo',
                  variant: 'card',
                  testID: 'titleCard.photo',
                  busy: operation === 'import',
                  disabled: busy,
                  onPress: choosePhoto,
                }}
                primary={{
                  label: 'Watch lesson',
                  variant: 'card',
                  testID: 'titleCard.lesson',
                  disabled: busy,
                  onPress: () => setLesson(true),
                }}
              />
            )}
            {!picture && saved !== null && (
              <PrimaryButton
                label="Clear card"
                variant="card"
                disabled={busy}
                onPress={() => void save(null)}
              />
            )}
          </ScrollView>
          <PrimaryButton
            testID="titleCard.use"
            label={picture ? 'Use this photo' : 'Use this frame'}
            disabled={busy || (!picture && !getFrameMs)}
            busy={operation === 'save'}
            onPress={() => {
              if (picture) void save({ kind: 'image', jpegBase64: picture });
              else if (getFrameMs) void save({ kind: 'frame', timeMs: getFrameMs() });
            }}
          />
          <PrimaryButton
            label="Cancel"
            variant="card"
            disabled={operation === 'save'}
            onPress={close}
          />
        </>
      )}
    </BottomActionSheet>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: Spacing.two },
  center: { textAlign: 'center' },
  photo: { width: '100%', height: 240 },
});
