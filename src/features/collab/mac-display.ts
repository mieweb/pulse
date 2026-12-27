import * as z from 'zod/v4-mini';

import { identifier } from './access';
import type { DeviceLinks } from './device-links';

const connect = z.strictObject({ type: z.literal('connect'), request: identifier });
export type DisplayCommand =
  { op: 'close' | 'forget'; link: string } | { op: 'open'; link: string; request: string };
type Reply = { link: string; request: string; grant?: unknown; error?: string };

// Only the desktop service constructs this host. A project invitation, a discovery
// result or a provisional personal link cannot reach this private channel.
export class MacDisplayHost {
  private peers = new Map<string, { id: string; enabled: boolean; connected: boolean }>();
  private requests = new Map<string, string>();
  private unsubscribe: () => void;
  private unlisten: () => void;

  constructor(
    private links: DeviceLinks,
    private control: (command: DisplayCommand) => void,
  ) {
    this.unlisten = links.onDisplayMessage(this.receive);
    this.unsubscribe = links.subscribe(this.sync);
    this.sync();
  }

  private sync = () => {
    const current = new Map<string, { id: string; enabled: boolean; connected: boolean }>();
    for (const { id, connected, allowRemote } of this.links.getSnapshot().devices) {
      const link = this.links.linkId(id);
      if (!link) continue;
      const enabled = allowRemote !== false;
      const old = this.peers.get(link);
      current.set(link, { id, enabled, connected });
      if (old?.connected && old.enabled && (!connected || !enabled)) {
        this.requests.delete(link);
        this.control({ op: 'close', link });
      }
      if (connected && (!old?.connected || old.enabled !== enabled)) {
        this.send(id, { type: 'available', enabled });
      }
    }
    for (const link of this.peers.keys()) {
      if (!current.has(link)) {
        this.requests.delete(link);
        this.control({ op: 'forget', link });
      }
    }
    this.peers = current;
  };

  private send(id: string, frame: unknown) {
    try {
      this.links.sendDisplay(id, frame);
      return true;
    } catch {
      return false;
    }
  }

  private receive = (id: string, data: string) => {
    const link = this.links.linkId(id);
    if (!link || data.length > 256) return;
    const peer = this.peers.get(link);
    if (!peer?.connected || !peer.enabled || peer.id !== id) return;
    let request: string;
    try {
      request = connect.parse(JSON.parse(data)).request;
    } catch {
      return;
    }
    if (this.requests.has(link)) return;
    this.requests.set(link, request);
    this.control({ op: 'open', link, request });
  };

  reply({ link, request, grant, error }: Reply) {
    const peer = this.peers.get(link);
    if (!peer?.connected || !peer.enabled || this.requests.get(link) !== request) return;
    this.requests.delete(link);
    const sent = this.send(
      peer.id,
      grant
        ? { type: 'ready', request, grant }
        : { type: 'unavailable', request, error: error || 'Couldn’t start the Mac remote.' },
    );
    if (!sent && grant) this.control({ op: 'close', link });
  }

  stop() {
    this.unsubscribe();
    this.unlisten();
    for (const [link, peer] of this.peers) {
      if (peer.connected && peer.enabled) this.control({ op: 'close', link });
    }
    this.peers.clear();
    this.requests.clear();
  }
}
