import {
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
} from 'expo-image-picker';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';
import { ButtonPair } from '@/components/button-pair';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { titleCardImage } from '@/features/export/title-card';
import { useToast } from '@/features/toast/toast-provider';
import { LessonPlayer } from '@/features/tutor/lessons';
import { deleteQuietly } from '@/utils/file-store';

import { saveTitleCard } from './persistent-editor-history';
import { formatTime } from './timeline-geometry';
import { useTitleCardPreview } from './use-title-card-preview';

export function TitleCardSheet({
  draftId,
  lastModified,
  saved,
  onClose,
}: {
  draftId: string;
  lastModified?: number;
  saved: number | 'image' | 'cut' | null;
  onClose: () => void;
}) {
  const { showToast } = useToast();
  const { height, fontScale } = useWindowDimensions();
  // Leave room for stacked actions in large text. Reserve this space while
  // decoding so a button doesn't move under a tap when the picture arrives.
  const previewHeight = Math.min(400, height * (fontScale > 1.3 ? 0.3 : 0.42));
  const hasPicture = typeof saved === 'number' || saved === 'image';
  const preview = useTitleCardPreview(hasPicture ? draftId : undefined, lastModified, 'preview');
  const [picture, setPicture] = useState<string>();
  const uri = picture ? 'data:image/jpeg;base64,' + picture : preview;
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
  const save = async (photo: string | null) => {
    if (busy || saving.current) return;
    saving.current = true;
    setOperation('save');
    try {
      await saveTitleCard(draftId, photo ? { kind: 'image', jpegBase64: photo } : null);
      onClose();
      showToast({ kind: 'success', title: photo ? 'Title card saved' : 'Title card cleared' });
    } catch {
      setError('Couldn’t save the title card. Close this sheet and try again.');
    } finally {
      saving.current = false;
      setOperation(null);
    }
  };

  const message =
    error ??
    (!picture && saved === 'cut'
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
              Title card options
            </ThemedText>
            {uri ? (
              <Image
                accessible
                accessibilityLabel={picture ? 'Title card preview' : 'Saved title card'}
                source={{ uri }}
                resizeMode="contain"
                style={{ width: '100%', height: previewHeight }}
              />
            ) : preview === undefined ? (
              <ActivityIndicator
                accessibilityLabel="Loading title card"
                style={{ height: previewHeight }}
              />
            ) : hasPicture ? (
              <ThemedText type="footnote" accessibilityRole="alert" style={styles.center}>
                Couldn’t load the title card preview.
              </ThemedText>
            ) : null}
            {!picture && hasPicture && (
              <ThemedText type="footnote" style={styles.center}>
                {saved === 'image' ? 'Current card: photo' : `Current card at ${formatTime(saved)}`}
              </ThemedText>
            )}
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
          {picture && (
            <PrimaryButton
              testID="titleCard.use"
              label="Use this photo"
              disabled={busy}
              busy={operation === 'save'}
              onPress={() => void save(picture)}
            />
          )}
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
});
