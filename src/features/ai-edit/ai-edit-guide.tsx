import { Image } from 'expo-image';
import { useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPair } from '@/components/button-pair';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { DEFAULT_CUE_AFTER_MS, DEFAULT_CUE_BEFORE_MS, DEFAULT_CUE_WORD } from './project-plan';

const pages = [
  {
    title: 'Narration only',
    instruction:
      'Use this for a demo with a separately recorded voiceover. Pulse keeps the picture wherever a take plays, including pauses inside that take. The voiceover becomes the soundtrack.',
    tip: 'Open a project with video. If it has no audible narration, add a voiceover in the editor or unmute the narration track.',
    image: require('../../../screenshots/validation/ai-edit/project-modes/apply.png'),
    imageLabel: 'AI edit with Narration only selected above Apply to this project.',
    imagePosition: { top: '89%' },
    aspectRatio: 1.75,
  },
  {
    title: 'Spoken cue',
    instruction: `Choose a single word from the saved captions. For each match, Pulse keeps the picture around the word’s midpoint. The defaults are “${DEFAULT_CUE_WORD}”, ${DEFAULT_CUE_BEFORE_MS} ms before and ${DEFAULT_CUE_AFTER_MS} ms after. Increase either time to keep more of the action.`,
    tip: 'If captions are missing, generate them for the audible clips and voiceovers. If no cue matches, check the word in those captions. The edit runs offline using their timing.',
    image: require('../../../screenshots/validation/ai-edit/project-modes/cue-settings.png'),
    imageLabel: 'The cue word field and the two timing fields in milliseconds.',
    imagePosition: { top: '57%' },
    aspectRatio: 2.16,
  },
  {
    title: 'Review the edit',
    instruction:
      'Tap Apply to this project, then play the shortened timeline. One Undo restores all the cuts and the previous audio mix. Redo brings the edit back, even after reopening the project.',
    tip: 'To try another cue or timing on the full video, undo first. Choose Create edited copy to compare both versions, or if the edit is too large for Undo.',
    image: require('../../../screenshots/validation/ai-edit/project-modes/editor-after.png'),
    imageLabel:
      'The shortened timeline shows 1.5 seconds of picture, Take 1 and the enabled Undo arrow.',
    imagePosition: { top: '94%' },
    aspectRatio: 1.2,
  },
] as const;

export function AiEditGuide({ onClose }: { onClose: () => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(0);
  const heading = useRef<View>(null);
  const page = pages[index];
  const scroll = useRef<ScrollView>(null);
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const [offset, setOffset] = useState(0);
  const canScrollUp = offset > 1;
  const canScrollDown = viewport > 0 && content - viewport - offset > 1;

  function advance(direction: 1 | -1) {
    if (direction === 1 ? canScrollDown : canScrollUp) {
      // Leave some overlap so the reader can pick up where they left off.
      const distance = Math.max(1, viewport - 32);
      scroll.current?.scrollTo({ y: Math.max(0, offset + direction * distance), animated: false });
      return;
    }
    setOffset(0);
    setContent(0);
    setIndex(Math.min(pages.length - 1, Math.max(0, index + direction)));
  }

  return (
    <View
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
      style={[styles.screen, { backgroundColor: theme.background, paddingTop: insets.top }]}>
      <ScrollView
        key={index}
        ref={scroll}
        contentContainerStyle={styles.content}
        onLayout={(event) => setViewport(event.nativeEvent.layout.height)}
        onContentSizeChange={(_, height) => setContent(height)}
        onScroll={(event) => setOffset(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={32}>
        <View
          accessible
          accessibilityRole="header"
          accessibilityLabel={`AI edit guide, ${index + 1} of ${pages.length}. ${page.title}`}
          testID="ai-edit.guide.title"
          ref={heading}
          onLayout={() => {
            if (heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
          }}>
          <ThemedText type="subheadlineEmphasized" themeColor="textSecondary">
            AI edit guide · {index + 1} of {pages.length}
          </ThemedText>
          <ThemedText type="largeTitle">{page.title}</ThemedText>
        </View>
        <ThemedText>{page.instruction}</ThemedText>
        <Image
          accessible
          accessibilityLabel={page.imageLabel}
          accessibilityIgnoresInvertColors
          testID="ai-edit.guide.image"
          source={page.image}
          contentFit="cover"
          contentPosition={page.imagePosition}
          style={[styles.image, { borderColor: theme.border, aspectRatio: page.aspectRatio }]}
        />
        <ThemedText>{page.tip}</ThemedText>
      </ScrollView>
      <View
        style={[
          styles.footer,
          { borderColor: theme.border, paddingBottom: Math.max(insets.bottom, Spacing.two) },
        ]}>
        <ButtonPair
          secondary={{
            label: canScrollUp ? 'Scroll up' : 'Previous',
            variant: 'card',
            testID: 'ai-edit.guide.previous',
            disabled: index === 0 && !canScrollUp,
            onPress: () => advance(-1),
          }}
          primary={{
            label: canScrollDown ? 'Read more' : 'Next',
            testID: 'ai-edit.guide.next',
            disabled: index === pages.length - 1 && !canScrollDown,
            onPress: () => advance(1),
          }}
        />
        <Pressable
          accessibilityRole="button"
          testID="ai-edit.guide.close"
          style={styles.close}
          onPress={onClose}>
          <ThemedText type="headline">Back to AI edit</ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { gap: Spacing.three, padding: Spacing.four },
  image: {
    width: '100%',
    borderRadius: Radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.three,
    gap: Spacing.one,
  },
  close: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
