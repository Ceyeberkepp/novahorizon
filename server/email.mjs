// Nova Horizon email settings + branded templates (v0.9).
// SMTP is configured by an administrator in Settings > Mail. The SMTP
// password is write-only: it is encrypted at rest (AES-256-GCM, key
// derived from the instance SESSION_SECRET), never returned by any API,
// and never logged. Status is honest: not_configured until host + from
// address are saved, configured_unverified until a real test send is
// accepted by the SMTP server, verified only after that, failed with
// the server's error after a failed test/template send.
// Templates are editable in Settings (subject, body, footer/signature
// block) with {{variables}}, preview, test send, and reset to default.
// The app footer is its own block; it never touches any signature the
// operator keeps in their company webmail.
import {
  createCipheriv, createDecipheriv, createHash, randomBytes,
} from 'node:crypto';

export const SMTP_SETTING_KEY = 'smtpSettings';
export const TEMPLATES_SETTING_KEY = 'emailTemplates';

export const EMAIL_BRAND = {
  appName: 'Nova Horizon',
  tagline: 'Endless solutions. Endless support.',
  // Concept A logo artwork is embedded in the web app; email clients
  // block data URIs, so mail carries the wordmark + brand colors and
  // links the instance logo when a public URL is known.
  primary: '#2563eb', accent: '#06b6d4', violet: '#7c3aed',
  ink: '#0f172a', muted: '#64748b', background: '#f1f5f9',
  logoPath: '/logo.png',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (v) => EMAIL_RE.test(String(v || '').trim());

export function encryptSecret(plaintext, secret) {
  const key = createHash('sha256').update(`smtp:${secret}`).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'),
    data.toString('base64url')].join(':');
}

export function decryptSecret(stored, secret) {
  try {
    const [version, iv, tag, data] = String(stored || '').split(':');
    if (version !== 'v1' || !iv || !tag || !data) return null;
    const key = createHash('sha256').update(`smtp:${secret}`).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')), decipher.final(),
    ]).toString('utf8');
  } catch { return null; }
}

/** Validate + normalize admin-submitted SMTP settings (no password). */
export function validateSmtpInput(input = {}) {
  const host = String(input.host || '').trim().slice(0, 253);
  const port = Number(input.port ?? 587);
  const encryption = ['none', 'starttls', 'ssl'].includes(input.encryption)
    ? input.encryption : 'starttls';
  const username = String(input.username || '').trim().slice(0, 254);
  const fromName = String(input.fromName || '').trim().slice(0, 120);
  const fromEmail = String(input.fromEmail || '').trim().slice(0, 254);
  if (host && /[\s/:]/.test(host)) return { error: 'SMTP host must be a hostname without spaces, scheme, or port.' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'SMTP port must be between 1 and 65535.' };
  if (fromEmail && !isEmail(fromEmail)) return { error: 'From address must be a valid email address.' };
  if (/[\r\n]/.test(fromName)) return { error: 'From name must be one line.' };
  return { value: { host, port, encryption, username, fromName, fromEmail } };
}

/**
 * Honest status from a stored settings record (or null).
 * record: {host,port,encryption,username,fromName,fromEmail,
 *          passwordEncrypted, status, lastError, lastTestAt, verifiedAt}
 */
export function smtpStatus(record, source = 'settings') {
  const configured = Boolean(record?.host && record?.fromEmail);
  let status = 'not_configured';
  if (configured) {
    status = ['verified', 'failed'].includes(record.status)
      ? record.status : 'configured_unverified';
  }
  return {
    configured,
    status,
    source: configured ? source : 'not-configured',
    host: record?.host || '',
    port: record?.port || 587,
    encryption: record?.encryption || 'starttls',
    secure: record?.encryption === 'ssl',
    starttls: record?.encryption === 'starttls',
    username: record?.username || '',
    authConfigured: Boolean(record?.username),
    passwordSet: Boolean(record?.passwordEncrypted),
    fromName: record?.fromName || '',
    fromEmail: record?.fromEmail || '',
    from: record?.fromEmail || null,
    lastError: status === 'failed' ? (record?.lastError || 'Last test send failed.') : null,
    lastTestAt: record?.lastTestAt || null,
    verifiedAt: status === 'verified' ? (record?.verifiedAt || null) : null,
    detail: status === 'not_configured'
      ? 'Not configured. Enter your SMTP server below (for Cyverax BonoHost mail, confirm the host/port in BonoHost webmail settings; the mailbox is contact@cyverax.com). Until then, reset links are issued by an administrator and no email is sent.'
      : status === 'verified'
        ? 'Verified: a test email was accepted by this SMTP server.'
        : status === 'failed'
          ? `Last test send failed: ${record?.lastError || 'unknown error'}`
          : 'Saved but not verified yet. Send a test email to verify these settings.',
  };
}

