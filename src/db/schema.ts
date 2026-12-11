import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import type { EndpointStatus, PendingDetach } from '@/core/types/endpoint';

const now = sql`(unixepoch('subsec') * 1000)`;

/**
 * A draft's upload: `uploading` from the moment Upload is tapped until the run settles, then
 * `uploaded` — or back to NULL (unpaired) when it fails or is cancelled. There is no failed
 * state.
 */
type UploadStatus = 'uploading' | 'uploaded';

/** A draft — an ordered set of segments, plus its upload destination. */
export const drafts = sqliteTable(
  'drafts',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    // NULL is eligible for a description from speech. A generated description can follow later
    // audio edits until the person saves it. An empty string is a deliberate clear.
    description: text('description'),
    descriptionGenerated: integer('description_generated', { mode: 'boolean' })
      .notNull()
      .default(false),
    // Summary copies never become source work. Only an actual collection records a cutoff;
    // duplicating a summary keeps its marker without advancing the next collection window.
    isSummary: integer('is_summary', { mode: 'boolean' }).notNull().default(false),
    summaryCutoffAt: integer('summary_cutoff_at'),
    // Per-draft upload destination (§4). A draft is "paired" when these are set (via
    // `setUploadDestination`); there is no separate mode flag. `uploadArtifactId` is the video's
    // artifact id from the pairing deep link — the TUS artifactId of the video, and the `relatedTo`
    // of its captions / beat manifest / thumbnail.
    uploadServer: text('upload_server'),
    // The actual place claimed, including when the user picked another project on the same server.
    uploadRef: text('upload_ref'),
    // The link's bearer token isn't stored with the draft at all: the upload carries it in memory.
    uploadArtifactId: text('upload_artifact_id'),
    uploadStatus: text('upload_status', { enum: ['uploading', 'uploaded'] }).$type<UploadStatus>(),
    // The place the draft was recorded for, when a link that names one (`ref`) opened its recorder:
    // that link's server and `ref`, which match the place's row in `upload_destinations` while it
    // has one. Its export screen uploads there; a later link for the same place reopens the draft
    // while it is unsent. Null otherwise.
    contextServer: text('context_server'),
    contextRef: text('context_ref'),
    // First confirmed native callback for this project on this device. Renewals keep it.
    nativeReturnUrl: text('native_return_url'),
    // The persisted merged export at `drafts/{id}/export.mp4` (see `exportRelPath`): the
    // `mergedSignature` of the clip set it was merged from, and its true duration (feeds the beat
    // manifest). Written only after the file is in place. Clip edits leave it alone: the export
    // screen reuses it only while the signature matches the current clips (so undoing edits gets
    // it back), and a mismatch or missing file means "merge again". Null = no export.
    mergedSignature: text('merged_signature'),
    mergedDurationMs: integer('merged_duration_ms'),
    // Where the captions sit on the video: the caption's vertical centre, as a fraction of the
    // picture's height (0 top, 1 bottom), dragged on the editor's preview. Null = the default place.
    captionY: real('caption_y'),
    // Include the draft's visible captions in completed movies when enabled.
    burnCaptions: integer('burn_captions', { mode: 'boolean' }).notNull().default(false),
    // Draft-level audio channels. Capture monitoring never writes these saved mix choices.
    sourceAudioMuted: integer('source_audio_muted', { mode: 'boolean' }).notNull().default(false),
    voiceoverMuted: integer('voiceover_muted', { mode: 'boolean' }).notNull().default(false),
    // The person turned this draft's captions off (the embed's per-video switch, O6): none are
    // made or sent for it. On the row, so a duplicate, a `.pulse` copy and a file-mode project
    // carry it (migration 0030 moved it here from the `captions.off:<id>` setting).
    captionsOff: integer('captions_off', { mode: 'boolean' }).notNull().default(false),
    // The last measured native picture layout, used for narration placement without a preview.
    voiceoverLayout: text('voiceover_layout'),
    // Versioned editor undo/redo checkpoint, including dormant addition rows. Null on old drafts.
    undoHistory: text('undo_history'),
    // Monotonic badge counter: the highest clip number ever minted for this draft. Bumped on
    // every clip added, never decremented — so deleting (or renaming) a clip can never cause
    // its number to be reused.
    lastClipNumber: integer('last_clip_number').notNull().default(0),
    createdAt: integer('created_at').notNull().default(now),
    lastModified: integer('last_modified').notNull().default(now),
    // The host place this draft is for, when a host app embeds Pulse (its PulseContext). Null in
    // the Pulse app, whose link places use `contextServer`/`contextRef`. `contextKey` is
    // `${kind}:${id}`, what the host groups and counts drafts by; `contextJson` is the rest of the
    // context and `uploadTypeJson` its upload type, each at most 8 KB (host-context.ts checks all
    // four). Set at birth or by `setDraftContext` while the draft is unsent; frozen from Send on.
    contextKey: text('context_key'),
    contextLabel: text('context_label'),
    contextJson: text('context_json'),
    uploadTypeJson: text('upload_type_json'),
    // Which shell made the draft: 'app' (the Pulse app; every row before migration 0020) or 'host'.
    createdVia: text('created_via', { enum: ['app', 'host'] })
      .notNull()
      .default('app'),
    // When the host confirmed the draft's Send (a clock action ran for it). Set, the draft is
    // clock-bound: it keeps its place (`setDraftContext` refuses) and a later Send keeps `sentAt`.
    hostConfirmedAt: integer('host_confirmed_at'),
    // When the person first tapped Send for this draft (the time a clock action is recorded at).
    sentAt: integer('sent_at'),
  },
  // Not unique: a place may have several drafts.
  (t) => [index('drafts_context_key_idx').on(t.contextKey)],
);

