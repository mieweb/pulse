import { expect, it } from '@jest/globals';

import { Inventory } from './inventory';
import { inventoryPageSize, maxFrame, parseMessage, wire, type Message } from './protocol';

const project = 'a'.repeat(32);
const id = (n: number) => n.toString(16).padStart(64, '0');

it('exchanges more than 48,000 records one bounded frame at a time, including edits during paging', () => {
  const history = Array.from({ length: 48_001 }, (_, i) => id(i));
  const sender = new Inventory();
  const receiver = new Inventory();
  for (const offset of [0, 24_000, 48_000]) {
    const data = wire({ project, message: sender.offer(history)! });
    expect(Buffer.byteLength(data)).toBeLessThan(maxFrame);
    const page = parseMessage(project, data);
    if (page?.type !== 'have') throw new Error('Expected inventory');
    expect(page.page).toEqual({ offset, more: offset < 48_000 });
    receiver.accept(page);
    expect(receiver.complete).toBe(false);
    history.push(id(history.length));
    expect(sender.offer(history)).toBeUndefined();
    const receipt = receiver.finishPage();
    if (receipt?.type !== 'pageRead') throw new Error('Expected receipt');
    sender.resume(receipt.offset);
    expect(receiver.complete).toBe(offset === 48_000);
  }
  expect([...receiver.ids]).toEqual(history.slice(0, -1));
  expect(sender.offer(history)).toEqual({
    type: 'have',
    ids: history.slice(-1),
    page: { offset: history.length - 1, more: false },
  });
});

it('rejects oversized, empty and malformed inventory frames before processing', () => {
  const parse = (message: Message) => parseMessage(project, wire({ project, message }));
  expect(() => parse({ type: 'have', ids: Array(inventoryPageSize + 1).fill(id(1)) })).toThrow();
  expect(() => parse({ type: 'have', ids: [] })).toThrow();
  expect(() => parse({ type: 'have', ids: [id(1)], page: { offset: -1, more: false } })).toThrow();
  expect(() => parse({ type: 'pageRead', offset: 1.5 })).toThrow();
});

it('rejects invalid continuations and never advances past a page still being fetched', () => {
  const peer = new Inventory();
  const accept = (offset: number, more = false, ids = [id(0)]) =>
    peer.accept({ type: 'have', ids, page: { offset, more } });
  expect(() => peer.resume(1)).toThrow();
  expect(() => accept(1)).toThrow();
  expect(() => accept(0, true)).toThrow();
  expect(() => accept(0, false, [id(0), id(0)])).toThrow();
  accept(0);
  expect(() => accept(1)).toThrow();
  expect(peer.finishPage()).toEqual({ type: 'pageRead', offset: 1 });
  expect(() => accept(0)).toThrow();
  expect(() => peer.accept({ type: 'have', ids: [id(0)] })).toThrow();
});
