// Diagnostic for the published yorm 0.1.0 runtime. Use the isolated install in README.md.
import assert from 'node:assert/strict';
/* eslint-disable import/no-unresolved -- These three dependencies live only in the temporary diagnostic install. */
import { createYormServer } from '@yorm/server';
import { createYorm, memoryRuntime } from '@yorm/yjs';
import * as sync from 'y-protocols/sync';
/* eslint-enable import/no-unresolved */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';

async function connect(websocket) {
  const handlers = await websocket.connect({
    method: 'GET',
    path: '/ws/pulse/one',
    param: (key) => ({ type: 'pulse', id: 'one' })[key],
    query: () => undefined,
    header: () => undefined,
  });
  const inbox = [];
  const socket = { send: (bytes) => inbox.push(bytes), close() {} };
  handlers.onOpen(socket);
  inbox.length = 0; // Ignore the initial handshake and awareness.
  return {
    inbox,
    send: (bytes) => handlers.onMessage(socket, bytes),
    close: () => handlers.onClose(socket),
  };
}

for (const failure of ['none', 'append', 'snapshot']) {
  // The same test store survives a new runtime. A successful append survives a failed snapshot.
  const log = [];
  let snapshot = null;
  let logReads = 0;
  let appendStarted = false;
  const documents = {
    loadDocument: async () => snapshot,
    async appendUpdate(update) {
      appendStarted = true;
      if (failure === 'append') throw new Error('simulated append failure');
      log.push(update);
    },
    async saveSnapshot(doc) {
      if (failure === 'snapshot') throw new Error('simulated snapshot failure');
      snapshot = doc;
    },
    async listUpdates() {
      logReads++;
      return log;
    },
    listDocuments: async () => [],
  };
  const runtime = memoryRuntime();
  const yorm = createYorm({ runtime, documents, projections: {}, mappings: [] });
  const { websocket } = createYormServer(yorm);
  const writer = await connect(websocket);
  const reader = await connect(websocket);
  const managed = await runtime.openDocument('pulse', 'one');

  const source = new Y.Doc();
  const copy = new Y.Doc();
  source.getMap('titles').set('B', 'Arrival');
  const frame = encoding.createEncoder();
  const messageSync = 0;
  encoding.writeVarUint(frame, messageSync);
  sync.writeUpdate(frame, Y.encodeStateAsUpdate(source));
  writer.send(encoding.toUint8Array(frame));
  for (const bytes of reader.inbox) {
    const decoder = decoding.createDecoder(bytes);
    if (decoding.readVarUint(decoder) === messageSync) {
      sync.readSyncMessage(decoder, encoding.createEncoder(), copy, 'network');
    }
  }
  assert.equal(copy.getMap('titles').get('B'), 'Arrival');
  assert.equal(appendStarted, false, 'peer saw the edit before append even began');
  await managed.whenPersisted();
  assert.equal(appendStarted, true);
  assert.equal(
    managed.lastPersistError,
    failure === 'none' ? undefined : `simulated ${failure} failure`,
  );
  assert.equal(writer.inbox.length, 0);
  writer.close();
  reader.close();
  runtime.dispose();
  source.destroy();
  copy.destroy();

  const restarted = memoryRuntime({ documents });
  const fresh = await restarted.openDocument('pulse', 'one');
  const afterRestart = fresh.doc.getMap('titles').get('B') ?? null;
  assert.equal(log.length, failure === 'append' ? 0 : 1);
  assert.equal(logReads, 0);
  assert.equal(afterRestart, failure === 'none' ? 'Arrival' : null);
  console.log({ failure, appended: log.length, logReads, afterRestart });
  restarted.dispose();
}
