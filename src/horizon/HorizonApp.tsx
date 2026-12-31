// Nova Horizon — own repo, own instance/container, running ON NovaCloud
// infrastructure, separate from the NovaCloud infrastructure console.
// One account/login, app launcher tiles with live (real) status, client
// workspace, right Needs attention / Suite health panels aligned with the
// tile rows, Settings pinned at the sidebar bottom. Design per the mock
// approved 2026-12-28: Apple HIG visual design, Liquid Glass functional
// layer (sidebar/toolbar) over standard-material content, semantic colors
// in light and dark, horizon gradient wash, logo concept A exactly as
// approved (see logo.ts), wordmark on one line, version only in
// Settings > About. Desktop layout is separate from the mobile layout
// (responsive collapse); Android/iPhone reuse this mobile web app with
// native functionality added on top in their shells.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell, ChevronDown, Eye, EyeOff, FileText, FolderOpen, HardDrive, Headphones,
  Home, Mail, MonitorSmartphone, Network, Search, Server, Settings,
  ShieldCheck, Users, LayoutGrid,
} from 'lucide-react';
import { NOVA_HORIZON_LOGO } from './logo';
import './horizon.css';

interface Tile {
  kind: string; name: string;
  status: 'online' | 'offline' | 'degraded' | 'not-configured' | 'built-in';
  detail: string; launchable: boolean;
  ssoConfigured?: boolean;
  latencyMs?: number | null;
  appVersion?: string | null;
  attention?: number | null;
  metrics?: Record<string, number | string> | null;
  deepStatusConfigured?: boolean;
  history?: { checks: number; uptimePct: number | null;
    lastChangeAt: string | null; consecutiveFailures: number } | null;
}
interface HorizonHome {
  user: { id: string; email: string; displayName: string; role: string };
  workspaceName: string | null;
  tagline: string;
  tiles: Tile[];
  needsAttention: Array<{ severity: string; title: string; detail: string }>;
  suiteHealth: Array<{ label: string; value: string }>;
  infrastructure: {
    label: string; detail: string;
    summary?: { hosts: number | null; hostsOnline: number | null; vms: number | null;
      containers: number | null; networks: number | null; volumes: number | null;
      tenants: number | null } | null;
  };
  termsAccepted: boolean;
}

