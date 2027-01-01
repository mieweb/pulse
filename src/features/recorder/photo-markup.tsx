import { Canvas, createPicture, Image, Picture, type SkImage } from '@shopify/react-native-skia';
import { Highlighter } from 'lucide-react-native';
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassPill } from '@/components/glass-pill';
import { Icon, type IconName } from '@/components/icon';
import { Opacity, SystemColors } from '@/constants/theme';

import {
  contrastingInk,
  extendMark,
  photoPoint,
  type PhotoMark,
  type PhotoPoint,
} from './photo-markup-model';
import { drawPhotoMarkup, loadMarkupImage } from './photo-markup-render';

const TOOLS: { tool: PhotoMark['tool']; label: string; icon?: IconName }[] = [
  { tool: 'pen', label: 'Pen', icon: 'pencil' },
  { tool: 'highlighter', label: 'Highlighter' },
  { tool: 'circle', label: 'Circle', icon: 'circle' },
  { tool: 'arrow', label: 'Arrow', icon: 'arrow.up.right' },
  { tool: 'text', label: 'Text' },
];
const COLORS = [
  ['Red', SystemColors.red.dark],
  ['Yellow', SystemColors.yellow.dark],
  ['Green', SystemColors.green.dark],
  ['Blue', SystemColors.blue.dark],
  ['White', '#FFFFFF'],
  ['Black', '#000000'],
] as const;
const DIRECTIONS = [
  { label: 'Left', icon: 'arrow.left', x: -1, y: 0 },
  { label: 'Up', icon: 'arrow.up', x: 0, y: -1 },
  { label: 'Down', icon: 'arrow.down', x: 0, y: 1 },
  { label: 'Right', icon: 'arrow.right', x: 1, y: 0 },
] as const;
const CENTER = { x: 0.5, y: 0.5 };
const TARGET = Platform.OS === 'android' ? 48 : 44;
type Preview = { image: string; marks: readonly PhotoMark[] };
type Props = Preview & {
  onAdd: (mark: PhotoMark) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onDone: () => void;
  onCancel: () => void;
};

function Button({
  id,
  label,
  icon,
  children,
  onPress,
  selected,
  primary,
  hint,
}: {
  id: string;
  label: string;
  icon?: IconName;
  children?: ReactNode;
  onPress?: () => void;
  selected?: boolean;
  primary?: boolean;
  hint?: string;
}) {
  return (
    <Pressable
      testID={'recorder.markup.' + id}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ selected, disabled: !onPress }}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        selected && styles.selected,
        primary && styles.primary,
        !onPress ? styles.disabled : pressed && styles.pressed,
      ]}>
      {icon ? (
        <Icon name={icon} tintColor="#fff" size={21} />
      ) : (
        (children ?? (
          <Text maxFontSizeMultiplier={1.3} style={[styles.label, primary && styles.dark]}>
            {label}
          </Text>
        ))
      )}
    </Pressable>
  );
}

type Drawing = {
  tool: PhotoMark['tool'];
  color: string;
  aim: PhotoPoint | null;
  preview?: PhotoMark;
  onAdd: Props['onAdd'];
  onText: (point: PhotoPoint) => void;
  onAim: (point: PhotoPoint) => void;
};

