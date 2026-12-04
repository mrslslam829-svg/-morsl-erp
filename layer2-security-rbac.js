(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER2_SECURITY_V1';

  const PERMISSION_MAP = {
    system_admin: ['*'],
    admin: ['*'],
    accountant: [
      'sales.create', 'purch.create', 'inv.manage', 'gl.create',
      'hr.manage', 'projects.manage', 'workflows.manage',
      'data.export', 'sync.run', 'api.manage', 'reports.view', 'audit.view',
      'periods.manage', 'returns.create'
    ],
    sales_rep: ['sales.create', 'reports.view', 'returns.create'],
    read_only: ['reports.view']
  };

  const resolveOrg = (orgId) => {
    return orgId
      || global.GC_ERP?.getTenantContext?.()?.organization_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.org_id
      || 'default-org';
  };

  const nowTime = () => new Date().toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });

  const defaultState = () => ({
    session: {
      authenticated: true,
      username: 'admin',
      role: 'system_admin',
      loginAt: nowTime()
    },
    users: [
      { username: 'admin', role: 'system_admin', active: true },
      { username: 'accountant1', role: 'accountant', active: true },
      { username: 'sales1', role: 'sales_rep', active: true },
      { username: 'viewer1', role: 'read_only', active: true }
    ],
    audit: [
      {
        time: nowTime(),
        user: 'admin',
        role: 'system_admin',
        action: 'security_init',
        details: 'تهيئة طبقة الأمان والصلاحيات (RBAC)',
        organization_id: 'default-org'
      }
    ]
  });

  const loadState = () => {
    try {
      const raw = global.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        session: { ...base.session, ...(parsed?.session || {}) },
        users: Array.isArray(parsed?.users) && parsed.users.length ? parsed.users : base.users,
        audit: Array.isArray(parsed?.audit) ? parsed.audit : base.audit
      };
    } catch (_) {
      return defaultState();
    }
  };

  const saveState = (state) => {
    try {
      global.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
    return state;
  };

  const appendAudit = (action, details, orgId) => {
    const state = loadState();
    const actor = state.session || {};
    state.audit.unshift({
      time: nowTime(),
      user: actor.username || 'guest',
      role: actor.role || 'read_only',
      action,
      details,
      organization_id: resolveOrg(orgId)
    });
    if (state.audit.length > 150) state.audit.length = 150;
    saveState(state);
    return state.audit[0];
  };

  const getActor = () => {
    const state = loadState();
    return { ...state.session };
  };

  const login = (username, role = null, orgId = null) => {
    const cleanUser = String(username || '').trim();
    if (!cleanUser) return { ok: false, message: 'اسم المستخدم مطلوب.' };

    const state = loadState();
    const known = state.users.find((u) => u.username.toLowerCase() === cleanUser.toLowerCase());
    const resolvedRole = role || known?.role || 'system_admin';

    if (!known) {
      state.users.push({ username: cleanUser, role: resolvedRole, active: true });
    } else if (role) {
      known.role = role;
    }

    state.session = {
      authenticated: true,
      username: cleanUser,
      role: resolvedRole,
      loginAt: nowTime()
    };
    saveState(state);
    appendAudit('login', `تسجيل دخول (${cleanUser}) بدور (${resolvedRole})`, orgId);
    return { ok: true, session: state.session };
  };

  const logout = (orgId = null) => {
    const state = loadState();
    const prevUser = state.session?.username || 'unknown';
    state.session = {
      authenticated: false,
      username: 'guest',
      role: 'read_only',
      loginAt: null
    };
    saveState(state);
    appendAudit('logout', `تسجيل خروج (${prevUser})`, orgId);
    return { ok: true, session: state.session };
  };

  const can = (permission) => {
    const actor = getActor();
    if (!actor.authenticated) return false;
    const perms = PERMISSION_MAP[actor.role] || [];
    return perms.includes('*') || perms.includes(permission);
  };

  const assert = (permission, actionLabel = 'إجراء محمي', orgId = null) => {
    const actor = getActor();
    if (!actor.authenticated) {
      return { ok: false, code: 'UNAUTHENTICATED', message: `يلزم تسجيل الدخول لتنفيذ (${actionLabel}).` };
    }
    if (!can(permission)) {
      appendAudit('permission_denied', `رفض (${actionLabel}) — المطلوب (${permission}) للدور (${actor.role})`, orgId);
      return { ok: false, code: 'FORBIDDEN', message: `صلاحية غير كافية للدور (${actor.role}) لتنفيذ (${actionLabel}).` };
    }
    return { ok: true, code: 'ALLOWED', actor };
  };

  const getAudit = (orgId = null) => {
    const state = loadState();
    if (!orgId) return state.audit;
    return state.audit.filter((row) => {
      const rowOrg = row.organization_id || row.org_id || null;
      if (!rowOrg) return String(orgId) === 'default-org';
      return String(rowOrg) === String(orgId);
    });
  };

  const listUsers = () => loadState().users;

  global.GC_LAYER2_SECURITY = {
    loadState,
    saveState,
    getActor,
    login,
    logout,
    can,
    assert,
    appendAudit,
    getAudit,
    listUsers,
    permissions: PERMISSION_MAP
  };
})(window);
