import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('mobile dashboard is a distinct drawer + bottom nav at <=768 only (v0.10.5)', () => {
  const css = read('src/horizon/horizon.css');
  const app = read('src/horizon/HorizonApp.tsx');
  assert.match(css, /@media \(max-width: 768px\)/);
  assert.match(css, /\.hz-bottom-nav, \.hz-mobile-menu, \.hz-drawer-overlay, \.hz-drawer-close \{ display: none; \}/);
  assert.match(css, /\.hz-sidebar-open \{ transform: translateX\(0\)/);
  assert.match(css, /\.hz-bottom-nav \{[^}]*position: fixed/);
  assert.match(css, /\.hz-grid \{ grid-template-columns: minmax\(0,1fr\); grid-auto-rows: auto/);
  assert.match(css, /\.hz-shell table \{ display: block; max-width: 100%; overflow-x: auto/);
  assert.match(css, /\.hz-login \{ width: min\(430px, calc\(100vw - 24px\)\)/);
  assert.match(app, /hz-bottom-nav/);
  assert.match(app, /hz-drawer-overlay/);
  assert.match(app, /aria-label="Open navigation"/);
  // Desktop preserved: logo A once, one-line wordmark, sidebar + right panels.
  assert.match(app, /Nova <span className="hz-wordmark-accent">Horizon<\/span>/);
  assert.match(app, /hz-home-layout/);
  assert.match(css, /grid-auto-rows:\s*144px/);
});
