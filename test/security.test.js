import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PREFERRED, prepareService, readConfig } from '../app/services/layout.mjs';
import { isAllowedUrl } from '../app/policy.mjs';
import { tabsFor } from '../app/tabs.mjs';

/**
 * The security pass, as three claims that can fail.
 *
 * Three things hold this product together: no credential is written into a tracked file, every
 * address it can be reached on is 127.0.0.1, and our own chrome loads nothing that is not ours.
 * Each is a fact about the tree rather than a preference, so each is measured here instead of
 * remembered - the scan walks the tracked set because "tracked" is a git answer, and the file
 * list and the reader are arguments so a planted sample proves the shapes still bite.
 *
 * What this file does not do is decide entropy. A secret whose shape is not one of the four
 * below passes, and the answer to that is one more shape in the table, not a claim of coverage.
 */

/** The repository root, so every path here is the one git prints and the reader can open. */
const ROOT = fileURLToPath(new URL('../', import.meta.url));

/**
 * The tracked set, as git names it.
 *
 * A checkout without git cannot answer, and a check that cannot decide is a failure rather than
 * a skip: a green suite that scanned nothing is exactly what this file exists to prevent.
 */
function trackedFiles() {
  let listed = '';

  try {
    listed = execFileSync('git', ['ls-files', '-z'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    assert.fail(`the tracked set is a git answer, and git did not give one: ${error.message}`);
  }

  const files = listed.split('\0').filter(Boolean);
  assert.ok(files.length > 0, 'a repository tracks something, so an empty list is a broken checkout rather than a clean scan');

  return files;
}

/**
 * One tracked file as text.
 *
 * `latin1` because a credential is ASCII: every byte maps to one character, so a shape is read
 * out of the file's own bytes whatever the file holds. A UTF-8 decode would throw on, or have to
 * be excused from, the compiled cache this tree carried once - and an excuse by path is an
 * allowlist nobody reads.
 */
function readTracked(name) {
  return readFileSync(join(ROOT, name), 'latin1');
}

/**
 * The shapes a credential takes here, as data.
 *
 * `value` is the part an exemption may name - the placeholder a test invents, never the line it
 * sits on, so a real key added beside one is still a hit. A `path` shape is matched against the
 * file's name instead of its bytes, because there the secret is the whole file.
 */
const SHAPES = [
  {
    name: 'apiKey',
    // The key Radarr, Sonarr and Prowlarr accept, and the one this tree generates rather than stores.
    pattern: /['"]([0-9a-f]{32})['"]/,
  },
  {
    name: 'literal',
    // A credential-named field handed a literal: `process.env`, a variable and a template are not.
    pattern: /\b(?:api[_-]?key|password|passwd|secret|token)\b\s*[:=]\s*['"]([^'"]{4,})['"]/i,
  },
  {
    name: 'ghToken',
    // A token that names its issuer, which no placeholder is mistaken for.
    pattern: /\b((?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,})\b/,
  },
  {
    name: 'credentialFile',
    // A file whose whole content is the secret, which a shape read line by line would never see.
    path: /(?:^|\/)\.env(?:\.|$)|\.(?:pem|key|pfx|p12|keystore|jks)$|\/id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)/i,
  },
];

/**
 * Every hit in `files`, each with the value an exemption may name.
 *
 * `files` and `read` are arguments so the planted test runs the same scan over a file nobody
 * tracks: the shapes are only worth having if a sample makes them fail.
 */
function scan(files, read) {
  const hits = [];

  for (const file of files) {
    for (const shape of SHAPES) {
      if (shape.path !== undefined) {
        if (shape.path.test(file)) hits.push({ file, line: 0, shape: shape.name, value: file, text: file });
        continue;
      }

      const lines = read(file).split('\n');
      for (let index = 0; index < lines.length; index++) {
        const found = shape.pattern.exec(lines[index]);
        if (found === null) continue;

        hits.push({
          file,
          line: index + 1,
          shape: shape.name,
          value: found[1] ?? found[0],
          text: lines[index].trim(),
        });
      }
    }
  }

  return hits;
}

/**
 * The values that are not credentials, each with the reason it is not.
 *
 * Every one is a placeholder a test invents so a document's shape is provable - a fixed key, a
 * fake client's password - and none can be used against a machine anybody runs. Each is asserted
 * to still be found, so an exemption whose value moved, or whose shape stopped matching, is red
 * rather than quietly allowed.
 */
const PLACEHOLDERS = [
  { value: 'abababababababababababababababab', because: 'the fixed key the layout tests hand seedConfig' },
  { value: '0123456789abcdef0123456789abcdef', because: 'the key the fake service in the status tests demands' },
  { value: 'a-secret', because: 'a fake download client in the wiring tests' },
];

/** A hit an exemption covers, which is the placeholder's own value and nothing beside it. */
function exempt(hit) {
  return PLACEHOLDERS.some((placeholder) => placeholder.value === hit.value);
}

/**
 * The trees a clone keeps for itself: a tool's scratch, a build output, an installed dependency.
 *
 * Nothing under one is reviewed or shipped, so a tracked path there is bytes a reader never chose
 * and a release would carry. `.openclaw` earned its line the hard way: a compile cache was
 * committed once, and this list is what stops the next one from being reviewed by nobody.
 */
const SCRATCH = ['.openclaw/', 'node_modules/', 'vendor/', 'build/', '.rundown/', '.clinerules/', '.github/skills/'];

/** The files in `files` that live under a tree this clone keeps for itself. The one tracked
 *  exception is the Windows installer icon electron-builder reads from `build/icon.ico`. */
function scratchOf(files) {
  return files.filter((name) => name !== 'build/icon.ico' && SCRATCH.some((tree) => name.startsWith(tree)));
}

test('no tracked file holds a credential the pin did not publish', () => {
  const files = trackedFiles();
  const hits = scan(files, readTracked);

  assert.deepEqual(
    hits.filter((hit) => !exempt(hit)).map((hit) => `${hit.file}:${hit.line} ${hit.shape} ${hit.text}`),
    [],
    `${files.length} tracked files carry no credential but the placeholders`,
  );

  for (const placeholder of PLACEHOLDERS) {
    assert.ok(
      hits.some((hit) => hit.value === placeholder.value),
      `the exemption for ${placeholder.value} (${placeholder.because}) hides nothing now, so the value or the shape moved`,
    );
  }
});

test('every shape catches a planted credential, so the scan can fail', () => {
  // Assembled from parts, because this file is tracked too: a sample typed here would be the hit
  // the scan is asking about, and a scan that flags its own file cannot be re-run green.
  const key = 'deadbeef'.repeat(4);
  const token = `ghp_${'a'.repeat(36)}`;
  const field = (...parts) => parts.join('');
  const planted = {
    'app/planted.mjs': [
      `const ${field('api', 'Key')} = '${key}';`,
      `const ${field('pass', 'word')} = 'hunter2';`,
      `const ${field('to', 'ken')} = '${token}';`,
    ].join('\n'),
    '.env': `${field('PASS', 'WORD')}=hunter2\n`,
  };

  const hits = scan(Object.keys(planted), (file) => planted[file]);

  assert.deepEqual(
    [...new Set(hits.map((hit) => hit.shape))].sort(),
    SHAPES.map((shape) => shape.name).sort(),
    'each shape in the table found a sample of its own',
  );
  assert.deepEqual(
    hits.filter((hit) => hit.shape === 'apiKey').map((hit) => hit.value),
    [key],
    'the value is what an exemption would have to name, not the line it sits in',
  );
});

test('no tracked file lives under a tree this clone keeps for itself', () => {
  const files = trackedFiles();

  assert.deepEqual(scratchOf(files), [], 'a scratch tree is ignored rather than tracked, and this names the path that leaked');

  assert.deepEqual(
    scratchOf(['.openclaw/tmp/node-compile-cache/ab12', 'app/main.mjs']),
    ['.openclaw/tmp/node-compile-cache/ab12'],
    'the check still reads a path a tool would write, so a green run is not an empty list',
  );
});

test('every bind address the code can write is 127.0.0.1', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-security-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const free = async () => 'free';
  for (const service of ['radarr', 'sonarr', 'prowlarr']) {
    const prepared = await prepareService({ service, root, probe: free });

    assert.equal(readConfig(prepared.dir).BindAddress, '127.0.0.1', `${service} is seeded on loopback and nowhere else`);
    assert.doesNotMatch(readFileSync(prepared.config, 'utf8'), /\*/, `${service} names no wildcard, which its binary would bind to`);
  }

  const files = trackedFiles().filter((name) => /^(?:app|scripts|test\/fixtures)\//.test(name));
  assert.ok(files.length > 0, 'the tree the scan names is the one this product runs');

  const offLoopback = [];
  for (const name of files) {
    readTracked(name)
      .split('\n')
      .forEach((line, index) => {
        if (/\b0\.0\.0\.0\b|\blocalhost\b|\[::\]|['"]::['"]/.test(line)) {
          offLoopback.push(`${name}:${index + 1} ${line.trim()}`);
        }
      });
  }

  assert.deepEqual(
    offLoopback,
    [],
    'an address is spelled 127.0.0.1 here, never a name that could resolve off this machine or a wildcard',
  );
});

test('our chrome loads no URL that is not ours', () => {
  const renderer = trackedFiles().filter((name) => name.startsWith('app/renderer/'));
  assert.ok(renderer.length > 0, 'the renderer is a tracked tree');

  for (const name of renderer) {
    const text = readTracked(name);

    assert.doesNotMatch(text, /https?:\/\//, `${name} names no remote URL`);
    assert.doesNotMatch(text, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/, `${name} makes no call of its own`);

    for (const [, specifier] of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      assert.match(specifier, /^\.{1,2}\//, `${name} imports ${specifier} from this tree rather than a third party`);
    }
  }

  const tabs = tabsFor(PREFERRED, { flare: true });
  assert.equal(tabs.length, 4, 'the three required services and the optional fourth are the whole window');

  for (const tab of tabs) {
    assert.equal(isAllowedUrl(tab.url), true, `${tab.id} loads a loopback URL and no other`);
  }
});

