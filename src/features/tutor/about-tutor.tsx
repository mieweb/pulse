import { useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDuration } from '@/utils/format';
import { formatDateTime } from '@/utils/relative-date';

import { answerQuestion, questions, type Graduation } from './graduation';
import { LessonPlayer } from './lessons';
import { type LessonId, lessonDuration, lessonIds, lessons } from './lessons-data';
import { setTutorPaused, useTutorPausedUntil } from './use-tutor';

const decisions = {
  confirm: {
    title: 'Are you sure?',
    message:
      'Pause coaching and the hook check on longer Pulses? You can still choose a hook yourself.',
    action: 'I’m sure',
  },
  reconfirm: {
    title: 'Are you really sure?',
    message:
      'Make four quick editing calls to graduate. Miss one and you’ll get a short lesson and another try.',
    action: 'Take the test',
  },
  passed: {
    title: 'You know what you’re doing.',
    message:
      'All four right. Coaching will return automatically after 30 days. Come back here to turn it on sooner.',
    action: 'Pause the tutor for 30 days',
  },
};

export function AboutTutor() {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        testID="about.tutor"
        accessibilityRole="button"
        accessibilityLabel="Pulse Tutor"
        accessibilityHint="Watch short lessons and manage coaching"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [
          styles.row,
          pressed && { backgroundColor: theme.backgroundSelected },
        ]}>
        <Icon name="video.badge.plus" size={20} tintColor={theme.accent} scalesWithText />
        <ThemedText themeColor="accent" style={styles.label}>
          Pulse Tutor
        </ThemedText>
      </Pressable>
      {open && <TutorLibrary onClose={() => setOpen(false)} />}
    </>
  );
}

function TutorLibrary({ onClose }: { onClose: () => void }) {
  const theme = useTheme();
  const pausedUntil = useTutorPausedUntil();
  const [lesson, setLesson] = useState<LessonId | null>(null);
  const [quiz, setQuiz] = useState<Graduation | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  const save = async (pause: boolean) => {
    setSaving(true);
    setError(false);
    try {
      await setTutorPaused(pause);
      setQuiz(null);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };
  const back = () => {
    if (saving) return;
    setError(false);
    if (lesson) setLesson(null);
    else if (quiz?.step === 'review') setQuiz({ step: 'question', index: quiz.index });
    else if (quiz) setQuiz(null);
    else onClose();
  };

  return (
    <BottomActionSheet onClose={back}>
      {error && (
        <ThemedText accessibilityRole="alert">
          Couldn’t save your coaching preference. Try again.
        </ThemedText>
      )}
      {lesson ? (
        <LessonPlayer lesson={lesson} onClose={back} closeLabel="Back to lessons" />
      ) : quiz ? (
        <>
          {quiz.step === 'review' ? (
            <LessonPlayer
              lesson={questions[quiz.index].lesson}
              onClose={back}
              closeLabel="Try again"
            />
          ) : (
            <ScrollView
              key={quiz.step === 'question' ? quiz.index : quiz.step}
              style={styles.scroll}
              contentContainerStyle={styles.content}>
              {quiz.step === 'question' ? (
                <>
                  <ThemedText type="footnote" themeColor="textSecondary">
                    Question {quiz.index + 1} of {questions.length}
                  </ThemedText>
                  <ThemedText
                    type="title2"
                    accessibilityRole="header"
                    onLayout={(event) =>
                      AccessibilityInfo.sendAccessibilityEvent(event.currentTarget, 'focus')
                    }
                    accessibilityLiveRegion="polite">
                    {questions[quiz.index].prompt}
                  </ThemedText>
                  {questions[quiz.index].options.map((option, choice) => (
                    <PrimaryButton
                      key={option}
                      testID={`tutor.question.${quiz.index}.${choice}`}
                      variant="card"
                      label={option}
                      truncate="never"
                      onPress={() => setQuiz(answerQuestion(quiz.index, choice))}
                    />
                  ))}
                </>
              ) : (
                <>
                  <ThemedText
                    type="title2"
                    accessibilityRole="header"
                    onLayout={(event) =>
                      AccessibilityInfo.sendAccessibilityEvent(event.currentTarget, 'focus')
                    }
                    accessibilityLiveRegion="polite">
                    {decisions[quiz.step].title}
                  </ThemedText>
                  <ThemedText>{decisions[quiz.step].message}</ThemedText>
                  <PrimaryButton
                    label={decisions[quiz.step].action}
                    truncate="never"
                    disabled={saving}
                    busy={saving}
                    onPress={() => {
                      if (quiz.step === 'confirm') setQuiz({ step: 'reconfirm' });
                      else if (quiz.step === 'reconfirm') setQuiz({ step: 'question', index: 0 });
                      else void save(true);
                    }}
                  />
                </>
              )}
            </ScrollView>
          )}
          <PrimaryButton
            label="Keep helping me"
            variant="card"
            disabled={saving}
            onPress={() => {
              setQuiz(null);
              setError(false);
            }}
          />
        </>
      ) : (
        <>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
            <ThemedText type="title2" accessibilityRole="header">
              Pulse Tutor
            </ThemedText>
            <ThemedText
              themeColor="textSecondary"
              type="subheadline"
              accessibilityLiveRegion="polite">
              {pausedUntil
                ? `Coaching paused until ${formatDateTime(pausedUntil)}.`
                : 'Short, illustrated lessons. Watch any of them offline.'}
            </ThemedText>
            <View>
              {lessonIds.map((id) => {
                const time = formatDuration(lessonDuration(id) * 1000);
                return (
                  <Pressable
                    key={id}
                    testID={`tutor.lesson.${id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`${lessons[id].title}, ${lessonDuration(id)} seconds`}
                    onPress={() => setLesson(id)}
                    style={({ pressed }) => [
                      styles.row,
                      styles.lesson,
                      { borderColor: theme.border },
                      pressed && { backgroundColor: theme.backgroundSelected },
                    ]}>
                    <Icon name="play.fill" size={15} tintColor={theme.accent} />
                    <ThemedText style={styles.label}>{lessons[id].title}</ThemedText>
                    <ThemedText type="footnote" themeColor="textSecondary">
                      {time}
                    </ThemedText>
                  </Pressable>
                );
              })}
            </View>
            <PrimaryButton
              label={pausedUntil ? 'Resume coaching' : 'I know what I’m doing'}
              variant="card"
              disabled={saving}
              busy={saving}
              onPress={() => {
                setError(false);
                if (pausedUntil) void save(false);
                else setQuiz({ step: 'confirm' });
              }}
            />
          </ScrollView>
          <PrimaryButton label="Close" disabled={saving} onPress={back} />
        </>
      )}
    </BottomActionSheet>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    minHeight: 48,
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
  },
  label: { flex: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { padding: Spacing.two, gap: Spacing.three },
  list: { padding: Spacing.two, gap: Spacing.two },
  lesson: { borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 0 },
});
