(function (global) {
  'use strict';

  function getDbRef() {
    if (global.GC_ERP_CORE && typeof global.GC_ERP_CORE.getState === 'function') {
      try {
        const st = global.GC_ERP_CORE.getState();
        if (st && typeof st === 'object') {
          st.auditLogs = Array.isArray(st.auditLogs) ? st.auditLogs : [];
          return st;
        }
      } catch (_) {}
    }
    if (global.GC_CORE && typeof global.GC_CORE.getDb === 'function') {
      try {
        const db = global.GC_CORE.getDb();
        if (db && typeof db === 'object') {
          db.auditLogs = Array.isArray(db.auditLogs) ? db.auditLogs : [];
          return db;
        }
      } catch (_) {}
    }
    global.__GC_FALLBACK_AUDIT_STORE__ = global.__GC_FALLBACK_AUDIT_STORE__ || { auditLogs: [] };
    return global.__GC_FALLBACK_AUDIT_STORE__;
  }

  function persistDb() {
    if (global.GC_CORE && typeof global.GC_CORE.saveDb === 'function') {
      try { global.GC_CORE.saveDb(); } catch (_) {}
    }
  }

  function getContext(override = {}) {
    const ctx = global.GC_ERP?.getTenantContext ? global.GC_ERP.getTenantContext() : {};
    return {
      organization_id: String(override.organization_id || ctx.organization_id || 'default-org').trim(),
      branch_id: String(override.branch_id || ctx.branch_id || 'الفرع الرئيسي').trim(),
      actor: String(override.actor || ctx.actor || 'مرسل').trim(),
      role: String(override.role || ctx.role || 'operator').trim()
    };
  }

  function recordEvent(action, details = '', meta = {}) {
    const db = getDbRef();
    const ctx = getContext(meta);
    const now = new Date();
    const event = {
      id: `AUD-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now.toISOString(),
      time: now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      organization_id: ctx.organization_id,
      branch_id: ctx.branch_id,
      user: ctx.actor,
      role: ctx.role,
      action: String(action || 'system_event'),
      details: String(details || ''),
      severity: meta.severity || 'info'
    };

    db.auditLogs.unshift(event);
    if (db.auditLogs.length > 250) {
      db.auditLogs.length = 250;
    }
    persistDb();
    return event;
  }

  function queryLogs({ organization_id = null, actor = '', action = '', search = '', limit = 100 } = {}) {
    const db = getDbRef();
    const orgFilter = organization_id ? String(organization_id).trim() : null;
    const actorFilter = String(actor || '').trim().toLowerCase();
    const actionFilter = String(action || '').trim().toLowerCase();
    const q = String(search || '').trim().toLowerCase();

    const filtered = (db.auditLogs || []).filter((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      if (orgFilter && String(entry.organization_id || 'default-org') !== orgFilter) return false;
      if (actorFilter && !String(entry.user || '').toLowerCase().includes(actorFilter)) return false;
      if (actionFilter && !String(entry.action || '').toLowerCase().includes(actionFilter)) return false;
      if (q) {
        const hay = `${entry.time || ''} ${entry.user || ''} ${entry.role || ''} ${entry.action || ''} ${entry.details || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return filtered.slice(0, Math.max(1, Number(limit || 100)));
  }

  function getAuditSummary(organization_id = getContext().organization_id) {
    const logs = queryLogs({ organization_id, limit: 250 });
    const byAction = {};
    for (const item of logs) {
      const key = item.action || 'unknown';
      byAction[key] = (byAction[key] || 0) + 1;
    }
    return {
      ok: true,
      organization_id,
      totalEvents: logs.length,
      latestEventAt: logs[0]?.timestamp || null,
      byAction
    };
  }

  function exportAuditCsv(organization_id = getContext().organization_id) {
    const logs = queryLogs({ organization_id, limit: 250 });
    const headers = ['الوقت', 'المنشأة', 'الفرع', 'المستخدم', 'الدور', 'الإجراء', 'التفاصيل'];
    const rows = logs.map((l) => [
      l.time || '',
      l.organization_id || '',
      l.branch_id || '',
      l.user || '',
      l.role || '',
      l.action || '',
      l.details || ''
    ]);
    if (global.GC_REPORTS && typeof global.GC_REPORTS.toCsv === 'function') {
      return global.GC_REPORTS.toCsv(headers, rows);
    }
    return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }

  global.GC_AUDIT_TRAIL = {
    recordEvent,
    queryLogs,
    getAuditSummary,
    exportAuditCsv
  };
})(window);
