// Nova Horizon outbound mail: a real SMTP submission client used for
// password-reset, email-verification, invite, alert, and test mail.
// Configured in Settings > Mail (see email.mjs; password encrypted at
// rest, write-only) with HORIZON_SMTP_* environment as bootstrap
// fallback. Unconfigured is honest: callers say so plainly instead of
// pretending a link was sent.
import net from 'node:net';
import tls from 'node:tls';

export function mailConfigFromEnv(env = process.env) {
  const host = String(env.HORIZON_SMTP_HOST || '').trim();
  const from = String(env.HORIZON_SMTP_FROM || '').trim();
  const port = Number(env.HORIZON_SMTP_PORT || 587);
  const secure = env.HORIZON_SMTP_SECURE === '1' || env.HORIZON_SMTP_SECURE === 'true'
    || port === 465;
  const starttls = env.HORIZON_SMTP_STARTTLS !== '0' && env.HORIZON_SMTP_STARTTLS !== 'false';
  const user = String(env.HORIZON_SMTP_USER || '');
  const pass = String(env.HORIZON_SMTP_PASS || '');
  const fromName = String(env.HORIZON_SMTP_FROM_NAME || '').trim();
  const configured = Boolean(host && from && Number.isFinite(port) && port > 0);
  return {
    configured, host, port, secure, starttls, user, pass, from, fromName,
    encryption: secure ? 'ssl' : starttls ? 'starttls' : 'none',
    publicUrl: String(env.HORIZON_PUBLIC_URL || '').trim().replace(/\/$/, ''),
  };
}

/** Status safe to show an admin: no password, no secret material. */
export function mailStatus(env = process.env) {
  const config = mailConfigFromEnv(env);
  return {
    configured: config.configured,
    host: config.configured ? config.host : null,
    port: config.configured ? config.port : null,
    secure: config.secure,
    starttls: config.starttls,
    authConfigured: Boolean(config.user),
    from: config.configured ? config.from : null,
    publicUrlConfigured: Boolean(config.publicUrl),
    detail: config.configured
      ? 'Password-reset and email-verification links are sent through this SMTP server (NovaMail submission works).'
      : 'Configure SMTP in Settings > Mail (or set HORIZON_SMTP_HOST/HORIZON_SMTP_FROM); until then reset links are issued by an administrator.',
  };
}

const cleanHeader = (value) => String(value || '').replace(/[\r\n]+/g, ' ').trim();

export function buildMessage({ from, fromName, to, subject, text, html }) {
  const fromHeader = fromName
    ? `"${cleanHeader(fromName).replace(/"/g, '')}" <${cleanHeader(from)}>`
    : cleanHeader(from);
  const headers = [
    `From: ${fromHeader}`,
    `To: ${cleanHeader(to)}`,
    `Subject: ${cleanHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@nova-horizon>`,
    'MIME-Version: 1.0',
  ];
  const plain = String(text || '').replace(/\r\n|\r|\n/g, '\r\n');
  if (!html) {
    return [...headers, 'Content-Type: text/plain; charset=utf-8', '',
      plain.endsWith('\r\n') ? plain.slice(0, -2) : plain].join('\r\n');
  }
  const boundary = `----=_horizon_${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const rich = String(html).replace(/\r\n|\r|\n/g, '\r\n');
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    plain,
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    '',
    rich,
    `--${boundary}--`,
  ].join('\r\n');
}

function dotStuff(text) {
  return text.replace(/^\./gm, '..');
}

/**
 * Send one message. Resolves only after the SMTP server accepts DATA;
 * rejects with the server's reply on failure — never a fake "sent".
 * options.connect is injectable for tests (fake SMTP server).
 */
export async function sendMail(config, { to, subject, text, html }, options = {}) {
  if (!config.configured) throw new Error('SMTP is not configured on this Horizon instance');
  const timeoutMs = options.timeoutMs || 15000;
  const connect = options.connect || ((host, port, secure) => (secure
    ? tls.connect({ host, port, servername: host })
    : net.connect(port, host)));
  let socket = connect(config.host, config.port, config.secure);
  let buffer = '';
  const replies = [];
  const waiters = [];
  let partial = [];
  const onData = (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) continue;
      partial.push(match[3]);
      if (match[2] === ' ') {
        const reply = { code: Number(match[1]), text: partial.join(' ') };
        partial = [];
        const waiter = waiters.shift();
        if (waiter) { clearTimeout(waiter.timer); waiter.resolve(reply); }
        else replies.push(reply);
      }
    }
  };
  const attach = (next) => {
    socket = next;
    next.setEncoding('latin1');
    next.on('data', onData);
  };
  attach(socket);
  const readReply = () => new Promise((resolve, reject) => {
    const ready = replies.shift();
    if (ready) { resolve(ready); return; }
    const timer = setTimeout(() => reject(new Error('SMTP server timed out')), timeoutMs);
    waiters.push({ resolve, reject, timer });
  });
  const command = async (line) => {
    socket.write(`${line}\r\n`);
    return readReply();
  };
  const expect = (reply, codes, what) => {
    if (!codes.includes(reply.code)) {
      throw new Error(`SMTP ${what} rejected: ${reply.code} ${reply.text}`.slice(0, 300));
    }
    return reply;
  };
  socket.setTimeout?.(timeoutMs, () => socket.destroy(new Error('SMTP connection timed out')));
  try {
    expect(await readReply(), [220], 'greeting');
    let ehlo = await command('EHLO nova-horizon');
    if (ehlo.code >= 400) ehlo = await command('HELO nova-horizon');
    expect(ehlo, [250], 'EHLO');
    if (!config.secure && config.starttls) {
      if (!/\bSTARTTLS\b/i.test(ehlo.text)) throw new Error('SMTP server did not advertise required STARTTLS; no credentials or email were sent.');
      expect(await command('STARTTLS'), [220], 'STARTTLS');
      socket.removeListener('data', onData);
      buffer = '';
      partial = [];
      const secureSocket = tls.connect({ socket, servername: config.host });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SMTP STARTTLS handshake timed out')), timeoutMs);
        secureSocket.once('secureConnect', () => { clearTimeout(timer); resolve(); });
        secureSocket.once('error', (error) => { clearTimeout(timer); reject(error); });
      });
      attach(secureSocket);
      ehlo = expect(await command('EHLO nova-horizon'), [250], 'EHLO after STARTTLS');
    }
    if (config.user) {
      if (/\bAUTH\b[^\r\n]*\bPLAIN\b/i.test(ehlo.text) || !/\bAUTH\b/i.test(ehlo.text)) {
        const token = Buffer.from(`\0${config.user}\0${config.pass}`).toString('base64');
        expect(await command(`AUTH PLAIN ${token}`), [235], 'AUTH');
      } else {
        expect(await command('AUTH LOGIN'), [334], 'AUTH LOGIN');
        expect(await command(Buffer.from(config.user).toString('base64')), [334], 'AUTH username');
        expect(await command(Buffer.from(config.pass).toString('base64')), [235], 'AUTH password');
      }
    }
    expect(await command(`MAIL FROM:<${cleanHeader(config.from)}>`), [250], 'MAIL FROM');
    expect(await command(`RCPT TO:<${cleanHeader(to)}>`), [250, 251], 'RCPT TO');
    expect(await command('DATA'), [354], 'DATA');
    socket.write(`${dotStuff(buildMessage({ from: config.from, fromName: config.fromName, to, subject, text, html }))}\r\n.\r\n`);
    expect(await readReply(), [250], 'message');
    await command('QUIT').catch(() => undefined);
    socket.end();
    return { ok: true };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