/**
 * A clip on the timeline. The `originalFilename` recording/import is never mutated. An edit
 * (trim, transforms, mute, speed) is stored as settings in `editState` and applied when the clip
 * plays and when the export's merge renders it, so re-editing never compounds loss; reset nulls
 * the edit columns. Older versions baked edits into a re-encoded `editedFilename`, still played
 * when present. The effective file is `editedFilename ?? originalFilename` and the effective
 * motion duration is `editedDurationMs ?? durationMs`. A last-frame hold adds `holdEndMs`.
 */
export const segments = sqliteTable(
  'segments',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id')
      .notNull()
      .references(() => drafts.id, { onDelete: 'cascade' }),
    order: integer('sort_order').notNull(),
    // Split and cut descendants share their picture's identity in narration anchors.
    voiceoverLineage: text('voiceover_lineage'),
    // Time this beat was added, unchanged by edits/reorders/splits. Insertion paths stamp it
    // explicitly; 0 is the SQL fallback for legacy rows without a known timestamp.
    addedAt: integer('added_at').notNull().default(0),
    // The numbered badge is allocated at insertion and stays with its beat through reordering.
    label: text('label'),
    // Optional editor metadata. Titles travel with beats and do not affect the rendered movie.
    title: text('title'),
    // Pristine source clip (relative path) — never mutated.
    originalFilename: text('original_filename').notNull(),
    // Full camera or library still. Its silent video can be extended when a voiceover outlasts the beat.
    stillImage: text('still_image'),
    // Extra timeline time showing the last edited frame, after the motion and source audio end.
    holdEndMs: integer('hold_end_ms'),
    durationMs: integer('duration_ms').notNull(),
    // A baked edit from an older version (relative path; null for edits stored as settings), and
    // the clip's edited timeline length (null when unedited).
    editedFilename: text('edited_filename'),
    editedDurationMs: integer('edited_duration_ms'),
    // The edit as settings (trim range, rotation, flip, crop, mute, speed) in the JSON shape
    // `parseEdit` reads (older versions also kept an undo/redo history in it). Null when
    // unedited.
    editState: text('edit_state'),
    // First-frame jpeg cover (relative path), written by the recorder/importer/editor.
    // Shown on segment-bar thumbs and draft cards (the draft cover is the first clip's
    // thumbnail) and uploaded as the merged session's thumbnail artifact.
    thumbnail: text('thumbnail'),
    // The clip's captions as the person edited them in the editor: JSON `{ file, words }`, the
    // words timed in that file like a clip transcript's (centiseconds), so trims, speed and
    // reorders carry them along. Used instead of the model's words while `file` is the clip's
    // file. Null = the model's words.
    captionEdit: text('caption_edit'),
    // Static overlays use the clip's source clock and normalized picture coordinates.
    callouts: text('callouts'),
  },
  // One slot per position: catches any regression of the order-assignment race at write time
  // (insertSegments computes order and shifts later clips inside a transaction; it and reorder
  // move rows in two passes, via distinct negatives).
  (t) => [uniqueIndex('segments_draft_order_unique').on(t.draftId, t.order)],
);

