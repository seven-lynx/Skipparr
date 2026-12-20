import { statSync } from 'node:fs';
import { readState, writeState } from './lifecycle.mjs';

/**
 * The first-run wizard: three answers from a person, turned into a provisioning plan.
 *
 * A first launch has never been answered, so the wizard asks. A later launch reads the fact
 * our state file already carries and skips the questions entirely: a second run asks none.
 * Nothing here provisions anything - the plan is data that the wiring layer executes, so this
 * module can be driven with the filesystem and the state file handed in and never opens a
 * window or calls a service's API.
 *
 * The three answers are a media root, a download client's kind, and its URL and credentials.
 * A path that is not a directory is refused before it becomes an answer: the plan would point
 * Radarr and Sonarr at a root they cannot write to, and the failure would surface as a service
 * error long after the wizard had said it was done. Credentials live only in the plan handed
 * to the wiring layer, and are never written into our own state file.
 */

/** The five download clients this product configures, in the order the wizard offers them. */
export const CLIENTS = Object.freeze(['qbittorrent', 'sabnzbd', 'nzbget', 'transmission', 'deluge']);

/** The state-file fact that says the wizard has been answered. */
export const DONE_KEY = 'wizardDone';

/** Named after the answer that earned it, the way `LayoutError` is. */
export class WizardError extends Error {
  constructor(where, problem) {
    super(`${where} ${problem}`);
    this.name = 'WizardError';
    this.where = where;
  }
}

/**
 * The wizard's three questions, as data, in the order a person answers them.
 *
 * The renderer reads this to build the form; it is the same list the state machine walks, so a
 * question cannot be shown without an answer the plan knows what to do with.
 */
export const QUESTIONS = Object.freeze([
  Object.freeze({ id: 'mediaRoot', label: 'Media root', kind: 'directory' }),
  Object.freeze({ id: 'clientKind', label: 'Download client', kind: 'choice', choices: CLIENTS }),
  Object.freeze({ id: 'clientUrl', label: 'Download client URL', kind: 'url' }),
  Object.freeze({ id: 'clientUsername', label: 'Username', kind: 'text' }),
  Object.freeze({ id: 'clientPassword', label: 'Password', kind: 'password' }),
]);

/**
 * Whether the wizard still has to ask: a first run has no done fact in our state file.
 *
 * A state file that says the fact is anything but `true` is not answered - a false or a string
 * is not a completed wizard, and treating it as one would leave a person with three services
 * pointing at roots they never chose.
 */
export function isFirstRun(state) {
  if (state === null || state === undefined) return true;
  if (typeof state !== 'object' || Array.isArray(state)) {
    throw new WizardError('first run', 'was given state that is not an object');
  }

  return state[DONE_KEY] !== true;
}

/**
 * A download client's kind, checked against the five this product can configure.
 *
 * A kind that is not in the list is refused, so a typo cannot reach the wiring layer as a
 * seventh client the services know nothing about.
 */
export function clientKind(value) {
  if (typeof value !== 'string' || !CLIENTS.includes(value.toLowerCase())) {
    throw new WizardError('download client', `is not one of ${CLIENTS.join(', ')} (${String(value)})`);
  }

  return value.toLowerCase();
}

/**
 * A media root that exists as a directory, or a refusal.
 *
 * The check uses the injected `stat`; a path that cannot be read (`ENOENT`) and a path that is
 * a file are the same answer to the user: not a directory, so not a root. Any other error is
 * a refusal with its code, because a permission failure is not the same as a missing folder.
 */
export function mediaRoot(value, { stat = statSync } = {}) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new WizardError('media root', 'was given no directory');
  }
  if (typeof stat !== 'function') {
    throw new WizardError('media root', 'was given no stat to check the directory with');
  }

  let info;
  try {
    info = stat(value);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new WizardError('media root', `is not a directory (${value})`);
    }

    throw new WizardError('media root', `cannot be read (${error?.code ?? error?.message})`);
  }

  if (!info?.isDirectory?.()) {
    throw new WizardError('media root', `is not a directory (${value})`);
  }

  return value;
}

/**
 * A download client's URL, kept only if it parses as an absolute http(s) URL.
 *
 * The services need a URL they can reach, not a string that looks like one; a parse failure
 * here is cheaper than one from a service's API after the other answers were already saved.
 */
export function clientUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new WizardError('download client URL', 'was given no URL');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new WizardError('download client URL', `is not a URL (${value})`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WizardError('download client URL', `is not http or https (${value})`);
  }

  return value;
}

/**
 * Turn three answers into the plan the wiring layer executes.
 *
 * `answers` carries `mediaRoot`, `clientKind`, `clientUrl`, `clientUsername` and
 * `clientPassword`. The root and kind are checked; the URL is checked; the credentials are
 * passed through untouched so the wiring layer can hand them to Radarr and Sonarr through
 * their APIs. This module never writes them to our state file or a log.
 *
 * The plan names the two services that need a download client and the three provisioning
 * calls the wiring layer makes: Prowlarr apps, root folders and a quality profile, and the
 * download client itself. It is data rather than a set of calls, so the suite reads exactly
 * what a finished wizard asked for.
 */
export function provisioningPlan(answers, { stat = statSync } = {}) {
  if (answers === null || typeof answers !== 'object' || Array.isArray(answers)) {
    throw new WizardError('provisioning plan', 'was given answers that are not an object');
  }

  const root = mediaRoot(answers.mediaRoot, { stat });
  const kind = clientKind(answers.clientKind);
  const url = clientUrl(answers.clientUrl);

  return {
    mediaRoot: root,
    downloadClient: {
      kind,
      url,
      username: typeof answers.clientUsername === 'string' ? answers.clientUsername : '',
      password: typeof answers.clientPassword === 'string' ? answers.clientPassword : '',
    },
    services: ['radarr', 'sonarr'],
    steps: ['prowlarrApps', 'rootFolders', 'qualityProfiles', 'downloadClients'],
  };
}

/** The saved shape of a finished wizard: everything the wiring layer needs but the secrets. */
function savedPlan(plan) {
  return {
    mediaRoot: plan.mediaRoot,
    downloadClient: { kind: plan.downloadClient.kind, url: plan.downloadClient.url },
    services: plan.services,
    steps: plan.steps,
  };
}

/**
 * The wizard's state machine: answer the three questions once, then mark ourselves done.
 *
 * 'First run' is read from `skipparr.json` under the supplied root, the same file
 * `lifecycle.mjs` uses for start at login. On a first run the answers are collected, the plan is
 * returned, and the fact is written so a second launch skips the questions; on a later run the
 * saved plan is returned and no answers are asked. The root is an argument so the suite drives
 * the machine over a scratch directory.
 *
 * The plan is saved so the wiring layer can execute it on a later launch too, but credentials
 * are never part of that saved shape: they leave this process only through the returned plan,
 * which the wiring layer hands straight to a service's API.
 */
export function runWizard({ root, answers, stat } = {}) {
  const current = readState(root);
  if (!isFirstRun(current)) {
    return { firstRun: false, plan: current.wizardPlan ?? null };
  }

  const plan = provisioningPlan(answers, { stat });
  writeState(root, { [DONE_KEY]: true, wizardPlan: savedPlan(plan) });

  return { firstRun: true, plan };
}
