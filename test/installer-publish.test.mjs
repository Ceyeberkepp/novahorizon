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

test('installer stages, always npm ci in source mode, verifies DB, rolls back', () => {
  const install = read('install.sh');
  // The v0.10.0 upgrade bug: source mode skipped npm ci when an old
  // node_modules/pg existed, so the new uqr dependency never installed.
  assert.doesNotMatch(install, /! -d "\$APP_DIR\/node_modules\/pg"/);
  assert.match(install, /Source mode: npm ci ALWAYS/);
  assert.match(install, /npm_ci_in "\$STAGED"/);
  // Staged import verification before the live install is touched.
  assert.match(install, /await import\('uqr'\); await import\('pg'\)/);
  assert.match(install, /existing install untouched/);
  // Existing database must answer a timed SELECT 1 before any swap.
  assert.match(install, /connectionTimeoutMillis: 5000/);
  assert.match(install, /SELECT 1/);
  assert.match(install, /database verify timed out/);
  // Previous code snapshot + health-gated rollback, data never deleted.
  assert.match(install, /\.rollback-prev/);
  assert.match(install, /rollback\(\) \{/);
  assert.match(install, /health_check 60/);
  assert.match(install, /Data in \$APP_DIR\/data was not deleted/);
  // Failure prints the service log tail; occupied port moves and records.
  assert.match(install, /tail -n 50 "\$SERVICE_LOG"/);
  assert.match(install, /FREE_PORT=/);
});
