import type { EditorLink } from '@/db/editor-link';
import type { EditorFocus, EditorPeer, EditorPresence } from '@/features/editor/presence';
import { cleanDisplayText } from '@/utils/display-text';
import { absolutize } from '@/utils/file-store';
import { presenceIdentity } from './presence-identity';
import type { RoomFocus } from './protocol';
import type { Room } from './room';

type Timeline = Parameters<EditorPresence['registerTimeline']>[0];
type Source = Pick<Room['presence'], 'subscribe' | 'getSnapshot' | 'setLocal'>;
type Link = Pick<EditorLink, 'files' | 'clips'>;
type Peer = EditorPeer & Pick<RoomFocus, 'beatId' | 'assetId'>;

// A route owns one adapter. Only a committed (beat, recording) pair can identify
// a frame on another device. Local paths and SQLite row IDs stay on this side.
export function editorPresence(
  source: Source,
  link: () => Link | undefined,
  subscribeLink: EditorPresence['subscribe'],
) {
  const listeners = new Set<() => void>();
  let timeline: Timeline | undefined;
  let mapping: Link | undefined;
  let clips = new Map<string, string>();
  let beats = new Map<string, string>();
  let assets = new Map<string, string>();
  let local: EditorFocus | null = null;
  let previous: ReturnType<Source['getSnapshot']>['peers'] | undefined;
  let peers: readonly Peer[] = [];

  function refreshMapping() {
    const current = link();
    if (mapping === current) return false;
    mapping = current;
    clips = new Map(current?.clips);
    beats = new Map(current?.clips.map(([beat, clip]) => [clip, beat]));
    assets = new Map(current?.files.map(([path, asset]) => [absolutize(path), asset]));
    previous = undefined;
    return true;
  }

  function send(focus: EditorFocus | null) {
    if (!focus) return source.setLocal(null);
    const { activity, clipId, sourceUri, sourceMs } = focus;
    const beatId = clipId && beats.get(clipId);
    const assetId = sourceUri && assets.get(sourceUri);
    source.setLocal(beatId && assetId ? { activity, beatId, assetId, sourceMs } : { activity });
  }

  function toLocal({ activity, beatId, assetId, sourceMs }: RoomFocus): EditorFocus {
    const clipId = beatId && clips.get(beatId);
    const sourceUri = clipId && timeline?.sourceUri(clipId);
    if (!clipId || !sourceUri || !assetId || assets.get(sourceUri) !== assetId) return { activity };
    return { activity, clipId, sourceUri, sourceMs };
  }

  function getSnapshot() {
    refreshMapping();
    const next = source.getSnapshot().peers;
    if (previous !== next) {
      previous = next;
      peers = next.map(({ id, name, focus }) => ({
        id,
        name: cleanDisplayText(name, 60) ?? 'Editor',
        ...presenceIdentity(id, name),
        beatId: focus.beatId,
        assetId: focus.assetId,
        focus: toLocal(focus),
      }));
    }
    return peers;
  }

  const notify = () => listeners.forEach((listener) => listener());
  let stop: (() => void) | undefined;
  const port: EditorPresence = {
    getSnapshot,
    subscribe(listener) {
      if (!listeners.size) {
        const unsubscribe = source.subscribe(notify);
        const unlink = subscribeLink(() => {
          if (!refreshMapping()) return;
          if (local) send(local);
          notify();
        });
        stop = () => {
          unlink();
          unsubscribe();
        };
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) stop?.();
      };
    },
    setLocal(focus) {
      local = focus;
      refreshMapping();
      // The editor and its Sharing sheet exchange focus in the same React commit.
      // Avoid a spurious leave and rejoin when switching between them.
      if (focus) send(focus);
      else
        queueMicrotask(() => {
          if (!local) send(null);
        });
    },
    registerTimeline(next) {
      timeline = next;
      previous = undefined;
      notify();
      return () => {
        if (timeline === next) {
          timeline = undefined;
          previous = undefined;
        }
      };
    },
  };
  return {
    port,
    getSnapshot,
    getEvents: () => source.getSnapshot().events,
    resolve: (focus: EditorFocus) => timeline?.resolve(focus) ?? null,
    jump(id: string) {
      // Read the current sample again. A person can scrub away, leave or
      // lose access between rendering a row and lifting the finger.
      const peer = getSnapshot().find((item) => item.id === id);
      if (!peer || !timeline || timeline.resolve(peer.focus) == null) return false;
      timeline.jump(peer.focus);
      return true;
    },
  };
}

export type SharedEditorPresence = ReturnType<typeof editorPresence>;
