import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from './submit.mjs';

const selected = { version: '2.10.3', build: '84' };
const submit = { ...selected, mode: 'submit', whatsNew: 'Add captions.' };
const appId = '6748621024';
const app = { data: { type: 'apps', id: appId } };
const build = { data: { type: 'builds', id: 'build-84' } };
const item = {
  attributes: { state: 'READY_FOR_REVIEW' },
  relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'target' } } },
};

// Model only the resources the workflow may read or change. Unexpected calls fail the test.
function store() {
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
            releaseType: 'MANUAL',
          },
          relationships: { app, build },
        });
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
  assert.deepEqual(s.writes, []);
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

test('a queued build must have manual release even if someone submitted it outside the workflow', async () => {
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
  }
  assert.deepEqual(s.writes, []);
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
    { version: '2.10' },
    { build: '84;echo' },
    { whatsNew: 'x'.repeat(4001) },
  ]) {
    const s = store();
    await assert.rejects(
      run({ ...submit, ...input }, s.request),
      /Choose preview|Enter X.Y.Z|4,000/,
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

test('rechecks manual release, build, notes and every review item immediately before submit', async () => {
  for (const change of [
    (s) => (s.target.attributes.releaseType = 'AFTER_APPROVAL'),
    (s) => (s.target.attributes.reviewType = 'NOTARIZATION'),
    (s) => (s.target.relationships.build = { data: { id: 'other' } }),
    (s) => (s.locale.attributes.whatsNew = 'Edited concurrently'),
    (s) => s.items.data.push(item),
    (s) => (s.items.links = { next: 'more items' }),
    (s) => s.items.data.pop(),
  ]) {
    const s = store();
    await assert.rejects(
      run(submit, async (method, path, body) => {
        const result = await s.request(method, path, body);
        if (path === '/v1/reviewSubmissionItems') change(s);
        return result;
      }),
      /Could not confirm|changed|other items|More results|Missing review item/,
    );
    assert.ok(!s.writes.some((w) => w.path.endsWith('/draft')));
  }
});