/** Immutable microphone sources with picture-relative placement and source-clock edits. */
export const voiceoverTakes = sqliteTable(
  'voiceover_takes',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id')
      .notNull()
      .references(() => drafts.id, { onDelete: 'cascade' }),
    // A null name displays the take's stable draft-local sequence number.
    name: text('name'),
    pictureAnchor: text('picture_anchor'),
    filename: text('filename').notNull(),
    startMs: real('start_ms').notNull(),
    // Original record press used to replay correction cuts. Older takes retain only their audio start.
    recordStartMs: real('record_start_ms'),
    durationMs: real('duration_ms').notNull(),
    trimStartMs: real('trim_start_ms').notNull(),
    trimEndMs: real('trim_end_ms').notNull(),
    playbackRate: real('playback_rate').notNull().default(1),
    transcriptModel: text('transcript_model'),
    transcriptStatus: text('transcript_status', { enum: ['done', 'error'] }),
    transcriptWords: text('transcript_words'),
    captionEdit: text('caption_edit'),
    // A replacement shortens one older take. Draft-local sequence survives duplication and
    // transfer; the retained row and immutable source preserve all words for compound Undo.
    replacedSequence: integer('replaced_sequence'),
    replacedTrimEndMs: real('replaced_trim_end_ms'),
    // Stable addition order within the draft, independent of timeline edits and custom names.
    sequence: integer('sequence').notNull(),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('voiceover_takes_draft_sequence_unique').on(t.draftId, t.sequence)],
);

/**
 * On-device speech-to-text for a draft's MERGED video (whisper.rn). One row per draft,
 * produced once at export time from the concatenated timeline — NOT per segment. `signature`
 * is the effective-file signature of the segment set the transcript was cut against
 * (`segments.map(effFile).join('|')`, the same string `useExport` keys its merge on); when the
 * clip set changes the merged timeline moves, so a mismatching signature marks BOTH `lines` and
 * `editedLines` stale and triggers a re-transcribe on the next export. `lines` is JSON of
 * `Array<{ text, t0, t1, words? }>` with t0/t1 in centiseconds on the merged timeline (0-based,
 * no stitching). `editedLines` holds the user's hand-edited captions (same JSON shape); when
 * present AND same-signature it is the effective transcript. `durationMs` is the true merged
 * duration this transcript was cut against (used to reconcile the beat manifest timecodes).
 */
export const draftTranscripts = sqliteTable('draft_transcripts', {
  draftId: text('draft_id')
    .primaryKey()
    .references(() => drafts.id, { onDelete: 'cascade' }),
  // Effective-file signature of the segment set this transcript was produced from. A change
  // (add/remove/reorder/destructive-edit) invalidates the merged transcript incl. hand-edits.
  signature: text('signature').notNull(),
  // The Whisper model id that produced (or is producing) this transcript.
  model: text('model'),
  status: text('status', { enum: ['processing', 'done', 'error'] })
    .notNull()
    .default('processing'),
  lines: text('lines'),
  // User-edited captions (JSON, same shape as `lines`). Null = no manual edit. Effective only
  // while `signature` still matches the current segment set; a change clears it (timings stale).
  editedLines: text('edited_lines'),
  // True merged duration (ms) this transcript was cut against — from the native MergeResult.
  durationMs: integer('duration_ms'),
  createdAt: integer('created_at').notNull().default(now),
});

/**
 * A clip's own transcript, per model: the words of the file the clip plays from (`file`, the
 * original for edits stored as settings), timed in THAT file (centiseconds), so trims, speed,
 * mutes and reorders never make it stale — the draft's captions are composed from these through
 * the clips' edits (compose.ts). Made once per clip by the background queue (clip-queue.ts).
 * `words` is JSON `Array<{ text, t0, t1 }>` (whole words), `[]` for a clip with no speech, null
 * after a failure. A row whose `file` isn't the clip's current file is stale.
 */
export const clipTranscripts = sqliteTable(
  'clip_transcripts',
  {
    segmentId: text('segment_id')
      .notNull()
      .references(() => segments.id, { onDelete: 'cascade' }),
    model: text('model').notNull(),
    file: text('file').notNull(),
    status: text('status', { enum: ['done', 'error'] }).notNull(),
    words: text('words'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.segmentId, t.model] })],
);

