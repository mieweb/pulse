import { describe, expect, it, jest } from '@jest/globals';

import { PUBLIC_VAULT_SERVER } from '../core/publish-reservation';
import type { DestinationOption } from './destination-options';
import { type DraftPlace, nativeReturnFor, returnToFor, uploadChoice } from './upload-choice';

jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }] }));

const SERVER = 'https://vault.example.org/pulsevault';
const REF = 'ticket%3A12:a/b';

const option = (id: string, over: Partial<DestinationOption> = {}): DestinationOption => ({
  id,
  server: SERVER,
  artifactId: `art-${id}`,
  ref: null,
  label: null,
  app: null,
  returnUrl: null,
  token: null,
  expiresAtMs: null,
  expiryLabel: 'No expiry',
  ...over,
});
const draftFor = (over: Partial<DraftPlace> = {}): DraftPlace => ({
  server: SERVER,
  ref: REF,
  name: null,
  uploadStatus: null,
  ...over,
});
const PLAIN_DRAFT: DraftPlace = { server: null, ref: null, name: null, uploadStatus: null };
const choose = (args: Partial<Parameters<typeof uploadChoice>[0]>) =>
  uploadChoice({
    draft: PLAIN_DRAFT,
    pool: [],
    poolReady: true,
    placeLabel: null,
    picked: null,
    saved: [],
    pairings: [],
    ...args,
  });

describe('publish destination choices', () => {
  it('offers the public allowance for a fresh install only once destination loading finishes', () => {
    expect(choose({ poolReady: false }).selected).toBeNull();
    expect(choose({ draft: undefined }).options).toEqual([]);
    const { selected, options } = choose({});
    expect(selected).toMatchObject({ server: PUBLIC_VAULT_SERVER, kind: 'server' });
    expect(selected?.detail).toContain('10 MiB');
    expect(options).toHaveLength(1);
  });

  it('defaults to the newest plain link but never spends an unrelated Huddle ticket by default', () => {
    const ticket = option('unrelated', { ref: 'other-ticket' });
    const onlyTickets = choose({ pool: [ticket] });
    expect(onlyTickets.selected).toBeNull();
    expect(choose({ pool: [ticket], picked: onlyTickets.options[0] }).selected?.id).toBe(
      'unrelated',
    );
    const choice = choose({ pool: [ticket, option('plain'), option('older')] });
    expect(choice.selected?.id).toBe('plain');
    expect(choice.options.filter((o) => o.kind === 'link').map((o) => o.id)).toEqual([
      'unrelated',
      'plain',
      'older',
    ]);
  });

  it('selects the registered private Vault and allows an explicit public choice', () => {
    const saved = [{ server: SERVER, label: 'Team Vault' }];
    const choices = choose({ saved });
    expect(choices.selected).toMatchObject({ server: SERVER, name: 'Team Vault' });
    const publicOption = choices.options.find((o) => o.server === PUBLIC_VAULT_SERVER)!;
    expect(choose({ saved, picked: publicOption }).selected).toEqual(publicOption);
    expect(choose({ picked: choices.selected }).selected).toMatchObject({
      server: SERVER,
      kind: 'missing',
    });
  });

  const pairing = { server: SERVER, id: 'device-grant-1', expiresAt: 2_000_000_000 };

  it('asks which account destination to use when multiple Vaults are paired', () => {
    const pairings = [
      pairing,
      { ...pairing, server: 'https://home.example.org', id: 'device-grant-2' },
    ];
    const { options, selected } = choose({ pairings });
    expect(selected).toBeNull();
    expect(choose({ pairings, picked: options[1] }).selected?.id).toBe('device-grant-2');
  });

  it('offers the same pairing for successive drafts, including on a registered or public Vault', () => {
    for (const server of [SERVER, PUBLIC_VAULT_SERVER]) {
      const args = {
        saved: [{ server, label: 'Work Vault' }],
        pairings: [{ ...pairing, server }],
      };
      const first = choose(args);
      expect(first.options.filter((o) => o.server === server)).toEqual([first.selected]);
      expect(first.selected).toMatchObject({ kind: 'pairing', name: 'Work Vault', id: pairing.id });
      expect(first.selected?.detail).toContain('Paired for multiple posts until');
      expect(choose({ ...args, draft: { ...PLAIN_DRAFT } }).selected).toEqual(first.selected);
    }
  });

  it('keeps a one-use ticket and a standing pairing on the same server distinct', () => {
    const pool = [option('huddle', { ref: REF })];
    const pairings = [pairing];
    expect(choose({ pool, pairings, draft: draftFor() }).selected?.id).toBe('huddle');
    expect(choose({ pool, pairings }).selected?.kind).toBe('pairing');
    expect(choose({ pairings, draft: draftFor() }).selected?.kind).toBe('missing');
  });

  it('requires a new choice when a selected grant expires, is revoked, or is replaced', () => {
    const picked = choose({ pairings: [pairing] }).selected;
    const saved = [{ server: SERVER, label: 'Work Vault' }];
    for (const pairings of [[], [{ ...pairing, id: 'device-grant-2' }]]) {
      const { selected } = choose({ picked, saved, pairings });
      expect(selected).toMatchObject({ id: pairing.id, server: SERVER, kind: 'missing' });
    }
  });

  it('keeps the missing Huddle link selected and names the link to reopen', () => {
    const draft = draftFor({ name: 'Huddle update' });
    const choice = choose({
      draft,
      pool: [option('same-ref', { server: 'https://other.example', ref: REF })],
    });
    expect(choice.selected).toMatchObject({
      kind: 'missing',
      server: SERVER,
      detail: 'Open a new link for Huddle update to upload.',
    });
    expect(choose({ draft: draftFor(), placeLabel: 'Team', pool: [] }).selected?.detail).toContain(
      'for Team',
    );
    expect(choose({ draft: draftFor() }).selected?.detail).toContain('from vault.example.org');
  });

  it('uses the exact place link when it arrives, including after the sheet was opened', () => {
    const missing = choose({ draft: draftFor() }).selected;
    const own = option('own', { ref: REF, label: 'Team' });
    const { selected, options } = choose({
      draft: draftFor(),
      pool: [option('plain'), own],
      picked: missing,
    });
    expect(selected).toMatchObject({ kind: 'link', id: 'own', name: 'Team' });
    expect(options[0]).toEqual(selected);
    expect(choose({ draft: draftFor(), pool: [own], picked: null }).selected).toEqual(selected);
  });

  it('keeps unsafe legacy addresses unavailable without defaulting to a different server', () => {
    const unsafe = 'https://person:password@vault.example/pulsevault?token=secret';
    const choices = choose({ pool: [option('old', { server: unsafe, label: unsafe })] });
    expect(choices.selected).toMatchObject({ kind: 'missing', name: 'Unavailable Vault' });
    expect(choose({ saved: [{ server: unsafe, label: unsafe }] }).selected?.kind).toBe('missing');
  });

  it('retains a spent explicit choice even when a different valid link is available', () => {
    const picked = choose({ pool: [option('old')] }).selected;
    const other = option('other');
    const gone = choose({ pool: [other], picked });
    expect(gone.selected).toMatchObject({ id: 'old', server: SERVER, kind: 'missing' });
    expect(gone.options.map((o) => o.id)).toContain('other');
    expect(choose({ pool: [other, option('old')], picked }).selected).toMatchObject({
      id: 'old',
      kind: 'link',
    });
  });
});

