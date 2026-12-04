import type { SQLiteDatabase } from 'expo-sqlite';

export const IOS_SCREEN_BEAT_RECEIPT_KEY = 'screenCapture.iosInbox';

export function getScreenBeatReceipt(conn: SQLiteDatabase): string | null {
  return (
    conn.getFirstSync<{ value: string }>(
      'SELECT value FROM local_settings WHERE key = ?',
      IOS_SCREEN_BEAT_RECEIPT_KEY,
    )?.value ?? null
  );
}

export function saveScreenBeatReceipt(
  conn: SQLiteDatabase,
  value: string,
  previousPortableValue?: string,
): void {
  conn.withTransactionSync(() => {
    conn.runSync(
      'INSERT INTO local_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      IOS_SCREEN_BEAT_RECEIPT_KEY,
      value,
    );
    if (previousPortableValue !== undefined) {
      conn.runSync(
        'DELETE FROM settings WHERE key = ? AND value = ?',
        IOS_SCREEN_BEAT_RECEIPT_KEY,
        previousPortableValue,
      );
    }
  });
}

export function deleteScreenBeatReceipt(conn: SQLiteDatabase): void {
  conn.runSync('DELETE FROM local_settings WHERE key = ?', IOS_SCREEN_BEAT_RECEIPT_KEY);
}
