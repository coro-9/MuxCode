import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { ARTIFACT_PINS, MODEL_PINS, RUNTIME_COMMIT, RUNTIME_VERSION } from '../../apps/desktop/src/main/muxboost/pins.js';
import { publicArtifactMetadata, publicModelMetadata } from './public-metadata.js';

const at = '2026-10-30T00:00:00.000Z';
const syntheticLocalPath = 'C:/Users/SyntheticOwner/AppData/Local/Fixture';
const model = () => ({
  ...MODEL_PINS.eco, downloadedAt: at, verifiedAt: at,
  path: `${syntheticLocalPath}/models/eco/model.gguf`,
  licenseFile: `${syntheticLocalPath}/models/eco/LICENSE.txt`,
  extraLocalFields: { ownerPath: syntheticLocalPath },
});
const artifact = () => ({
  ...ARTIFACT_PINS.cpu, revision: RUNTIME_COMMIT, installedAt: at,
  archivePath: `${syntheticLocalPath}/runtime.zip`,
  extraLocalFields: { ownerPath: syntheticLocalPath },
  files: [{ path: 'llama-server.exe', sha256: 'a'.repeat(64), bytes: 123, localPath: syntheticLocalPath }],
});

test('model notice projection preserves selected identity and drops local fields without mutation', () => {
  const observed = model();
  const before = structuredClone(observed);
  const result = publicModelMetadata(MODEL_PINS.eco, observed);
  assert.equal(result.sha256, MODEL_PINS.eco.sha256);
  assert.equal(result.revision, MODEL_PINS.eco.revision);
  assert.equal(result.downloadedAt, at);
  assert.equal(result.path, 'models/eco/model.gguf');
  assert.equal(result.licenseFile, 'models/eco/LICENSE.txt');
  assert.equal(result.pathBase, 'app-owned MuxBoost asset root');
  assert.equal(JSON.stringify(result).includes('SyntheticOwner'), false);
  assert.equal('extraLocalFields' in result, false);
  assert.deepEqual(observed, before);
  assert.equal(publicModelMetadata(MODEL_PINS.high, { ...MODEL_PINS.high }).path, 'models/high/model.gguf');
});

test('rejects mismatched model pin and malformed observational timestamp', () => {
  assert.throws(() => publicModelMetadata(MODEL_PINS.eco, { ...model(), sha256: 'b'.repeat(64) }), /differs from selected pin/);
  assert.throws(() => publicModelMetadata(MODEL_PINS.eco, { ...model(), verifiedAt: syntheticLocalPath }), /timestamp/);
});

test('artifact projection preserves relative file identities and removes local nested fields', () => {
  const observed = artifact();
  const before = structuredClone(observed);
  const result = publicArtifactMetadata('cpu', ARTIFACT_PINS.cpu, observed);
  assert.equal(result.revision, RUNTIME_COMMIT);
  assert.equal(result.sha256, ARTIFACT_PINS.cpu.sha256);
  assert.equal(result.files[0]?.sha256, 'a'.repeat(64));
  assert.equal(result.files[0]?.bytes, 123);
  assert.equal(JSON.stringify(result).includes('SyntheticOwner'), false);
  assert.deepEqual(observed, before);
});

test('rejects private/absolute, traversal and aliased artifact paths instead of serializing them', () => {
  for (const path of [syntheticLocalPath, '/private/file', '\\\\server\\private', '../private', 'runtimes/../private',
    'runtimes//private', 'runtimes/./private', 'runtimes/private.', 'runtimes/private ', 'runtimes/%2e%2e/private']) {
    const observed = artifact();
    observed.files[0]!.path = path;
    assert.throws(() => publicArtifactMetadata('cpu', ARTIFACT_PINS.cpu, observed), /path/, path);
  }
  const duplicate = artifact();
  duplicate.files.push({ ...duplicate.files[0]!, path: 'LLAMA-SERVER.EXE' });
  assert.throws(() => publicArtifactMetadata('cpu', ARTIFACT_PINS.cpu, duplicate), /case-aliased/);
});

test('rejects artifact pin drift and invalid inventory identities', () => {
  assert.throws(() => publicArtifactMetadata('cpu', ARTIFACT_PINS.cpu, { ...artifact(), version: 'unselected' }), /differs from selected pin/);
  assert.throws(() => publicArtifactMetadata('cpu', ARTIFACT_PINS.cpu, { ...artifact(), files: [] }), /bounded file inventory/);
  const invalid = artifact();
  invalid.files[0]!.sha256 = 'invalid';
  assert.throws(() => publicArtifactMetadata('cpu', ARTIFACT_PINS.cpu, invalid), /file identity/);
});

