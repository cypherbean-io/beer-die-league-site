import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDoc } from '../src/markdown.ts';

const context = {
  appRepo: 'https://github.com/cypherbean-io/beer-die-league',
  sha: '0123456789abcdef0123456789abcdef01234567',
};

const render = (source: string) => renderDoc(source, context);
const body = (source: string) => String(render(`# Doc\n\n${source}`).body);

/** Asserts that rendering `source` reports exactly one problem, matching `pattern`. */
function assertOneProblem(source: string, pattern: RegExp) {
  const { problems } = render(source);
  assert.equal(problems.length, 1, `expected one problem, got ${JSON.stringify(problems)}`);
  assert.match(problems[0]!, pattern);
}

test('takes the title and the page heading from the doc’s own # h1', () => {
  const doc = render('# User *guide*\n\nText.\n');
  assert.equal(doc.title, 'User guide');
  assert.equal(String(doc.heading), '<h1 id="user-guide">User <em>guide</em></h1>\n');
  assert.equal(String(doc.body), '<p>Text.</p>\n');
  assert.deepEqual(doc.problems, []);
});

test('reports a doc that does not start with a # h1', () => {
  assertOneProblem('Intro.\n\n# Title\n', /must start with a # heading/);
  assertOneProblem('## Title\n', /must start with a # heading/);
  assertOneProblem('#\n\nText.\n', /must start with a # heading/);
});

test('gives each heading its GitHub id, from its text including inline code', () => {
  assert.equal(
    body('### 2. Create `.env`\n\n## Troubleshooting\n\n### Troubleshooting\n'),
    '<h3 id="2-create-env">2. Create <code>.env</code></h3>\n' +
      '<h2 id="troubleshooting">Troubleshooting</h2>\n' +
      '<h3 id="troubleshooting-1">Troubleshooting</h3>\n',
  );
});

test('leaves out the id of a heading with no text to slug', () => {
  assert.equal(body('## 🍺\n'), '<h2>🍺</h2>\n');
});

test('renders raw <script> and <img onerror> in the source as escaped text', () => {
  assert.equal(
    body('<script>alert(1)</script>\n\nA <img src=x onerror=alert(1)> here.\n'),
    '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n' +
      '<p>A &lt;img src=x onerror=alert(1)&gt; here.</p>\n',
  );
});

test('emits table alignment as a class, not a style attribute', () => {
  const table = body('| Task | Count |\n| :-- | --: |\n| Record | 4 |\n');
  assert.ok(!table.includes('style='), table);
  assert.ok(table.includes('<th class="align-left">Task</th>'), table);
  assert.ok(table.includes('<td class="align-right">4</td>'), table);
});

test('reports an image that is not a synced screenshot', () => {
  assertOneProblem('# Doc\n\n![Old](screenshots/retired.png)\n', /screenshots\/retired\.png/);
});

test('reports a remote image', () => {
  assertOneProblem('# Doc\n\n![Pixel](https://tracker.example/p.png)\n', /tracker\.example/);
});
