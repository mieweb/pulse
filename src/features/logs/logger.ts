import { File } from 'expo-file-system';
import { AppState, DeviceEventEmitter, Platform } from 'react-native';

import { formatEntry, LogBuffer, type LogLevel, MAX_ENTRIES, splitEntries } from './log-buffer';
import { logFile, readLogFile, rewriteLogFile, writeLogBatch } from './log-file';
import { redactEntry } from './redact';
import { cacheDir } from '@/utils/storage-root';

export { logFile };

/**
 * The debug log behind the About page's Share logs (#155). `installLogCapture` (called once at
 * startup) copies every console message and uncaught error into it, so existing `console.*`
 * calls need no changes. Every entry goes through `redact()` (tokens, Authorization headers,
 * capability-token-shaped strings) as it's recorded, is cut to 16 KB, is kept in memory, and is appended to the
 * rolling `logs/pulse.log` (log-file.ts) so it survives a crash or relaunch.
 */

const buffer = new LogBuffer(MAX_ENTRIES);
const FLUSH_DELAY_MS = 1000;
let pending: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** Entries currently in the file; once it passes 2× the cap, the file is rewritten from memory. */
let entriesInFile = 0;
let installed = false;

/** Write pending entries now. Never throws — logging must not break the app. */
export function flushLogs(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (pending.length === 0) return;
  const batch = pending;
  pending = [];
  try {
    entriesInFile = writeLogBatch(batch, () => buffer.all(), entriesInFile, MAX_ENTRIES);
  } catch {
    // Disk full or unavailable: the entries are still in memory for this session.
  }
}

export function log(level: LogLevel, ...args: unknown[]): void {
  const entry = redactEntry(formatEntry(level, args, new Date()));
  buffer.push(entry);
  pending.push(entry);
  if (!flushTimer) flushTimer = setTimeout(flushLogs, FLUSH_DELAY_MS);
}

/** The kept entries, oldest first. */
export function logEntries(): string[] {
  return buffer.all();
}

type ErrorHandler = (error: unknown, isFatal?: boolean) => void;
type ErrorUtilsLike = { getGlobalHandler(): ErrorHandler; setGlobalHandler(h: ErrorHandler): void };

export function installLogCapture(): void {
  if (installed) return;
  installed = true;

  try {
    const text = readLogFile();
    if (text !== null) {
      // Redacted again: a file an older build wrote may hold what today's rules blank out.
      buffer.load(splitEntries(text).map(redactEntry));
      // Start the file over with just the kept entries, so it can't grow across launches.
      entriesInFile = rewriteLogFile(buffer.all());
    }
  } catch {
    // Unreadable file: start fresh.
  }

  const levels = {
    debug: 'debug',
    log: 'info',
    info: 'info',
    warn: 'warn',
    error: 'error',
  } as const;
  for (const method of Object.keys(levels) as (keyof typeof levels)[]) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      original(...args);
      log(levels[method], ...args);
    };
  }

  const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error, isFatal) => {
      log(isFatal ? 'fatal' : 'error', 'Uncaught', error);
      flushLogs(); // write it before a fatal error takes the app down
      previous(error, isFatal);
    });
  }

  // When the app leaves and returns to the screen, so an upload stall can be told apart from
  // the app being in the background.
  AppState.addEventListener('change', (state) => log('info', `[app] ${state}`));

  // Android's PreviewDiagnostic.kt sends bounded playback summaries and anomalies. Keep them
  // in the same redacted rolling log as narration errors, without reading device-wide Logcat.
  if (Platform.OS === 'android') {
    DeviceEventEmitter.addListener('com.mieweb.pulse.previewDiagnostic', (line: unknown) => {
      if (typeof line === 'string') log('info', '[preview]', line);
    });
  }

  log('info', '--- app started ---');
}

/** A text file with `header` (the About details) followed by the log, ready to share. */
export function writeLogExport(header: string): File {
  const file = new File(cacheDir(), 'pulse-logs.txt');
  if (file.exists) file.delete();
  file.write(logExportText(header));
  return file;
}

/** The log export as text: `header`, then every buffered entry, oldest first. */
export function logExportText(header: string): string {
  flushLogs();
  return `${header}\n\n--- Log (${buffer.size} entries, oldest first) ---\n${buffer.all().join('\n')}\n`;
}