// Read only the generator SOURCE. Extract its actual three template expressions
// and model table; never import/execute report.ts, assetRoot(), or its I/O.
// The explicit function parameters deliberately expose no raw models, artifacts
// or root: a regression to those names fails instead of hiding a second context.
const ts: typeof import('typescript') = createRequire(resolve('package.json'))('typescript');
const source = ts.createSourceFile('report.ts', readFileSync(resolve('scripts/muxboost/report.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
const sinkNames = ['MODEL_PROVENANCE.md', 'RUNTIME_PROVENANCE.md', 'MUXBOOST_FOUNDATION_REPORT.md'] as const;
type SinkName = (typeof sinkNames)[number];
const templates = new Map<string, string>();
let tableExpression = '';
function collect(node: import('typescript').Node): void {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'modelTable' && node.initializer)
    tableExpression = node.initializer.getText(source);
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'md' && node.arguments.length === 2) {
    const name = node.arguments[0]!;
    if (ts.isStringLiteral(name) && (sinkNames as readonly string[]).includes(name.text)) {
      assert.equal(templates.has(name.text), false, 'A public sink must have one template');
      templates.set(name.text, node.arguments[1]!.getText(source));
    }
  }
  ts.forEachChild(node, collect);
}
collect(source);

function renderSink(name: SinkName, observedModel: unknown = model(), observedArtifact: unknown = artifact()): string {
  const publicModels = [publicModelMetadata(MODEL_PINS.eco, observedModel),
    publicModelMetadata(MODEL_PINS.high, { ...MODEL_PINS.high, downloadedAt: at, verifiedAt: at })];
  const publicArtifacts = [publicArtifactMetadata('cpu', ARTIFACT_PINS.cpu, observedArtifact)];
  assert.equal(templates.size, 3, 'All three actual report templates must be covered');
  assert.ok(tableExpression, 'Actual model table expression must be covered');
  const modelTable = new Function('publicModels', '"use strict"; return (' + tableExpression + ');')(publicModels);
  return new Function('publicModels', 'publicArtifacts', 'modelTable', 'benchmarkTable', 'RUNTIME_VERSION', 'RUNTIME_COMMIT', 'ui',
    '"use strict"; return (' + templates.get(name)! + ');')(
    publicModels, publicArtifacts, modelTable, '| Synthetic measured metrics |', RUNTIME_VERSION, RUNTIME_COMMIT,
    { responsiveness: { maxDelay: 50 } },
  ) as string;
}

const unsafePaths = [
  'C:/Users/SyntheticOwner/AppData/Local/Fixture', 'C:\\Users\\SyntheticOwner\\Fixture',
  '\\\\SyntheticHost\\SyntheticOwner\\Fixture', '/home/SyntheticOwner/.local/Fixture',
  'Users/SyntheticOwner/Fixture', 'HOME/SyntheticOwner/Fixture', 'runtime/AppData/Local/Fixture',
  '%USERPROFILE%/Fixture', '~SyntheticOwner/Fixture', '../SyntheticOwner/Fixture',
  'runtime/../SyntheticOwner', 'runtime/./SyntheticOwner', 'runtime//SyntheticOwner',
  'runtime/SyntheticOwner.', 'runtime/SyntheticOwner ', 'runtime/%2e%2e/SyntheticOwner',
  'runtime/NUL.txt', 'runtime/SYNTH~1', 'runtime/e\u0301',
];

for (const sink of sinkNames) {
  test(`${sink} emits selected relative references and omits all synthetic machine paths`, () => {
    // A drive begins a token; the trailing "s:/" inside https:// is not a drive.
    const forbiddenOutput = /SyntheticOwner|SyntheticHost|USERPROFILE|(?:^|[^A-Za-z0-9_])[A-Za-z]:[\\/]|\\\\|`\//;
    assert.match('Installed: `C:/fixture/model.gguf`', forbiddenOutput);
    assert.match('Installed: `C:\\fixture\\model.gguf`', forbiddenOutput);
    assert.doesNotMatch('https://github.com/selected/release', forbiddenOutput);
    for (const localPath of unsafePaths) {
      const observedModel = { ...model(), path: localPath, licenseFile: localPath, extraLocalFields: { ownerPath: localPath } };
      const observedArtifact = { ...artifact(), archivePath: localPath, downloadUrl: localPath, upstreamUrl: localPath,
        extraLocalFields: { ownerPath: localPath },
        files: [{ path: 'bin\\llama-server.exe', sha256: 'a'.repeat(64), bytes: 123, localPath }] };
      const before = structuredClone({ observedModel, observedArtifact });
      const text = renderSink(sink, observedModel, observedArtifact);
      assert.match(text, /Paths below are relative to the app-owned MuxBoost asset root/);
      assert.doesNotMatch(text, forbiddenOutput);
      if (sink === 'RUNTIME_PROVENANCE.md') assert.ok(text.includes('`runtimes/cpu-b10809`'));
      else {
        assert.ok(text.includes('`models/eco/model.gguf`'));
        assert.ok(text.includes('`models/high/model.gguf`'));
      }
      assert.deepEqual({ observedModel, observedArtifact }, before, 'Local execution records must remain unchanged');
    }
  });

  test(`${sink} refuses forged selected metadata or unsafe inventory paths before rendering`, () => {
    for (const localPath of unsafePaths) {
      const badArtifact = artifact();
      badArtifact.files[0]!.path = localPath;
      assert.throws(() => renderSink(sink, model(), badArtifact), /path/, localPath);
      assert.throws(() => renderSink(sink, { ...model(), repo: localPath }), /differs from selected pin/);
      assert.throws(() => renderSink(sink, model(), { ...artifact(), directory: localPath }), /differs from selected pin/);
    }
  });
}

test('JSON and all three Markdown sinks share the same selected projection in the real generator', () => {
  const text = source.getFullText();
  assert.match(text, /const publicModels = models\.map\(.*publicModelMetadata/);
  assert.match(text, /const publicArtifacts = artifacts\.map\(/);
  assert.match(text, /models: publicModels/);
  assert.match(text, /artifacts: publicArtifacts/);
  assert.match(tableExpression, /publicModels/);
  for (const template of templates.values()) {
    assert.doesNotMatch(template, /\$\{(?:models|artifacts)\.|\$\{join\(root,|\$\{root\}/);
  }
});
