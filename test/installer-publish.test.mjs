import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('installer version matches package and paste fallback is version-checked', () => {
  const pkg = JSON.parse(read('package.json'));
  const install = read('install.sh');
  assert.match(install, new RegExp(`VERSION="${pkg.version.replaceAll('.', '\\.')}"`));
  // Release bundle first, source archive fallback, exact version gate,
  // committed prebuilt frontend, production deps only, no target build.
  assert.match(install, /releases\/download\/v\$\{VERSION\}/);
  assert.match(install, /codeload\.github\.com\/\$\{REPO\}\/tar\.gz/);
  assert.match(install, /FOUND_VERSION.*=.*VERSION|"\$FOUND_VERSION" = "\$VERSION"/);
  assert.match(install, /release-dist\/index\.html/);
  assert.match(install, /ci --omit=dev/);
  assert.doesNotMatch(install, /vite build|npm run build/);
  assert.ok(existsSync(new URL('../release-dist/index.html', import.meta.url)));
  const index = read('release-dist/index.html');
  const asset = index.match(/\/assets\/[^"]+\.js/)?.[0];
  assert.ok(asset, 'release-dist index references a JS asset');
  assert.ok(existsSync(new URL(`../release-dist${asset}`, import.meta.url)));
});

test('bootstrap paste line unchanged', () => {
  assert.match(read('bootstrap.sh'),
    /raw\.githubusercontent\.com\/Ceyeberkepp\/novahorizon\/main\/install\.sh/);
});

test('app cards cannot be stretched by the Needs attention panel', () => {
  const css = read('src/horizon/horizon.css');
  const app = read('src/horizon/HorizonApp.tsx');
  // Cards and right panels are separate columns, never shared grid rows.
  assert.match(app, /hz-home-layout/);
  assert.match(app, /hz-panels/);
  assert.match(app, /hz-attention-list/);
  assert.doesNotMatch(css, /grid-auto-rows:\s*1fr/);
  assert.doesNotMatch(css, /\.hz-panel-(attention|health|infra)\s*\{[^}]*grid-(column|row)/);
  // Every card is the same fixed size; the attention list scrolls itself.
  assert.match(css, /grid-auto-rows:\s*144px/);
  assert.match(css, /\.hz-tile\s*\{[^}]*height:\s*144px/);
  assert.match(css, /\.hz-attention-list\s*\{[^}]*overflow-y:\s*auto/);
});
