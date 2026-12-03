import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  I18nManager,
  Image as NativeImage,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPair } from '@/components/button-pair';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Opacity, Radius, Spacing } from '@/constants/theme';
import { getDraftName } from '@/db/drafts';
import { getIOSSetupCapabilities } from '@/features/ios-setup/capabilities';
import {
  availableSetupGuides,
  type GuidePhoto,
  type SetupGuide,
} from '@/features/ios-setup/guides';
import { getActiveCaptureProject } from '@/features/screen-capture/active-project';
import { useToast } from '@/features/toast/toast-provider';
import { useTheme } from '@/hooks/use-theme';
import { markIOSSetupViewed } from '@/shell/standalone/ios-setup-tip';

const featuredCardColor = '#302027';
const featuredLabelColor = '#FFBDBF';

export default function IOSSetupScreen() {
  const { topic } = useLocalSearchParams<{ topic?: string }>();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const guides = useMemo(
    () =>
      availableSetupGuides(
        getIOSSetupCapabilities(),
        Platform.OS === 'ios' && Platform.isPad,
        parseInt(String(Platform.Version), 10),
      ),
    [],
  );
  const selected = guides.find((guide) => guide.id === topic);
  useEffect(() => {
    markIOSSetupViewed();
  }, []);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const showOverview = () => router.setParams({ topic: undefined });

  return (
    <View
      style={[styles.screen, { backgroundColor: theme.groupedBackground, paddingTop: insets.top }]}
      onAccessibilityEscape={selected ? showOverview : close}>
      {selected ? (
        <StepGuide key={selected.id} guide={selected} showOverview={showOverview} />
      ) : (
        <Overview
          guides={guides}
          open={(guide) => router.setParams({ topic: guide.id })}
          close={close}
        />
      )}
    </View>
  );
}

