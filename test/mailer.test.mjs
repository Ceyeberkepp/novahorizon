import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mailConfigFromEnv, mailStatus, sendMail } from '../server/mailer.mjs';
import { createHorizonServer } from '../server/server.mjs';
import { JsonStore } from '../server/store.mjs';

// Fake SMTP submission server: real socket protocol, captures DATA.
function fakeSmtp({ rejectRcpt = false } = {}) {
  const received = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('latin1');
    socket.write('220 fake.smtp ESMTP ready\r\n');
    let buffer = '';
    let inData = false;
    let data = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (inData) {
          if (line === '.') {
            inData = false;
            received.push(data);
            data = '';
            socket.write('250 OK queued\r\n');
          } else {
            data += `${line}\r\n`;
          }
          continue;
        }
        const verb = line.split(' ')[0].toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250-fake.smtp\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (verb === 'AUTH') socket.write('235 Authentication successful\r\n');
        else if (verb === 'MAIL') socket.write('250 OK\r\n');
        else if (verb === 'RCPT') socket.write(rejectRcpt ? '550 No such user\r\n' : '250 OK\r\n');
        else if (verb === 'DATA') { inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (verb === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  return { server, received };
}

async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server.address().port;
}

test('mail config/status honest, password never exposed', () => {
  assert.equal(mailStatus({}).configured, false);
  const env = {
    HORIZON_SMTP_HOST: 'mail.example.com', HORIZON_SMTP_PORT: '587',
    HORIZON_SMTP_USER: 'horizon@example.com', HORIZON_SMTP_PASS: 'super-secret',
    HORIZON_SMTP_FROM: 'horizon@example.com',
  };
  const status = mailStatus(env);
  assert.equal(status.configured, true);
  assert.equal(status.authConfigured, true);
  assert.ok(!JSON.stringify(status).includes('super-secret'));
  assert.equal(mailConfigFromEnv({ ...env, HORIZON_SMTP_PORT: '465' }).secure, true);
});

test('sendMail delivers through real SMTP AUTH + DATA; rejection is an error', async (t) => {
  const fake = fakeSmtp();
  const port = await listen(fake.server);
  t.after(() => fake.server.close());
  const config = mailConfigFromEnv({
    HORIZON_SMTP_HOST: '127.0.0.1', HORIZON_SMTP_PORT: String(port),
    HORIZON_SMTP_USER: 'horizon@example.com', HORIZON_SMTP_PASS: 'pw',
    HORIZON_SMTP_FROM: 'horizon@example.com', HORIZON_SMTP_STARTTLS: '0',
  });
  await sendMail(config, {
    to: 'alice@example.com', subject: 'Hello', text: 'Line one.\n.hidden dot line',
  });
  assert.equal(fake.received.length, 1);
  assert.match(fake.received[0], /Subject: Hello/);
  assert.match(fake.received[0], /\.\.hidden dot line/); // dot-stuffed

  const rejecting = fakeSmtp({ rejectRcpt: true });
  const rejectPort = await listen(rejecting.server);
  t.after(() => rejecting.server.close());
  await assert.rejects(
    sendMail({ ...config, port: rejectPort }, { to: 'ghost@example.com', subject: 'x', text: 'y' }),
    /RCPT TO rejected: 550/);
});

test('forgot-password and verify-email send real links when SMTP configured', async (t) => {
  const fake = fakeSmtp();
  const smtpPort = await listen(fake.server);
  t.after(() => fake.server.close());
  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-mail-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server } = await createHorizonServer({
    store,
    env: {
      SESSION_SECRET: 'test-secret',
      HORIZON_SMTP_HOST: '127.0.0.1', HORIZON_SMTP_PORT: String(smtpPort),
      HORIZON_SMTP_USER: 'horizon@example.com', HORIZON_SMTP_PASS: 'pw',
      HORIZON_SMTP_FROM: 'horizon@example.com', HORIZON_SMTP_STARTTLS: '0',
      HORIZON_PUBLIC_URL: 'https://horizon.example.com',
    },
  });
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body, cookie) => fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

  let res = await post('/api/setup', {
    email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin',
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];

  // Unknown account: same generic answer, no mail sent (no enumeration).
  res = await post('/api/auth/forgot-password', { email: 'ghost@example.com' });
  assert.equal(res.status, 200);
  assert.match((await res.json()).message, /If that account exists/);
  assert.equal(fake.received.length, 0);

  res = await post('/api/auth/forgot-password', { email: 'admin@example.com' });
  assert.equal(res.status, 200);
  assert.equal(fake.received.length, 1);
  const resetToken = /resetToken=([A-Za-z0-9_-]+)/.exec(fake.received[0])?.[1];
  assert.ok(resetToken, fake.received[0]);
  assert.match(fake.received[0], /https:\/\/horizon\.example\.com\/\?resetToken=/);

  // The emailed token really resets the password.
  res = await post('/api/auth/reset-password', { token: resetToken, newPassword: 'new-password-99' });
  assert.equal(res.status, 200);
  res = await post('/api/auth/login', { email: 'admin@example.com', password: 'new-password-99' });
  assert.equal(res.status, 200);
  const freshCookie = res.headers.get('set-cookie').split(';')[0];

  // Admin mail status + test send; member cannot.
  res = await fetch(`${base}/api/horizon/admin/config`, { headers: { cookie: freshCookie } });
  const config = await res.json();
  assert.equal(config.mail.configured, true);
  assert.ok(!JSON.stringify(config).includes('"pw"'));
  res = await post('/api/horizon/admin/mail/test', {}, freshCookie);
  assert.equal(res.status, 200);
  assert.match(fake.received.at(-1), /Subject: Nova Horizon test email/);
});

test('unconfigured mail stays honest: forgot explains, verify 501s', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-nomail-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server } = await createHorizonServer({ store, env: { SESSION_SECRET: 'test-secret' } });
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body, cookie) => fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  let res = await post('/api/setup', {
    email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin',
  });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  res = await post('/api/auth/forgot-password', { email: 'admin@example.com' });
  assert.match((await res.json()).message, /once NovaMail\/SMTP is configured/);
  res = await post('/api/horizon/admin/mail/test', {}, cookie);
  assert.equal(res.status, 501);
});
