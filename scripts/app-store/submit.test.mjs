import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from './submit.mjs';

const selected = { version: '2.10.3', build: '84' };
const submit = { ...selected, mode: 'submit', whatsNew: 'Add captions.' };
const automatic = { ...submit, release: 'automatic' };
const appId = '6748621024';
const app = { data: { type: 'apps', id: appId } };
const build = { data: { type: 'builds', id: 'build-84' } };
const item = {
  attributes: { state: 'READY_FOR_REVIEW' },
  relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'target' } } },
};

// Model only the resources the workflow may read or change. Unexpected calls fail the test.
function store(expectedReleaseType = 'MANUAL') {
  const live = {
    id: 'live',
    attributes: { versionString: '2.10.0', appVersionState: 'READY_FOR_DISTRIBUTION' },
    relationships: { build: { data: { id: 'live-build' } } },
  };
  const target = {
    id: 'target',
    attributes: {
      platform: 'IOS',
      versionString: selected.version,
      reviewType: 'APP_STORE',
      appVersionState: 'PREPARE_FOR_SUBMISSION',
      releaseType: 'MANUAL',
    },
    relationships: { build },
  };
  const locale = { id: 'en', attributes: { locale: 'en-US', whatsNew: null } };
  const review = { id: 'draft', attributes: { state: 'READY_FOR_REVIEW' } };
  const builds = {
    data: [
      {
        id: 'build-84',
        attributes: {
          version: '84',
          processingState: 'VALID',
          expired: false,
          buildAudienceType: 'APP_STORE_ELIGIBLE',
          usesNonExemptEncryption: false,
        },
        relationships: { preReleaseVersion: { data: { id: 'train' } } },
      },
    ],
    included: [
      {
        type: 'preReleaseVersions',
        id: 'train',
        attributes: { version: selected.version, platform: 'IOS' },
      },
    ],
  };
  const versions = [live];
  const reviews = [];
  const items = { data: [] };
  const writes = [];
  const request = async (method, url, body) => {
    const { pathname: path, searchParams } = new URL(url, 'https://example.test');
    if (method !== 'GET') writes.push({ method, path, data: body.data });
    switch (method + ' ' + path) {
      case 'GET /v1/apps/' + appId:
        return { data: { id: appId, attributes: { bundleId: 'com.mieweb.pulse' } } };
      case 'GET /v1/builds':
        assert.deepEqual(Object.fromEntries(searchParams), {
          'filter[app]': appId,
          'filter[preReleaseVersion.version]': '2.10.3',
          'filter[preReleaseVersion.platform]': 'IOS',
          'filter[version]': '84',
          include: 'preReleaseVersion',
        });
        return builds;
      case 'GET /v1/apps/' + appId + '/appStoreVersions':
        assert.equal(searchParams.get('filter[platform]'), 'IOS');
        assert.equal(searchParams.get('include'), 'build');
        assert.match(searchParams.get('fields[appStoreVersions]'), /appVersionState/);
        return {
          data: versions,
          included: [{ type: 'builds', id: 'live-build', attributes: { version: '70' } }],
        };
      case 'GET /v1/apps/' + appId + '/reviewSubmissions':
        return { data: reviews };
      case 'GET /v1/appStoreVersions/live/appStoreVersionLocalizations':
        return { data: [{ id: 'old', attributes: { locale: 'en-US', whatsNew: 'Old notes' } }] };
      case 'GET /v1/appStoreVersions/target/appStoreVersionLocalizations':
        return { data: [locale] };
      case 'GET /v1/appStoreVersions/target':
        return { data: target };
      case 'GET /v1/reviewSubmissions/draft/items':
        return items;
      case 'POST /v1/appStoreVersions':
        assert.deepEqual(body.data, {
          type: 'appStoreVersions',
          attributes: {
            platform: 'IOS',
            versionString: '2.10.3',
            reviewType: 'APP_STORE',
            releaseType: expectedReleaseType,
          },
          relationships: { app, build },
        });
        target.attributes.releaseType = body.data.attributes.releaseType;
        versions.push(target);
        return { data: target };
      case 'PATCH /v1/appStoreVersions/target':
        Object.assign(target.attributes, body.data.attributes);
        target.relationships = body.data.relationships;
        return { data: target };
      case 'PATCH /v1/appStoreVersionLocalizations/en':
        assert.deepEqual(body.data, {
          type: 'appStoreVersionLocalizations',
          id: 'en',
          attributes: { whatsNew: submit.whatsNew },
        });
        Object.assign(locale.attributes, body.data.attributes);
        return { data: locale };
      case 'POST /v1/reviewSubmissions':
        assert.deepEqual(body.data, {
          type: 'reviewSubmissions',
          attributes: { platform: 'IOS' },
          relationships: { app },
        });
        reviews.push(review);
        return { data: review };
      case 'POST /v1/reviewSubmissionItems':
        assert.deepEqual(body.data.relationships, {
          ...item.relationships,
          reviewSubmission: { data: { type: 'reviewSubmissions', id: review.id } },
        });
        items.data.push(item);
        target.attributes.appVersionState = 'READY_FOR_REVIEW';
        return { data: item };
      case 'PATCH /v1/reviewSubmissions/draft':
        assert.deepEqual(body.data, {
          type: 'reviewSubmissions',
          id: 'draft',
          attributes: { submitted: true },
        });
        target.attributes.appVersionState = review.attributes.state = 'WAITING_FOR_REVIEW';
        return { data: review };
      default:
        assert.fail(`Unexpected request: ${method} ${url}`);
    }
  };
  return { request, writes, builds, versions, target, locale, review, reviews, items };
}

