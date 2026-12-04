(function (global) {
  'use strict';

  const ROLE_PERMISSIONS = {
    admin: ['*'],
    accountant: [
      'sales.create',
      'purch.create',
      'returns.create',
      'gl.create',
      'period.close',
      'reports.view',
      'audit.view'
    ],
    operator: [
      'sales.create',
      'purch.create',
      'returns.create',
      'reports.view'
    ],
    viewer: [
      'reports.view',
      'audit.view'
    ]
  };

  function getActiveSession() {
    if (global.GC_ERP && global.GC_ERP.security && typeof global.GC_ERP.security.getSession === 'function') {
      try {
        const s = global.GC_ERP.security.getSession();
        if (s && typeof s === 'object') {
          return {
            user: s.user || s.actor || 'مرسل',
            role: s.role || 'admin',
            allowedOrgs: Array.isArray(s.allowedOrgs) ? s.allowedOrgs : null
          };
        }
      } catch (_) {}
    }

    const ctx = global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.normalizeTenantContext === 'function'
      ? global.GC_INFRA_SCALING.normalizeTenantContext()
      : { actor: 'مرسل', organization_id: 'default-org' };

    return {
      user: ctx.actor || 'مرسل',
      role: 'admin',
      allowedOrgs: null
    };
  }

  function recordSecurityEvent(action, details, orgId = 'default-org') {
    const session = getActiveSession();
    if (global.GC_AUDIT_TRAIL && typeof global.GC_AUDIT_TRAIL.recordEvent === 'function') {
      try {
        global.GC_AUDIT_TRAIL.recordEvent(action, details, {
          organization_id: orgId,
          actor: session.user,
          role: session.role
        });
        return;
      } catch (_) {}
    }

    if (global.GC_INFRA_SCALING && typeof global.GC_INFRA_SCALING.getUnifiedState === 'function') {
      try {
        const st = global.GC_INFRA_SCALING.getUnifiedState();
        if (st && Array.isArray(st.auditLogs)) {
          st.auditLogs.unshift({
            time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            user: session.user,
            role: session.role,
            action,
            details,
            organization_id: orgId
          });
          if (st.auditLogs.length > 150) st.auditLogs.length = 150;
          if (global.GC_INFRA_SCALING.syncUnifiedState) {
            global.GC_INFRA_SCALING.syncUnifiedState(st);
          }
        }
      } catch (_) {}
    }
  }

  function canPerform(permission, roleOverride = null) {
    const session = getActiveSession();
    const role = String(roleOverride || session.role || 'viewer').trim().toLowerCase();
    const perms = ROLE_PERMISSIONS[role] || [];
    if (perms.includes('*')) return true;
    return perms.includes(String(permission || '').trim());
  }

  function enforcePermission(permission, actionLabel = 'تنفيذ العملية', orgId = 'default-org') {
    const session = getActiveSession();
    const allowed = canPerform(permission, session.role);
    if (!allowed) {
      const msg = `رفض صلاحية (${permission}) للدور (${session.role}) عند محاولة: ${actionLabel}`;
      recordSecurityEvent('access_denied', msg, orgId);
      return {
        ok: false,
        code: 'PERMISSION_DENIED',
        message: `لا تملك صلاحية (${actionLabel}) وفق الدور الحالي (${session.role}).`
      };
    }
    return { ok: true, role: session.role, actor: session.user };
  }

  function assertOrgAccess(targetOrgId) {
    const session = getActiveSession();
    const orgId = String(targetOrgId || '').trim();
    if (!orgId) {
      return { ok: false, code: 'INVALID_ORG', message: 'معرّف المنشأة غير محدد.' };
    }
    if (Array.isArray(session.allowedOrgs) && session.allowedOrgs.length > 0) {
      const permitted = session.allowedOrgs.map((x) => String(x).trim()).includes(orgId);
      if (!permitted) {
        recordSecurityEvent('org_access_denied', `محاولة وصول غير مصرح بها للمنشأة (${orgId})`, orgId);
        return {
          ok: false,
          code: 'ORG_FORBIDDEN',
          message: `غير مسموح بالوصول إلى بيانات المنشأة (${orgId}).`
        };
      }
    }
    return { ok: true, organization_id: orgId };
  }

  function getSecurityStatus(orgId = 'default-org') {
    const session = getActiveSession();
    return {
      ok: true,
      organization_id: orgId,
      actor: session.user,
      role: session.role,
      permissions: ROLE_PERMISSIONS[session.role] || []
    };
  }

  global.GC_SECURITY_RBAC = {
    ROLE_PERMISSIONS,
    getActiveSession,
    canPerform,
    enforcePermission,
    assertOrgAccess,
    recordSecurityEvent,
    getSecurityStatus
  };
})(window);
