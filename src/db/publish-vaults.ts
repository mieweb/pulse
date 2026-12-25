import { expoDb } from './client';

/** Enabled Vault registrations from the endpoint manager (#351), when installed in this library. */
export function listPublishVaults(): { server: string; label: string | null }[] {
  if (!expoDb.getFirstSync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='endpoints'")) {
    return [];
  }
  return expoDb.getAllSync(`
    SELECT service_url AS server, COALESCE(nickname, display_name) AS label
      FROM endpoints
     WHERE provider_id = 'pulsevault' AND enabled = 1
     ORDER BY COALESCE(nickname, display_name), id
  `);
}