test('defaults to read-only and generates from the live iOS version', async () => {
  const s = store();
  const result = await run(selected, s.request, async (args) => {
    assert.deepEqual(args, { ...selected, liveVersion: '2.10.0', liveBuild: '70' });
    return 'Generated';
  });
  assert.equal(result.notes, 'Generated');
  assert.match(result.status, /Preview/);
  assert.match(result.status, /manual/i);
  assert.deepEqual(s.writes, []);
});

test('uses the newest distributed build for notes despite unordered iOS history', async () => {
  const s = store('AFTER_APPROVAL');
  s.versions.unshift(
    { attributes: { versionString: '2.9.1', appVersionState: 'READY_FOR_DISTRIBUTION' } },
    { attributes: { versionString: '2.9.2', appVersionState: 'DEVELOPER_REJECTED' } },
  );
  s.versions.push(
    { attributes: { versionString: '2.0', appStoreState: 'REPLACED_WITH_NEW_VERSION' } },
    { attributes: { versionString: '2.8.0', appStoreState: 'READY_FOR_SALE' } },
  );
  const result = await run({ ...automatic, whatsNew: '' }, s.request, async (args) => {
    assert.deepEqual(args, { ...selected, liveVersion: '2.10.0', liveBuild: '70' });
    return submit.whatsNew;
  });
  assert.match(result.status, /WAITING_FOR_REVIEW/);
  assert.equal(s.writes.filter((w) => w.path === '/v1/appStoreVersions').length, 1);
});

test('reads legacy version states only when the current field is absent', async () => {
  const s = store();
  s.versions[0].attributes = { versionString: '2.10.0', appStoreState: 'READY_FOR_SALE' };
  s.target.attributes.appStoreState = 'READY_FOR_SALE';
  s.versions.push(s.target);
  assert.match(
    (await run({ ...submit, mode: 'preview' }, s.request)).status,
    /Preview from 2.10.0/,
  );
  assert.deepEqual(s.writes, []);
});

test('reports competing or ambiguous versions before changing the listing', async () => {
  for (const [versionString, appVersionState] of [
    ['2.9.0', 'PREPARE_FOR_SUBMISSION'],
    ['2.10.1', 'READY_FOR_REVIEW'],
    ['2.10.2', 'WAITING_FOR_REVIEW'],
    ['2.10.2', 'IN_REVIEW'],
    ['2.10.2', 'PENDING_DEVELOPER_RELEASE'],
    ['2.10.2', 'REJECTED'],
    ['2.10', 'READY_FOR_DISTRIBUTION'],
    ['2.9.0', 'UNKNOWN'],
  ]) {
    const s = store();
    s.versions.push({ attributes: { versionString, appVersionState } });
    await assert.rejects(run(automatic, s.request), (error) => {
      assert.ok(error.message.includes(`${versionString} (${appVersionState})`));
      return true;
    });
    assert.deepEqual(s.writes, []);
  }
});

test('requires a distributed predecessor and a unique, newer target', async () => {
  for (const [change, error] of [
    [(s) => s.versions.pop(), /No distributed iOS version/],
    [(s) => s.versions.push(s.target, s.target), /Multiple matching iOS versions/],
    [(s) => (s.versions[0].attributes.versionString = '2.11'), /newer than 2.11/],
    [(s) => (s.versions[0].attributes.versionString = 'bogus'), /Unexpected iOS/],
  ]) {
    const s = store();
    change(s);
    await assert.rejects(run(automatic, s.request), error);
    assert.deepEqual(s.writes, []);
  }
});

