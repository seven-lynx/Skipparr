import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CLIENTS,
  DONE_KEY,
  WizardError,
  clientKind,
  clientUrl,
  isFirstRun,
  mediaRoot,
  provisioningPlan,
  QUESTIONS,
  runWizard,
} from '../app/wizard.mjs';
import { STATE_FILE, readState } from '../app/lifecycle.mjs';
import { escapeText, fieldFor, readAnswers, wizardMarkup } from '../app/renderer/wizard.js';

/**
 * The wizard is driven entirely through injected collaborators: `stat` stands in for the
 * filesystem and a scratch root stands in for `%LOCALAPPDATA%\Skipparr`. No window opens, no
 * service is called, and the suite leaves the tree unchanged.
 */

/** A `stat` that answers from a table of paths, so no real directory is needed. */
function fakeStat(directories) {
  return (path) => {
    if (directories.includes(path)) return { isDirectory: () => true };

    const error = new Error(`ENOENT ${path}`);
    error.code = 'ENOENT';
    throw error;
  };
}

/** A file that is not a directory, for the refusal the wizard must make. */
function fileStat(paths) {
  return (path) => {
    if (paths.includes(path)) return { isDirectory: () => false };

    const error = new Error(`ENOENT ${path}`);
    error.code = 'ENOENT';
    throw error;
  };
}

/** A state root under the OS temp that the test removes when it ends. */
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-wizard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  return root;
}

/** The three answers a finished wizard collected. */
const ANSWERS = {
  mediaRoot: 'D:\\Media',
  clientKind: 'qbittorrent',
  clientUrl: 'http://127.0.0.1:8080',
  clientUsername: 'seito',
  clientPassword: 'a-secret',
};

test('the wizard asks for a media root, a client, its URL and credentials', () => {
  assert.deepEqual(
    QUESTIONS.map((question) => question.id),
    ['mediaRoot', 'clientKind', 'clientUrl', 'clientUsername', 'clientPassword'],
  );
  assert.deepEqual(CLIENTS, ['qbittorrent', 'sabnzbd', 'nzbget', 'transmission', 'deluge']);
  assert.deepEqual(
    QUESTIONS.find((question) => question.id === 'clientKind').choices,
    CLIENTS,
    'the choice question offers exactly the five clients the product configures',
  );
});

test('three answers yield a provisioning plan the wiring layer can execute', () => {
  const plan = provisioningPlan(ANSWERS, { stat: fakeStat([ANSWERS.mediaRoot]) });

  assert.equal(plan.mediaRoot, 'D:\\Media');
  assert.deepEqual(plan.downloadClient, {
    kind: 'qbittorrent',
    url: 'http://127.0.0.1:8080',
    username: 'seito',
    password: 'a-secret',
  });
  assert.deepEqual(plan.services, ['radarr', 'sonarr'], 'only these two need a download client');
  assert.deepEqual(plan.steps, ['prowlarrApps', 'rootFolders', 'qualityProfiles', 'downloadClients']);
});

test('a media root that is not a directory is refused', () => {
  assert.throws(
    () => provisioningPlan({ ...ANSWERS, mediaRoot: 'D:\\not-there' }, { stat: fakeStat([]) }),
    (error) => {
      assert.ok(error instanceof WizardError);
      assert.equal(error.where, 'media root');
      assert.match(error.message, /is not a directory/);
      return true;
    },
  );

  assert.throws(
    () => provisioningPlan({ ...ANSWERS, mediaRoot: 'D:\\a-file.mkv' }, { stat: fileStat(['D:\\a-file.mkv']) }),
    (error) => {
      assert.ok(error instanceof WizardError);
      assert.match(error.message, /is not a directory/);
      return true;
    },
  );

  assert.throws(() => mediaRoot('', { stat: fakeStat([]) }), /was given no directory/);
});

test('an unreadable media root is a refusal with its reason, not a missing folder', () => {
  const denied = () => {
    const error = new Error('access denied');
    error.code = 'EACCES';
    throw error;
  };

  assert.throws(() => mediaRoot('D:\\locked', { stat: denied }), (error) => {
    assert.ok(error instanceof WizardError);
    assert.match(error.message, /cannot be read \(EACCES\)/);
    return true;
  });
});

test('a client kind outside the five is refused, case folded when it is one of them', () => {
  assert.equal(clientKind('SABnzbd'), 'sabnzbd');
  assert.throws(() => clientKind('utorrent'), (error) => {
    assert.ok(error instanceof WizardError);
    assert.match(error.message, /is not one of qbittorrent, sabnzbd, nzbget, transmission, deluge/);
    return true;
  });
});

