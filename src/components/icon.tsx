import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpRight,
  AudioWaveform,
  Bug,
  Camera,
  Captions,
  Clapperboard,
  Check,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CircleSlash,
  CircleX,
  CloudUpload,
  Columns3,
  Contrast,
  ClipboardPaste,
  Copy,
  Crosshair,
  Crop,
  Download,
  Ellipsis,
  EyeOff,
  FileText,
  Film,
  FlipHorizontal2,
  Folder,
  GripHorizontal,
  History,
  Image as ImageGlyph,
  Info,
  Layers,
  Link,
  Lock,
  Magnet,
  Maximize,
  Minimize,
  type LucideIcon,
  Merge,
  MessageSquareText,
  Mic,
  MicOff,
  Minus,
  Monitor,
  Moon,
  Move,
  MoveHorizontal,
  Pause,
  Orbit,
  Pencil,
  Play,
  Plus,
  Redo2,
  RectangleHorizontal,
  Reply,
  RotateCcw,
  RotateCcwSquare,
  RotateCw,
  Scissors,
  Search,
  Share,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquareCheck,
  Sun,
  SwitchCamera,
  TextAlignStart,
  Trash2,
  TriangleAlert,
  Undo2,
  Users,
  Video,
  Volume2,
  VolumeX,
  WandSparkles,
  X,
  Zap,
  ZapOff,
} from 'lucide-react-native';
import { Platform, type StyleProp, type ViewStyle } from 'react-native';

import { useTextScale } from '@/hooks/use-text-scale';

export type IconName = SymbolViewProps['name'] | 'magnet' | 'maximize' | 'minimize';
type SymbolWeight = SymbolViewProps['weight'];

/**
 * SF Symbol → Lucide glyph. SF Symbols (expo-symbols) are Apple-only, so on Android we
 * render the closest Lucide equivalent. Keep this in sync with every `name` passed to <Icon>
 * (icon.test.ts checks the names written in src/).
 */
const ANDROID_GLYPHS: Partial<Record<string, LucideIcon>> = {
  'arrow.clockwise': RotateCw,
  'arrow.counterclockwise': RotateCcw,
  'arrow.down': ArrowDown,
  'arrow.left': ArrowLeft,
  'arrow.up': ArrowUp,
  'arrow.left.and.right': MoveHorizontal,
  'arrow.left.and.right.righttriangle.left.righttriangle.right': FlipHorizontal2,
  'arrow.down.to.line': ArrowDownToLine,
  'arrow.right': ArrowRight,
  'arrow.left.to.line': ArrowLeftToLine,
  'arrow.right.to.line': ArrowRightToLine,
  'arrow.up.and.down.and.arrow.left.and.right': Move,
  'arrow.up.right': ArrowUpRight,
  'arrow.triangle.merge': Merge,
  'arrow.triangle.2.circlepath.camera': SwitchCamera,
  'arrow.uturn.backward': Undo2,
  'arrowshape.turn.up.left.fill': Reply,
  'arrow.uturn.forward': Redo2,
  'bolt.fill': Zap,
  'bolt.slash.fill': ZapOff,
  'camera.fill': Camera,
  'captions.bubble': Captions,
  'captions.bubble.fill': Captions,
  checkmark: Check,
  'checkmark.circle.fill': CircleCheck,
  'checkmark.square.fill': SquareCheck,
  'chevron.compact.left': ChevronLeft,
  'chevron.compact.right': ChevronRight,
  'chevron.left': ChevronLeft,
  'chevron.down': ChevronDown,
  'chevron.right': ChevronRight,
  'chevron.up': ChevronUp,
  circle: Circle,
  'circle.lefthalf.filled': Contrast,
  'circle.slash': CircleSlash,
  'clock.arrow.circlepath': History,
  crop: Crop,
  desktopcomputer: Monitor,
  'doc.on.doc': Copy,
  'doc.on.clipboard': ClipboardPaste,
  'doc.text': FileText,
  ellipsis: Ellipsis,
  'eye.slash': EyeOff,
  exclamationmark: CircleAlert,
  'exclamationmark.circle.fill': CircleAlert,
  'exclamationmark.triangle.fill': TriangleAlert,
  film: Film,
  folder: Folder,
  gyroscope: Orbit,
  'info.circle': Info,
  'info.circle.fill': Info,
  ladybug: Bug,
  'line.3.horizontal': GripHorizontal,
  link: Link,
  'person.2': Users,
  'lock.fill': Lock,
  magnet: Magnet,
  maximize: Maximize,
  minimize: Minimize,
  magnifyingglass: Search,
  'mic.fill': Mic,
  'mic.slash.fill': MicOff,
  minus: Minus,
  'moon.fill': Moon,
  pencil: Pencil,
  'pause.fill': Pause,
  'photo.on.rectangle': ImageGlyph,
  'play.fill': Play,
  plus: Plus,
  'record.circle': CircleDot,
  rectangle: RectangleHorizontal,
  'rectangle.split.3x1': Columns3,
  'rectangle.stack': Layers,
  'rotate.left': RotateCcwSquare,
  scissors: Scissors,
  scope: Crosshair,
  'slider.horizontal.3': SlidersHorizontal,
  'speaker.slash.fill': VolumeX,
  'speaker.wave.2.fill': Volume2,
  sparkles: Sparkles,
  square: Square,
  'square.and.arrow.down': Download,
  'square.and.arrow.up': Share,
  'sun.max.fill': Sun,
  'text.alignleft': TextAlignStart,
  'text.bubble': MessageSquareText,
  trash: Trash2,
  'trash.fill': Trash2,
  // A cloud keeps "to the server"; Upload's tray and arrow read as Share.
  'icloud.and.arrow.up': CloudUpload,
  // Lucide has no camcorder with a plus. Video is already the import row's "Video" beside Record
  // in the + menu, and Camera reads as taking a photo.
  'video.badge.plus': Clapperboard,
  'video.fill': Video,
  'wand.and.stars': WandSparkles,
  waveform: AudioWaveform,
  xmark: X,
  'xmark.circle.fill': CircleX,
};