describe('returnToFor', () => {
  const RETURN = 'https://timehuddle.example.org/app/huddle';
  const own = option('own', { ref: REF, returnUrl: RETURN, app: 'TimeHuddle' });

  it('is the way back of the draft’s own place', () => {
    expect(returnToFor(draftFor(), own)).toEqual({ url: RETURN, app: 'TimeHuddle' });
    expect(returnToFor(draftFor(), { ...own, app: null })).toEqual({ url: RETURN, app: null });
  });

  it('is none when the draft was uploaded somewhere that isn’t its own place', () => {
    expect(returnToFor(draftFor(), { ...own, ref: 'another-place' })).toBeNull();
    expect(returnToFor(draftFor(), { ...own, server: 'https://other.example.org' })).toBeNull();
    // A draft recorded for no place, sent to a place's destination.
    expect(returnToFor(PLAIN_DRAFT, own)).toBeNull();
    expect(returnToFor(undefined, own)).toBeNull();
  });

  it('is none when the place’s link carried no return URL', () => {
    expect(returnToFor(draftFor(), { ...own, returnUrl: null })).toBeNull();
  });

  it('reads a row as stored as the pool does: a return URL it refuses is none, an app name cleaned', () => {
    expect(returnToFor(draftFor(), { ...own, returnUrl: 'javascript:alert(1)' })).toBeNull();
    expect(
      returnToFor(draftFor(), { ...own, returnUrl: 'https://user:pw@host.example.org/' }),
    ).toBeNull();
    expect(returnToFor(draftFor(), { ...own, app: 'Time\nHuddle' })).toEqual({
      url: RETURN,
      app: 'Time Huddle',
    });
  });
});

describe('nativeReturnFor', () => {
  const callback = 'timehuddle-dev-feature-a-bad12ef345://open/app/tickets/123?team=t1';
  const delivered = {
    server: SERVER,
    nativeReturnUrl: callback,
    uploadStatus: 'uploaded' as const,
    uploadedToOwnPlace: true,
  };

  it('opens the originating build only after the user chooses Back', async () => {
    const open = jest.fn(async (_url: string) => true);
    const action = nativeReturnFor(delivered, () => delivered, open);
    expect(action?.app).toBe('TimeHuddle');
    expect(open).not.toHaveBeenCalled();
    await action!.open();
    expect(open.mock.calls).toEqual([[callback]]);
  });

  it('offers nothing while pending, after a failed or different-place upload, or for an unusable callback', () => {
    for (const draft of [
      undefined,
      { ...delivered, uploadStatus: null },
      { ...delivered, uploadStatus: 'uploading' as const },
      { ...delivered, uploadedToOwnPlace: false },
      { ...delivered, server: null },
      { ...delivered, nativeReturnUrl: null },
      { ...delivered, nativeReturnUrl: 'https://host.example.org/app/tickets/123' },
    ]) {
      expect(
        nativeReturnFor(
          draft,
          () => draft,
          async () => {},
        ),
      ).toBeNull();
    }
  });

  it('rechecks the project, delivery and registered callback when Back is tapped', async () => {
    const open = jest.fn(async () => true);
    for (const current of [
      undefined,
      { ...delivered, uploadedToOwnPlace: false },
      { ...delivered, nativeReturnUrl: 'timehuddle://open/app/tickets/123?team=t1' },
    ]) {
      const action = nativeReturnFor(delivered, () => current, open)!;
      await expect(action.open()).rejects.toThrow();
    }
    expect(open).not.toHaveBeenCalled();
  });

  it('surfaces a missing app without opening another destination', async () => {
    const open = jest.fn(async (_url: string) => {
      throw new Error('No installed handler');
    });
    const action = nativeReturnFor(delivered, () => delivered, open)!;
    await expect(action.open()).rejects.toThrow('No installed handler');
    expect(open.mock.calls).toEqual([[callback]]);
  });
});