function Overview({
  guides,
  open,
  close,
}: {
  guides: SetupGuide[];
  open: (guide: SetupGuide) => void;
  close: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [featured, ...others] = guides;
  const featurePhoto = featured?.cover;
  const { fontScale, width } = useWindowDimensions();

  return (
    <>
      <ScrollView contentContainerStyle={[styles.scrollContent, styles.overviewFill]}>
        <View style={[styles.column, styles.overviewFill]}>
          <ThemedText type="subheadlineEmphasized" themeColor="textSecondary">
            iOS setup
          </ThemedText>
          <ThemedText type="largeTitle" accessibilityRole="header" style={styles.headline}>
            Catch the next beat
          </ThemedText>
          <ThemedText style={styles.intro}>
            A beat can be a quick demo, a decision, or a detail worth showing. Open the project
            you’re working on, then use a shortcut to collect short clips throughout the day.
          </ThemedText>

          {featured && (
            <Pressable
              testID={`ios-setup.topic.${featured.id}`}
              accessibilityRole="link"
              accessibilityLabel={`Recommended guide: ${featured.title}. ${featured.summary}`}
              onPress={() => open(featured)}
              style={({ pressed }) => [styles.feature, pressed && styles.pressed]}>
              <View style={styles.featureText}>
                <ThemedText type="footnote" style={styles.featureLabel}>
                  Recommended on this device
                </ThemedText>
                <ThemedText type="title2" style={styles.featureTitle}>
                  {featured.title}
                </ThemedText>
                <ThemedText type="subheadline" style={styles.featureBody}>
                  {featured.summary}
                </ThemedText>
                <View style={styles.featureLink}>
                  <ThemedText type="subheadlineEmphasized" style={styles.featureLabel}>
                    Set it up
                  </ThemedText>
                  <Icon
                    name={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
                    size={14}
                    tintColor={featuredLabelColor}
                  />
                </View>
              </View>
              {featurePhoto && fontScale < 1.5 && width > 335 && (
                <Image
                  source={featurePhoto.source}
                  accessible={false}
                  style={styles.featurePhoto}
                  contentFit="cover"
                />
              )}
            </Pressable>
          )}
          {others.length > 0 && (
            <View style={styles.remainingGuides}>
              <ThemedText type="headline" accessibilityRole="header" style={styles.moreTitle}>
                More ways to capture
              </ThemedText>
              <View style={[styles.list, { backgroundColor: theme.card }]}>
                {others.map((guide, i) => (
                  <Pressable
                    key={guide.id}
                    testID={`ios-setup.topic.${guide.id}`}
                    accessibilityRole="link"
                    accessibilityLabel={`${guide.title}. ${guide.summary}`}
                    onPress={() => open(guide)}
                    style={({ pressed }) => [
                      styles.row,
                      {
                        backgroundColor: pressed ? theme.backgroundSelected : theme.card,
                        borderColor: theme.border,
                      },
                      i > 0 && styles.divider,
                    ]}>
                    <View style={[styles.glyph, { backgroundColor: theme.groupedBackground }]}>
                      <Icon name={guide.icon} size={20} tintColor={theme.text} />
                    </View>
                    <View style={styles.rowText}>
                      <ThemedText type="headline">{guide.title}</ThemedText>
                      <ThemedText type="subheadline" themeColor="textSecondary">
                        {guide.summary}
                      </ThemedText>
                    </View>
                    <Icon
                      name={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
                      size={14}
                      tintColor={theme.textSecondary}
                    />
                  </Pressable>
                ))}
              </View>
            </View>
          )}
          {!featured && (
            <ThemedText>
              To add a beat on this device, open a project in Pulse and tap + in its editor.
            </ThemedText>
          )}
        </View>
      </ScrollView>
      <View
        style={[
          styles.footer,
          { borderColor: theme.border, paddingBottom: Math.max(insets.bottom, Spacing.three) },
        ]}>
        <View style={styles.footerColumn}>
          {featured ? (
            <ButtonPair
              secondary={{ label: 'Close', variant: 'card', onPress: close }}
              primary={{
                label: 'Start setup',
                onPress: () => open(featured),
                accessibilityHint: `Opens the ${featured.title} guide`,
              }}
            />
          ) : (
            <PrimaryButton label="Close" variant="card" onPress={close} />
          )}
        </View>
      </View>
    </>
  );
}

function StepGuide({ guide, showOverview }: { guide: SetupGuide; showOverview: () => void }) {
  const [index, setIndex] = useState(0);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const heading = useRef<View>(null);
  const [destination, setDestination] = useState<string | null>();
  useEffect(() => {
    if (guide.id !== 'screen-recording') return;
    let active = true;
    void (async () => {
      const id = await getActiveCaptureProject();
      const name = id ? (await getDraftName(id)) || 'Untitled' : null;
      if (active) setDestination(name);
    })().catch(() => {
      /* The guide is still usable while the project library is unavailable. */
    });
    return () => {
      active = false;
    };
  }, [guide.id]);
  const step = guide.steps[index];
  const last = index === guide.steps.length - 1;
  const back = () => (index === 0 ? showOverview() : setIndex(index - 1));

  const focusStep = () => {
    if (heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
  };

  return (
    <>
      <ScrollView key={index} contentContainerStyle={styles.scrollContent}>
        <View style={styles.column}>
          <View style={styles.topicHeader}>
            <View style={[styles.glyph, { backgroundColor: theme.card }]}>
              <Icon name={guide.icon} size={20} tintColor={theme.accent} />
            </View>
            <ThemedText type="headline" style={styles.topicName}>
              {guide.title}
            </ThemedText>
          </View>
          <View style={styles.progress} accessible={false}>
            {guide.steps.map((item, i) => (
              <View
                key={item.title}
                style={[
                  styles.segment,
                  { backgroundColor: i <= index ? theme.accent : theme.border },
                ]}
              />
            ))}
          </View>
          <View
            ref={heading}
            accessible
            accessibilityRole="header"
            accessibilityLabel={`${guide.title}. Step ${index + 1} of ${guide.steps.length}. ${step.title}`}
            onLayout={focusStep}
            style={styles.stepHeading}>
            <ThemedText type="subheadlineEmphasized" themeColor="textSecondary">
              Step {index + 1} of {guide.steps.length}
            </ThemedText>
            <ThemedText type="largeTitle" style={styles.headline}>
              {step.title}
            </ThemedText>
          </View>
          <ThemedText style={styles.instruction}>{step.instruction}</ThemedText>
          {destination !== undefined && index === 0 && (
            <View style={[styles.still, { backgroundColor: theme.card }]}>
              <Icon name="folder" size={20} tintColor={theme.textSecondary} />
              <View style={styles.rowText}>
                <ThemedText type="footnote" themeColor="textSecondary">
                  Current project
                </ThemedText>
                <ThemedText type="subheadlineEmphasized">
                  {destination ?? 'Your next recording starts a new project.'}
                </ThemedText>
              </View>
            </View>
          )}
          {step.photo && <StepPhoto photo={step.photo} />}
          {guide.id === 'screen-recording' && last && (
            <View style={[styles.still, { backgroundColor: theme.card }]}>
              <Icon name="photo.on.rectangle" size={22} tintColor={theme.text} />
              <View style={styles.rowText}>
                <ThemedText type="headline">Just need a screenshot?</ThemedText>
                <ThemedText type="subheadline">
                  Save it to Photos. In your Pulse project, tap +, choose Photo, and select the
                  screenshot to add it as a beat.
                </ThemedText>
              </View>
            </View>
          )}
          {last && (
            <Pressable
              accessibilityRole="link"
              onPress={() => {
                void Linking.openURL(guide.appleHelp).catch(() =>
                  showToast({
                    kind: 'error',
                    title: 'Couldn’t open Apple’s guide',
                    message: 'Check your connection and try again.',
                  }),
                );
              }}
              style={({ pressed }) => [styles.appleLink, pressed && styles.pressed]}>
              <Icon name="link" size={16} tintColor={theme.textSecondary} />
              <ThemedText type="subheadline" style={styles.underline}>
                Read Apple’s instructions
              </ThemedText>
            </Pressable>
          )}
        </View>
      </ScrollView>
      <View
        style={[
          styles.footer,
          { borderColor: theme.border, paddingBottom: Math.max(insets.bottom, Spacing.three) },
        ]}>
        <View style={styles.footerColumn}>
          <ButtonPair
            secondary={{
              label: index === 0 ? 'All guides' : 'Back',
              variant: 'card',
              onPress: back,
            }}
            primary={{
              label: last ? 'All guides' : 'Next step',
              onPress: last ? showOverview : () => setIndex(index + 1),
            }}
          />
        </View>
      </View>
    </>
  );
}

function StepPhoto({ photo }: { photo: GuidePhoto }) {
  const [expanded, setExpanded] = useState(false);
  const { height } = useWindowDimensions();
  const theme = useTheme();
  const source = NativeImage.resolveAssetSource(photo.source);
  const dimensions =
    expanded && source?.width && source.height
      ? { aspectRatio: source.width / source.height }
      : { height: Math.min(410, Math.max(220, height * 0.4)) };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${photo.description} ${expanded ? 'Fit screenshot' : 'Enlarge screenshot'}`}
      accessibilityState={{ expanded }}
      onPress={() => setExpanded((open) => !open)}
      style={({ pressed }) => [
        styles.photoPanel,
        { backgroundColor: theme.card },
        pressed && styles.pressed,
      ]}>
      <Image
        source={photo.source}
        accessible={false}
        contentFit="contain"
        style={[styles.stepPhoto, dimensions]}
      />
      <ThemedText type="footnote" themeColor="textSecondary" style={styles.photoLink}>
        {expanded ? 'Fit screenshot' : 'Enlarge screenshot'}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  overviewFill: { flexGrow: 1 },
  remainingGuides: { marginTop: 'auto' },
  photoLink: { alignSelf: 'center', paddingTop: Spacing.two, textDecorationLine: 'underline' },
  scrollContent: {
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.four,
  },
  column: { width: '100%', maxWidth: 560 },
  headline: { fontWeight: '700', letterSpacing: -0.8, marginTop: Spacing.one },
  intro: { marginTop: Spacing.two },
  feature: {
    marginTop: Spacing.four,
    borderRadius: 20,
    borderCurve: 'continuous',
    backgroundColor: featuredCardColor,
    padding: 18,
    gap: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
  },
  featureText: { flex: 1, gap: Spacing.one },
  featureLabel: { color: featuredLabelColor, fontWeight: '600' },
  featureTitle: { color: '#FFFFFF', fontWeight: '700' },
  featureBody: { color: '#F3E9EC' },
  featureLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    marginTop: Spacing.two,
  },
  featurePhoto: { width: 83, height: 114, borderRadius: 12, borderCurve: 'continuous' },
  moreTitle: { marginTop: Spacing.four, marginBottom: Spacing.two },
  list: { borderRadius: Radius.card, borderCurve: 'continuous', overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62, padding: 14 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  glyph: {
    width: 35,
    height: 35,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: { flex: 1, gap: 3 },
  topicHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  topicName: { flex: 1 },
  progress: { flexDirection: 'row', gap: Spacing.one, marginVertical: Spacing.three },
  segment: { flex: 1, height: 4, borderRadius: 2 },
  stepHeading: { gap: Spacing.one },
  instruction: { marginTop: Spacing.two },
  photoPanel: {
    marginTop: Spacing.three,
    padding: 12,
    borderRadius: Radius.card,
    borderCurve: 'continuous',
  },
  stepPhoto: { width: '100%', borderRadius: 8 },
  still: {
    flexDirection: 'row',
    gap: 12,
    marginTop: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.card,
  },
  appleLink: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  underline: { textDecorationLine: 'underline' },
  pressed: { opacity: Opacity.pressed },
  footer: {
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.one,
  },
  footerColumn: { width: '100%', maxWidth: 560 },
});