/** Whether Android draws `name` as its own glyph rather than the fallback circle. */
export function hasAndroidGlyph(name: string): boolean {
  return ANDROID_GLYPHS[name] != null;
}

// SF Symbol weights don't map 1:1 to stroke width; approximate so heavier glyphs read bolder.
function strokeWidthFor(weight?: SymbolWeight): number {
  switch (weight) {
    case 'bold':
    case 'heavy':
    case 'black':
    case 'semibold':
      return 2.5;
    case 'medium':
      return 2.25;
    case 'light':
    case 'thin':
    case 'ultraLight':
      return 1.5;
    default:
      return 2;
  }
}

type IconProps = {
  name: IconName;
  size?: number;
  weight?: SymbolWeight;
  tintColor?: string;
  style?: StyleProp<ViewStyle>;
  /**
   * An icon beside text grows with it, as SF Symbols in iOS text do: `true` up to the app's text
   * ceiling, or a number for the lower cap of the text it sits with (a toast, a pill). Controls
   * (toolbar, camera, close and icon-only buttons) leave it off and keep their size.
   */
  scalesWithText?: boolean | number;
};

/**
 * Cross-platform icon. Renders a native SF Symbol on iOS and the mapped Lucide glyph on
 * Android (where SF Symbols don't exist). Drop-in for the props we used on <Icon>.
 */
export function Icon({
  name,
  size: baseSize = 24,
  weight,
  tintColor,
  style,
  scalesWithText,
}: IconProps) {
  const textScale = useTextScale(typeof scalesWithText === 'number' ? scalesWithText : undefined);
  const size = scalesWithText ? Math.round(baseSize * textScale) : baseSize;
  // Use the same horseshoe and four-corner playback controls across platforms.
  if (Platform.OS === 'ios' && name !== 'magnet' && name !== 'maximize' && name !== 'minimize') {
    return (
      <SymbolView name={name} size={size} weight={weight} tintColor={tintColor} style={style} />
    );
  }

  // `name` can also be the { ios, android, web } per-platform form, which isn't a valid map key.
  const Glyph = ANDROID_GLYPHS[name as string];
  if (!Glyph) {
    if (__DEV__) {
      console.warn(
        `[Icon] No Android mapping for SF Symbol "${String(name)}" — add it to ANDROID_GLYPHS.`,
      );
    }
    return (
      <Circle
        size={size}
        color={tintColor ?? '#888'}
        strokeWidth={strokeWidthFor(weight)}
        style={style}
      />
    );
  }
  return (
    <Glyph
      size={size}
      color={tintColor ?? '#000'}
      strokeWidth={strokeWidthFor(weight)}
      style={style}
    />
  );
}
