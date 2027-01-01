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
  Bell, CalendarDays, ChevronDown, Eye, EyeOff, FileText, FolderOpen, HardDrive, Headphones,
  Home, LogOut, Mail, MonitorSmartphone, Network, PanelLeft, Plug, Search, Server, Settings,
  ShieldCheck, Trash2, UserRound, Users, LayoutGrid, Menu, X,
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
  workspaces?: Array<any>;
  activeWorkspaceId?: string | null;
  preferences?: any;
  disabledApps?: Array<{ kind: string; name: string }>;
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
  const [tab, setTab] = useState<'apps' | 'activity' | 'health' | 'calendar' | 'integrations'>('apps');
  const [view, setView] = useState<'home' | 'settings'>('home');
  const [search, setSearch] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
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
  const [enrollQr, setEnrollQr] = useState('');
  const [openMenu, setOpenMenu] = useState<'workspace' | 'profile' | null>(null);
  const [integrations, setIntegrations] = useState<any>(null);
  const [calendar, setCalendar] = useState<any>(null);
  const [calTitle, setCalTitle] = useState('');
  const [calStart, setCalStart] = useState('');
  const [calEnd, setCalEnd] = useState('');
  const [calNotes, setCalNotes] = useState('');
  const [editEventId, setEditEventId] = useState('');
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [newWorkspaceDesc, setNewWorkspaceDesc] = useState('');
  const [editWorkspaceId, setEditWorkspaceId] = useState('');
  const [profileName, setProfileName] = useState('');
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
  const [templateKey, setTemplateKey] = useState('forgot_password');
  const [templateDraft, setTemplateDraft] = useState<any>(null);
  const [templatePreview, setTemplatePreview] = useState<any>(null);
  const [discoverEmail, setDiscoverEmail] = useState('');
  const [discovery, setDiscovery] = useState<any>(null);

  const loadHome = useCallback(async () => {
    const res = await fetch('/api/horizon/home');
    if (res.status === 401) { setAuthState('anonymous'); return; }
    if (!res.ok) { setNotice('Nova Horizon could not load your workspace.'); setAuthState('anonymous'); return; }
    const data = await res.json();
    setHome(data);
    setProfileName(data.user?.displayName || '');
    if (data.preferences?.landingTab) setTab(data.preferences.landingTab);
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
    if (authState !== 'ready') return;
    if (tab === 'integrations') {
      fetch('/api/horizon/integrations').then(async (r) => {
        if (r.ok) setIntegrations(await r.json());
      }).catch(() => undefined);
    }
    if (tab === 'calendar') {
      fetch('/api/horizon/calendar').then(async (r) => {
        if (r.ok) setCalendar(await r.json());
      }).catch(() => undefined);
    }
  }, [tab, authState, home?.activeWorkspaceId]);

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
        setEnrollQr(data.qrSvg || '');
        setNotice('Scan the QR code with your authenticator app, then confirm with a code.');
      } else if (action === 'totp-confirm') {
        await authPost('/api/auth/totp/confirm', { code: totpCode });
        setEnrollSecret(''); setEnrollQr('');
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
      } else if (action === 'export-people') {
        const res = await fetch('/api/horizon/admin/users.csv');
        if (!res.ok) throw new Error('People export failed. Please try again.');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'nova-horizon-people.csv'; a.click();
        URL.revokeObjectURL(url);
        setNotice('People CSV downloaded.');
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
      } else if (action === 'mail-discover') {
        const data = await adminRequest('/api/horizon/admin/mail/discover', 'POST', { email: discoverEmail });
        setDiscovery(data);
        setNotice('Discovery finished. Review each result — discovered, provider preset, or guessed — then Apply, enter the password yourself, save, and send a test email.');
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
      } else if (action === 'create-workspace') {
        await adminRequest('/api/horizon/admin/workspaces', 'POST',
          { name: newWorkspaceName, description: newWorkspaceDesc });
        setNewWorkspaceName(''); setNewWorkspaceDesc('');
        setNotice('Workspace created. Choose its members and app access below.');
        await reloadAdminConfig(); await loadHome();
      } else if (action === 'update-workspace' && target) {
        await adminRequest(`/api/horizon/admin/workspaces/${target.id}`, 'PUT', target.patch);
        setNotice('Workspace saved. App access applies immediately.');
        await reloadAdminConfig(); await loadHome();
      } else if (action === 'delete-workspace' && target) {
        await adminRequest(`/api/horizon/admin/workspaces/${target.id}`, 'DELETE', {});
        setNotice(`Workspace ${target.name} deleted.`);
        await reloadAdminConfig(); await loadHome();
      } else if (action === 'test-integration' && target) {
        const data = await adminRequest(`/api/horizon/admin/apps/${target}/test`, 'POST', {});
        setNotice(`Connection test: ${data.integration.name} is ${data.integration.status}. ${data.integration.detail}`);
        const res = await fetch('/api/horizon/integrations');
        if (res.ok) setIntegrations(await res.json());
      } else if (action === 'toggle-role' && target) {
        const nextRole = target.role === 'admin' ? 'member' : 'admin';
        await adminRequest(`/api/horizon/admin/users/${target.id}/role`, 'POST',
          { role: nextRole });
        setNotice(`${target.email} is now ${nextRole === 'admin' ? 'an administrator' : 'a member'} and has been signed out.`);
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

  const preferences = home?.preferences || {};
  const sidebarCollapsed = Boolean(preferences.sidebarCollapsed);
  const savePreferences = async (patch: any) => {
    const res = await fetch('/api/horizon/preferences', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await res.json();
      setHome((prev: any) => (prev ? { ...prev, preferences: data.preferences } : prev));
    }
  };
  const switchWorkspace = async (workspaceId: string) => {
    setOpenMenu(null);
    const res = await fetch('/api/horizon/workspaces/active', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNotice(data.error || 'Could not switch workspace.'); return; }
    setIntegrations(null); setCalendar(null);
    await loadHome();
    setView('home'); setTab('apps');
  };
  const signOut = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setHome(null); setAuthState('anonymous'); setOpenMenu(null);
  };
  const saveProfile = async () => {
    try {
      const data = await adminRequest('/api/auth/profile', 'PUT', { displayName: profileName });
      setHome((prev: any) => (prev ? { ...prev, user: { ...prev.user, ...data.user } } : prev));
      setNotice('Profile saved.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Profile could not be saved.');
    }
  };
  const localInput = (iso: string) => {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const startEditEvent = (event: any) => {
    setEditEventId(event.id); setCalTitle(event.title || '');
    setCalStart(localInput(event.start)); setCalEnd(localInput(event.end));
    setCalNotes(event.notes || '');
  };
  const cancelEditEvent = () => {
    setEditEventId(''); setCalTitle(''); setCalStart(''); setCalEnd(''); setCalNotes('');
  };
  const createEvent = async () => {
    try {
      const payload = {
        title: calTitle, start: calStart ? new Date(calStart).toISOString() : '',
        end: calEnd ? new Date(calEnd).toISOString() : undefined, notes: calNotes,
      };
      if (editEventId) {
        await adminRequest(`/api/horizon/calendar/events/${editEventId}`, 'PATCH', payload);
      } else {
        await adminRequest('/api/horizon/calendar/events', 'POST', payload);
      }
      const wasEditing = Boolean(editEventId);
      cancelEditEvent();
      const res = await fetch('/api/horizon/calendar');
      if (res.ok) setCalendar(await res.json());
      setNotice(wasEditing ? 'Event updated.' : 'Event added to this workspace calendar.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Event could not be saved.');
    }
  };
  const deleteEvent = async (id: string) => {
    const res = await fetch(`/api/horizon/calendar/events/${id}`, { method: 'DELETE' });
    if (res.ok) {
      const next = await fetch('/api/horizon/calendar');
      if (next.ok) setCalendar(await next.json());
    } else {
      const data = await res.json().catch(() => ({}));
      setNotice(data.error || 'Event could not be deleted.');
    }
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

  const editWorkspace = (adminConfig?.workspaces || [])
    .find((w: any) => w.id === editWorkspaceId)
    || (adminConfig?.workspaces || []).find((w: any) => w.id === home.activeWorkspaceId)
    || (adminConfig?.workspaces || [])[0];
  return (
    <div className={`hz-shell${preferences.density === 'compact' ? ' hz-compact' : ''}${preferences.reduceMotion ? ' hz-reduce-motion' : ''}`}
      data-theme={preferences.theme || 'system'}>
      <>{mobileNavOpen && <button type="button" className="hz-drawer-overlay" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`hz-sidebar${sidebarCollapsed ? ' hz-sidebar-collapsed' : ''}${mobileNavOpen ? ' hz-sidebar-open' : ''}`} aria-label="Nova Horizon navigation">
        <div className="hz-brand">
          <img src={NOVA_HORIZON_LOGO} alt="" className="hz-logo" />
          <span className="hz-wordmark hz-nav-label">Nova <span className="hz-wordmark-accent">Horizon</span></span>
          <button type="button" className="hz-collapse" title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            onClick={() => void savePreferences({ sidebarCollapsed: !sidebarCollapsed })}>
            <PanelLeft size={18} />
          </button>
          <button type="button" className="hz-drawer-close" aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}><X size={20} /></button>
        </div>
        <nav className="hz-nav" aria-label="Nova apps">
          <button className={view === 'home' && tab === 'apps' ? 'hz-nav-item hz-nav-active' : 'hz-nav-item'}
            title="Home" onClick={() => { setView('home'); setTab('apps'); setMobileNavOpen(false); }}>
            <Home size={19} /> <span className="hz-nav-label">Home</span>
          </button>
          <button className={view === 'home' && tab === 'calendar' ? 'hz-nav-item hz-nav-active' : 'hz-nav-item'}
            title="Calendar" onClick={() => { setView('home'); setTab('calendar'); setMobileNavOpen(false); }}>
            <CalendarDays size={19} /> <span className="hz-nav-label">Calendar</span>
          </button>
          <button className={view === 'home' && tab === 'integrations' ? 'hz-nav-item hz-nav-active' : 'hz-nav-item'}
            title="Integrations" onClick={() => { setView('home'); setTab('integrations'); setMobileNavOpen(false); }}>
            <Plug size={19} /> <span className="hz-nav-label">Integrations</span>
          </button>
          {home.tiles.map((tile) => {
            const Icon = TILE_ICONS[tile.kind] || LayoutGrid;
            return (
              <button key={tile.kind} className="hz-nav-item" title={tile.name} onClick={() => { setMobileNavOpen(false); void launch(tile); }}>
                <Icon size={19} /> <span className="hz-nav-label">{tile.name}</span>
              </button>
            );
          })}
        </nav>
        <button className={view === 'settings' ? 'hz-nav-item hz-settings hz-nav-active' : 'hz-nav-item hz-settings'}
          title="Settings" onClick={() => { setView('settings'); setMobileNavOpen(false); }}>
          <Settings size={19} /> <span className="hz-nav-label">Settings</span>
        </button>
      </aside></>

      <main className="hz-main">
        <header className="hz-toolbar">
          <button type="button" className="hz-mobile-menu" aria-label="Open navigation"
            aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen(true)}>
            <Menu size={21} />
          </button>
          <label className="hz-search">
            <Search size={17} />
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search" aria-label="Search apps" />
          </label>
          <div className="hz-toolbar-right">
            <span className="hz-menu-wrap">
              <button type="button" className="hz-workspace" aria-haspopup="menu"
                aria-expanded={openMenu === 'workspace'}
                onClick={() => setOpenMenu(openMenu === 'workspace' ? null : 'workspace')}>
                <span className="hz-workspace-dot" aria-hidden="true" />
                <span className="hz-workspace-name">{home.workspaceName || 'My Workspace'}</span>
                <ChevronDown size={15} />
              </button>
              {openMenu === 'workspace' && (
                <span className="hz-menu" role="menu">
                  {(home.workspaces || []).map((w: any) => (
                    <button key={w.id} type="button" role="menuitem" className="hz-menu-item"
                      onClick={() => void switchWorkspace(w.id)}>
                      {w.id === home.activeWorkspaceId ? '✓ ' : ''}{w.name}
                      <span className="hz-muted"> · {w.memberCount} member(s)</span>
                    </button>
                  ))}
                  {home.user.role === 'admin' && (
                    <button type="button" role="menuitem" className="hz-menu-item"
                      onClick={() => { setOpenMenu(null); setView('settings'); }}>
                      + Create / manage workspaces
                    </button>
                  )}
                </span>
              )}
            </span>
            <button type="button" className="hz-icon-button" title="Calendar" aria-label="Open calendar"
              onClick={() => { setView('home'); setTab('calendar'); setOpenMenu(null); }}>
              <CalendarDays size={18} />
            </button>
            <button type="button" className="hz-icon-button"
              title="Needs attention" aria-label={`${home.needsAttention.length} items need attention`}
              onClick={() => { setView('home'); setTab('apps'); setOpenMenu(null);
                setNotice(home.needsAttention.length
                  ? `${home.needsAttention.length} item(s) need attention — see the Needs attention panel.`
                  : 'Nothing needs attention right now.'); }}>
              <Bell size={18} />
              {home.needsAttention.length > 0 && <span className="hz-badge" aria-hidden="true" />}
            </button>
            <span className="hz-menu-wrap">
              <button type="button" className="hz-avatar" aria-haspopup="menu"
                aria-expanded={openMenu === 'profile'} aria-label={`Profile: ${home.user.displayName}`}
                onClick={() => setOpenMenu(openMenu === 'profile' ? null : 'profile')}>
                {initial}
              </button>
              {openMenu === 'profile' && (
                <span className="hz-menu hz-menu-right" role="menu">
                  <span className="hz-menu-head">
                    <strong>{home.user.displayName}</strong>
                    <span className="hz-muted">{home.user.email} · {home.user.role}</span>
                  </span>
                  <button type="button" role="menuitem" className="hz-menu-item"
                    onClick={() => { setOpenMenu(null); setView('settings'); }}>
                    <UserRound size={16} /> Profile &amp; preferences
                  </button>
                  <button type="button" role="menuitem" className="hz-menu-item"
                    onClick={() => { setOpenMenu(null); setView('settings'); }}>
                    <Settings size={16} /> Settings
                  </button>
                  <button type="button" role="menuitem" className="hz-menu-item"
                    onClick={() => void signOut()}>
                    <LogOut size={16} /> Sign out
                  </button>
                </span>
              )}
            </span>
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
                  <label className="hz-field">
                    <span>Auto-discover from email address</span>
                    <input value={discoverEmail} placeholder="e.g. contact@cyverax.com" autoComplete="off"
                      onChange={(e) => setDiscoverEmail(e.target.value)} />
                  </label>
                  <div className="hz-security-actions">
                    <button className="hz-primary hz-primary-inline"
                      onClick={() => void adminAction('mail-discover')}>Discover mail settings</button>
                  </div>
                  {discovery && (
                    <div>
                      {(discovery.notes || []).map((n: string) => <p className="hz-muted" key={n}>{n}</p>)}
                      {!!discovery.mx?.length && <p className="hz-muted">MX: {discovery.mx.map((r: any) => `${r.exchange} (${r.priority})`).join(', ')}</p>}
                      {(discovery.candidates || []).map((c: any, i: number) => (
                        <p className="hz-muted" key={i}>
                          <strong>{String(c.protocol).toUpperCase()}</strong> {c.host}:{c.port} ({c.encryption})
                          {' — '}{c.confidence} via {c.source}. {c.detail}{' '}
                          {c.protocol === 'smtp' && (
                            <button className="hz-link" onClick={() => {
                              setSmtpInput((prev: any) => ({ ...prev, host: c.host, port: c.port, encryption: c.encryption, username: c.username, fromEmail: prev.fromEmail || discovery.email }));
                              setNotice('Discovery result applied to the fields below. Enter the password yourself, save, then send a test email to verify.');
                            }}>Apply</button>)}
                        </p>
                      ))}
                      <p className="hz-muted">IMAP/POP3 results are shown for reference (NovaMail/client setup); SMTP Apply fills the fields below. Manual fields always remain editable.</p>
                    </div>
                  )}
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
                        onChange={(e) => setSmtpInput((prev: any) => ({ ...prev, [field]: field === 'port' ? Number(e.target.value) : e.target.value }))} />
                    </label>
                  ))}
                  <label className="hz-field">
                    <span>Encryption</span>
                    <select value={smtpInput.encryption}
                      onChange={(e) => setSmtpInput((prev: any) => ({ ...prev, encryption: e.target.value }))}>
                      <option value="starttls">STARTTLS (usually port 587)</option>
                      <option value="ssl">SSL / implicit TLS (usually port 465)</option>
                      <option value="none">None (plain, usually port 25)</option>
                    </select>
                  </label>
                  <label className="hz-field">
                    <span>SMTP password {adminConfig.mail?.passwordSet ? '(saved — leave blank to keep)' : ''}</span>
                    <input type="password" value={smtpInput.password} autoComplete="new-password"
                      placeholder={adminConfig.mail?.passwordSet ? '•••••••• (saved)' : 'Enter mailbox password'}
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
                  <button className="hz-link"
                    onClick={() => void adminAction('export-people')}>
                    Download people CSV
                  </button>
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
                            onClick={() => void adminAction('toggle-role', person)}>
                            {person.role === 'admin' ? 'Make member' : 'Make admin'}
                          </button>
                        )}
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
              <h2><UserRound size={17} /> Profile &amp; preferences</h2>
              <label className="hz-field"><span>Your name</span>
                <input value={profileName} autoComplete="name"
                  onChange={(e) => setProfileName(e.target.value)} /></label>
              <p className="hz-muted">{home.user.email} · {home.user.role}
                {home.workspaceName ? ` · ${home.workspaceName}` : ''}</p>
              <div className="hz-security-actions">
                <button className="hz-primary hz-primary-inline" onClick={() => void saveProfile()}>
                  Save profile
                </button>
              </div>
              <label className="hz-field"><span>Appearance</span>
                <select value={preferences.theme || 'system'}
                  onChange={(e) => void savePreferences({ theme: e.target.value })}>
                  <option value="system">System (light/dark automatically)</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select></label>
              <label className="hz-field"><span>Density</span>
                <select value={preferences.density || 'comfortable'}
                  onChange={(e) => void savePreferences({ density: e.target.value })}>
                  <option value="comfortable">Comfortable</option>
                  <option value="compact">Compact</option>
                </select></label>
              <label className="hz-field"><span>Open on sign-in</span>
                <select value={preferences.landingTab || 'apps'}
                  onChange={(e) => void savePreferences({ landingTab: e.target.value })}>
                  <option value="apps">Apps</option>
                  <option value="activity">Activity</option>
                  <option value="health">Health</option>
                  <option value="calendar">Calendar</option>
                  <option value="integrations">Integrations</option>
                </select></label>
              <label className="hz-field"><span>Timezone (e.g. America/New_York, blank = device)</span>
                <input defaultValue={preferences.timezone || ''} autoComplete="off"
                  onBlur={(e) => void savePreferences({ timezone: e.target.value })} /></label>
              <label className="hz-check">
                <input type="checkbox" checked={sidebarCollapsed}
                  onChange={(e) => void savePreferences({ sidebarCollapsed: e.target.checked })} />
                Collapse sidebar
              </label>
              <label className="hz-check">
                <input type="checkbox" checked={Boolean(preferences.reduceMotion)}
                  onChange={(e) => void savePreferences({ reduceMotion: e.target.checked })} />
                Reduce motion
              </label>
            </div>
            {adminConfig && (
              <div className="hz-panel">
                <h2><Users size={17} /> Workspaces &amp; app access</h2>
                <p className="hz-muted">
                  Create workspaces, choose who belongs, and turn each Nova
                  app on or off for the whole workspace or for one person.
                  A per-person setting wins over the workspace setting, and
                  turned-off apps disappear from that person's launcher and
                  cannot be launched.
                </p>
                <label className="hz-field"><span>New workspace name</span>
                  <input value={newWorkspaceName} placeholder="e.g. Client — Acme"
                    onChange={(e) => setNewWorkspaceName(e.target.value)} /></label>
                <label className="hz-field"><span>Description (optional)</span>
                  <input value={newWorkspaceDesc}
                    onChange={(e) => setNewWorkspaceDesc(e.target.value)} /></label>
                <div className="hz-security-actions">
                  <button className="hz-primary hz-primary-inline"
                    onClick={() => void adminAction('create-workspace')}>
                    Create workspace
                  </button>
                </div>
                <label className="hz-field"><span>Edit workspace</span>
                  <select value={editWorkspace?.id || ''}
                    onChange={(e) => setEditWorkspaceId(e.target.value)}>
                    {(adminConfig.workspaces || []).map((w: any) => (
                      <option key={w.id} value={w.id}>{w.name} ({w.memberCount} member(s))</option>
                    ))}
                  </select></label>
                {editWorkspace && (
                  <>
                    <label className="hz-field"><span>Workspace name</span>
                      <input defaultValue={editWorkspace.name} key={`name-${editWorkspace.id}`}
                        onBlur={(e) => {
                          if (e.target.value.trim() && e.target.value !== editWorkspace.name) {
                            void adminAction('update-workspace',
                              { id: editWorkspace.id, patch: { name: e.target.value } });
                          }
                        }} /></label>
                    <h3>Members</h3>
                    {(adminConfig.users || []).map((person: any) => (
                      <label className="hz-check" key={person.id}>
                        <input type="checkbox"
                          checked={editWorkspace.memberIds.includes(person.id)}
                          disabled={person.id === home.user.id}
                          onChange={(e) => {
                            const memberIds = e.target.checked
                              ? [...editWorkspace.memberIds, person.id]
                              : editWorkspace.memberIds.filter((id: string) => id !== person.id);
                            void adminAction('update-workspace',
                              { id: editWorkspace.id, patch: { memberIds } });
                          }} />
                        {person.displayName} · {person.email} ({person.role})
                      </label>
                    ))}
                    <h3>Apps in this workspace</h3>
                    {(adminConfig.apps || []).map((app: any) => (
                      <label className="hz-check" key={app.kind}>
                        <input type="checkbox"
                          checked={editWorkspace.appAccess?.[app.kind] !== false}
                          onChange={(e) => void adminAction('update-workspace', {
                            id: editWorkspace.id,
                            patch: { appAccess: { ...editWorkspace.appAccess, [app.kind]: e.target.checked } },
                          })} />
                        {app.name}
                      </label>
                    ))}
                    <h3>Per-person app access (overrides workspace)</h3>
                    {(adminConfig.users || []).map((person: any) => (
                      <div key={person.id} className="hz-access-row">
                        <strong>{person.displayName}</strong>
                        {(adminConfig.apps || []).map((app: any) => {
                          const override = editWorkspace.userAppAccess?.[person.id]?.[app.kind];
                          return (
                            <label key={app.kind} className="hz-access-cell">
                              <span>{app.name}</span>
                              <select value={override === undefined ? 'workspace' : override ? 'on' : 'off'}
                                onChange={(e) => {
                                  const userAppAccess = { ...(editWorkspace.userAppAccess || {}) };
                                  const mine = { ...(userAppAccess[person.id] || {}) };
                                  if (e.target.value === 'workspace') delete mine[app.kind];
                                  else mine[app.kind] = e.target.value === 'on';
                                  userAppAccess[person.id] = mine;
                                  void adminAction('update-workspace',
                                    { id: editWorkspace.id, patch: { userAppAccess } });
                                }}>
                                <option value="workspace">Workspace</option>
                                <option value="on">On</option>
                                <option value="off">Off</option>
                              </select>
                            </label>
                          );
                        })}
                      </div>
                    ))}
                    {(adminConfig.workspaces || []).length > 1 && (
                      <div className="hz-security-actions">
                        <button className="hz-link"
                          onClick={() => void adminAction('delete-workspace', editWorkspace)}>
                          <Trash2 size={15} /> Delete this workspace
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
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
                    <div className="hz-qr">
                      {enrollQr && (
                        <img alt="Two-factor QR code — scan with your authenticator app"
                          src={`data:image/svg+xml;utf8,${encodeURIComponent(enrollQr)}`} />
                      )}
                      <p className="hz-muted">
                        Scan the QR code with your authenticator app, then enter
                        the 6-digit code below. Manual backup secret:{' '}
                        <strong>{enrollSecret}</strong>
                      </p>
                    </div>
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
              {(['apps', 'activity', 'health', 'calendar', 'integrations'] as const).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t}
                  className={tab === t ? 'hz-tab hz-tab-active' : 'hz-tab'}
                  onClick={() => setTab(t)}>
                  {t === 'apps' ? 'Apps' : t === 'activity' ? 'Activity'
                    : t === 'health' ? 'Health' : t === 'calendar' ? 'Calendar' : 'Integrations'}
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
                    <button key={tile.kind} className="hz-tile" onClick={() => { setMobileNavOpen(false); void launch(tile); }}>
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

            {tab === 'calendar' && (
              <section className="hz-panel hz-wide" aria-label="Calendar">
                <h2><CalendarDays size={18} /> Calendar — {home.workspaceName || 'My Workspace'}</h2>
                <p className="hz-muted">
                  Events belong to the active workspace; switch workspaces at
                  the top to see another calendar.
                </p>
                {!calendar
                  ? <p className="hz-muted">Loading calendar…</p>
                  : calendar.events.length === 0
                    ? <p className="hz-muted">{calendar.note}</p>
                    : calendar.events.map((event: any) => (
                      <div key={event.id} className="hz-health-row">
                        <span>
                          <strong>{event.title}</strong>
                          <span className="hz-muted">
                            {' · '}{new Date(event.start).toLocaleString(
                              undefined, preferences.timezone ? { timeZone: preferences.timezone } : undefined)}
                            {' – '}{new Date(event.end).toLocaleTimeString(
                              undefined, preferences.timezone ? { timeZone: preferences.timezone } : undefined)}
                            {event.createdByName ? ` · ${event.createdByName}` : ''}
                            {event.notes ? ` · ${event.notes}` : ''}
                          </span>
                        </span>
                        {(home.user.role === 'admin' || event.createdBy === home.user.id) && (
                          <span>
                            <button className="hz-link" onClick={() => startEditEvent(event)}>
                              Edit
                            </button>{' '}
                            <button className="hz-link" onClick={() => void deleteEvent(event.id)}>
                              Delete
                            </button>
                          </span>
                        )}
                      </div>
                    ))}
                <h3>{editEventId ? 'Edit event' : 'Add event'}</h3>
                <label className="hz-field"><span>Title</span>
                  <input value={calTitle} onChange={(e) => setCalTitle(e.target.value)} /></label>
                <label className="hz-field"><span>Starts</span>
                  <input type="datetime-local" value={calStart}
                    onChange={(e) => setCalStart(e.target.value)} /></label>
                <label className="hz-field"><span>Ends (optional, default 1 hour)</span>
                  <input type="datetime-local" value={calEnd}
                    onChange={(e) => setCalEnd(e.target.value)} /></label>
                <label className="hz-field"><span>Notes (optional)</span>
                  <input value={calNotes} onChange={(e) => setCalNotes(e.target.value)} /></label>
                <div className="hz-security-actions">
                  <button className="hz-primary hz-primary-inline" onClick={() => void createEvent()}>
                    {editEventId ? 'Save event' : 'Add event'}
                  </button>
                  {editEventId && (
                    <button className="hz-link" onClick={cancelEditEvent}>Cancel edit</button>
                  )}
                </div>
              </section>
            )}

            {tab === 'integrations' && (
              <section aria-label="Integrations">
                {!integrations
                  ? <div className="hz-panel hz-wide"><p className="hz-muted">Loading integrations…</p></div>
                  : (
                    <>
                      <div className="hz-integration-grid">
                        {integrations.integrations.map((item: any) => {
                          const Icon = TILE_ICONS[item.kind] || LayoutGrid;
                          return (
                            <div key={item.kind} className="hz-panel hz-integration">
                              <h2><span className={`hz-tile-icon hz-tile-icon-${item.kind}`}><Icon size={20} /></span>
                                {item.name}</h2>
                              <p className="hz-muted">
                                <span className={`hz-status-dot hz-status-${item.status}`} aria-hidden="true" />
                                {' '}{item.status} · {item.detail}
                              </p>
                              <p className="hz-muted">
                                {item.enabled ? 'Enabled' : 'Turned off'} in {integrations.workspaceName || 'this workspace'}
                                {item.ssoConfigured ? ' · SSO launch' : ' · direct launch'}
                                {typeof item.latencyMs === 'number' ? ` · ${item.latencyMs} ms` : ''}
                                {item.appVersion ? ` · v${item.appVersion}` : ''}
                                {item.history?.checks >= 2 && typeof item.history.uptimePct === 'number'
                                  ? ` · ${item.history.uptimePct}% up (${item.history.checks} checks)` : ''}
                              </p>
                              <p className="hz-muted">{item.nextStep}</p>
                              <div className="hz-security-actions">
                                {item.enabled && item.launchable && (
                                  <button className="hz-primary hz-primary-inline"
                                    onClick={() => void launch(item)}>Open</button>
                                )}
                                {home.user.role === 'admin' && (
                                  <button className="hz-link"
                                    onClick={() => void adminAction('test-integration', item.kind)}>
                                    Test connection
                                  </button>
                                )}
                                {home.user.role === 'admin' && (
                                  <button className="hz-link" onClick={() => setView('settings')}>
                                    Configure
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="hz-panel hz-wide" style={{ marginTop: 22 }}>
                        <h2>Platform</h2>
                        {integrations.platform.map((item: any) => (
                          <div key={item.kind} className="hz-health-row">
                            <span>{item.name}</span>
                            <span className="hz-muted">{item.status} · {item.detail}</span>
                          </div>
                        ))}
                        <p className="hz-muted">
                          Eye of Horus protects the suite; HorusSupport is
                          ticketing. Configure addresses, SSO launch paths,
                          status paths, mail, workspaces, and per-person app
                          access in Settings.
                        </p>
                      </div>
                    </>
                  )}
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
      <nav className="hz-bottom-nav" aria-label="Mobile">
        <button type="button" className={view === 'home' && tab === 'apps' ? 'hz-bottom-item hz-bottom-active' : 'hz-bottom-item'}
          onClick={() => { setView('home'); setTab('apps'); setMobileNavOpen(false); }}>
          <Home size={21} /><span>Home</span>
        </button>
        <button type="button" className={view === 'home' && tab === 'calendar' ? 'hz-bottom-item hz-bottom-active' : 'hz-bottom-item'}
          onClick={() => { setView('home'); setTab('calendar'); setMobileNavOpen(false); }}>
          <CalendarDays size={21} /><span>Calendar</span>
        </button>
        <button type="button" className={view === 'home' && tab === 'integrations' ? 'hz-bottom-item hz-bottom-active' : 'hz-bottom-item'}
          onClick={() => { setView('home'); setTab('integrations'); setMobileNavOpen(false); }}>
          <Plug size={21} /><span>Apps</span>
        </button>
        <button type="button" className={view === 'settings' ? 'hz-bottom-item hz-bottom-active' : 'hz-bottom-item'}
          onClick={() => { setView('settings'); setMobileNavOpen(false); }}>
          <Settings size={21} /><span>Settings</span>
        </button>
        <button type="button" className="hz-bottom-item" aria-label="Open all navigation"
          aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen(true)}>
          <Menu size={21} /><span>Menu</span>
        </button>
      </nav>
    </div>
  );
}
