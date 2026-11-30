import { describe, expect, it } from '@jest/globals';

import {
  webReturn,
  linkExpiredToast,
  linkRefusedToast,
  openNewLink,
  placeCheckingToast,
  placeOpenedToast,
  recorderFailedToast,
  returnUnconfirmedToast,
} from './link-messages';

const HOST = 'vault.example.org';

describe('link messages', () => {
  it('asks for a new link in one way, by the place’s label or else the host', () => {
    expect(openNewLink({ label: 'Team · Huddle', host: HOST })).toBe(
      'Open a new link for Team · Huddle to upload.',
    );
    expect(openNewLink({ label: null, host: HOST })).toBe(
      'Open a new link from vault.example.org to upload.',
    );
    expect(linkExpiredToast({ label: 'Team · Huddle', host: HOST }).message).toBe(
      openNewLink({ label: 'Team · Huddle', host: HOST }),
    );
  });

  it('says which server is being asked while a place’s recorder waits for it', () => {
    expect(placeCheckingToast({ label: 'Team · Huddle', host: HOST })).toEqual({
      title: 'Team · Huddle',
      message: 'Checking with vault.example.org…',
    });
    expect(placeCheckingToast({ label: null, host: HOST })).toEqual({
      title: 'Opening the link',
      message: 'Checking with vault.example.org…',
    });
  });

  it('always names the server a place’s video goes to, whatever the link calls the place', () => {
    for (const draftOpen of [true, false]) {
      const labelled = placeOpenedToast({ label: 'Team · Huddle', host: HOST, draftOpen });
      expect(labelled.title).toBe('Team · Huddle');
      expect(labelled.message).toContain(HOST);
      const bare = placeOpenedToast({ label: null, host: HOST, draftOpen });
      expect(bare.title).toBe('Connected to vault.example.org');
      expect(bare.message).toContain(HOST);
    }
    expect(placeOpenedToast({ label: 'L', host: HOST, draftOpen: true }).message).toBe(
      'Your draft is open. It uploads to vault.example.org.',
    );
    expect(
      placeOpenedToast({ label: 'L', host: HOST, draftOpen: false, trustNotSaved: true }).message,
    ).toBe('Record, then upload to vault.example.org. Pulse couldn’t save “Don’t ask again”.');
  });

  it('names the host that refused a link, and where a video still goes when the recorder didn’t open', () => {
    expect(linkRefusedToast({ label: null, host: HOST }).message).toBe(
      'vault.example.org didn’t accept it. Open a new link from vault.example.org to upload.',
    );
    expect(recorderFailedToast(HOST).message).toContain(HOST);
  });

  it('names the host that couldn’t confirm an approved return, and both ways on', () => {
    expect(returnUnconfirmedToast(HOST)).toEqual({
      title: 'Couldn’t allow return',
      message:
        'vault.example.org didn’t confirm this link. Open it again to retry, or connect without return.',
    });
  });
});

describe('webReturn', () => {
  const cp = String.fromCodePoint;

  it('explicitly names the browser and actual host, even with a misleading app hint', () => {
    expect(webReturn({ url: 'https://evil.example/app?team=t1', app: 'TimeHuddle' })).toEqual({
      url: 'https://evil.example/app?team=t1',
      label: 'Open in browser · evil.example',
      unusualHost: false,
    });
  });

  it('keeps the domain at the end of a long host', () => {
    const longHost = `timehuddle.com.${'a'.repeat(60)}.evil.example`;
    expect(webReturn({ url: `https://${longHost}/`, app: null })?.label).toBe(
      `Open in browser · ….${'a'.repeat(60)}.evil.example`,
    );
  });

  it('flags a host that could pass for another name', () => {
    expect(
      webReturn({ url: `https://timehuddl${cp(0x435)}.example/`, app: null })?.unusualHost,
    ).toBe(true);
    expect(webReturn({ url: 'https://xn--timehuddl-8ya.example/', app: null })?.unusualHost).toBe(
      true,
    );
  });

  it('offers nothing for no return URL, or one Pulse must ignore', () => {
    expect(webReturn(null)).toBeNull();
    expect(
      webReturn({ url: 'https://timehuddle.example.org@evil.example/', app: 'TimeHuddle' }),
    ).toBeNull();
    expect(webReturn({ url: 'http://evil.example/', app: null })).toBeNull();
    expect(webReturn({ url: `https://host.example/${'p'.repeat(600)}`, app: null })).toBeNull();
  });
});