// --- Templates -------------------------------------------------------
const footerDefault = `${EMAIL_BRAND.appName} — ${EMAIL_BRAND.tagline}`;
export const DEFAULT_TEMPLATES = {
  forgot_password: {
    label: 'Forgot password',
    variables: ['name', 'email', 'resetUrl', 'expiresIn', 'appName'],
    subject: 'Reset your {{appName}} password',
    body: 'Hello {{name}},\n\nUse this link within {{expiresIn}} to reset your {{appName}} password:\n{{resetUrl}}\n\nIf you did not ask for this, you can ignore this email.',
    footer: footerDefault,
  },
  verify_email: {
    label: 'Verify email',
    variables: ['name', 'email', 'verifyUrl', 'appName'],
    subject: 'Verify your {{appName}} email',
    body: 'Hello {{name}},\n\nConfirm this email address for your {{appName}} account:\n{{verifyUrl}}\n\nIf you did not create this account, you can ignore this email.',
    footer: footerDefault,
  },
  invite: {
    label: 'Invite / new account',
    variables: ['name', 'email', 'appUrl', 'appName', 'role'],
    subject: 'You have been added to {{appName}}',
    body: 'Hello {{name}},\n\nAn administrator added you to {{appName}} as {{role}}. Sign in here with the temporary password your administrator gave you, then change it:\n{{appUrl}}',
    footer: footerDefault,
  },
  alert: {
    label: 'Suite alert',
    variables: ['name', 'email', 'title', 'detail', 'appUrl', 'appName'],
    subject: '{{appName}}: {{title}}',
    body: 'Hello {{name}},\n\n{{detail}}\n\nOpen {{appName}} for live suite status:\n{{appUrl}}',
    footer: footerDefault,
  },
  test: {
    label: 'SMTP test',
    variables: ['name', 'email', 'appName'],
    subject: '{{appName}} test email',
    body: 'Hello {{name}},\n\nMail sending works on this {{appName}} instance. Password-reset, verification, invite, and alert emails will be sent from here.',
    footer: footerDefault,
  },
};

export const escapeHtml = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Admin-authored template HTML: allow simple formatting, strip scripts,
// event handlers, and javascript: URLs. Variables are always escaped.
export function sanitizeTemplateHtml(html) {
  return String(html || '')
    .replace(/<\s*(script|style|iframe|object|embed|form|link|meta)[\s\S]*?(?:<\/\s*\1\s*>|\/>)/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, '$1="#"');
}

const fill = (text, vars, escape) => String(text || '').replace(
  /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
  (_, key) => (key in vars ? (escape ? escapeHtml(vars[key]) : String(vars[key])) : `{{${key}}}`));

/** Merge stored overrides over defaults; unknown keys are dropped. */
export function effectiveTemplates(stored) {
  const out = {};
  for (const [key, def] of Object.entries(DEFAULT_TEMPLATES)) {
    const o = stored?.[key] || {};
    out[key] = {
      key, label: def.label, variables: def.variables,
      subject: typeof o.subject === 'string' && o.subject.trim() ? o.subject : def.subject,
      body: typeof o.body === 'string' && o.body.trim() ? o.body : def.body,
      footer: typeof o.footer === 'string' ? o.footer : def.footer,
      customized: Boolean(o.subject || o.body || typeof o.footer === 'string'),
    };
  }
  return out;
}

export function validateTemplateInput(input = {}) {
  const subject = String(input.subject || '').trim().slice(0, 200);
  const body = String(input.body || '').slice(0, 20000);
  const footer = String(input.footer ?? '').slice(0, 2000);
  if (!subject || /[\r\n]/.test(subject)) return { error: 'Template subject is required and must be one line.' };
  if (!body.trim()) return { error: 'Template body is required.' };
  return { value: { subject, body, footer } };
}