test('submits exactly the selected build with manual release, and repeat dispatch is a no-op', async () => {
  const s = store();
  const result = await run(submit, s.request, () => assert.fail('explicit notes'));
  assert.match(result.status, /WAITING_FOR_REVIEW/);
  assert.match(result.url, /reviewsubmissions\/details\/draft$/);
  assert.equal(s.writes.length, 5);
  assert.match((await run(submit, s.request)).status, /Already/);
  assert.equal(s.writes.length, 5);
});

test('automatic release previews without writes and submits once with AFTER_APPROVAL', async () => {
  const s = store('AFTER_APPROVAL');
  const preview = await run({ ...automatic, mode: 'preview' }, s.request);
  assert.match(preview.status, /automatic/i);
  assert.deepEqual(s.writes, []);
  const result = await run(automatic, s.request);
  assert.match(result.status, /WAITING_FOR_REVIEW/);
  assert.match(result.status, /automatic/i);
  assert.equal(s.writes.length, 5);
  assert.match((await run(automatic, s.request)).status, /Already/);
  assert.equal(s.writes.length, 5);
});

test('automatic release updates a manual draft even when its build already matches', async () => {
  const s = store();
  s.versions.push(s.target);
  await run(automatic, s.request);
  assert.equal(s.writes[0].path, '/v1/appStoreVersions/target');
  assert.deepEqual(s.writes[0].data.attributes, { releaseType: 'AFTER_APPROVAL' });
  assert.equal(s.review.attributes.state, 'WAITING_FOR_REVIEW');
});

test('a queued build must match the requested release setting', async () => {
  const s = store();
  s.versions.push(s.target);
  for (const state of ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE']) {
    s.target.attributes.appVersionState = state;
    for (const type of ['AFTER_APPROVAL', 'SCHEDULED', undefined]) {
      s.target.attributes.releaseType = type;
      await assert.rejects(run(submit, s.request), /without confirmed manual release/);
    }
    s.target.attributes.releaseType = 'MANUAL';
    assert.match((await run(submit, s.request)).status, /No changes made/);
    for (const type of ['MANUAL', 'SCHEDULED', undefined]) {
      s.target.attributes.releaseType = type;
      await assert.rejects(run(automatic, s.request), /without confirmed automatic release/);
    }
  }
  assert.deepEqual(s.writes, []);
});

test('retries recognize automatic approval and only the newest distributed build', async () => {
  const s = store();
  s.versions.push(s.target);
  s.target.attributes.releaseType = 'AFTER_APPROVAL';
  s.target.attributes.appVersionState = 'PENDING_DEVELOPER_RELEASE';
  await assert.rejects(run(automatic, s.request), /PENDING_DEVELOPER_RELEASE/);
  for (const state of [
    'PENDING_APPLE_RELEASE',
    'PROCESSING_FOR_DISTRIBUTION',
    'READY_FOR_DISTRIBUTION',
  ]) {
    s.target.attributes.appVersionState = state;
    assert.match((await run(automatic, s.request)).status, /No changes made/);
  }
  s.versions[0].attributes.versionString = '2.11.0';
  await assert.rejects(run(automatic, s.request), /newer version 2\.11\.0/);
  assert.deepEqual(s.writes, []);
});

test('legacy processing retries are read-only and defer to the current state', async () => {
  const s = store();
  s.versions.push(s.target);
  const attrs = s.target.attributes;
  attrs.releaseType = 'AFTER_APPROVAL';
  attrs.appStoreState = 'PROCESSING_FOR_APP_STORE';
  delete attrs.appVersionState;
  const result = await run(automatic, s.request);
  assert.match(result.status, /Already PROCESSING_FOR_DISTRIBUTION/);
  await assert.rejects(run(submit, s.request), /without confirmed manual release/);
  attrs.appVersionState = 'REJECTED';
  await assert.rejects(run(automatic, s.request), /Cannot edit version in state REJECTED/);
  assert.deepEqual(s.writes, []);
});

test('a ready draft must already match the release choice before submission', async () => {
  const s = store();
  s.versions.push(s.target);
  s.target.attributes.appVersionState = 'READY_FOR_REVIEW';
  s.locale.attributes.whatsNew = automatic.whatsNew;
  s.reviews.push(s.review);
  s.items.data.push(item);
  for (const type of ['MANUAL', 'SCHEDULED', undefined]) {
    s.target.attributes.releaseType = type;
    await assert.rejects(run(automatic, s.request), /must already match automatic release/);
  }
  assert.deepEqual(s.writes, []);
  s.target.attributes.releaseType = 'AFTER_APPROVAL';
  await run(automatic, s.request);
  assert.deepEqual(
    s.writes.map((w) => w.path),
    ['/v1/reviewSubmissions/draft'],
  );
});

