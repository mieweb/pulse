import { expect, it, jest } from '@jest/globals';
import { DeviceEventEmitter } from 'react-native';

import { installLogCapture, logExportText } from './logger';

jest.mock('react-native', () => {
  const { EventEmitter } = jest.requireActual<typeof import('node:events')>('node:events');
  return {
    AppState: { addEventListener: jest.fn() },
    DeviceEventEmitter: new EventEmitter(),
    Platform: { OS: 'android' },
  };
});
jest.mock('expo-file-system', () => ({}));
jest.mock('./log-file', () => ({ readLogFile: () => null, writeLogBatch: () => 0 }));

it('keeps Android preview diagnostics once in the redacted Share logs export', () => {
  const original = { ...console };
  try {
    installLogCapture();
    installLogCapture();
    const event = 'com.mieweb.pulse.previewDiagnostic';
    const line = 'seekTimeout targetUs=22099000 shownUs=22960277 fresh=false';
    DeviceEventEmitter.emit(event, line);
    DeviceEventEmitter.emit(event, { unexpected: 'object' });
    DeviceEventEmitter.emit('unrelatedEvent', 'other data');
    // If a future sender accidentally includes a credential, the normal redactor still applies.
    DeviceEventEmitter.emit(event, 'example token=secret');
    const report = logExportText('Pulse');
    expect(report.split('[preview] ' + line)).toHaveLength(2);
    expect(report).toContain('[preview] example token=[redacted]');
    expect(report).not.toMatch(/secret|unexpected|other data/);
  } finally {
    Object.assign(console, original);
  }
});