/** The responder is exactly the bounds of the photo, with no letterboxing in its coordinates. */
function PhotoBoard({ image, marks, drawing }: Preview & { drawing?: Drawing }) {
  const [source, setSource] = useState<SkImage | null | undefined>();
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [stroke, setStroke] = useState<PhotoMark>();
  const points = useRef<PhotoPoint[]>([]);
  useEffect(() => {
    let live = true;
    void loadMarkupImage(image).then(
      (photo) => {
        if (live) setSource(photo);
        else photo.dispose();
      },
      () => {
        if (live) setSource(null);
      },
    );
    return () => {
      live = false;
    };
  }, [image]);
  const scale = source ? Math.min(frame.width / source.width(), frame.height / source.height()) : 0;
  const width = source ? source.width() * scale : 0;
  const height = source ? source.height() * scale : 0;
  const picture = useMemo(
    () =>
      marks.length && width > 0
        ? createPicture((canvas) => drawPhotoMarkup(canvas, marks, width, height), {
            width,
            height,
          })
        : null,
    [marks, width, height],
  );
  const draft = stroke ?? drawing?.preview;
  const current =
    draft && width > 0
      ? createPicture((canvas) => drawPhotoMarkup(canvas, [draft], width, height), {
          width,
          height,
        })
      : null;
  const aim = drawing?.aim;
  const touch = ({ nativeEvent: e }: GestureResponderEvent, finish = false) => {
    if (!drawing || !width || !height) return;
    const point = photoPoint(e.locationX / width, e.locationY / height);
    if (aim) {
      drawing.onAim(point);
    } else if (drawing.tool === 'text') {
      if (finish) drawing.onText(point);
    } else {
      points.current = extendMark(points.current, drawing.tool, point);
      const mark = { tool: drawing.tool, color: drawing.color, points: points.current };
      if (finish) {
        setStroke(undefined);
        drawing.onAdd(mark);
      } else setStroke(mark);
    }
  };
  return (
    <View style={styles.board} onLayout={({ nativeEvent }) => setFrame(nativeEvent.layout)}>
      {!source ? (
        source === null ? (
          <Text accessibilityRole="alert" style={styles.label}>
            Couldn’t open the photo.
          </Text>
        ) : (
          <ActivityIndicator color="#fff" accessibilityLabel="Opening photo" />
        )
      ) : (
        width > 0 && (
          <View
            // Photo coordinates always increase from the left, including in an RTL interface.
            style={{ width, height, direction: 'ltr' }}
            testID="recorder.markup.canvas"
            accessible={!!drawing}
            accessibilityRole="image"
            accessibilityLabel="Photo"
            accessibilityHint="Use the position controls to place a mark without dragging."
            onStartShouldSetResponder={() => !!drawing}
            onResponderGrant={(e) => {
              points.current = [];
              touch(e);
            }}
            onResponderMove={(e) => touch(e)}
            onResponderRelease={(e) => touch(e, true)}
            onResponderTerminate={() => setStroke(undefined)}>
            <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
              <Image image={source} x={0} y={0} width={width} height={height} fit="fill" />
              {picture && <Picture picture={picture} />}
              {current && <Picture picture={current} />}
            </Canvas>
            {aim && (
              <View
                pointerEvents="none"
                style={[styles.target, { start: aim.x * width - 12, top: aim.y * height - 12 }]}>
                <Icon name="scope" size={24} tintColor="#fff" />
              </View>
            )}
          </View>
        )
      )}
    </View>
  );
}

export function PhotoMarkupPreview({ image, marks }: Preview) {
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <PhotoBoard key={image} image={image} marks={marks} />
    </View>
  );
}

