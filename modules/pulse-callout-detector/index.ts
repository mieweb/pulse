import { requireOptionalNativeModule } from 'expo';

export type DepartureRegion = {
  startMs: number;
  endMs: number;
  /** Normalized coordinates in the upright source, before the editor's crop, flip or rotation. */
  x: number;
  y: number;
};

export type TrackingFrame = [
  sourceMs: number,
  x: number,
  y: number,
  confidence: number,
  locked: boolean,
];
export type SceneMotion = { dx:number; dy:number; roll:number; scale:number };
export type ReferenceTrackingFrame = TrackingFrame & { motion?: SceneMotion; recentReference?: { ms: number; x: number; y: number } };
export type TrackingRegion = DepartureRegion & { referenceMs: number; includeReferences?: boolean; includeMotion?:boolean };

type Detector = {
  supportsSceneMotion?: boolean;
  supportsReferenceFrames?: boolean;
  replaceTrackingRequest?(): number;
  trackTarget?(id: number, uri: string, region: TrackingRegion): Promise<number[]>;
  replaceRequest?(): number;
  detectDeparture?(id: number, uri: string, region: DepartureRegion): Promise<number | null>;
};

const detector = requireOptionalNativeModule<Detector>('PulseCalloutDetector');

export const isDepartureDetectionAvailable = typeof detector?.detectDeparture === 'function';

export function cancelDepartureDetection(): void {
  detector?.replaceRequest?.();
}

/** First source-frame timestamp of a confirmed departure, or null to keep the beat end. */
export async function detectDeparture(
  uri: string,
  region: DepartureRegion,
): Promise<number | null> {
  if (!detector?.detectDeparture || !detector.replaceRequest) return null;
  const id = detector.replaceRequest();
  try {
    return await detector.detectDeparture(id, uri, region);
  } catch {
    return null;
  }
}

export const isTargetTrackingAvailable =
  typeof detector?.trackTarget === 'function' &&
  typeof detector?.replaceTrackingRequest === 'function';

let activeRequest: number | undefined;
const cancelled = () => Object.assign(new Error('Tracking was cancelled.'), { name: 'AbortError' });

/** Track the actual displayed source samples, including the held sample at the interval start. */
export async function trackTarget(
  uri: string,
  region: TrackingRegion,
  signal: AbortSignal,
): Promise<ReferenceTrackingFrame[]> {
  if (signal.aborted) throw cancelled();
  if (!detector?.trackTarget || !detector.replaceTrackingRequest)
    throw new Error('Target tracking is unavailable in this build.');
  const id = detector.replaceTrackingRequest();
  activeRequest = id;
  const abort = () => {
    // An older editor can close after another editor has started tracking.
    if (activeRequest === id) {
      activeRequest = undefined;
      detector.replaceTrackingRequest?.();
    }
  };
  signal.addEventListener('abort', abort);
  const base = region.includeReferences && detector.supportsReferenceFrames ? 6 : 5;
  const stride = base + (region.includeMotion && detector.supportsSceneMotion ? 5 : 0);
  let values: number[];
  try {
    values = await detector.trackTarget(id, uri, region);
    if (activeRequest !== id || signal.aborted) throw cancelled();
  } catch (error) {
    if (activeRequest !== id || signal.aborted) throw cancelled();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    if (activeRequest === id) activeRequest = undefined;
  }
  if (!values.length || values.length % stride !== 0)
    throw new Error('The video frames could not be read.');
  const frames: ReferenceTrackingFrame[] = [];
  for (let i = 0; i < values.length; i += stride) {
    const frame: ReferenceTrackingFrame = [
      values[i],
      values[i + 1],
      values[i + 2],
      values[i + 3],
      values[i + 4] === 1,
    ];
    if (base === 6) {
      const at = values[i + 5] * stride;
      if (Number.isInteger(at) && at >= 0 && at < i)
        frame.recentReference = {ms: values[at], x: values[at + 1], y: values[at + 2]};
    }
    if (stride > base && values[i+base+4] === 1)
      frame.motion = {dx:values[i+base],dy:values[i+base+1],roll:values[i+base+2],scale:values[i+base+3]};
    // Adjacent pictures can share a PTS after the MP4 container rounds it.
    // The final picture at that instant is the one the playhead displays.
    if (frames.length && frames[frames.length - 1][0] === frame[0])
      frames[frames.length - 1] = frame;
    else frames.push(frame);
  }
  return frames;
}