/** App-wide key/value settings (e.g. the selected transcription model). */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
});

/**
 * The pool of upload destinations the device has paired with (via `pulsecam://` deep links)
 * but not yet consumed. Unlike a draft's `drafts.upload*` columns (which record where a
 * specific draft is being/has been sent), this is a device-wide list any draft can pick from
 * at upload time. Each row is single-use — its server-minted `artifactId` anchors exactly one
 * upload, so the row is deleted the moment a draft claims it (or the user deletes it).
 * A row whose link named a place (`ref`) is that place's one row until it is claimed: a newer link
 * for the place replaces its artifact.
 * The bearer token is NOT stored here (live capability credential) — it lives in
 * expo-secure-store keyed by `id`, not in this plaintext-at-rest table.
 */
export const uploadDestinations = sqliteTable(
  'upload_destinations',
  {
    id: text('id').primaryKey(), // local uuid (Crypto.randomUUID), also the secure-store token key
    server: text('server').notNull(),
    artifactId: text('artifact_id').notNull(),
    // The link's hints, when it named the place its upload is for: `ref` is the host's opaque key
    // for the place (one row per server + ref), `label` / `app` name it, and `returnUrl` is the
    // host page to go back to after the upload.
    ref: text('ref'),
    label: text('label'),
    app: text('app'),
    returnUrl: text('return_url'),
    // Held until the originating recorder creates or reopens its project.
    nativeReturnUrl: text('native_return_url'),
    createdAt: integer('created_at').notNull().default(now),
  },
  // NULLs are distinct in a SQLite unique index, so rows without a place never collide.
  (t) => [uniqueIndex('upload_destinations_server_ref_unique').on(t.server, t.ref)],
);

/**
 * The upload outbox of the embedded shell: one row per draft that was sent and hasn't retired yet.
 * Its `state` is the only persisted upload state of an embedded draft (the Pulse app keeps using
 * `drafts.upload*`). LOCAL: never in a backup or a `.pulse` file, and a restore leaves it alone
 * (project.ts `LOCAL_TABLES`). Deleting the draft deletes its job.
 */
