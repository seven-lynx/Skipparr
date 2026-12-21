import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WIZARD_ANSWER_CHANNEL, WIZARD_CHANNEL } from '../app/chrome.mjs';
import { STATE_FILE } from '../app/lifecycle.mjs';
import { chromeFile } from '../app/policy.mjs';
import { QUESTIONS, runWizard } from '../app/wizard.mjs';
import { wizardMarkup, wizardPane } from '../app/renderer/wizard.js';

/**
 * The first run: the window reads whether this launch was ever answered, hands the page the
 * state machine's questions, and takes the answers back to the state machine.
 *
 * Nothing here opens a window. The page, the bridge and the main process are read as text - the
 * page may import only its own tree, so the wiring between them is a fact about the files rather
 * than a thing a review trusts. The refusal is proved twice: the pane shows the state machine's
 * own sentence over the same form, and the state machine writes no done fact for a refused answer.
 */

const PAGE = readFileSync(new URL('../app/renderer/index.html', import.meta.url), 'utf8');
const PRELOAD = readFileSync(new URL('../app/preload.cjs', import.meta.url), 'utf8');
const MAIN = readFileSync(new URL('../app/main.mjs', import.meta.url), 'utf8');
const PLAN_URL = new URL('../docs/plan.md', import.meta.url);
const planAbsent = existsSync(PLAN_URL)
  ? false
  : 'docs/plan.md is local-only and is not present in this checkout';
const RENDERER = fileURLToPath(new URL('../app/renderer/', import.meta.url));

/** Every `from '<specifier>'` in a file, which is every import this page and its modules have. */
function specifiersOf(text) {
  return [...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(([, specifier]) => specifier);
}

/** A `stat` that says the path is not there, which is the refusal the wizard must make. */
function missingStat() {
  return () => {
    const error = new Error('ENOENT');
    error.code = 'ENOENT';
    throw error;
  };
}

/** A state root under the OS temp that the test removes when it ends. */
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'skipparr-firstrun-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  return root;
}

test('the page reaches nothing outside the tree the scheme serves', () => {
  const files = readdirSync(RENDERER).filter((name) => name.endsWith('.js'));
  assert.ok(files.length > 0, 'the renderer is a tree of modules');

  const page = [['index.html', PAGE], ...files.map((file) => [file, readFileSync(join(RENDERER, file), 'utf8')])];
  for (const [name, text] of page) {
    for (const specifier of specifiersOf(text)) {
      assert.match(
        specifier,
        /^\.\/[^./]/,
        `${name} imports ${specifier}, and a path that climbs out of the renderer tree is one the scheme refuses`,
      );
      assert.ok(existsSync(join(RENDERER, specifier)), `${name} imports a file this tree has (${specifier})`);
    }
  }

  // The scheme serves the wizard's module: the questions used to be imported from two directories
  // up, which `app/policy.mjs` refuses before a byte is served.
  assert.ok(chromeFile('app://skipparr/wizard.js', RENDERER), "the page's wizard module is ours to serve");
  assert.equal(
    chromeFile('app://skipparr/%2E%2E/wizard.mjs', RENDERER),
    null,
    'and a path that climbs out of the tree is refused, encoded or not',
  );
});

test('the form is handed its questions: the page holds no copy of them', () => {
  assert.throws(() => wizardMarkup(), /needs the questions the window handed it/);
  assert.throws(() => wizardMarkup([]), TypeError);

  const markup = wizardMarkup(QUESTIONS);
  assert.equal((markup.match(/data-field=/g) ?? []).length, QUESTIONS.length);
  assert.match(markup, /data-wizard-submit/);
  assert.match(markup, /<input type="password" data-field="clientPassword"/, 'and no credential in it');

  assert.match(MAIN, /questions: QUESTIONS/, "the window hands the state machine's own list");
  assert.match(PAGE, /wizardPane\(payload\)/, 'and the page paints what it was handed');
});

test('a first launch shows the form, and a refused answer is shown beside the same form', () => {
  const asked = wizardPane({ state: 'ask', questions: QUESTIONS });

  assert.equal(asked.hidden, false);
  assert.equal((asked.markup.match(/data-field=/g) ?? []).length, QUESTIONS.length);
  assert.equal(asked.markup.includes('wizard-error'), false, 'nothing was refused yet');

  const refused = wizardPane({
    state: 'refused',
    where: 'media root',
    message: 'media root is not a directory (D:\\not-there)',
    questions: QUESTIONS,
  });

  assert.equal(refused.hidden, false);
  assert.ok(
    refused.markup.startsWith('<p class="wizard-error" role="alert">media root is not a directory (D:\\not-there)</p>'),
    "the state machine's own sentence, above the form",
  );
  assert.equal((refused.markup.match(/data-field=/g) ?? []).length, QUESTIONS.length, 'the form is there to correct');

  assert.deepEqual(wizardPane({ state: 'answered' }), { hidden: true, markup: '' }, 'a launch already answered asks nothing');
  assert.deepEqual(wizardPane(), { hidden: true, markup: '' }, 'and a page handed nothing paints no form');
});

test('a refusal from the state machine is escaped, so its words never become markup', () => {
  const markup = wizardPane({
    state: 'refused',
    message: '<img src=x onerror=alert(1)> is not a directory',
    questions: QUESTIONS,
  }).markup;

  assert.ok(!markup.includes('<img'), 'the raw tag never reaches the pane');
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt; is not a directory/);
});

test('a refused answer leaves no done fact, so the next launch asks again', (t) => {
  const root = scratch(t);

  assert.throws(
    () => runWizard({ root, answers: { mediaRoot: 'D:\\not-there' }, stat: missingStat() }),
    /is not a directory/,
  );

  assert.equal(existsSync(join(root, STATE_FILE)), false, 'nothing was saved for an answer that was refused');
});

test('the page asks the window on the channels the model names, and decides nothing itself', () => {
  assert.match(PRELOAD, new RegExp(`on\\('${WIZARD_CHANNEL}'`), 'the questions arrive on the channel the model names');
  assert.match(PRELOAD, new RegExp(`send\\('${WIZARD_ANSWER_CHANNEL}'`), 'and the answers leave on its own');

  assert.match(PAGE, /skipparr\?\.onWizard\?\./, 'the page hears the first run');
  assert.ok(PAGE.includes('answerWizard?.(readAnswers(firstRun))'), 'and sends the answers the form holds');
  assert.doesNotMatch(PAGE, /fetch\(|XMLHttpRequest/, 'no service is reached from the page');
});

test('main reads the fact, answers with the state machine and pushes a refusal back', () => {
  assert.match(MAIN, /readState\(ROOT\)/, "the fact is the state file's, read once per launch");
  assert.match(MAIN, /isFirstRun\(state\)/);
  assert.match(MAIN, /did-finish-load/, 'the page is told once it can hear');
  assert.match(MAIN, /ipcMain\.on\(WIZARD_ANSWER_CHANNEL/);
  assert.match(MAIN, /runWizard\(\{ root: ROOT, answers \}\)/);
  assert.match(MAIN, /state: 'refused'/);
  assert.match(MAIN, /where: error\.where \?\? 'first run'/);
  assert.match(MAIN, /message: error\.message/);
});

test('docs/plan.md records the handover as a decision', { skip: planAbsent }, () => {
  const PLAN = readFileSync(PLAN_URL, 'utf8');
  assert.match(
    PLAN,
    /The first run's questions are the window's, and the page only paints them/,
    'a reader learns the shape from the plan rather than from the record',
  );
});