const TILE_ICONS: Record<string, React.ComponentType<{ size?: number }>> = {
  horus: Eye, nexusrmm: Network, horussupport: Headphones, nexuscrm: Users,
  novamdm: MonitorSmartphone, workspace: LayoutGrid, novamail: Mail,
  sites: FolderOpen, lightnas: HardDrive,
};

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export default function HorizonApp() {
  const [home, setHome] = useState<HorizonHome | null>(null);
  const [authState, setAuthState] = useState<'loading' | 'anonymous' | 'ready'>('loading');
  const [tab, setTab] = useState<'apps' | 'activity' | 'health'>('apps');
  const [view, setView] = useState<'home' | 'settings'>('home');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [activity, setActivity] = useState<Array<Record<string, string>>>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginMode, setLoginMode] = useState<'login' | 'forgot' | 'reset' | 'verify' | 'totp' | 'setup'>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('resetToken')) return 'reset';
    if (params.get('verifyToken')) return 'verify';
    if (params.get('totp')) return 'totp';
    return 'login';
  });
  const [newPassword, setNewPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [needsTotp, setNeedsTotp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [authConfig, setAuthConfig] = useState<any>(null);
  const [security, setSecurity] = useState<any>(null);
  const [enrollSecret, setEnrollSecret] = useState('');
  const [about, setAbout] = useState<Record<string, string> | null>(null);
  const [terms, setTerms] = useState<{ version: string; body: string } | null>(null);
  const [novagate, setNovagate] = useState<Record<string, any> | null>(null);
  const [adminConfig, setAdminConfig] = useState<any>(null);
  const [workspaceInput, setWorkspaceInput] = useState('');
  const [appInputs, setAppInputs] = useState<Record<string, { url: string; health: string; launchPath: string; sso: boolean; statusPath: string }>>({});
  const [personEmail, setPersonEmail] = useState('');
  const [personName, setPersonName] = useState('');
  const [personRole, setPersonRole] = useState<'member' | 'admin'>('member');
  const [personPassword, setPersonPassword] = useState('');
  const [resetLink, setResetLink] = useState('');
  const [sessions, setSessions] = useState<any>(null);
  const [smtpInput, setSmtpInput] = useState<any>({ host: '', port: 587, encryption: 'starttls', username: '', password: '', fromName: 'Nova Horizon', fromEmail: '' });
  const [mailTestTo, setMailTestTo] = useState('');
  const [discoveryEmail, setDiscoveryEmail] = useState('');
  const [mailDiscovery, setMailDiscovery] = useState<any>(null);
  const [discoveryBusy, setDiscoveryBusy] = useState(false);
  const [templateKey, setTemplateKey] = useState('forgot_password');
  const [templateDraft, setTemplateDraft] = useState<any>(null);
  const [templatePreview, setTemplatePreview] = useState<any>(null);

  const loadHome = useCallback(async () => {
    const res = await fetch('/api/horizon/home');
    if (res.status === 401) { setAuthState('anonymous'); return; }
    if (!res.ok) { setNotice('Nova Horizon could not load your workspace.'); setAuthState('anonymous'); return; }
    setHome(await res.json());
    setAuthState('ready');
  }, []);

  useEffect(() => { void loadHome(); }, [loadHome]);
  useEffect(() => {
    fetch('/api/auth/config').then(async (r) => {
      if (r.ok) { const cfg = await r.json(); setAuthConfig(cfg); if (cfg.setupRequired) setLoginMode('setup'); }
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (tab === 'activity' && authState === 'ready') {
      setActivityLoading(true);
      fetch('/api/activity').then(async (r) => {
        if (r.ok) {
          const data = await r.json();
          setActivity(Array.isArray(data) ? data : data.activities || data.events || []);
        }
      }).catch(() => undefined).finally(() => setActivityLoading(false));
    }
    if (tab === 'health' && authState === 'ready' && !novagate) {
      fetch('/api/novagate/status').then(async (r) => {
        if (r.ok) setNovagate(await r.json());
      }).catch(() => undefined);
    }
  }, [tab, authState, novagate]);

  useEffect(() => {
    if (view === 'settings' && authState === 'ready') {
      fetch('/api/horizon/about').then(async (r) => { if (r.ok) setAbout(await r.json()); }).catch(() => undefined);
      fetch('/api/terms/current').then(async (r) => { if (r.ok) setTerms(await r.json()); }).catch(() => undefined);
      fetch('/api/auth/me').then(async (r) => {
        if (r.ok) setSecurity((await r.json()).user);
      }).catch(() => undefined);
      fetch('/api/auth/sessions').then(async (r) => {
        if (r.ok) setSessions(await r.json());
      }).catch(() => undefined);
      fetch('/api/horizon/admin/config').then(async (r) => {
        if (!r.ok) { setAdminConfig(null); return; }
        const cfg = await r.json();
        setAdminConfig(cfg);
        if (cfg.mail) setSmtpInput({ host: cfg.mail.host || '', port: cfg.mail.port || 587, encryption: cfg.mail.encryption || 'starttls', username: cfg.mail.username || '', password: '', fromName: cfg.mail.fromName || 'Nova Horizon', fromEmail: cfg.mail.fromEmail || '' });
        setWorkspaceInput(cfg.workspaceName || '');
        setAppInputs(Object.fromEntries((cfg.apps || []).map((a: any) => [
          a.kind, {
            url: a.url || '', health: a.health || '/api/health',
            launchPath: a.launchPath || '', sso: Boolean(a.sso),
            statusPath: a.statusPath || '',
          },
        ])));
      }).catch(() => undefined);
    }
  }, [view, authState]);

  const launch = async (tile: Tile) => {
    setNotice(null);
    const res = await fetch(`/api/horizon/apps/${tile.kind}/launch`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setNotice(data.error || `${tile.name} is not configured yet.`);
      return;
    }
    if (data.url && data.url !== '/') window.open(data.url, '_blank', 'noopener');
    else setNotice(data.note || `${tile.name} is administered inside NovaCloud.`);
  };

  const authPost = async (path: string, body: unknown) => {
    const res = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Something went wrong. Please try again.') as Error & { code?: string };
      err.code = data.code;
      throw err;
    }
    return data;
  };

  const login = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoginError(null);
    setSubmitting(true);
    try {
      const params = new URLSearchParams(window.location.search);
      if (loginMode === 'forgot') {
        const data = await authPost('/api/auth/forgot-password', { email });
        setNotice(data.message);
        setLoginMode('login');
        return;
      }
      if (loginMode === 'reset') {
        const data = await authPost('/api/auth/reset-password', {
          token: params.get('resetToken'), newPassword,
        });
        setNotice(data.message);
        window.history.replaceState(null, '', '/');
        setLoginMode('login');
        return;
      }
      if (loginMode === 'verify') {
        const data = await authPost('/api/auth/verify-email', { token: params.get('verifyToken') });
        setNotice(data.message);
        window.history.replaceState(null, '', '/');
        setLoginMode('login');
        return;
      }
      if (loginMode === 'totp') {
        await authPost('/api/auth/totp/complete', { code: totpCode });
        await loadHome();
        return;
      }
      if (loginMode === 'setup') {
        await authPost('/api/setup', { email, password, displayName });
        await loadHome();
        return;
      }
      const data = await authPost('/api/auth/login', {
        email, password, totpCode: needsTotp ? totpCode : undefined,
      });
      if (data.user?.mustChangePassword
          || (authConfig?.adminTotpRequired && data.user?.role === 'admin' && !data.user?.totpEnabled)) {
        // The console sign-in finishes securing the account, then returns.
        setNotice('Finish securing your account in Settings.'); await loadHome(); setView('settings');
        return;
      }
      await loadHome();
    } catch (err: any) {
      if (err?.code === 'totp_required' && loginMode === 'login') {
        setNeedsTotp(true);
        setLoginError('Enter the code from your authenticator app.');
      } else {
        setLoginError(err instanceof Error ? err.message : 'Sign-in failed');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const securityAction = async (action: string) => {
    setNotice(null);
    try {
      if (action === 'verify-request') {
        const data = await authPost('/api/auth/email-verification/request', {});
        setNotice(data.message || 'Verification requested.');
      } else if (action === 'totp-enroll') {
        const data = await authPost('/api/auth/totp/enroll', { password });
        setEnrollSecret(data.secret);
        setNotice('Add this secret to your authenticator app, then confirm with a code.');
      } else if (action === 'totp-confirm') {
        await authPost('/api/auth/totp/confirm', { code: totpCode });
        setEnrollSecret('');
        setNotice('Two-factor authentication is on.');
        const me = await fetch('/api/auth/me').then((r) => r.json()).catch(() => ({}));
        setSecurity(me.user || security);
      } else if (action === 'totp-disable') {
        await authPost('/api/auth/totp/disable', { password, code: totpCode });
        setNotice('Two-factor authentication is off.');
        const me = await fetch('/api/auth/me').then((r) => r.json()).catch(() => ({}));
        setSecurity(me.user || security);
      } else if (action === 'revoke-others') {
        const data = await authPost('/api/auth/sessions/revoke-others', {});
        setNotice(data.revoked
          ? `Signed out ${data.revoked} other device(s).`
          : 'No other devices were signed in.');
        const res = await fetch('/api/auth/sessions');
        if (res.ok) setSessions(await res.json());
      } else if (action.startsWith('revoke-session:')) {
        await authPost(`/api/auth/sessions/${action.slice('revoke-session:'.length)}/revoke`, {});
        setNotice('That device is signed out.');
        const res = await fetch('/api/auth/sessions');
        if (res.ok) setSessions(await res.json());
      } else if (action === 'change-password') {
        await authPost('/api/auth/change-password', { currentPassword: password, newPassword });
        setNewPassword('');
        setNotice('Password updated.');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'That did not work. Please try again.');
    }
  };

  const adminRequest = async (path: string, method: string, body: unknown) => {
    const res = await fetch(path, {
      method, headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'That did not work. Please try again.');
    return data;
  };

  const discoverMail = async () => {
    setDiscoveryBusy(true); setMailDiscovery(null); setNotice(null);
    try {
      const result = await adminRequest('/api/horizon/admin/mail/discover', 'POST', { email: discoveryEmail.trim() });
      setMailDiscovery({ ...result, email: discoveryEmail.trim() });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Mail discovery could not complete.');
    } finally { setDiscoveryBusy(false); }
  };
  const applySmtpCandidate = (candidate: any) => {
    if (candidate.protocol !== 'smtp' || candidate.authentication === 'oauth-required') return;
    setSmtpInput((prev: any) => ({
      ...prev, host: candidate.host, port: candidate.port, encryption: candidate.security === 'tls' ? 'ssl' : 'starttls',
      username: mailDiscovery.email, fromEmail: mailDiscovery.email, password: '',
    }));
    setNotice('Suggested SMTP settings copied. Confirm the server and enter an appropriate password before saving; nothing has been saved or connected.');
    setMailDiscovery(null);
  };
  const reloadAdminConfig = async () => {
    const res = await fetch('/api/horizon/admin/config');
    if (res.ok) {
      const cfg = await res.json();
      setAdminConfig(cfg);
      if (cfg.mail) setSmtpInput((prev: any) => ({ ...prev, host: cfg.mail.host || '', port: cfg.mail.port || 587, encryption: cfg.mail.encryption || 'starttls', username: cfg.mail.username || '', password: '', fromName: cfg.mail.fromName || 'Nova Horizon', fromEmail: cfg.mail.fromEmail || '' }));
    }
  };
  const currentTemplate = (adminConfig?.emailTemplates || []).find((t: any) => t.key === templateKey);
  const draft = templateDraft?.key === templateKey ? templateDraft : currentTemplate;

  const adminAction = async (action: string, target?: any) => {
    setNotice(null);
    try {
      if (action === 'save-workspace') {
        await adminRequest('/api/horizon/admin/workspace', 'PUT', { workspaceName: workspaceInput });
        setNotice('Workspace name saved.');
        await loadHome();
      } else if (action === 'save-apps') {
        await adminRequest('/api/horizon/admin/apps', 'PUT', { apps: appInputs });
        setNotice('Suite apps saved. Tiles now probe the saved addresses.');
        await reloadAdminConfig();
        await loadHome();
      } else if (action === 'add-person') {
        await adminRequest('/api/horizon/admin/users', 'POST', {
          email: personEmail, displayName: personName,
          role: personRole, password: personPassword,
        });
        setPersonEmail(''); setPersonName(''); setPersonPassword(''); setPersonRole('member');
        setNotice('Person added. They must change the temporary password at first sign-in.');
        await reloadAdminConfig();
      } else if (action === 'reset-link' && target) {
        const data = await adminRequest(
          `/api/horizon/admin/users/${target.id}/reset-link`, 'POST', {});
        setResetLink(`${window.location.origin}${data.resetPath}`);
        setNotice(`Reset link for ${target.email} (expires in 24 hours, shown once):`);
      } else if (action === 'mail-save') {
        const data = await adminRequest('/api/horizon/admin/mail', 'PUT', smtpInput);
        setSmtpInput((prev: any) => ({ ...prev, password: '' }));
        setNotice(`SMTP settings saved. Status: ${String(data.mail?.status || '').replaceAll('_', ' ')}. Send a test email to verify.`);
        await reloadAdminConfig(); await loadHome();
      } else if (action === 'mail-test') {
        const data = await adminRequest('/api/horizon/admin/mail/test', 'POST', { to: mailTestTo || undefined });
        setNotice(data.message || 'Test email sent.');
        await reloadAdminConfig();
      } else if (action === 'template-save' && draft) {
        await adminRequest(`/api/horizon/admin/mail/templates/${templateKey}`, 'PUT', draft);
        setTemplateDraft(null); setNotice('Email template saved.');
        await reloadAdminConfig();
      } else if (action === 'template-reset') {
        await adminRequest(`/api/horizon/admin/mail/templates/${templateKey}/reset`, 'POST', {});
        setTemplateDraft(null); setTemplatePreview(null); setNotice('Email template reset to default.');
        await reloadAdminConfig();
      } else if (action === 'template-preview' && draft) {
        const data = await adminRequest(`/api/horizon/admin/mail/templates/${templateKey}/preview`, 'POST', draft);
        setTemplatePreview(data); setNotice('Preview uses sample values only.');
      } else if (action === 'template-test') {
        const data = await adminRequest(`/api/horizon/admin/mail/templates/${templateKey}/test`, 'POST', { to: mailTestTo || undefined });
        setNotice(data.message || 'Template test email sent.');
        await reloadAdminConfig();
      } else if (action === 'toggle-disabled' && target) {
        await adminRequest(`/api/horizon/admin/users/${target.id}/disabled`, 'POST',
          { disabled: !target.disabled });
        setNotice(target.disabled ? `${target.email} enabled.` : `${target.email} disabled and signed out.`);
        await reloadAdminConfig();
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'That did not work. Please try again.');
    }
  };

  const acceptTerms = async () => {
    if (!terms) return;
    const res = await fetch('/api/terms/accept', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: terms.version }),
    });
    if (res.ok) { setNotice('Terms accepted.'); await loadHome(); }
  };

  const visibleTiles = useMemo(() => {
    if (!home) return [];
    const q = search.trim().toLowerCase();
    return q ? home.tiles.filter((t) => t.name.toLowerCase().includes(q)) : home.tiles;
  }, [home, search]);

  if (authState === 'loading') {
    return <div className="hz-shell hz-center"><p className="hz-muted">Loading Nova Horizon…</p></div>;
  }

  if (authState === 'anonymous' || !home) {
    const passwordInput = (label: string, value: string,
      onChange: (v: string) => void, autoComplete: string) => (
      <label className="hz-field">
        <span>{label}</span>
        <span className="hz-password-row">
          <input type={showPassword ? 'text' : 'password'} value={value}
            onChange={(e) => onChange(e.target.value)}
            autoComplete={autoComplete} required />
          <button type="button" className="hz-eye"
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            onClick={() => setShowPassword((v) => !v)}>
            {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </span>
      </label>
    );
    return (
      <div className="hz-shell hz-center">
        <form className="hz-login" onSubmit={login}>
          <div className="hz-brand hz-brand-login">
            <img src={NOVA_HORIZON_LOGO} alt="" className="hz-logo" />
            <span className="hz-wordmark">Nova <span className="hz-wordmark-accent">Horizon</span></span>
          </div>
          <p className="hz-tagline">Endless solutions. Endless support.</p>
          {(loginMode === 'login' || loginMode === 'forgot' || loginMode === 'setup') && (
            <label className="hz-field">
              <span>Email or username</span>
              <input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
            </label>
          )}
          {loginMode === 'setup' && (
            <label className="hz-field">
              <span>Your name</span>
              <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="name" required />
            </label>
          )}
          {loginMode === 'setup' && (
            <p className="hz-muted">Create the first administrator for this Nova Horizon instance.</p>
          )}
          {(loginMode === 'login' || loginMode === 'setup') && passwordInput('Password', password, setPassword, loginMode === 'setup' ? 'new-password' : 'current-password')}
          {loginMode === 'reset' && passwordInput('New password', newPassword, setNewPassword, 'new-password')}
          {((loginMode === 'login' && needsTotp) || loginMode === 'totp') && (
            <label className="hz-field">
              <span>Two-factor code</span>
              <input value={totpCode} onChange={(e) => setTotpCode(e.target.value)}
                inputMode="numeric" autoComplete="one-time-code" required />
            </label>
          )}
          {loginMode === 'verify' && (
            <p className="hz-muted">Confirm this email address belongs to your account.</p>
          )}
          {loginError && <p className="hz-error" role="alert">{loginError}</p>}
          {notice && <p className="hz-muted" role="status">{notice}</p>}
          <button type="submit" className="hz-primary" disabled={submitting}>
            {submitting ? 'Working…'
              : loginMode === 'forgot' ? 'Send reset link'
              : loginMode === 'reset' ? 'Set new password'
              : loginMode === 'verify' ? 'Verify email'
              : loginMode === 'totp' ? 'Verify code'
              : loginMode === 'setup' ? 'Create administrator' : 'Sign in'}
          </button>
          {loginMode === 'login' && authConfig?.externalOidc?.configured && (
            <a className="hz-external" href="/api/auth/external/start?returnTo=%2F">
              Continue with {authConfig.externalOidc.label || 'single sign-on'}
            </a>
          )}
          {loginMode === 'login' && (
            <button type="button" className="hz-link"
              onClick={() => { setLoginMode('forgot'); setLoginError(null); }}>
              Forgot password?
            </button>
          )}
          {loginMode !== 'login' && loginMode !== 'setup' && (
            <button type="button" className="hz-link"
              onClick={() => { setLoginMode('login'); setLoginError(null); }}>
              Back to sign in
            </button>
          )}
          <p className="hz-muted hz-small">One account for every Nova app, protected by Eye of Horus.</p>
        </form>
      </div>
    );
  }

  const firstName = home.user.displayName.split(' ')[0] || home.user.displayName;
  const initial = (home.user.displayName || home.user.email).charAt(0).toUpperCase();

  return (
    <div className="hz-shell">
      <aside className="hz-sidebar">
        <div className="hz-brand">
          <img src={NOVA_HORIZON_LOGO} alt="" className="hz-logo" />
          <span className="hz-wordmark">Nova <span className="hz-wordmark-accent">Horizon</span></span>
        </div>
        <nav className="hz-nav" aria-label="Nova apps">
          <button className={view === 'home' ? 'hz-nav-item hz-nav-active' : 'hz-nav-item'}
            onClick={() => setView('home')}>
            <Home size={19} /> Home
          </button>
          {home.tiles.map((tile) => {
            const Icon = TILE_ICONS[tile.kind] || LayoutGrid;
            return (
              <button key={tile.kind} className="hz-nav-item" onClick={() => void launch(tile)}>
                <Icon size={19} /> {tile.name}
              </button>
            );
          })}
        </nav>
        <button className={view === 'settings' ? 'hz-nav-item hz-settings hz-nav-active' : 'hz-nav-item hz-settings'}
          onClick={() => setView('settings')}>
          <Settings size={19} /> Settings
        </button>
      </aside>

      <main className="hz-main">
        <header className="hz-toolbar">
          <label className="hz-search">
            <Search size={17} />
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search" aria-label="Search apps" />
          </label>
          <div className="hz-toolbar-right">
            <span className="hz-workspace">
              <span className="hz-workspace-dot" aria-hidden="true" />
              {home.workspaceName ? `${home.workspaceName} Workspace` : 'My Workspace'}
              <ChevronDown size={15} />
            </span>
            <span className="hz-icon-button" aria-label={`${home.needsAttention.length} items need attention`}>
              <Bell size={18} />
              {home.needsAttention.length > 0 && <span className="hz-badge" aria-hidden="true" />}
            </span>
            <span className="hz-avatar" aria-label={home.user.displayName}>{initial}</span>
          </div>
        </header>

        {view === 'settings' ? (
          <section className="hz-settings-view">
            <h1 className="hz-title">Settings</h1>
            <div className="hz-panel">
              <h2>About</h2>
              {about ? (
                <>
                  <p><strong>{about.product}</strong> · Version {about.version}</p>
                  <p className="hz-muted">{about.tagline}</p>
                  <p className="hz-muted">{about.note}</p>
                </>
              ) : <p className="hz-muted">Loading…</p>}
            </div>
            {adminConfig && (
              <>
                <div className="hz-panel">
                  <h2><LayoutGrid size={17} /> Suite setup</h2>
                  <p className="hz-muted">
                    Connect each Nova app once. Saved addresses are probed for
                    real tile status; leave an address empty to keep that app
                    honestly not configured.
                  </p>
                  <label className="hz-field">
                    <span>Workspace name</span>
                    <input value={workspaceInput} placeholder="e.g. Acme"
                      onChange={(e) => setWorkspaceInput(e.target.value)} />
                  </label>
                  <div className="hz-security-actions">
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void adminAction('save-workspace')}>
                      Save workspace
                    </button>
                  </div>
                  {(adminConfig.apps || []).map((app: any) => (
                    <div key={app.kind}>
                      <label className="hz-field">
                        <span>{app.name} address
                          {app.source === 'environment' ? ' (from environment)' : ''}</span>
                        <input value={appInputs[app.kind]?.url || ''}
                          placeholder="https://app.example.com"
                          onChange={(e) => setAppInputs((prev) => ({
                            ...prev,
                            [app.kind]: {
                              health: prev[app.kind]?.health || '/api/health',
                              launchPath: prev[app.kind]?.launchPath || '',
                              sso: Boolean(prev[app.kind]?.sso),
                              statusPath: prev[app.kind]?.statusPath || '',
                              url: e.target.value,
                            },
                          }))} />
                      </label>
                      <label className="hz-field">
                        <span>{app.name} health path</span>
                        <input value={appInputs[app.kind]?.health || '/api/health'}
                          onChange={(e) => setAppInputs((prev) => ({
                            ...prev,
                            [app.kind]: {
                              url: prev[app.kind]?.url || '',
                              launchPath: prev[app.kind]?.launchPath || '',
                              sso: Boolean(prev[app.kind]?.sso),
                              statusPath: prev[app.kind]?.statusPath || '',
                              health: e.target.value,
                            },
                          }))} />
                      </label>
                      <label className="hz-field">
                        <span>{app.name} SSO launch path</span>
                        <input value={appInputs[app.kind]?.launchPath || ''}
                          placeholder="/auth/novagate"
                          onChange={(e) => setAppInputs((prev) => ({
                            ...prev,
                            [app.kind]: {
                              url: prev[app.kind]?.url || '',
                              health: prev[app.kind]?.health || '/api/health',
                              sso: Boolean(prev[app.kind]?.sso),
                              statusPath: prev[app.kind]?.statusPath || '',
                              launchPath: e.target.value,
                            },
                          }))} />
                      </label>
                      <label className="hz-field">
                        <span>{app.name} uses NovaGate SSO</span>
                        <input type="checkbox" checked={Boolean(appInputs[app.kind]?.sso)}
                          onChange={(e) => setAppInputs((prev) => ({
                            ...prev,
                            [app.kind]: {
                              url: prev[app.kind]?.url || '',
                              health: prev[app.kind]?.health || '/api/health',
                              launchPath: prev[app.kind]?.launchPath || '',
                              sso: e.target.checked,
                              statusPath: prev[app.kind]?.statusPath || '',
                            },
                          }))} />
                      </label>
                      <label className="hz-field">
                        <span>{app.name} status path (attention/metrics)</span>
                        <input value={appInputs[app.kind]?.statusPath || ''}
                          placeholder="/api/horizon/status"
                          onChange={(e) => setAppInputs((prev) => ({
                            ...prev,
                            [app.kind]: {
                              url: prev[app.kind]?.url || '',
                              health: prev[app.kind]?.health || '/api/health',
                              launchPath: prev[app.kind]?.launchPath || '',
                              sso: Boolean(prev[app.kind]?.sso),
                              statusPath: e.target.value,
                            },
                          }))} />
                      </label>
                    </div>
                  ))}
                  <div className="hz-security-actions">
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void adminAction('save-apps')}>
                      Save suite apps
                    </button>
                  </div>
                </div>
                <div className="hz-panel">
                  <h2><Mail size={17} /> Mail (SMTP)</h2>
                  <p className="hz-muted">
                    Status: <strong>{String(adminConfig.mail?.status || 'not_configured').replaceAll('_', ' ')}</strong>
                    {adminConfig.mail?.source === 'environment' ? ' (from environment; saving here takes over)' : ''}
                    {' — '}{adminConfig.mail?.detail}
                  </p>
                  <p className="hz-muted">
                    For Cyverax BonoHost mail the mailbox is contact@cyverax.com;
                    confirm the SMTP host and port in BonoHost webmail settings
                    before saving — they are not guessed here. The password is
                    write-only: encrypted at rest, never shown again.
                  </p>
                  <h3>Discover mail settings</h3>
                  <p className="hz-muted">Enter an email address to look up secure DNS service records or known provider settings. Discovery does not connect, authenticate, or send mail.</p>
                  <label className="hz-field">
                    <span>Mailbox email</span>
                    <input type="email" value={discoveryEmail} autoComplete="off" disabled={discoveryBusy}
                      onChange={(e) => { setDiscoveryEmail(e.target.value); setMailDiscovery(null); }} placeholder="name@example.com" />
                  </label>
                  <button className="hz-primary hz-primary-inline" disabled={discoveryBusy || !discoveryEmail.trim()}
                    onClick={() => void discoverMail()}>{discoveryBusy ? 'Looking up…' : 'Discover settings'}</button>
                  {mailDiscovery && <div aria-live="polite">
                    <p className="hz-muted">{mailDiscovery.candidates.length
                      ? 'Review these suggestions with your mail administrator. DNS suggestions are not verified connections.'
                      : 'No secure settings could be established from discovery. Enter settings manually.'}</p>
                    {mailDiscovery.candidates.map((candidate: any) => <div key={`${candidate.protocol}:${candidate.security}:${candidate.host}:${candidate.port}`}>
                      <strong>{candidate.protocol.toUpperCase()} · {candidate.host}:{candidate.port} · {candidate.security === 'tls' ? 'TLS' : 'STARTTLS'}</strong>
                      <p className="hz-muted">{candidate.source === 'dns-srv' ? 'DNS SRV record' : 'Documented provider settings'}.
                        {candidate.authentication === 'oauth-required' ? ' OAuth required; this mail client does not implement OAuth.' :
                          candidate.authentication === 'oauth-or-provider-app-password' ? ' Use a provider-issued app password if available; never your regular account password.' : ' Confirm the authentication method with your provider.'}
                        {candidate.protocol === 'imap' ? ' Reference only: Horizon sends notifications and does not read mailboxes.' : ''}
                      </p>
                      {candidate.protocol === 'smtp' && candidate.authentication !== 'oauth-required' &&
                        <button className="hz-primary hz-primary-inline" onClick={() => applySmtpCandidate(candidate)}>Use SMTP settings</button>}
                    </div>)}
                  </div>}
                  {([
                    ['host', 'SMTP host', 'e.g. mail.example.com — confirm with your provider'],
                    ['port', 'SMTP port', '587 STARTTLS, 465 SSL, 25 none'],
                    ['username', 'SMTP username', 'e.g. contact@cyverax.com'],
                    ['fromName', 'From name', 'Nova Horizon'],
                    ['fromEmail', 'From address', 'e.g. contact@cyverax.com'],
                  ] as const).map(([field, label, placeholder]) => (
                    <label className="hz-field" key={field}>
                      <span>{label}</span>
                      <input value={smtpInput[field] ?? ''} placeholder={placeholder} autoComplete="off"
                        inputMode={field === 'port' ? 'numeric' : undefined}
                        onChange={(e) => setSmtpInput((prev: any) => ({ ...prev, [field]: field === 'port' ? Number(e.target.value) : e.target.value, ...(['host', 'port', 'username'].includes(field) ? { password: '' } : {}) }))} />
                    </label>
                  ))}
                  <label className="hz-field">
                    <span>Encryption</span>
                    <select value={smtpInput.encryption}
                      onChange={(e) => setSmtpInput((prev: any) => ({ ...prev, encryption: e.target.value, password: '' }))}>
                      <option value="starttls">STARTTLS (usually port 587)</option>
                      <option value="ssl">SSL / implicit TLS (usually port 465)</option>
                      <option value="none">None (plain, usually port 25)</option>
                    </select>
                  </label>
                  <label className="hz-field">
                    <span>SMTP password {adminConfig.mail?.passwordSet ? '(saved — retained only if server, port, encryption and username are unchanged)' : ''}</span>
                    <input type="password" value={smtpInput.password} autoComplete="new-password"
                      placeholder={adminConfig.mail?.passwordSet ? 'Enter password if connection settings changed' : 'Enter mailbox password'}
                      onChange={(e) => setSmtpInput((prev: any) => ({ ...prev, password: e.target.value }))} />
                  </label>
                  <label className="hz-field">
                    <span>Test recipient (blank = your email)</span>
                    <input value={mailTestTo} placeholder={home.user.email} autoComplete="off"
                      onChange={(e) => setMailTestTo(e.target.value)} />
                  </label>
                  <div className="hz-security-actions">
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void adminAction('mail-save')}>Save SMTP settings</button>
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void adminAction('mail-test')}>Send test email</button>
                  </div>
                  <h3>Email templates</h3>
                  <p className="hz-muted">
                    Branded Nova Horizon templates for forgot-password, verify,
                    invite, alerts, and test mail. Use {'{{variables}}'} listed
                    under each template. The footer below is the app's own
                    signature block; it never changes any signature in your
                    company webmail.
                  </p>
                  <label className="hz-field">
                    <span>Template</span>
                    <select value={templateKey}
                      onChange={(e) => { setTemplateKey(e.target.value); setTemplateDraft(null); setTemplatePreview(null); }}>
                      {(adminConfig.emailTemplates || []).map((t: any) => (
                        <option key={t.key} value={t.key}>{t.label}{t.customized ? ' (customized)' : ''}</option>
                      ))}
                    </select>
                  </label>
                  {draft && (
                    <>
                      <p className="hz-muted">Variables: {(draft.variables || []).map((v: string) => `{{${v}}}`).join(' ')}</p>
                      <label className="hz-field"><span>Subject</span>
                        <input value={draft.subject} autoComplete="off"
                          onChange={(e) => setTemplateDraft({ ...draft, subject: e.target.value })} /></label>
                      <label className="hz-field"><span>Body (plain text or simple HTML)</span>
                        <textarea rows={8} value={draft.body}
                          onChange={(e) => setTemplateDraft({ ...draft, body: e.target.value })} /></label>
                      <label className="hz-field"><span>Footer / app signature block</span>
                        <textarea rows={3} value={draft.footer || ''}
                          onChange={(e) => setTemplateDraft({ ...draft, footer: e.target.value })} /></label>
                      <div className="hz-security-actions">
                        <button className="hz-primary hz-primary-inline" onClick={() => void adminAction('template-save')}>Save template</button>
                        <button className="hz-link" onClick={() => void adminAction('template-preview')}>Preview</button>
                        <button className="hz-link" onClick={() => void adminAction('template-test')}>Send template test</button>
                        <button className="hz-link" onClick={() => void adminAction('template-reset')}>Reset to default</button>
                      </div>
                      {templatePreview && (
                        <div>
                          <p className="hz-muted">Sample preview — Subject: {templatePreview.subject}</p>
                          <iframe title="Email template preview" sandbox="" srcDoc={templatePreview.html}
                            style={{ width: '100%', height: 420, border: '1px solid #e2e8f0', borderRadius: 12, background: '#fff' }} />
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div className="hz-panel">
                  <h2><Users size={17} /> People</h2>
                  {(adminConfig.users || []).map((person: any) => (
                    <div className="hz-health-row" key={person.id}>
                      <span>{person.displayName} · {person.email}</span>
                      <span className="hz-muted">
                        {person.role}{person.disabled ? ' · disabled' : ''}
                        {person.termsAccepted ? '' : ' · terms pending'}
                      </span>
                      <span className="hz-security-actions">
                        <button className="hz-link"
                          onClick={() => void adminAction('reset-link', person)}>
                          Reset link
                        </button>
                        {person.id !== home.user.id && (
                          <button className="hz-link"
                            onClick={() => void adminAction('toggle-disabled', person)}>
                            {person.disabled ? 'Enable' : 'Disable'}
                          </button>
                        )}
                      </span>
                    </div>
                  ))}
                  {resetLink && <p className="hz-muted">{resetLink}</p>}
                  <label className="hz-field">
                    <span>New person email</span>
                    <input value={personEmail} autoComplete="off"
                      onChange={(e) => setPersonEmail(e.target.value)} />
                  </label>
                  <label className="hz-field">
                    <span>New person name</span>
                    <input value={personName} autoComplete="off"
                      onChange={(e) => setPersonName(e.target.value)} />
                  </label>
                  <label className="hz-field">
                    <span>Role</span>
                    <input value={personRole} list="hz-roles"
                      onChange={(e) => setPersonRole(e.target.value === 'admin' ? 'admin' : 'member')} />
                    <datalist id="hz-roles">
                      <option value="member" />
                      <option value="admin" />
                    </datalist>
                  </label>
                  <label className="hz-field">
                    <span>Temporary password (10+ characters)</span>
                    <input type="password" value={personPassword} autoComplete="new-password"
                      onChange={(e) => setPersonPassword(e.target.value)} />
                  </label>
                  <div className="hz-security-actions">
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void adminAction('add-person')}>
                      Add person
                    </button>
                  </div>
                </div>
              </>
            )}
            <div className="hz-panel">
              <h2><ShieldCheck size={17} /> Account security</h2>
              {security ? (
                <>
                  <div className="hz-health-row">
                    <span>Email</span>
                    <span className="hz-muted">
                      {security.email} · {security.emailVerified ? 'verified' : 'not verified'}
                    </span>
                  </div>
                  {!security.emailVerified && (
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void securityAction('verify-request')}>
                      Send verification link
                    </button>
                  )}
                  <div className="hz-health-row">
                    <span>Two-factor authentication</span>
                    <span className="hz-muted">{security.totpEnabled ? 'On' : 'Off'}</span>
                  </div>
                  <label className="hz-field">
                    <span>Current password</span>
                    <input type="password" value={password} autoComplete="current-password"
                      onChange={(e) => setPassword(e.target.value)} />
                  </label>
                  <label className="hz-field">
                    <span>New password (to change it)</span>
                    <input type="password" value={newPassword} autoComplete="new-password"
                      onChange={(e) => setNewPassword(e.target.value)} />
                  </label>
                  {(security.totpEnabled || enrollSecret) && (
                    <label className="hz-field">
                      <span>Two-factor code</span>
                      <input value={totpCode} inputMode="numeric" autoComplete="one-time-code"
                        onChange={(e) => setTotpCode(e.target.value)} />
                    </label>
                  )}
                  {enrollSecret && (
                    <p className="hz-muted">Authenticator secret: <strong>{enrollSecret}</strong></p>
                  )}
                  <div className="hz-security-actions">
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void securityAction('change-password')}>
                      Change password
                    </button>
                    {!security.totpEnabled && !enrollSecret && (
                      <button className="hz-primary hz-primary-inline"
                        onClick={() => void securityAction('totp-enroll')}>
                        Set up two-factor
                      </button>
                    )}
                    {enrollSecret && (
                      <button className="hz-primary hz-primary-inline"
                        onClick={() => void securityAction('totp-confirm')}>
                        Confirm two-factor
                      </button>
                    )}
                    {security.totpEnabled && (
                      <button className="hz-primary hz-primary-inline"
                        onClick={() => void securityAction('totp-disable')}>
                        Turn off two-factor
                      </button>
                    )}
                  </div>
                  <div className="hz-health-row">
                    <span>Signed-in devices</span>
                    <span className="hz-muted">
                      {sessions
                        ? `${sessions.sessions.length} active session(s)`
                        : 'Loading…'}
                    </span>
                  </div>
                  {sessions?.legacyCurrent && (
                    <p className="hz-muted">
                      This device signed in before session tracking; signing
                      out other devices will also retire that older sign-in.
                    </p>
                  )}
                  {(sessions?.sessions || []).map((record: any) => (
                    <div className="hz-health-row" key={record.id}>
                      <span>
                        {record.current ? 'This device' : 'Device'}
                        {' · '}
                        <span className="hz-muted">
                          {record.authMethod === 'novagate' ? 'NovaGate' : 'Password'}
                          {record.ip ? ` · ${record.ip}` : ''}
                          {' · since '}
                          {new Date(record.createdAt).toLocaleString()}
                        </span>
                      </span>
                      {!record.current && (
                        <button className="hz-link"
                          onClick={() => void securityAction(`revoke-session:${record.id}`)}>
                          Sign out
                        </button>
                      )}
                    </div>
                  ))}
                  {sessions && sessions.sessions.some((record: any) => !record.current) && (
                    <div className="hz-security-actions">
                      <button className="hz-primary hz-primary-inline"
                        onClick={() => void securityAction('revoke-others')}>
                        Sign out other devices
                      </button>
                    </div>
                  )}
                </>
              ) : <p className="hz-muted">Loading…</p>}
            </div>
            <div className="hz-panel">
              <h2><FileText size={17} /> Terms &amp; Conditions</h2>
              {terms ? (
                <>
                  <pre className="hz-terms">{terms.body}</pre>
                  {home.termsAccepted
                    ? <p className="hz-muted"><ShieldCheck size={15} /> Accepted (version {terms.version})</p>
                    : <button className="hz-primary hz-primary-inline" onClick={() => void acceptTerms()}>
                        Accept version {terms.version}
                      </button>}
                </>
              ) : <p className="hz-muted">Loading…</p>}
            </div>
            {notice && <p className="hz-notice" role="status">{notice}</p>}
          </section>
        ) : (
          <>
            <h1 className="hz-title">{greeting()}, {firstName}</h1>
            <p className="hz-tagline">{home.tagline}</p>

            <div className="hz-tabs" role="tablist" aria-label="Horizon sections">
              {(['apps', 'activity', 'health'] as const).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t}
                  className={tab === t ? 'hz-tab hz-tab-active' : 'hz-tab'}
                  onClick={() => setTab(t)}>
                  {t === 'apps' ? 'Apps' : t === 'activity' ? 'Activity' : 'Health'}
                </button>
              ))}
            </div>

            {notice && <p className="hz-notice" role="status">{notice}</p>}

            {tab === 'apps' && (
              <section className="hz-home-layout" aria-label="Apps">
               <div className="hz-grid">
                {visibleTiles.map((tile) => {
                  const Icon = TILE_ICONS[tile.kind] || LayoutGrid;
                  return (
                    <button key={tile.kind} className="hz-tile" onClick={() => void launch(tile)}>
                      <span className={`hz-tile-icon hz-tile-icon-${tile.kind}`}><Icon size={26} /></span>
                      <span className="hz-tile-text">
                        <span className="hz-tile-name">{tile.name}</span>
                        <span className="hz-tile-detail">
                          <span className={`hz-status-dot hz-status-${tile.status}`} aria-hidden="true" />
                          {tile.detail}
                          {typeof tile.attention === 'number' && tile.attention > 0
                            ? ` · ${tile.attention} needing attention` : ''}
                          {tile.history && tile.history.checks >= 2
                            && typeof tile.history.uptimePct === 'number'
                            ? ` · ${tile.history.uptimePct}% up (${tile.history.checks} checks)` : ''}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {visibleTiles.length === 0 && (
                  <p className="hz-muted">No apps match “{search}”.</p>
                )}
               </div>

               <div className="hz-panels">
                <aside className="hz-panel hz-panel-attention">
                  <div className="hz-panel-head">
                    <h2>Needs attention</h2>
                  </div>
                  {home.needsAttention.length === 0
                    ? <p className="hz-muted">Nothing needs attention right now.</p>
                    : <div className="hz-attention-list">{home.needsAttention.map((item, i) => (
                      <div key={i} className="hz-attention-item">
                        <span className={`hz-attention-dot hz-attention-${item.severity}`} aria-hidden="true" />
                        <span>
                          <strong>{item.title}</strong>
                          <span className="hz-muted">{item.detail}</span>
                        </span>
                      </div>
                    ))}</div>}
                </aside>

                <aside className="hz-panel hz-panel-health">
                  <div className="hz-panel-head">
                    <h2>Suite health</h2>
                    <button className="hz-link" onClick={() => setTab('health')}>View Report</button>
                  </div>
                  {home.suiteHealth.map((row) => (
                    <div key={row.label} className="hz-health-row">
                      <span>{row.label}</span>
                      <span className="hz-muted">{row.value}</span>
                    </div>
                  ))}
                </aside>

                <aside className="hz-panel hz-panel-infra">
                  <h2><Server size={17} /> {home.infrastructure.label}</h2>
                  <p className="hz-muted">{home.infrastructure.detail}</p>
                  {home.infrastructure.summary && (
                    <p className="hz-muted">
                      {home.infrastructure.summary.hostsOnline ?? '—'} of {home.infrastructure.summary.hosts ?? '—'} hosts online
                      {' · '}{home.infrastructure.summary.vms ?? '—'} VMs
                      {' · '}{home.infrastructure.summary.containers ?? '—'} containers
                      {' · '}{home.infrastructure.summary.networks ?? '—'} networks
                    </p>
                  )}
                </aside>
               </div>
              </section>
            )}

            {tab === 'activity' && (
              <section className="hz-panel hz-wide">
                <h2>Recent activity</h2>
                {activityLoading
                  ? <p className="hz-muted">Loading activity…</p>
                  : activity.length === 0
                  ? <p className="hz-muted">No activity recorded yet.</p>
                  : activity.slice(0, 25).map((event, i) => (
                    <div key={i} className="hz-health-row">
                      <span>{event.action || event.type || 'Event'}</span>
                      <span className="hz-muted">{event.resource || ''} {event.created_at ? `· ${new Date(event.created_at).toLocaleString()}` : ''}</span>
                    </div>
                  ))}
              </section>
            )}

            {tab === 'health' && (
              <section className="hz-panel hz-wide">
                <h2>Suite health report</h2>
                {home.suiteHealth.map((row) => (
                  <div key={row.label} className="hz-health-row">
                    <span>{row.label}</span><span className="hz-muted">{row.value}</span>
                  </div>
                ))}
                {home.tiles.map((tile) => (
                  <div key={tile.kind} className="hz-health-row">
                    <span>{tile.name}</span>
                    <span className="hz-muted">
                      {tile.status}
                      {typeof tile.latencyMs === 'number' ? ` · ${tile.latencyMs} ms` : ''}
                      {tile.appVersion ? ` · v${tile.appVersion}` : ''}
                      {tile.ssoConfigured ? ' · SSO launch' : ''}
                      {typeof tile.attention === 'number' ? ` · ${tile.attention} needing attention` : ''}
                      {tile.metrics ? ` · ${Object.entries(tile.metrics).map(([k, v]) => `${k}: ${v}`).join(' · ')}` : ''}
                      {tile.history && tile.history.checks >= 2
                        && typeof tile.history.uptimePct === 'number'
                        ? ` · ${tile.history.uptimePct}% up over ${tile.history.checks} recorded checks` : ''}
                      {tile.history && tile.history.consecutiveFailures > 0
                        ? ` · ${tile.history.consecutiveFailures} failed check(s) in a row` : ''}
                    </span>
                  </div>
                ))}
                {novagate && (
                  <>
                    <div className="hz-health-row"><span>NovaGate SAML</span>
                      <span className="hz-muted">{novagate.saml?.state} · {novagate.saml?.registeredServiceProviders} SPs</span></div>
                    <div className="hz-health-row"><span>NovaGate LDAP</span>
                      <span className="hz-muted">{novagate.ldap?.state}{novagate.ldap?.port ? ` · port ${novagate.ldap.port}` : ''}</span></div>
                    <div className="hz-health-row"><span>Replication</span>
                      <span className="hz-muted">{novagate.replication?.peers} peers · {novagate.replication?.journalChanges} journaled changes</span></div>
                    <div className="hz-health-row"><span>Graph service</span>
                      <span className="hz-muted">{novagate.graphService?.instances} instances</span></div>
                  </>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