export const uploadJobs = sqliteTable(
  'upload_jobs',
  {
    draftId: text('draft_id')
      .primaryKey()
      .references(() => drafts.id, { onDelete: 'cascade' }),
    state: text('state', {
      enum: ['preparing', 'queued', 'uploading', 'delivering', 'needs_credentials', 'failed'],
    }).notNull(),
    // `${installationId}:${draftId}:${sig16}`: changes with any edit to the video or its captions
    // (client-key.ts `sendIdentity`).
    clientKey: text('client_key').notNull(),
    // `${installationId}:${draftId}`: the same for every Send of this draft.
    draftKey: text('draft_key').notNull(),
    // Frozen at Send: the export that is sent must match it.
    mergedSignature: text('merged_signature').notNull(),
    sentAt: integer('sent_at').notNull(),
    // From the host's upload target: the server's upload id, the video's artifact id (changes
    // when the artifact is renewed) and the PulseVault base URL.
    uploadId: text('upload_id'),
    artifactId: text('artifact_id'),
    endpoint: text('endpoint'),
    // JSON: the parts sent (captions, manifest, thumbnail, video), each with its artifact id,
    // file, size, TUS URL and done flag, so a later launch resumes them.
    partsJson: text('parts_json'),
    bytesTotal: integer('bytes_total'),
    // The video's last known offset: progress after a relaunch.
    bytesSent: integer('bytes_sent'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at'),
    // The token's expiry only: the token itself stays in memory.
    tokenExp: integer('token_exp'),
    lastErrorCode: text('last_error_code'),
    lastErrorMessage: text('last_error_message'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [uniqueIndex('upload_jobs_client_key_unique').on(t.clientKey)],
);

/**
 * Drafts the embedded shell sent, kept 7 days after delivery without their media: what the host
 * shows as sent. Written when the draft retires (its rows deleted in the same transaction).
 * `mediaDeletedAt` records that the draft's folder is gone, so a kill between the rows and the
 * files is finished at the next launch. LOCAL (see `uploadJobs`).
 */
export const uploadReceipts = sqliteTable(
  'upload_receipts',
  {
    // The retired draft's id: no foreign key, its row is gone.
    draftId: text('draft_id').primaryKey(),
    name: text('name').notNull(),
    contextKey: text('context_key'),
    contextLabel: text('context_label'),
    contextJson: text('context_json'),
    uploadTypeJson: text('upload_type_json'),
    outcome: text('outcome', { enum: ['done', 'kept'] }).notNull(),
    // The server's note for 'done', its reason for 'kept'.
    note: text('note'),
    reason: text('reason'),
    uploadId: text('upload_id').notNull(),
    artifactId: text('artifact_id').notNull(),
    clientKey: text('client_key').notNull(),
    clipCount: integer('clip_count').notNull(),
    durationMs: integer('duration_ms').notNull(),
    sentAt: integer('sent_at').notNull(),
    deliveredAt: integer('delivered_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    dismissedAt: integer('dismissed_at'),
    mediaDeletedAt: integer('media_deleted_at'),
  },
  (t) => [index('upload_receipts_context_key_idx').on(t.contextKey)],
);

/**
 * This install's own values (its installation id, the Wi-Fi-only choice). Unlike `settings`, which
 * travels in library backups, these never leave the phone: a backup restored on another phone
 * must not give two phones one installation id. LOCAL (see `uploadJobs`).
 */
export const localSettings = sqliteTable('local_settings', {
  key: text('key').primaryKey(),
  value: text('value'),
});

/** Non-secret references to authorizations held by a broker. An owner can share a grant
 * across several selected resources. These tables belong to this device. */
export const endpointGrants = sqliteTable(
  'endpoint_grants',
  {
    id: text('id').primaryKey(),
    providerId: text('provider_id').notNull(),
    authority: text('authority').notNull(),
    ownerId: text('owner_id').notNull(),
    remoteGrantId: text('remote_grant_id').notNull(),
  },
  (t) => [
    uniqueIndex('endpoint_grants_remote').on(t.providerId, t.authority, t.ownerId, t.remoteGrantId),
  ],
);

const endpointIdentity = () => ({
  providerId: text('provider_id').notNull(),
  serviceUrl: text('service_url').notNull(),
  authority: text('authority').notNull(),
  ownerId: text('owner_id').notNull(),
  resourceId: text('resource_id').notNull(),
});

export const endpoints = sqliteTable(
  'endpoints',
  {
    id: text('id').primaryKey(),
    ...endpointIdentity(),
    displayName: text('display_name').notNull(),
    nickname: text('nickname'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    status: text('status').$type<EndpointStatus>().notNull(),
    permissions: text('permissions', { mode: 'json' }).$type<string[]>().notNull(),
    lastCheckedAt: integer('last_checked_at'),
    grantId: text('grant_id').references(() => endpointGrants.id),
  },
  (t) => [
    uniqueIndex('endpoints_resource').on(
      t.providerId,
      t.serviceUrl,
      t.authority,
      t.ownerId,
      t.resourceId,
    ),
  ],
);

/** Removing a row works offline. Keep a separate, owner-bound request until its broker
 * acknowledges it. A later removal of the same resource gets a fresh request ID. */
export const pendingEndpointDetaches = sqliteTable('pending_endpoint_detaches', {
  id: text('id').primaryKey(),
  // A selection journals its operation ID before the broker can create a binding.
  kind: text('kind').$type<PendingDetach['kind']>().notNull().default('detach'),
  ...endpointIdentity(),
  remoteGrantId: text('remote_grant_id').notNull(),
});

export type Draft = Omit<typeof drafts.$inferSelect, 'voiceoverLayout' | 'burnCaptions'> & {
  burnCaptions?: boolean;
  voiceoverLayout?: string | null;
};
// Older Undo snapshots can predate picture lineage, callouts, beat titles, and narration holds.
export type Segment = Omit<
  typeof segments.$inferSelect,
  'voiceoverLineage' | 'callouts' | 'title' | 'stillImage' | 'holdEndMs'
> & {
  title?: string | null;
  stillImage?: string | null;
  holdEndMs?: number | null;
  callouts?: string | null;
  voiceoverLineage?: string | null;
};
export type VoiceoverTake = typeof voiceoverTakes.$inferSelect;
export type DraftTranscript = typeof draftTranscripts.$inferSelect;
export type ClipTranscript = typeof clipTranscripts.$inferSelect;
export type UploadDestination = typeof uploadDestinations.$inferSelect;
export type UploadJob = typeof uploadJobs.$inferSelect;
export type UploadReceipt = typeof uploadReceipts.$inferSelect;
