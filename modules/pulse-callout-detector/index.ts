import { requireOptionalNativeModule } from 'expo';

export type DepartureRegion = {
  startMs: number;
  endMs: number;
  /** Normalized coordinates in the upright source, before the editor's crop, flip or rotation. */
  x: number;
  y: number;
};

type Detector = {
  replaceRequest(): number;
  detectDeparture(id: number, uri: string, region: DepartureRegion): Promise<number | null>;
};

const detector = requireOptionalNativeModule<Detector>('PulseCalloutDetector');

export const isDepartureDetectionAvailable = detector !== null;

export function cancelDepartureDetection(): void {
  detector?.replaceRequest();
}

/** First source-frame timestamp of a confirmed departure, or null to keep the beat end. */
export async function detectDeparture(
  uri: string,
  region: DepartureRegion,
): Promise<number | null> {
  if (!detector) return null;
  const id = detector.replaceRequest();
  try {
    return await detector.detectDeparture(id, uri, region);
  } catch {
    return null;
  }
}
