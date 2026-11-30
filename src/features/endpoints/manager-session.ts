import type { ConnectionChoices } from './manager-contract';

/** Owns pending work for one mounted manager, including a choice awaiting confirmation. */
export class ManagerSession {
  private active?: AbortController;
  private choices?: ConnectionChoices;
  private readVersion = 0;

  startRead() {
    const version = ++this.readVersion;
    return () => version === this.readVersion;
  }

  start() {
    if (this.active) return;
    this.active = new AbortController();
    return this.active;
  }

  finish(request: AbortController) {
    if (this.active !== request) return false;
    this.active = undefined;
    return !request.signal.aborted;
  }

  choose(choices?: ConnectionChoices) {
    this.choices = choices;
  }

  cancel() {
    this.readVersion++;
    const request = this.active;
    this.active = undefined;
    request?.abort();
    this.choices?.cancel?.();
    this.choices = undefined;
  }
}