test('a client URL must be absolute http or https', () => {
  assert.equal(clientUrl('https://client.local:5000'), 'https://client.local:5000');
  assert.throws(() => clientUrl('127.0.0.1:8080'), /is not a URL/);
  assert.throws(() => clientUrl('ftp://127.0.0.1'), /is not http or https/);
});

test('a first run has no done fact, and a finished wizard is not a first run', () => {
  assert.equal(isFirstRun({}), true);
  assert.equal(isFirstRun(undefined), true);
  assert.equal(isFirstRun({ [DONE_KEY]: false }), true, 'a false fact is not a finished wizard');
  assert.equal(isFirstRun({ [DONE_KEY]: true }), false);
  assert.throws(() => isFirstRun('not an object'), /state that is not an object/);
});

test('one run answers the questions and marks the wizard done in our state file', (t) => {
  const root = scratch(t);

  const first = runWizard({ root, answers: ANSWERS, stat: fakeStat([ANSWERS.mediaRoot]) });

  assert.equal(first.firstRun, true);
  assert.equal(first.plan.mediaRoot, 'D:\\Media');

  const saved = JSON.parse(readFileSync(join(root, STATE_FILE), 'utf8'));
  assert.equal(saved[DONE_KEY], true);
  assert.deepEqual(saved.wizardPlan, {
    mediaRoot: 'D:\\Media',
    downloadClient: { kind: 'qbittorrent', url: 'http://127.0.0.1:8080' },
    services: ['radarr', 'sonarr'],
    steps: ['prowlarrApps', 'rootFolders', 'qualityProfiles', 'downloadClients'],
  });
  assert.equal(JSON.stringify(saved).includes('a-secret'), false, 'no credential reaches our state file');
  assert.equal(JSON.stringify(saved).includes('seito'), false, 'not even the username');
});

test('a second launch skips the wizard and returns the saved plan', (t) => {
  const root = scratch(t);
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, STATE_FILE),
    JSON.stringify({
      [DONE_KEY]: true,
      wizardPlan: { mediaRoot: 'D:\\Saved' },
      startAtLogin: true,
    }),
    'utf8',
  );

  const next = runWizard({ root, answers: undefined, stat: fakeStat([]) });

  assert.equal(next.firstRun, false);
  assert.deepEqual(next.plan, { mediaRoot: 'D:\\Saved' }, 'the plan saved on the first run');
  assert.equal(readFileSync(join(root, STATE_FILE), 'utf8').includes('startAtLogin'), true, 'other facts survive');
});

test('a failed first run leaves no done fact, so the next launch asks again', (t) => {
  const root = scratch(t);

  assert.throws(
    () => runWizard({ root, answers: { ...ANSWERS, mediaRoot: 'D:\\missing' }, stat: fakeStat([]) }),
    /is not a directory/,
  );
  assert.equal(existsSync(join(root, STATE_FILE)), false, 'no done fact is written on a failed run');
  assert.equal(isFirstRun(readState(root)), true, 'the next launch asks again');
});

test('the form renders the questions the window hands it, in order', () => {
  const markup = wizardMarkup(QUESTIONS);

  assert.equal((markup.match(/data-field=/g) ?? []).length, QUESTIONS.length);
  assert.ok(markup.indexOf('data-field="mediaRoot"') < markup.indexOf('data-field="clientKind"'));
  assert.match(markup, /<select data-field="clientKind">/);
  assert.match(markup, /<option value="deluge">deluge<\/option>/);
  assert.match(markup, /<input type="password" data-field="clientPassword"/, 'the password is never prefilled');
  assert.match(markup, /data-wizard-submit/);
});

test('a choice is a select and a password stays an empty password input', () => {
  const choice = fieldFor(QUESTIONS.find((question) => question.id === 'clientKind'));
  const password = fieldFor(QUESTIONS.find((question) => question.id === 'clientPassword'));

  assert.match(choice, /<select data-field="clientKind">/);
  assert.doesNotMatch(choice, /<input/);
  assert.match(password, /type="password" data-field="clientPassword"/);
  assert.doesNotMatch(password, /value=/, 'no credential in markup');
});

test('a question\'s label cannot break out of the tag it is rendered in', () => {
  assert.equal(escapeText('<img src=x onerror=1>&"'), '&lt;img src=x onerror=1&gt;&amp;&quot;');
  assert.match(fieldFor({ id: 'x', label: '<b>hi</b>', kind: 'text' }), /&lt;b&gt;hi&lt;\/b&gt;/);
});

test('reading the form yields the answers the state machine validates', () => {
  const controls = QUESTIONS.map((question) => ({
    dataset: { field: question.id },
    value: ANSWERS[question.id] ?? '',
  }));
  const container = { querySelectorAll: () => controls };

  assert.deepEqual(readAnswers(container), ANSWERS);
  assert.throws(() => readAnswers(null), /needs a container/);
});
