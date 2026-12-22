import assert from 'node:assert/strict';
import test from 'node:test';
import { UpdaterError, installUpdate } from '../app/updater.mjs';

/**
 * The installer path: every bundled service stops before `quitAndInstall` is called.
 *
 * NSIS replaces the installed tree, vendor binaries included, so a running Radarr, Sonarr or
 * Prowlarr would hold files the installer has to overwrite. `updater` and the services are
 * arguments, so the suite proves the order and the refusal without electron-updater or a real
 * installer.
 */

/** A deferred promise the test resolves by hand, so the order is observable mid-flight. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

test('all services are stopped before quitAndInstall runs', async () => {
  const events = [];
  const gates = [deferred(), deferred(), deferred()];
  const services = ['radarr', 'sonarr', 'prowlarr'].map((service, index) => ({
    service,
    stop: async () => {
      events.push(`stop:${service}`);
      await gates[index].promise;
      events.push(`stopped:${service}`);
    },
  }));

  let installed = 0;
  const run = installUpdate({
    updater: {
      quitAndInstall: () => {
        installed += 1;
        events.push('quitAndInstall');
      },
    },
    services,
  });

  await Promise.resolve();
  assert.equal(installed, 0, 'nothing is installed while a service is still stopping');
  assert.deepEqual(events, ['stop:radarr', 'stop:sonarr', 'stop:prowlarr'], 'every stop starts together');

  gates[0].resolve();
  gates[1].resolve();
  await Promise.resolve();
  assert.equal(installed, 0, 'two of three stopped is not all three');
  gates[2].resolve();

  assert.deepEqual(await run, { stopped: 3 });
  assert.equal(installed, 1);
  assert.equal(events.at(-1), 'quitAndInstall', 'the installer runs last, after every stopped event');
});

test('a service that will not stop refuses the install and quitAndInstall is never called', async () => {
  let installed = 0;

  await assert.rejects(
    installUpdate({
      updater: {
        quitAndInstall: () => {
          installed += 1;
        },
      },
      services: [
        { service: 'radarr', stop: async () => {} },
        { service: 'sonarr', stop: async () => { throw new Error('did not exit within 15000ms'); } },
      ],
    }),
    (error) => {
      assert.ok(error instanceof UpdaterError);
      assert.match(
        error.message,
        /^install could not stop every service, so the installer was not started \(sonarr: did not exit within 15000ms\)$/,
      );
      return true;
    },
  );

  assert.equal(installed, 0, 'the installer is not started against a service that is still running');
});

test('a function service stops too, and an invalid updater or service is refused before stopping', async () => {
  const events = [];
  let installed = 0;
  await installUpdate({
    updater: { quitAndInstall: () => { installed += 1; } },
    services: [async () => events.push('stop:fn')],
  });
  assert.deepEqual(events, ['stop:fn']);
  assert.equal(installed, 1);

  await assert.rejects(installUpdate({ updater: {}, services: [] }), /was given no updater with quitAndInstall/);
  await assert.rejects(installUpdate({ updater: { quitAndInstall: () => {} }, services: 'radarr' }), /was given services that are not a list/);
  await assert.rejects(
    installUpdate({ updater: { quitAndInstall: () => {} }, services: [{}] }),
    /service 1 has no stop to call/,
  );
});
