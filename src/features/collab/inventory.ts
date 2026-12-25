import { inventoryPageSize, type Message } from './protocol';

// One connection, two independent streams. Room never compacts an open history,
// so an offset is valid until disconnection. Only record IDs prove peer storage.
export class Inventory {
  readonly ids = new Set<string>();
  private sent = 0;
  private awaitingRead = false;
  private received = 0;
  private pagePending = false;
  private more = true;

  offer(history: string[]): Message | undefined {
    // Preserve the original single-frame exchange for smaller projects.
    if (history.length <= inventoryPageSize) return { type: 'have', ids: history };
    if (this.awaitingRead || this.sent === history.length) return;
    const offset = this.sent;
    const ids = history.slice(offset, offset + inventoryPageSize);
    this.sent += ids.length;
    this.awaitingRead = true;
    return { type: 'have', ids, page: { offset, more: this.sent < history.length } };
  }

  resume(offset: number) {
    if (!this.awaitingRead || offset !== this.sent) throw new Error('Unexpected inventory receipt');
    this.awaitingRead = false;
  }

  accept({ ids, page }: Extract<Message, { type: 'have' }>) {
    if (
      this.pagePending ||
      (page?.offset ?? 0) !== this.received ||
      (page?.more && ids.length !== inventoryPageSize) ||
      new Set(ids).size !== ids.length
    )
      throw new Error('Invalid inventory page');
    // A legacy inventory is a complete replacement. On crossing the limit,
    // start again at zero, including any records still being requested.
    if (!this.received) this.ids.clear();
    for (const id of ids) this.ids.add(id);
    this.more = page?.more ?? false;
    if (page) {
      this.received += ids.length;
      this.pagePending = true;
    }
  }

  // Admit one page at a time, only after fetching its missing records. The set
  // above can then grow by at most one page beyond the local committed history.
  finishPage(): Message | undefined {
    if (!this.pagePending) return;
    this.pagePending = false;
    return { type: 'pageRead', offset: this.received };
  }

  get complete() {
    return this.ids.size > 0 && !this.more && !this.pagePending;
  }
}