export function PhotoMarkup({ image, marks, onAdd, onUndo, onRedo, onDone, onCancel }: Props) {
  const insets = useSafeAreaInsets();
  const [tool, setTool] = useState<PhotoMark['tool']>('pen');
  const [color, setColor] = useState<string>(COLORS[0][1]);
  const [aim, setAim] = useState<PhotoPoint | null>(null);
  const [start, setStart] = useState<PhotoPoint | null>(null);
  const [at, setAt] = useState<PhotoPoint | null>(null);
  const [text, setText] = useState('');
  const label: PhotoMark | undefined =
    at && text.trim() ? { tool: 'text', at, color, text: text.trim() } : undefined;
  const preview = start && aim && tool !== 'text' ? { tool, color, points: [start, aim] } : label;
  const endText = () => {
    setAt(null);
    setText('');
  };
  const addText = () => {
    if (!label) return;
    onAdd(label);
    // The crosshair would cover the middle of the new label.
    setAim(null);
    endText();
  };
  const cancel = () => {
    if (at) endText();
    else if (aim) {
      setStart(null);
      setAim(null);
    } else onCancel();
  };
  const onBack = useEffectEvent(cancel);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, []);
  const place = () => {
    if (!aim) return;
    if (tool === 'text') setAt(aim);
    else if (start) {
      onAdd({ tool, color, points: [start, aim] });
      setStart(null);
    } else setStart(aim);
  };
  return (
    <KeyboardAvoidingView
      style={[StyleSheet.absoluteFill, styles.editor]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      accessibilityViewIsModal
      onAccessibilityEscape={cancel}>
      <View
        style={[
          styles.root,
          {
            paddingTop: insets.top,
            paddingBottom: Math.max(insets.bottom, 8),
            paddingHorizontal: Math.max(insets.left, insets.right, 4),
          },
        ]}>
        <PhotoBoard
          key={image}
          image={image}
          marks={marks}
          drawing={{
            tool,
            color,
            aim: at ? null : aim,
            preview,
            onAdd,
            onText: setAt,
            onAim: setAim,
          }}
        />
        {at ? (
          <View style={styles.row}>
            <Button id="cancelText" label="Cancel text" icon="xmark" onPress={endText} />
            <TextInput
              autoFocus
              testID="recorder.markup.input"
              accessibilityLabel="Photo text"
              placeholder="Add text"
              placeholderTextColor="#bdbdc2"
              style={styles.input}
              value={text}
              maxLength={160}
              maxFontSizeMultiplier={1.3}
              onChangeText={setText}
              onSubmitEditing={addText}
              returnKeyType="done"
              submitBehavior="submit"
            />
            <Button
              id="addText"
              label="Add text"
              icon="checkmark"
              onPress={label ? addText : undefined}
            />
          </View>
        ) : (
          <>
            <GlassPill style={styles.panel} tintColor="rgba(42,42,46,0.92)">
              <View style={styles.row}>
                {TOOLS.map((item) => (
                  <Button
                    key={item.tool}
                    id={item.tool}
                    label={item.label}
                    selected={tool === item.tool}
                    icon={item.icon}
                    hint={
                      item.tool === 'text'
                        ? 'Tap the photo to enter text.'
                        : 'Draw on the photo or use the position controls.'
                    }
                    onPress={() => {
                      setTool(item.tool);
                      setStart(null);
                    }}>
                    {item.tool === 'highlighter' ? (
                      <Highlighter size={21} color="#fff" />
                    ) : (
                      <Text style={styles.lettering} maxFontSizeMultiplier={1.15}>
                        Aa
                      </Text>
                    )}
                  </Button>
                ))}
                <Button
                  id="position"
                  label="Position without dragging"
                  icon="scope"
                  selected={!!aim}
                  onPress={() => {
                    setAim(aim ? null : CENTER);
                    setStart(null);
                  }}
                />
              </View>
              <View style={styles.row}>
                {aim ? (
                  <>
                    {DIRECTIONS.map(({ label, icon, x, y }) => (
                      <Button
                        key={label}
                        id={label.toLowerCase()}
                        icon={icon}
                        label={'Move ' + label.toLowerCase()}
                        onPress={() => setAim(photoPoint(aim.x + x / 20, aim.y + y / 20))}
                      />
                    ))}
                    <Button
                      id="place"
                      label={tool === 'text' || start ? 'Place' : 'Start'}
                      primary
                      onPress={place}
                    />
                  </>
                ) : (
                  COLORS.map(([name, value]) => (
                    <Button
                      key={name}
                      id={name.toLowerCase()}
                      label={name}
                      selected={color === value}
                      onPress={() => setColor(value)}>
                      <View style={[styles.swatch, { backgroundColor: value }]}>
                        {color === value && (
                          <Icon
                            name="checkmark"
                            tintColor={contrastingInk(value)}
                            size={16}
                            weight="bold"
                          />
                        )}
                      </View>
                    </Button>
                  ))
                )}
              </View>
            </GlassPill>
            <View style={styles.row}>
              <Button id="cancel" label="Cancel" onPress={onCancel} />
              <Button
                id="undo"
                label="Undo"
                icon="arrow.uturn.backward"
                onPress={start ? () => setStart(null) : onUndo}
              />
              <Button
                id="redo"
                label="Redo"
                icon="arrow.uturn.forward"
                onPress={start ? undefined : onRedo}
              />
              <Button
                id="done"
                label="Done"
                primary
                onPress={() => {
                  if (preview) onAdd(preview);
                  onDone();
                }}
              />
            </View>
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  editor: { backgroundColor: '#000' },
  root: { flex: 1, alignItems: 'center', gap: 8 },
  board: {
    flex: 1,
    alignSelf: 'stretch',
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  panel: { borderRadius: 26, padding: 4 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
    maxWidth: 344,
    width: TARGET * 6,
  },
  button: {
    minWidth: TARGET,
    minHeight: TARGET,
    borderRadius: TARGET / 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  selected: { backgroundColor: 'rgba(255,255,255,0.22)' },
  primary: { backgroundColor: '#fff', paddingHorizontal: 14 },
  label: { fontSize: 15, fontWeight: '600', color: '#fff' },
  lettering: { fontSize: 19, fontWeight: '600', color: '#fff' },
  dark: { color: '#111' },
  swatch: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: '#ffffff66',
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    flex: 1,
    minHeight: TARGET,
    paddingHorizontal: 12,
    color: '#fff',
    backgroundColor: '#333',
    borderRadius: 14,
    fontSize: 17,
  },
  target: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#0009',
  },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