/** Render one template to {subject, text, html} with branded wrapper. */
export function renderTemplate(template, vars = {}, { publicUrl = '' } = {}) {
  const all = { appName: EMAIL_BRAND.appName, ...vars };
  const subject = fill(template.subject, all, false).replace(/[\r\n]+/g, ' ');
  const bodyText = fill(template.body, all, false);
  const footerText = fill(template.footer || '', all, false);
  const text = footerText ? `${bodyText}\n\n${footerText}` : bodyText;
  // Body may be plain text (line breaks + bare links) or admin HTML.
  const looksHtml = /<\/?(p|br|a|strong|em|ul|ol|li|h[1-6]|div|span)\b/i.test(template.body);
  const bodyHtml = looksHtml
    ? sanitizeTemplateHtml(fill(template.body, all, true))
    : fill(template.body, all, true)
      .replace(/(https?:\/\/[^\s<]+)/g,
        `<a href="$1" style="color:${EMAIL_BRAND.primary};word-break:break-all">$1</a>`)
      .replace(/\n/g, '<br>');
  const footerHtml = footerText
    ? `<div style="margin-top:28px;padding-top:16px;border-top:1px solid #e2e8f0;color:${EMAIL_BRAND.muted};font-size:13px;line-height:1.5">${escapeHtml(footerText).replace(/\n/g, '<br>')}</div>`
    : '';
  const logo = publicUrl
    ? `<img src="${escapeHtml(publicUrl)}${EMAIL_BRAND.logoPath}" alt="${EMAIL_BRAND.appName}" width="44" height="44" style="display:block;border-radius:10px">`
    : '';
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:${EMAIL_BRAND.background};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0">
<div style="height:6px;background:linear-gradient(90deg,${EMAIL_BRAND.primary},${EMAIL_BRAND.accent},${EMAIL_BRAND.violet})"></div>
<div style="padding:28px 32px">
<div style="display:flex;align-items:center;gap:12px;margin-bottom:20px">${logo}<div><div style="font-size:20px;font-weight:700;color:${EMAIL_BRAND.ink}">${EMAIL_BRAND.appName}</div><div style="font-size:13px;color:${EMAIL_BRAND.muted}">${EMAIL_BRAND.tagline}</div></div></div>
<div style="font-size:15px;line-height:1.6;color:${EMAIL_BRAND.ink}">${bodyHtml}</div>
${footerHtml}
</div></div></body></html>`;
  return { subject, text, html };
}

export const SAMPLE_VARS = {
  name: 'Sample Person', email: 'sample@example.com', role: 'member',
  resetUrl: 'https://example.com/?resetToken=SAMPLE',
  verifyUrl: 'https://example.com/?verifyToken=SAMPLE',
  appUrl: 'https://example.com/', expiresIn: '1 hour',
  title: 'Example app is offline', detail: 'Status changed online -> offline (sample preview).',
};

// --- Smart mail auto-discovery ---------------------------------------
// Enter an email address; we look up (in order) Mozilla ISPDB
// autoconfig, domain autoconfig/autodiscover endpoints, DNS SRV
// (_submission/_imaps/_imap/_pop3s/_pop3), MX records, and well-known
// provider presets. Every candidate is labelled honestly:
//   discovered       — the domain/provider published it (autoconfig/SRV)
//   provider-preset  — known settings for a well-known provider domain
//   guessed          — inferred from MX/hostname patterns, must confirm
// Nothing is applied or saved until the admin clicks Apply, enters the
// password themselves, saves, and a test send verifies it.
const WELL_KNOWN = {
  'gmail.com': { provider: 'Google Gmail', smtp: ['smtp.gmail.com', 587, 'starttls'], imap: ['imap.gmail.com', 993, 'ssl'], pop3: ['pop.gmail.com', 995, 'ssl'] },
  'googlemail.com': { provider: 'Google Gmail', smtp: ['smtp.gmail.com', 587, 'starttls'], imap: ['imap.gmail.com', 993, 'ssl'], pop3: ['pop.gmail.com', 995, 'ssl'] },
  'outlook.com': { provider: 'Microsoft Outlook', smtp: ['smtp.office365.com', 587, 'starttls'], imap: ['outlook.office365.com', 993, 'ssl'], pop3: ['outlook.office365.com', 995, 'ssl'] },
  'hotmail.com': { provider: 'Microsoft Outlook', smtp: ['smtp.office365.com', 587, 'starttls'], imap: ['outlook.office365.com', 993, 'ssl'], pop3: ['outlook.office365.com', 995, 'ssl'] },
  'live.com': { provider: 'Microsoft Outlook', smtp: ['smtp.office365.com', 587, 'starttls'], imap: ['outlook.office365.com', 993, 'ssl'], pop3: ['outlook.office365.com', 995, 'ssl'] },
  'yahoo.com': { provider: 'Yahoo Mail', smtp: ['smtp.mail.yahoo.com', 465, 'ssl'], imap: ['imap.mail.yahoo.com', 993, 'ssl'], pop3: ['pop.mail.yahoo.com', 995, 'ssl'] },
  'icloud.com': { provider: 'Apple iCloud Mail', smtp: ['smtp.mail.me.com', 587, 'starttls'], imap: ['imap.mail.me.com', 993, 'ssl'], pop3: null },
  'me.com': { provider: 'Apple iCloud Mail', smtp: ['smtp.mail.me.com', 587, 'starttls'], imap: ['imap.mail.me.com', 993, 'ssl'], pop3: null },
  'zoho.com': { provider: 'Zoho Mail', smtp: ['smtp.zoho.com', 465, 'ssl'], imap: ['imap.zoho.com', 993, 'ssl'], pop3: ['pop.zoho.com', 995, 'ssl'] },
  'aol.com': { provider: 'AOL Mail', smtp: ['smtp.aol.com', 465, 'ssl'], imap: ['imap.aol.com', 993, 'ssl'], pop3: ['pop.aol.com', 995, 'ssl'] },
};
// MX hostname patterns that identify a hosted provider for custom domains.
const MX_PROVIDERS = [
  [/google\.com$|googlemail\.com$/, 'Google Workspace', ['smtp.gmail.com', 587, 'starttls'], ['imap.gmail.com', 993, 'ssl']],
  [/outlook\.com$|protection\.outlook\.com$/, 'Microsoft 365', ['smtp.office365.com', 587, 'starttls'], ['outlook.office365.com', 993, 'ssl']],
  [/zoho\.(com|eu|in)$/, 'Zoho Mail', ['smtp.zoho.com', 465, 'ssl'], ['imap.zoho.com', 993, 'ssl']],
  [/yahoodns\.net$/, 'Yahoo Mail', ['smtp.mail.yahoo.com', 465, 'ssl'], ['imap.mail.yahoo.com', 993, 'ssl']],
  [/icloud\.com$|me\.com$/, 'Apple iCloud Mail', ['smtp.mail.me.com', 587, 'starttls'], ['imap.mail.me.com', 993, 'ssl']],
  [/protonmail\.ch$/, 'Proton Mail (Bridge required for SMTP/IMAP)', null, null],
];

const encFromSocket = (socketType, port) => {
  const s = String(socketType || '').toUpperCase();
  if (s === 'SSL') return 'ssl';
  if (s === 'STARTTLS') return 'starttls';
  if (s === 'PLAIN') return 'none';
  return [465, 993, 995].includes(Number(port)) ? 'ssl' : 'starttls';
};

export function parseAutoconfigXml(xml, email) {
  const candidates = [];
  const blocks = String(xml || '').match(/<(incomingServer|outgoingServer)\b[\s\S]*?<\/\1>/gi) || [];
  for (const block of blocks) {
    const type = (block.match(/type="([^"]+)"/i) || [])[1]?.toLowerCase();
    const protocol = type === 'smtp' ? 'smtp' : type === 'imap' ? 'imap' : type === 'pop3' ? 'pop3' : null;
    if (!protocol) continue;
    const get = (tag) => (block.match(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'i')) || [])[1]?.trim();
    const host = get('hostname'); const port = Number(get('port'));
    if (!host || !port) continue;
    const usernameRaw = get('username') || '%EMAILADDRESS%';
    candidates.push({
      protocol, host, port,
      encryption: encFromSocket(get('socketType'), port),
      username: usernameRaw.replace('%EMAILADDRESS%', email)
        .replace('%EMAILLOCALPART%', email.split('@')[0]),
      usernameFormat: usernameRaw,
      source: 'autoconfig', confidence: 'discovered',
      detail: 'Published by the provider/domain autoconfig (Mozilla ISPDB format).',
    });
  }
  return candidates;
}

export async function discoverMail(emailInput, options = {}) {
  const email = String(emailInput || '').trim().toLowerCase();
  if (!isEmail(email)) return { error: 'Enter a valid email address to discover mail settings.' };
  const domain = email.split('@')[1];
  const fetchImpl = options.fetchImpl || fetch;
  const dnsImpl = options.dnsImpl || await import('node:dns/promises');
  const candidates = [];
  const notes = [];
  const add = (c) => {
    if (c && !candidates.some((x) => x.protocol === c.protocol && x.host === c.host && x.port === c.port)) {
      candidates.push(c);
    }
  };

  // 1) Mozilla ISPDB + domain autoconfig/autodiscover endpoints.
  const autoconfigUrls = [
    `https://autoconfig.thunderbird.net/v1.1/${domain}`,
    `https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(email)}`,
    `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(email)}`,
    `https://autodiscover.${domain}/autodiscover/autodiscover.xml`,
  ];
  for (const url of autoconfigUrls) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000), redirect: 'follow' });
      if (!res.ok) continue;
      const text = (await res.text()).slice(0, 262144);
      const found = parseAutoconfigXml(text, email);
      found.forEach(add);
      if (found.length) { notes.push(`Autoconfig answered at ${new URL(url).hostname}.`); break; }
    } catch { /* endpoint absent: keep looking, never fake a result */ }
  }

  // 2) DNS SRV: _submission (SMTP), _imaps/_imap, _pop3s/_pop3.
  const srvMap = [
    ['_submission._tcp', 'smtp'], ['_imaps._tcp', 'imap'], ['_imap._tcp', 'imap'],
    ['_pop3s._tcp', 'pop3'], ['_pop3._tcp', 'pop3'],
  ];
  for (const [prefix, protocol] of srvMap) {
    try {
      const rows = await dnsImpl.resolveSrv(`${prefix}.${domain}`);
      for (const row of rows || []) {
        if (!row.name || row.name === '.') continue;
        add({
          protocol, host: row.name.replace(/\.$/, ''), port: row.port,
          encryption: prefix.includes('submission')
            ? (row.port === 465 ? 'ssl' : 'starttls')
            : (prefix.endsWith('s._tcp') || [993, 995].includes(row.port) ? 'ssl' : 'starttls'),
          username: email, usernameFormat: '%EMAILADDRESS%',
          source: 'dns-srv', confidence: 'discovered',
          detail: `Published in DNS SRV ${prefix}.${domain}.`,
        });
      }
    } catch { /* no SRV record */ }
  }

  // 3) MX records: identify hosted provider, else honest guess.
  let mx = [];
  try {
    mx = (await dnsImpl.resolveMx(domain) || [])
      .sort((a, b) => a.priority - b.priority)
      .map((r) => ({ exchange: String(r.exchange).replace(/\.$/, ''), priority: r.priority }));
  } catch { /* no MX */ }
  const mxProvider = mx.length
    ? MX_PROVIDERS.find(([re]) => mx.some((r) => re.test(r.exchange))) : null;
  if (mxProvider) {
    const [, provider, smtp, imap] = mxProvider;
    notes.push(`MX records point to ${provider}.`);
    if (smtp) add({ protocol: 'smtp', host: smtp[0], port: smtp[1], encryption: smtp[2], username: email, usernameFormat: '%EMAILADDRESS%', source: 'mx-provider', confidence: 'provider-preset', detail: `${provider} submission settings (MX-identified).` });
    if (imap) add({ protocol: 'imap', host: imap[0], port: imap[1], encryption: imap[2], username: email, usernameFormat: '%EMAILADDRESS%', source: 'mx-provider', confidence: 'provider-preset', detail: `${provider} IMAP settings (MX-identified).` });
  }

  // 4) Well-known provider domain preset.
  const known = WELL_KNOWN[domain];
  if (known) {
    for (const protocol of ['smtp', 'imap', 'pop3']) {
      const v = known[protocol];
      if (v) add({ protocol, host: v[0], port: v[1], encryption: v[2], username: email, usernameFormat: '%EMAILADDRESS%', source: 'well-known-provider', confidence: 'provider-preset', detail: `${known.provider} published settings.` });
    }
  }

  // 5) Honest guesses only when nothing better was found for SMTP.
  if (!candidates.some((c) => c.protocol === 'smtp')) {
    const guessHost = mx.length ? mx[0].exchange : `mail.${domain}`;
    add({
      protocol: 'smtp', host: guessHost, port: 587, encryption: 'starttls',
      username: email, usernameFormat: '%EMAILADDRESS%',
      source: mx.length ? 'mx-guess' : 'hostname-guess', confidence: 'guessed',
      detail: mx.length
        ? 'Guessed from the MX host — submission often uses a different host/port. Confirm with your provider (for BonoHost, check webmail settings), then test.'
        : 'Guessed mail.<domain> hostname — confirm with your provider, then test.',
    });
    add({
      protocol: 'imap', host: guessHost, port: 993, encryption: 'ssl',
      username: email, usernameFormat: '%EMAILADDRESS%',
      source: 'hostname-guess', confidence: 'guessed',
      detail: 'Guessed IMAP host — confirm with your provider.',
    });
  }
  if (!mx.length) notes.push('No MX records found for this domain.');
  return { email, domain, mx, candidates, notes };
}