test('resumes partial work without duplicating versions, drafts, items or submissions', async () => {
  const s = store();
  s.target.attributes.releaseType = 'AFTER_APPROVAL';
  s.target.relationships.build = { data: null };
  s.versions.push(s.target);
  s.reviews.push(s.review);
  await assert.rejects(
    run(submit, async (method, path, body) => {
      if (method === 'PATCH' && path.endsWith('/draft')) throw new Error('connection lost');
      return s.request(method, path, body);
    }),
    /connection lost/,
  );
  assert.equal(s.target.attributes.releaseType, 'MANUAL');
  assert.deepEqual(s.target.relationships.build, build);
  await run(submit, s.request);
  assert.deepEqual(
    s.writes.map((w) => w.path),
    [
      '/v1/appStoreVersions/target',
      '/v1/appStoreVersionLocalizations/en',
      '/v1/reviewSubmissionItems',
      '/v1/reviewSubmissions/draft',
    ],
  );
});

test('invalid inputs, ineligible builds and conflicting drafts fail before writing', async () => {
  for (const input of [
    { mode: 'publish' },
    { release: 'scheduled' },
    { version: '2.10' },
    { build: '84;echo' },
    { whatsNew: 'x'.repeat(4001) },
  ]) {
    const s = store();
    await assert.rejects(
      run({ ...submit, ...input }, s.request),
      /Choose preview|Enter X.Y.Z|4,000|Choose manual/,
    );
    assert.deepEqual(s.writes, []);
  }
  for (const change of [
    (s) => s.builds.data.pop(),
    (s) => s.builds.data.push(s.builds.data[0]),
    (s) => (s.builds.included[0].attributes.platform = 'MAC_OS'),
    (s) => (s.builds.data[0].attributes.version = '83'),
    (s) => (s.builds.data[0].attributes.processingState = 'PROCESSING'),
    (s) => (s.builds.data[0].attributes.expired = true),
    (s) => (s.builds.data[0].attributes.buildAudienceType = 'INTERNAL_ONLY'),
    (s) => (s.builds.data[0].attributes.usesNonExemptEncryption = null),
    (s) => (s.target.relationships.build = { data: { id: 'other' } }),
    (s) => (s.target.attributes.appVersionState = 'REJECTED'),
    (s) => (s.target.attributes.reviewType = 'NOTARIZATION'),
    (s) => (s.locale.attributes.locale = 'fr-FR'),
    (s) => (s.locale.attributes.whatsNew = 'Hand-written notes'),
    (s) => s.reviews.push({ attributes: { state: 'IN_REVIEW' } }),
    (s) => {
      s.reviews.push(s.review);
      s.items.data.push({ attributes: item.attributes, relationships: {} });
    },
  ]) {
    const s = store();
    s.versions.push(s.target);
    change(s);
    await assert.rejects(run({ ...selected, mode: 'submit' }, s.request, async () => 'Generated'));
    assert.deepEqual(s.writes, []);
  }
});

for (const [input, expected, changed] of [
  [submit, 'MANUAL', 'AFTER_APPROVAL'],
  [automatic, 'AFTER_APPROVAL', 'MANUAL'],
]) {
  test(`rechecks ${expected}, build, notes and every review item immediately before submit`, async () => {
    for (const change of [
      (s) => (s.target.attributes.releaseType = changed),
      (s) => (s.target.attributes.reviewType = 'NOTARIZATION'),
      (s) => (s.target.relationships.build = { data: { id: 'other' } }),
      (s) => (s.locale.attributes.whatsNew = 'Edited concurrently'),
      (s) => s.items.data.push(item),
      (s) => (s.items.links = { next: 'more items' }),
      (s) => s.items.data.pop(),
    ]) {
      const s = store(expected);
      await assert.rejects(
        run(input, async (method, path, body) => {
          const result = await s.request(method, path, body);
          if (path === '/v1/reviewSubmissionItems') change(s);
          return result;
        }),
        /Could not confirm|changed|other items|More results|Missing review item/,
      );
      assert.equal(s.writes.at(-1).path, '/v1/reviewSubmissionItems');
    }
  });
}
