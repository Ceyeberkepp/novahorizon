import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { sendMail } from '../server/mailer.mjs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  decryptSecret, effectiveTemplates, encryptSecret, renderTemplate, smtpStatus, canReuseSmtpPassword,
} from '../server/email.mjs';
import { createHorizonServer } from '../server/server.mjs';
import { discoverMailSettings } from '../server/mail-discovery.mjs';
import { JsonStore } from '../server/store.mjs';

function fakeSmtp() {
  const received = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('latin1');
    socket.write('220 fake.smtp ESMTP ready\r\n');
    let buffer = ''; let inData = false; let data = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (inData) {
          if (line === '.') {
            inData = false; received.push(data); data = '';
            socket.write('250 OK queued\r\n');
          } else data += `${line}\r\n`;
          continue;
        }
        const verb = line.split(' ')[0].toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250-fake.smtp\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (verb === 'AUTH') socket.write('235 Authentication successful\r\n');
        else if (verb === 'DATA') { inData = true; socket.write('354 End data\r\n'); }
        else if (verb === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  return { server, received };
}

test('smtp password encrypts at rest; status states are honest', () => {
  const enc = encryptSecret('mailbox-password', 'instance-secret');
  assert.ok(!enc.includes('mailbox-password'));
  assert.equal(decryptSecret(enc, 'instance-secret'), 'mailbox-password');
  assert.equal(decryptSecret(enc, 'wrong-secret'), null);
  assert.equal(smtpStatus(null).status, 'not_configured');
  assert.equal(smtpStatus({ host: 'mail.example.com', fromEmail: 'a@example.com' }).status,
    'configured_unverified');
  assert.equal(smtpStatus({ host: 'h', fromEmail: 'a@example.com', status: 'verified' }).status,
    'verified');
  const failed = smtpStatus({ host: 'h', fromEmail: 'a@example.com', status: 'failed', lastError: '550 nope' });
  assert.equal(failed.status, 'failed');
  assert.match(failed.detail, /550 nope/);
  assert.ok(!JSON.stringify(smtpStatus({ host: 'h', fromEmail: 'a@example.com', passwordEncrypted: enc }))
    .includes(enc));
});

test('templates render branded HTML, escape variables, reset shape', () => {
  const t = effectiveTemplates(null).forgot_password;
  const out = renderTemplate(t, {
    name: '<script>x</script>', resetUrl: 'https://example.com/?resetToken=abc', expiresIn: '1 hour',
  }, { publicUrl: 'https://example.com' });
  assert.equal(out.subject, 'Reset your Nova Horizon password');
  assert.match(out.html, /Nova Horizon/);
  assert.match(out.html, /logo\.png/);
  assert.ok(!out.html.includes('<script>x</script>'));
  assert.match(out.text, /resetToken=abc/);
  const custom = effectiveTemplates({ alert: { subject: 'Hi {{title}}', body: 'B', footer: 'My footer' } });
  assert.equal(custom.alert.customized, true);
  assert.equal(custom.alert.footer, 'My footer');
});

test('mail discovery proposes TLS settings only and password reuse is scoped', async () => {
  const queries = [];
  const result = await discoverMailSettings('private@example.com', { resolveSrv: async name => {
    queries.push(name);
    return name.startsWith('_submissions') ? [{name:'mail.example.com.',port:465,priority:0,weight:0}] : [];
  } });
  assert.equal(result.credentialsSent, false);
  assert.equal(result.connected, false);
  assert.equal(result.candidates[0].host, 'mail.example.com');
  assert.equal(result.candidates[0].security, 'tls');
  assert.equal(queries.length, 4);
  assert.ok(queries.every(name => name.endsWith('.example.com') && !name.includes('private')));
  const saved = {host:'mail.example.com',port:465,encryption:'ssl',username:'private@example.com'};
  assert.equal(canReuseSmtpPassword(saved,{...saved}), true);
  for (const changed of [{host:'new.example.com'},{port:587},{encryption:'starttls'},{username:'other@example.com'}]) {
    assert.equal(canReuseSmtpPassword(saved,{...saved,...changed}), false);
  }
  const oauth = await discoverMailSettings('test@outlook.com');
  assert.ok(oauth.candidates.every(entry => entry.authentication==='oauth-required'));
});

test('selected STARTTLS cannot downgrade to plaintext authentication', async () => {
  const wire = [];
  const socket = new EventEmitter();
  socket.setEncoding = () => {};
  socket.setTimeout = () => {};
  socket.destroy = () => {};
  socket.end = () => {};
  socket.write = line => {
    wire.push(line);
    queueMicrotask(() => socket.emit('data', '250 AUTH PLAIN\r\n'));
  };
  await assert.rejects(sendMail({ configured:true, host:'example.com', port:587,
    secure:false, starttls:true, user:'alice', pass:'never-send', from:'alice@example.com' },
  { to:'bob@example.com', subject:'test' }, { connect: () => {
    queueMicrotask(() => socket.emit('data', '220 synthetic\r\n'));
    return socket;
  }, timeoutMs:100 }), /required STARTTLS/);
  assert.ok(wire.every(line => !line.startsWith('AUTH') && !line.startsWith('MAIL FROM')));
});

test('GUI SMTP settings: save unverified, test verifies, templates edit/preview/test/reset', async (t) => {
  const fake = fakeSmtp();
  const smtpPort = await new Promise((r) => fake.server.listen(0, '127.0.0.1', () => r(fake.server.address().port)));
  t.after(() => fake.server.close());
  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-smtp-gui-'));
  const store = new JsonStore(path.join(dir, 'data.json'));
  await store.init();
  const { server: app } = await createHorizonServer({
    store, env: { SESSION_SECRET: 'test-secret', HORIZON_PUBLIC_URL: 'https://horizon.example.com' },
  });
  const port = await new Promise((r) => app.listen(0, '127.0.0.1', () => r(app.address().port)));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, route, body, cookie) => {
    const res = await fetch(`${base}${route}`, {
      method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { res, data: await res.json().catch(() => ({})) };
  };
  let { res } = await call('POST', '/api/setup', {
    email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin',
  });
  const cookie = res.headers.get('set-cookie').split(';')[0];

  // Not configured: honest, verify request does not block/loop.
  let out = await call('GET', '/api/horizon/admin/config', undefined, cookie);
  assert.equal(out.data.mail.status, 'not_configured');
  assert.ok(out.data.emailTemplates.some((x) => x.key === 'invite'));
  out = await call('POST', '/api/horizon/admin/users', {
    email: 'early@example.com', displayName: 'Early', role: 'member', password: 'temporary-pass-1',
  }, cookie);
  assert.equal(out.data.inviteEmail.sent, false);
  assert.equal(out.data.inviteEmail.configured, false);
  const login = await call('POST', '/api/auth/login', { email: 'early@example.com', password: 'temporary-pass-1' });
  const memberCookie = login.res.headers.get('set-cookie').split(';')[0];
  out = await call('POST', '/api/auth/email-verification/request', {}, memberCookie);
  assert.equal(out.res.status, 200);
  assert.equal(out.data.configured, false);
  assert.match(out.data.message, /account still works/);

  // Discovery is admin-only, read-only and never submits the supplied password.
  out = await call('POST', '/api/horizon/admin/mail/discover', { email: 'user@gmail.com' }, memberCookie);
  assert.equal(out.res.status, 403);
  out = await call('POST', '/api/horizon/admin/mail/discover', { email: 'user@gmail.com', password: 'not-accepted' }, cookie);
  assert.equal(out.res.status, 400);
  out = await call('POST', '/api/horizon/admin/mail/discover', { email: 'user@gmail.com' }, cookie);
  assert.equal(out.res.status, 200);
  assert.equal(out.data.credentialsSent, false);
  assert.equal(out.data.candidates.find(c => c.protocol === 'smtp').host, 'smtp.gmail.com');
  assert.equal(await store.getSetting('smtpSettings'), null);

  // Save settings: configured_unverified, password never returned/stored plain.
  out = await call('PUT', '/api/horizon/admin/mail', {
    host: '127.0.0.1', port: smtpPort, encryption: 'none',
    username: 'contact@cyverax.com', password: 'mailbox-password',
    fromName: 'Nova Horizon', fromEmail: 'contact@cyverax.com',
  }, cookie);
  assert.equal(out.res.status, 200);
  assert.equal(out.data.mail.status, 'configured_unverified');
  assert.equal(out.data.mail.passwordSet, true);
  assert.ok(!JSON.stringify(out.data).includes('mailbox-password'));
  const stored = await store.getSetting('smtpSettings');
  assert.ok(stored.passwordEncrypted && !JSON.stringify(stored).includes('mailbox-password'));

  // Test send to entered address verifies; branded HTML goes out.
  out = await call('POST', '/api/horizon/admin/mail/test', { to: 'gustavo@example.com' }, cookie);
  assert.equal(out.res.status, 200);
  assert.equal(out.data.mail.status, 'verified');
  assert.match(fake.received.at(-1), /multipart\/alternative/);
  assert.match(fake.received.at(-1), /From: "Nova Horizon" <contact@cyverax\.com>/);
  assert.match(fake.received.at(-1), /Endless solutions\. Endless support\./);

  // Template edit + preview + test + reset.
  out = await call('PUT', '/api/horizon/admin/mail/templates/alert', {
    subject: 'Alert: {{title}}', body: 'Hello {{name}}, {{detail}}', footer: 'Cyverax app footer',
  }, cookie);
  assert.equal(out.data.template.customized, true);
  out = await call('POST', '/api/horizon/admin/mail/templates/alert/preview', {}, cookie);
  assert.equal(out.data.sample, true);
  assert.match(out.data.subject, /Alert:/);
  assert.match(out.data.html, /Cyverax app footer/);
  out = await call('POST', '/api/horizon/admin/mail/templates/alert/test', { to: 'gustavo@example.com' }, cookie);
  assert.equal(out.res.status, 200);
  assert.match(fake.received.at(-1), /Cyverax app footer/);
  out = await call('POST', '/api/horizon/admin/mail/templates/alert/reset', {}, cookie);
  assert.equal(out.data.template.customized, false);

  // Invite mail on add-person uses the invite template.
  out = await call('POST', '/api/horizon/admin/users', {
    email: 'member@example.com', displayName: 'Member', role: 'member', password: 'temporary-pass-1',
  }, cookie);
  assert.equal(out.res.status, 201);
  assert.equal(out.data.inviteEmail.sent, true);
  assert.match(fake.received.at(-1), /added to Nova Horizon/);

  // Changing the endpoint without an explicit password cannot retain the old secret.
  out = await call('PUT', '/api/horizon/admin/mail', {host:'mail.example.com', port:465, encryption:'ssl',
    username:'contact@cyverax.com', fromEmail:'contact@cyverax.com'}, cookie);
  assert.equal(out.res.status, 200);
  assert.equal(out.data.mail.passwordSet, false);
  assert.equal((await store.getSetting('smtpSettings')).passwordEncrypted, null);

  // Bad settings rejected; member cannot save SMTP.
  out = await call('PUT', '/api/horizon/admin/mail', { host: 'bad host', port: 587, fromEmail: 'x@example.com' }, cookie);
  assert.equal(out.res.status, 400);
});
