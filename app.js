(function (global) {
  'use strict';

  let lastInteractiveDataset = { title: '', headers: [], rows: [], summary: [] };

  const ROLE_PERMISSIONS = {
    system_admin: ['*'],
    admin: ['*'],
    accountant: [
      'sales.create', 'purch.create', 'inv.manage', 'gl.create',
      'hr.manage', 'projects.manage', 'workflows.manage',
      'data.export', 'sync.run', 'api.manage', 'reports.view', 'audit.view',
      'periods.manage', 'returns.create'
    ],
    sales_rep: ['sales.create', 'reports.view', 'returns.create'],
    sales: ['sales.create', 'reports.view', 'returns.create'],
    read_only: ['reports.view'],
    viewer: ['reports.view']
  };

  const fmt = (n) => Number(n || 0).toFixed(2);

  const getLocalDb = () => {
    if (global.GC_CORE && typeof global.GC_CORE.getDb === 'function') {
      try {
        return global.GC_CORE.getDb();
      } catch (_) {}
    }
    try {
      if (typeof db !== 'undefined' && db) return db;
    } catch (_) {}
    return null;
  };

  const getOrgId = () => {
    const val = document.getElementById('gc-erp-org-id')?.value?.trim();
    return val
      || global.GC_LAYER1_TENANCY?.getContext?.()?.org_id
      || global.GC_ONBOARDING?.readProfile?.()?.organizationId
      || 'default-org';
  };

  const getBranchId = () => {
    return document.getElementById('activeBranchSelect')?.value?.trim()
      || global.GC_LAYER1_TENANCY?.getContext?.()?.branch_id
      || 'الفرع الرئيسي';
  };

  const getSecuritySession = () => {
    const secActor = global.GC_LAYER2_SECURITY?.getActor?.();
    if (secActor && secActor.authenticated) {
      return {
        authenticated: true,
        username: secActor.username || 'operator',
        role: secActor.role || 'read_only',
        source: 'layer2'
      };
    }

    if (global.GC_CORE && typeof global.GC_CORE.getActor === 'function') {
      try {
        const coreActor = global.GC_CORE.getActor();
        if (coreActor && coreActor.authenticated) {
          return {
            authenticated: true,
            username: coreActor.username || 'operator',
            role: coreActor.role || 'read_only',
            source: 'core'
          };
        }
      } catch (_) {}
    }

    try {
      if (typeof getActor === 'function') {
        const legacy = getActor();
        if (legacy && legacy.authenticated) {
          return {
            authenticated: true,
            username: legacy.username || 'operator',
            role: legacy.role || 'read_only',
            source: 'session'
          };
        }
      }
    } catch (_) {}

    const fallbackName = document.getElementById('gc-erp-actor-name')?.value?.trim() || 'مرسل';
    return {
      authenticated: false,
      username: fallbackName,
      role: 'read_only',
      source: 'guest'
    };
  };

  const getActorName = () => getSecuritySession().username;

  const canPerform = (permission) => {
    const sec = getSecuritySession();
    if (!sec.authenticated) return false;

    if (typeof global.GC_LAYER2_SECURITY?.can === 'function') {
      try {
        if (global.GC_LAYER2_SECURITY.can(permission)) return true;
      } catch (_) {}
    }

    const perms = ROLE_PERMISSIONS[sec.role] || [];
    return perms.includes('*') || perms.includes(permission);
  };

  const getTenantContext = () => {
    const sec = getSecuritySession();
    return {
      organization_id: getOrgId(),
      branch_id: getBranchId(),
      actor: sec.username,
      role: sec.role,
      authenticated: sec.authenticated
    };
  };

  const syncTenancyContext = () => {
    const ctx = getTenantContext();
    if (global.GC_LAYER1_TENANCY?.setContext) {
      try {
        global.GC_LAYER1_TENANCY.setContext({
          org_id: ctx.organization_id,
          branch_id: ctx.branch_id
        });
      } catch (_) {}
    }
    return ctx;
  };

  const filterByOrg = (list, orgId = getOrgId()) => {
    if (!Array.isArray(list)) return [];
    return list.filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const rowOrg = row.organization_id || row.org_id || null;
      if (!rowOrg) return orgId === 'default-org';
      return String(rowOrg) === String(orgId);
    });
  };

  const isNetworkOnline = () => {
    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      return navigator.onLine;
    }
    return true;
  };

  const createIdempotencyKey = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  };

  const getSyncQueueList = () => {
    const localDb = getLocalDb();
    if (localDb && Array.isArray(localDb.syncQueue)) return localDb.syncQueue;
    if (Array.isArray(global.GC_OFFLINE_QUEUE)) return global.GC_OFFLINE_QUEUE;
    global.GC_OFFLINE_QUEUE = [];
    return global.GC_OFFLINE_QUEUE;
  };

  const persistLocalState = () => {
    if (global.GC_CORE && typeof global.GC_CORE.saveDb === 'function') {
      try { global.GC_CORE.saveDb(); } catch (_) {}
      return;
    }
    try {
      if (typeof saveDb === 'function') saveDb();
    } catch (_) {}
  };

  const appendOfflineAudit = (action, details, orgId = getOrgId()) => {
    const sec = getSecuritySession();
    const entry = {
      time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      user: sec.username,
      role: sec.role,
      action,
      details,
      organization_id: orgId
    };
    const localDb = getLocalDb();
    if (localDb && Array.isArray(localDb.auditLogs)) {
      localDb.auditLogs.unshift(entry);
      if (localDb.auditLogs.length > 80) localDb.auditLogs.length = 80;
    }
  };

  const assertAccess = (permission, actionLabel = 'عملية محمية') => {
    const sec = getSecuritySession();
    const orgId = getOrgId();
    if (!sec.authenticated) {
      return {
        ok: false,
        code: 'UNAUTHENTICATED',
        message: `🔐 يلزم تسجيل الدخول أولاً لتنفيذ (${actionLabel}) في المنشأة (${orgId}).`
      };
    }
    if (!canPerform(permission)) {
      appendOfflineAudit('access_denied', `رفض (${actionLabel}) — الصلاحية المطلوبة (${permission}) للدور (${sec.role})`, orgId);
      persistLocalState();
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: `⛔ صلاحية غير كافية: المستخدم (${sec.username}) بدور (${sec.role}) لا يملك صلاحية (${actionLabel}).`
      };
    }
    return { ok: true, code: 'ALLOWED', actor: sec };
  };

  const getClosedPeriodsMap = () => {
    const localDb = getLocalDb();
    if (localDb && typeof localDb === 'object') {
      if (!Array.isArray(localDb.closedPeriods)) localDb.closedPeriods = [];
      return localDb.closedPeriods;
    }
    if (!Array.isArray(global.GC_CLOSED_PERIODS)) global.GC_CLOSED_PERIODS = [];
    return global.GC_CLOSED_PERIODS;
  };

  const resolvePeriodKey = (dateStr = '') => {
    const raw = String(dateStr || new Date().toISOString().slice(0, 7));
    return raw.slice(0, 7);
  };

  const isPeriodOpen = (dateStr = '', orgId = getOrgId()) => {
    const period = resolvePeriodKey(dateStr);
    const closed = getClosedPeriodsMap();
    return !closed.some((p) => String(p.organization_id || 'default-org') === String(orgId) && p.period === period);
  };

  const setPeriodClosed = (periodKey, closed = true, orgId = getOrgId()) => {
    const access = assertAccess('periods.manage', closed ? 'إقفال فترة مالية' : 'إعادة فتح فترة مالية');
    if (!access.ok) return access;

    const period = resolvePeriodKey(periodKey);
    const list = getClosedPeriodsMap();
    const idx = list.findIndex((p) => String(p.organization_id || 'default-org') === String(orgId) && p.period === period);

    if (closed && idx === -1) {
      list.push({ organization_id: orgId, period, closedAt: new Date().toISOString(), closedBy: getActorName() });
      appendOfflineAudit('period_closed', `إقفال الفترة المالية (${period}) للمنشأة (${orgId})`, orgId);
    } else if (!closed && idx !== -1) {
      list.splice(idx, 1);
      appendOfflineAudit('period_reopened', `إعادة فتح الفترة المالية (${period}) للمنشأة (${orgId})`, orgId);
    }
    persistLocalState();
    return { ok: true, organization_id: orgId, period, closed };
  };

  const validateBalancedEntry = ({ debitAcc, creditAcc, debitTotal, creditTotal, date = '', orgId = getOrgId() }) => {
    if (!isPeriodOpen(date, orgId)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `🔒 الفترة المالية (${resolvePeriodKey(date)}) مقفلة للمنشأة (${orgId}).` };
    }
    if (!debitAcc || !creditAcc || String(debitAcc) === String(creditAcc)) {
      return { ok: false, code: 'INVALID_ACCOUNTS', message: '⚠️ يجب تحديد حساب مدين وحساب دائن مختلفين.' };
    }
    const d = Number(debitTotal || 0);
    const c = Number(creditTotal || 0);
    if (d <= 0 || c <= 0 || Math.abs(d - c) > 0.01) {
      return { ok: false, code: 'UNBALANCED_ENTRY', message: '⚠️ القيد غير متوازن أو المبلغ غير صالح.' };
    }
    return { ok: true, amount: Number(d.toFixed(2)) };
  };

  const getEnterpriseStore = () => {
    const localDb = getLocalDb();
    if (localDb && typeof localDb === 'object') {
      if (!localDb.enterpriseConfig || typeof localDb.enterpriseConfig !== 'object') localDb.enterpriseConfig = {};
      return localDb.enterpriseConfig;
    }
    if (!global.GC_ENTERPRISE_CONFIG || typeof global.GC_ENTERPRISE_CONFIG !== 'object') {
      global.GC_ENTERPRISE_CONFIG = {};
    }
    return global.GC_ENTERPRISE_CONFIG;
  };

  const getEnterpriseConfig = (orgId = getOrgId()) => {
    const store = getEnterpriseStore();
    const custom = store[orgId] || {};
    const planTier = custom.planTier || (orgId === 'default-org' ? 'growth' : 'enterprise');
    const isEnterprise = planTier === 'enterprise';
    return {
      organization_id: orgId,
      planTier,
      isolationMode: custom.isolationMode || (isEnterprise ? 'dedicated_tenant' : 'shared_tenant'),
      apiBaseUrl: custom.apiBaseUrl || '',
      apiKey: custom.apiKey || '',
      auditRetentionDays: Number(custom.auditRetentionDays || (isEnterprise ? 365 : 90)),
      ssoEnabled: Boolean(custom.ssoEnabled ?? isEnterprise),
      customDomain: custom.customDomain || ''
    };
  };

  const setEnterpriseConfig = (patch = {}, orgId = getOrgId()) => {
    const access = assertAccess('api.manage', 'تحديث إعدادات الباقة والمؤسسات الكبرى');
    if (!access.ok) return access;

    const store = getEnterpriseStore();
    const current = getEnterpriseConfig(orgId);
    store[orgId] = {
      ...current,
      ...patch,
      organization_id: orgId,
      updatedAt: new Date().toISOString(),
      updatedBy: getActorName()
    };
    appendOfflineAudit('enterprise_config_updated', `تحديث باقة (${store[orgId].planTier}) وعزل (${store[orgId].isolationMode})`, orgId);
    persistLocalState();
    return { ok: true, config: store[orgId] };
  };

  const buildCloudEnvelope = (eventType, payload = {}, idempotencyKey = createIdempotencyKey()) => {
    const ctx = getTenantContext();
    const cfg = getEnterpriseConfig(ctx.organization_id);
    return {
      idempotencyKey,
      eventType,
      planTier: cfg.planTier,
      isolationMode: cfg.isolationMode,
      context: {
        organization_id: ctx.organization_id,
        branch_id: ctx.branch_id,
        actor: ctx.actor,
        role: ctx.role
      },
      timestamp: new Date().toISOString(),
      payload
    };
  };

  const getPlatformReadiness = (orgId = getOrgId()) => {
    const cfg = getEnterpriseConfig(orgId);
    const queue = filterByOrg(getSyncQueueList(), orgId);
    const pending = queue.filter((q) => q.status === 'pending').length;
    const conflicts = queue.filter((q) => q.status === 'conflict').length;
    return {
      organization_id: orgId,
      planTier: cfg.planTier,
      isolationMode: cfg.isolationMode,
      cloudEndpointConfigured: Boolean(cfg.apiBaseUrl),
      offlineQueueReady: true,
      pendingSyncItems: pending,
      conflictItems: conflicts,
      auditRetentionDays: cfg.auditRetentionDays
    };
  };

  const normalizeSummaryForSupabase = (summary = {}) => {
    const s = summary && typeof summary === 'object' ? summary : {};
    return {
      period: s.period || '12-2026',
      currency: s.currency || s.currencyCode || 'YER',
      net_assets: Number(
        s.net_assets ?? s.fixedAssetsNetBookValue ?? s.netAssets ?? 0
      ) || 0,
      net_payroll: Number(
        s.net_payroll ?? s.payrollTotalNet ?? s.netPayroll ?? 0
      ) || 0,
      completed_manufacturing: Number(
        s.completed_manufacturing ?? s.manufacturingCompletedCost ?? s.completedManufacturing ?? 0
      ) || 0,
      engines_status:
        typeof s.engines_status === 'string'
          ? s.engines_status
          : JSON.stringify(s.engines_status || s),
      source_app: 'morsl_erp'
    };
  };

  const syncSummaryDirectToSupabase = async (summary = {}) => {
    const normalized = normalizeSummaryForSupabase(summary);
    const syncApi = global.MorslSupabaseSync;

    if (!syncApi || typeof syncApi.syncErpSummaryToSupabase !== 'function') {
      throw new Error('مكتبة MorslSupabaseSync غير محمّلة في الصفحة.');
    }

    const saved = await syncApi.syncErpSummaryToSupabase(normalized);
    appendOfflineAudit(
      'supabase_erp_sync_logs_saved',
      `حفظ ملخص الفترة (${normalized.period}) في erp_sync_logs`,
      getOrgId()
    );
    persistLocalState();
    return saved;
  };

  const pushQueueToCloud = async ({ orgId = getOrgId(), batchSize = 25, summary = null } = {}) => {
    const access = assertAccess('sync.run', 'مزامنة الطابور مع السحابة');
    if (!access.ok) return access;

    const cfg = getEnterpriseConfig(orgId);
    const localSync = runOfflineSync({ orgId, batchSize });

    let supabaseRecord = null;
    let supabaseError = null;
    if (summary && typeof summary === 'object') {
      try {
        supabaseRecord = await syncSummaryDirectToSupabase(summary);
      } catch (err) {
        supabaseError = err?.message || String(err);
      }
    }

    if (!cfg.apiBaseUrl) {
      return {
        ok: supabaseError ? false : true,
        mode: supabaseRecord ? 'supabase_synced' : 'local_only',
        message: supabaseRecord
          ? 'تمت مزامنة الملخص إلى Supabase بنجاح.'
          : (supabaseError || 'لم يتم ضبط apiBaseUrl بعد؛ تم تحديث الطابور محلياً فقط.'),
        supabase: supabaseRecord,
        supabaseError,
        local: localSync
      };
    }

    if (!isNetworkOnline()) {
      return {
        ok: false,
        mode: 'offline',
        message: 'لا يوجد اتصال بالإنترنت؛ العمليات محفوظة في الطابور المحلي.',
        supabase: supabaseRecord,
        supabaseError,
        local: localSync
      };
    }

    if (typeof fetch !== 'function') {
      return {
        ok: false,
        mode: 'no_fetch',
        message: 'بيئة التشغيل لا تدعم fetch للاتصال السحابي المباشر.',
        supabase: supabaseRecord,
        supabaseError,
        local: localSync
      };
    }

    const queue = filterByOrg(getSyncQueueList(), orgId)
      .filter((q) => q.status === 'synced' || q.status === 'pending')
      .slice(0, Math.max(1, Number(batchSize || 25)));

    const endpoint = `${String(cfg.apiBaseUrl).replace(/\/+$/, '')}/v1/sync/batch`;
    const headers = {
      'Content-Type': 'application/json',
      'X-Idempotency-Key': createIdempotencyKey(),
      'X-Organization-Id': String(orgId)
    };
    if (cfg.apiKey) {
      headers['Authorization'] = `Bearer ${cfg.apiKey}`;
    }

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          organization_id: orgId,
          context: getTenantContext(),
          items: queue
        })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        appendOfflineAudit('cloud_sync_failed', `فشل المزامنة السحابية (${resp.status})`, orgId);
        persistLocalState();
        return {
          ok: false,
          mode: 'cloud_error',
          status: resp.status,
          error: data.message || `HTTP ${resp.status}`,
          supabase: supabaseRecord,
          supabaseError,
          local: localSync
        };
      }

      appendOfflineAudit('cloud_sync_success', `تم إرسال ${queue.length} عملية إلى السحابة`, orgId);
      persistLocalState();
      return {
        ok: true,
        mode: 'cloud_synced',
        sentCount: queue.length,
        remote: data,
        supabase: supabaseRecord,
        supabaseError,
        local: localSync
      };
    } catch (err) {
      appendOfflineAudit('cloud_sync_network_error', err?.message || 'خطأ شبكة أثناء المزامنة', orgId);
      persistLocalState();
      return {
        ok: false,
        mode: 'network_error',
        error: err?.message || 'تعذر الوصول إلى الخادم السحابي',
        supabase: supabaseRecord,
        supabaseError,
        local: localSync
      };
    }
  };

  const enqueueOfflineOperation = ({ entityType, refId, summary, payload = {}, organization_id = getOrgId(), branch_id = getBranchId() }) => {
    const queue = getSyncQueueList();
    const existing = payload?.idempotencyKey
      ? queue.find((q) => q.idempotencyKey === payload.idempotencyKey)
      : null;
    if (existing) return existing;

    const idempotencyKey = payload?.idempotencyKey || createIdempotencyKey();
    const online = isNetworkOnline();
    const nowIso = new Date().toISOString();
    const task = {
      idempotencyKey,
      organization_id,
      branch_id,
      entityType: entityType || 'operation',
      refId: refId ?? '-',
      summary: summary || 'عملية دون إنترنت',
      envelope: buildCloudEnvelope(entityType || 'operation', payload, idempotencyKey),
      payload,
      remotePayload: null,
      conflictReason: null,
      resolutionStrategy: null,
      status: online ? 'synced' : 'pending',
      attempts: online ? 1 : 0,
      createdAt: nowIso,
      updatedAtIso: nowIso,
      updatedAt: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    };
    queue.unshift(task);
    if (queue.length > 120) queue.length = 120;
    persistLocalState();
    return task;
  };

  const markOfflineConflict = (idempotencyKey, reason = 'تعارض إصدار السجل مع الخادم', remotePayload = null) => {
    const queue = getSyncQueueList();
    const task = queue.find((q) => q.idempotencyKey === idempotencyKey);
    if (!task) return { ok: false, message: 'المهمة غير موجودة في الطابور' };

    task.status = 'conflict';
    task.conflictReason = reason;
    if (remotePayload !== null) {
      task.remotePayload = remotePayload;
    }
    task.updatedAtIso = new Date().toISOString();
    task.updatedAt = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    appendOfflineAudit('offline_conflict_detected', `تعارض في المهمة (${idempotencyKey}): ${reason}`, task.organization_id);
    persistLocalState();
    return { ok: true, task };
  };

  const recordReturnNote = ({ type = 'مرتجع مبيعات', ref = '-', partyName = '-', amount = 0, date = '', orgId = getOrgId(), branchId = getBranchId() }) => {
    const access = assertAccess('returns.create', 'تسجيل مرتجع أو إشعار');
    if (!access.ok) return access;

    const txDate = date || new Date().toISOString().slice(0, 10);
    if (!isPeriodOpen(txDate, orgId)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `🔒 لا يمكن تسجيل المرتجع في فترة مقفلة (${resolvePeriodKey(txDate)}).` };
    }
    const val = Number(amount || 0);
    if (val <= 0) return { ok: false, code: 'INVALID_AMOUNT', message: '⚠️ قيمة المرتجع يجب أن تكون أكبر من صفر.' };

    const localDb = getLocalDb();
    if (localDb) {
      if (!Array.isArray(localDb.returns)) localDb.returns = [];
      const note = {
        id: `RET-${(localDb.returns.length + 1).toString().padStart(4, '0')}`,
        organization_id: orgId,
        branch_id: branchId,
        type,
        ref,
        partyName,
        amount: val,
        date: txDate,
        user: getActorName()
      };
      localDb.returns.unshift(note);
      enqueueOfflineOperation({
        entityType: 'return_note',
        refId: note.id,
        summary: `[${orgId}] ${type} (${partyName}) — ${fmt(val)} SAR`,
        payload: note,
        organization_id: orgId,
        branch_id: branchId
      });
      appendOfflineAudit('return_note_created', `${note.id}: ${type} بقيمة ${fmt(val)} SAR`, orgId);
      persistLocalState();
      return { ok: true, note };
    }
    return { ok: false, code: 'NO_DB', message: '⚠️ قاعدة البيانات المحلية غير متاحة.' };
  };

  const runOfflineSync = ({ orgId = null, force = false, batchSize = 50 } = {}) => {
    const queue = getSyncQueueList();
    const online = isNetworkOnline() || force;
    if (!online) {
      return {
        ok: false,
        offline: true,
        syncedCount: 0,
        replayedCount: 0,
        conflictCount: queue.filter((q) => q.status === 'conflict').length,
        pendingCount: queue.filter((q) => q.status === 'pending').length
      };
    }

    let syncedCount = 0;
    let replayedCount = 0;
    let processed = 0;
    const seenKeys = new Set();
    const limit = Math.max(1, Number(batchSize || 50));

    for (const task of queue) {
      if (orgId && task.organization_id && String(task.organization_id) !== String(orgId)) continue;

      if (seenKeys.has(task.idempotencyKey)) {
        task.status = 'synced';
        replayedCount += 1;
        continue;
      }
      seenKeys.add(task.idempotencyKey);

      if (task.status === 'conflict') {
        continue;
      }

      if (task.status === 'pending' && processed < limit) {
        processed += 1;
        task.attempts = Number(task.attempts || 0) + 1;
        task.status = 'synced';
        task.updatedAtIso = new Date().toISOString();
        task.updatedAt = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        syncedCount += 1;
      }
    }

    if (syncedCount > 0 || replayedCount > 0) {
      appendOfflineAudit(
        'offline_sync_flushed',
        `مزامنة ${syncedCount} عملية وتفادي تكرار ${replayedCount} عملية`,
        orgId || getOrgId()
      );
      persistLocalState();
    }

    return {
      ok: true,
      offline: false,
      syncedCount,
      replayedCount,
      conflictCount: queue.filter((q) => q.status === 'conflict').length,
      pendingCount: queue.filter((q) => q.status === 'pending').length
    };
  };

  const resolveOfflineConflicts = (strategy = 'latest', orgId = getOrgId()) => {
    const validStrategy = ['latest', 'local_wins', 'server_wins'].includes(strategy) ? strategy : 'latest';
    const queue = getSyncQueueList();
    let resolved = 0;

    for (const task of queue) {
      if (task.status !== 'conflict') continue;
      if (orgId && task.organization_id && String(task.organization_id) !== String(orgId)) continue;

      if (validStrategy === 'server_wins' && task.remotePayload && typeof task.remotePayload === 'object') {
        task.payload = { ...task.payload, ...task.remotePayload };
        task.status = 'synced';
      } else if (validStrategy === 'local_wins') {
        task.status = isNetworkOnline() ? 'synced' : 'pending';
      } else {
        const localTime = Date.parse(task.updatedAtIso || task.createdAt || 0) || 0;
        const remoteTime = Date.parse(task.remotePayload?.updatedAt || 0) || 0;
        if (remoteTime > localTime && task.remotePayload && typeof task.remotePayload === 'object') {
          task.payload = { ...task.payload, ...task.remotePayload };
          task.status = 'synced';
        } else {
          task.status = isNetworkOnline() ? 'synced' : 'pending';
        }
      }

      task.resolutionStrategy = validStrategy;
      task.conflictReason = null;
      task.updatedAtIso = new Date().toISOString();
      task.updatedAt = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      resolved += 1;
    }

    if (resolved > 0) {
      appendOfflineAudit('offline_conflicts_resolved', `تسوية ${resolved} تعارض باستراتيجية (${validStrategy})`, orgId);
      persistLocalState();
    }
    return { ok: true, resolved, strategy: validStrategy };
  };

  const retryFailedSync = (orgId = getOrgId()) => {
    const queue = getSyncQueueList();
    let requeued = 0;
    for (const task of queue) {
      if (task.status !== 'failed') continue;
      if (orgId && task.organization_id && String(task.organization_id) !== String(orgId)) continue;
      task.status = 'pending';
      task.updatedAtIso = new Date().toISOString();
      task.updatedAt = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      requeued += 1;
    }
    if (requeued > 0) {
      appendOfflineAudit('offline_failed_requeued', `إعادة جدولة ${requeued} عملية فاشلة للمزامنة`, orgId);
      persistLocalState();
    }
    return { ok: true, requeued };
  };

  const clearSyncedQueue = (orgId = getOrgId()) => {
    const queue = getSyncQueueList();
    const before = queue.length;
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const item = queue[i];
      if (item && item.status === 'synced') {
        if (!orgId || !item.organization_id || String(item.organization_id) === String(orgId)) {
          queue.splice(i, 1);
        }
      }
    }
    const removed = before - queue.length;
    if (removed > 0) {
      appendOfflineAudit('offline_synced_cleared', `تنظيف ${removed} عملية مزامنة مكتملة من الطابور`, orgId);
      persistLocalState();
    }
    return { ok: true, removed };
  };

  const setModOut = (text, structured = null) => {
    const el = document.getElementById('gc-erp-output');
    if (el) {
      el.textContent = typeof text === 'string' ? text : JSON.stringify(text, null, 2);
    }
    if (structured) {
      lastInteractiveDataset = structured;
      global.gcUiRenderInteractiveTable();
    }
  };

  const renderInteractiveScreen = ({ title, headers, rows, summary = [] }) => {
    const box = document.getElementById('gc-erp-interactive-screen');
    if (!box) return;

    const query = String(document.getElementById('gc-erp-search')?.value || '').trim().toLowerCase();
    const filteredRows = query
      ? rows.filter((r) => r.some((cell) => String(cell ?? '').toLowerCase().includes(query)))
      : rows;

    const summaryHtml = summary.length
      ? `<div class="kpis" style="margin-bottom:10px;">${summary.map((s) => `
          <div class="kpi" style="padding:10px;">
            <div class="label">${s.label}</div>
            <div class="val" style="font-size:1rem;">${s.value}</div>
          </div>
        `).join('')}</div>`
      : '';

    const headHtml = headers.length
      ? `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`
      : '';

    const bodyHtml = filteredRows.length
      ? `<tbody>${filteredRows.map((r) => `<tr>${r.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>`
      : `<tbody><tr><td colspan="${Math.max(1, headers.length)}" class="muted">لا توجد سجلات مطابقة.</td></tr></tbody>`;

    box.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
        <strong style="font-size:0.98rem;">${title || 'شاشة البيانات التفاعلية'}</strong>
        <span class="pill ok">عدد الصفوف: ${filteredRows.length}</span>
      </div>
      ${summaryHtml}
      <div class="table-wrap">
        <table style="margin-top:0;">${headHtml}${bodyHtml}</table>
      </div>
    `;
  };

  global.gcUiRenderInteractiveTable = () => renderInteractiveScreen(lastInteractiveDataset);

  global.gcUiToggleRawJson = () => {
    const el = document.getElementById('gc-erp-output');
    if (el) el.classList.toggle('hidden');
  };

  global.GC_ERP = global.GC_ERP || {};
  global.GC_ERP.getTenantContext = getTenantContext;
  global.GC_ERP.filterByOrg = filterByOrg;
  global.GC_ERP.security = {
    getSession: getSecuritySession,
    can: canPerform,
    assertAccess,
    rolePermissions: ROLE_PERMISSIONS
  };
  global.GC_ERP.accounting = {
    validateBalancedEntry,
    isPeriodOpen,
    setPeriodClosed,
    recordReturnNote,
    getClosedPeriods: () => filterByOrg(getClosedPeriodsMap(), getOrgId())
  };
  global.GC_ERP.sync = {
    isOnline: isNetworkOnline,
    enqueue: enqueueOfflineOperation,
    markConflict: markOfflineConflict,
    runSync: runOfflineSync,
    syncSummary: syncSummaryDirectToSupabase,
    resolveConflicts: resolveOfflineConflicts,
    retryFailed: retryFailedSync,
    clearSynced: clearSyncedQueue,
    getQueue: () => filterByOrg(getSyncQueueList(), getOrgId())
  };
  global.GC_ERP.cloud = {
    buildEnvelope: buildCloudEnvelope,
    getEnterpriseConfig,
    setEnterpriseConfig,
    getReadiness: getPlatformReadiness,
    pushQueue: pushQueueToCloud
  };

  global.GC_ERP.layersHealth = () => ({
    layer1Tenancy: Boolean(global.GC_LAYER1_TENANCY),
    layer2Security: Boolean(global.GC_LAYER2_SECURITY),
    layer3GlCoa: Boolean(global.GC_LAYER3_GL_COA),
    layer4TradeInv: Boolean(global.GC_LAYER4_TRADE_INV),
    layer5HrProjects: Boolean(global.GC_LAYER5_HR_PROJECTS),
    layer6BiReports: Boolean(global.GC_LAYER6_BI_REPORTS),
    layer7Workflows: Boolean(global.GC_LAYER7_WORKFLOWS),
    layer8Portals: Boolean(global.GC_LAYER8_PORTALS),
    layer9Integration: Boolean(global.GC_LAYER9_INTEGRATION),
    layer10SyncBackup: Boolean(global.GC_LAYER10_SYNC_BACKUP)
  });

  global.gcUiCheckLayers = () => {
    const ctx = syncTenancyContext();
    const h = global.GC_ERP.layersHealth();
    const readiness = getPlatformReadiness(ctx.organization_id);
    const entries = [
      ['الطبقة 1 — تعدد الشركات (layer1-multi-tenant.js)', h.layer1Tenancy],
      ['الطبقة 2 — الأمان والصلاحيات (layer2-security-rbac.js)', h.layer2Security],
      ['الطبقة 3 — المحرك المحاسبي (layer3-gl-coa.js)', h.layer3GlCoa],
      ['الطبقة 4 — التجارة والمخزون (layer4-trade-inventory.js)', h.layer4TradeInv],
      ['الطبقة 5 — الموارد والمشاريع (layer5-hr-projects.js)', h.layer5HrProjects],
      ['الطبقة 6 — ذكاء الأعمال (layer6-bi-reports.js)', h.layer6BiReports],
      ['الطبقة 7 — الاعتمادات والأتمتة (layer7-workflows-automation.js)', h.layer7Workflows],
      ['الطبقة 8 — البوابات الخارجية (layer8-external-portals.js)', h.layer8Portals],
      ['الطبقة 9 — التكامل والواجهات (layer9-api-integration.js)', h.layer9Integration],
      ['الطبقة 10 — المزامنة والنسخ (layer10-sync-backup.js)', h.layer10SyncBackup]
    ];
    const ready = entries.filter(([, ok]) => ok).length;
    const badge = document.getElementById('gc-erp-health-badge');
    if (badge) {
      badge.className = ready === entries.length ? 'pill ok' : 'pill warn';
      badge.textContent = `الطبقات الجاهزة: ${ready} / ${entries.length}`;
    }

    setModOut({ context: ctx, health: h, readiness }, {
      title: `🏗️ فحص جاهزية الطبقات العشر (المنشأة: ${ctx.organization_id} | الباقة: ${readiness.planTier} | المستخدم: ${ctx.actor})`,
      headers: ['الطبقة / الملف', 'الحالة'],
      rows: entries.map(([name, ok]) => [name, ok ? '✅ جاهزة' : '⚠️ غير محمّلة']),
      summary: [
        { label: 'الطبقات الجاهزة', value: `${ready} / ${entries.length}` },
        { label: 'المنشأة والباقة', value: `${ctx.organization_id} (${readiness.planTier})` },
        { label: 'العزل / السحابة', value: `${readiness.isolationMode} / ${readiness.cloudEndpointConfigured ? 'مربوط' : 'محلي'}` },
        { label: 'المزامنة', value: `${readiness.pendingSyncItems} معلّق / ${readiness.conflictItems} تعارض` }
      ]
    });
    return h;
  };

  global.gcUiCheckHealth = () => global.gcUiCheckLayers();

  global.gcUiLoadParties = () => {
    const localDb = getLocalDb();
    const ctx = syncTenancyContext();
    const portals = filterByOrg(global.GC_LAYER8_PORTALS?.listPortals?.() || [], ctx.organization_id);
    const sales = filterByOrg(Array.isArray(localDb?.sales) ? localDb.sales : [], ctx.organization_id);
    const purch = filterByOrg(Array.isArray(localDb?.purchases) ? localDb.purchases : [], ctx.organization_id);
    const rows = [
      ...portals.map((p) => [p.kind || 'جهة', p.partyName || '-', p.token || '-', `${fmt(p.balance)} SAR`]),
      ...sales.map((s) => ['عميل (مبيعات)', s.customer || '-', `#${s.id}`, `${fmt(s.grossBase ?? s.total)} SAR`]),
      ...purch.map((p) => ['مورد (مشتريات)', p.supplier || '-', `#${p.id}`, `${fmt(p.grossBase ?? p.total)} SAR`])
    ];
    setModOut({ organization_id: ctx.organization_id, portals, salesCount: sales.length, purchCount: purch.length }, {
      title: `1. العملاء والموردون (${ctx.organization_id})`,
      headers: ['النوع', 'الاسم', 'المرجع', 'القيمة'],
      rows,
      summary: [
        { label: 'المنشأة', value: ctx.organization_id },
        { label: 'البوابات/الجهات', value: String(portals.length) },
        { label: 'فواتير المبيعات', value: String(sales.length) },
        { label: 'فواتير المشتريات', value: String(purch.length) }
      ]
    });
  };

  global.gcUiLoadInventoryWac = () => {
    const localDb = getLocalDb();
    const ctx = syncTenancyContext();
    const rawItems = global.GC_LAYER4_TRADE_INV?.listItems?.()
      || (Array.isArray(localDb?.items) ? localDb.items : []);
    const items = rawItems.some((it) => it && (it.organization_id || it.org_id))
      ? filterByOrg(rawItems, ctx.organization_id)
      : rawItems;
    const rows = items.map((it) => {
      const qty = Number(it.qty || 0);
      const wac = Number(it.avgCost ?? it.avg_cost ?? 0);
      const price = Number(it.price || 0);
      return [it.sku || '-', it.name || '-', String(qty), fmt(wac), fmt(price), fmt(qty * wac)];
    });
    setModOut({ organization_id: ctx.organization_id, items }, {
      title: `2. المخزون وتكلفة WAC (${ctx.organization_id})`,
      headers: ['الرمز', 'الصنف', 'الرصيد', 'متوسط التكلفة (WAC)', 'سعر البيع', 'قيمة المخزون بالتكلفة'],
      rows,
      summary: [
        { label: 'المنشأة', value: ctx.organization_id },
        { label: 'عدد الأصناف', value: String(items.length) }
      ]
    });
  };

  global.gcUiLoadTrialBalance = () => {
    const localDb = getLocalDb();
    const ctx = syncTenancyContext();
    const journals = filterByOrg(Array.isArray(localDb?.journals) ? localDb.journals : [], ctx.organization_id);
    const tb = global.GC_CORE && typeof global.GC_CORE.computeTrialBalance === 'function'
      ? global.GC_CORE.computeTrialBalance('ALL')
      : (typeof computeTrialBalance === 'function' ? computeTrialBalance('ALL') : []);
    const rows = journals.length
      ? journals.map((j) => [`#${j.id}`, j.desc, fmt(j.amount), fmt(j.amount), `${j.debitAcc} -> ${j.creditAcc}`])
      : tb.map((r) => [r.code, r.name, fmt(r.debit), fmt(r.credit), fmt(Number(r.debit || 0) - Number(r.credit || 0))]);
    setModOut({ organization_id: ctx.organization_id, journalsCount: journals.length, trialBalance: tb }, {
      title: `3. ميزان المراجعة والقيود (${ctx.organization_id})`,
      headers: journals.length ? ['القيد', 'البيان', 'مدين', 'دائن', 'الحسابات'] : ['الرمز', 'الحساب', 'مدين', 'دائن', 'الصافي'],
      rows,
      summary: [
        { label: 'المنشأة', value: ctx.organization_id },
        { label: 'عدد القيود', value: String(journals.length) },
        { label: 'عدد الحسابات', value: String(tb.length) }
      ]
    });
  };

  global.gcUiLoadReturnsHistory = () => {
    const localDb = getLocalDb();
    const ctx = syncTenancyContext();
    const rawNotes = localDb ? (localDb.returns || localDb.creditNotes || []) : [];
    const allNotes = filterByOrg(rawNotes, ctx.organization_id);
    const rows = allNotes.map((n, i) => [
      n.id || `#${i + 1}`,
      n.type || 'مرتجع',
      n.ref || n.partyName || '-',
      `${fmt(n.amount ?? n.total ?? 0)} SAR`,
      n.date || '-'
    ]);
    setModOut({ organization_id: ctx.organization_id, returns: allNotes }, {
      title: `4. سجل المرتجعات (${ctx.organization_id})`,
      headers: ['المعرّف', 'النوع', 'المرجع / الطرف', 'القيمة', 'التاريخ'],
      rows,
      summary: [
        { label: 'المنشأة', value: ctx.organization_id },
        { label: 'إجمالي المرتجعات', value: String(allNotes.length) }
      ]
    });
  };

  global.gcUiLoadAuditTrail = () => {
    const localDb = getLocalDb();
    const ctx = syncTenancyContext();
    const rawLogs = global.GC_LAYER2_SECURITY?.getAudit?.()
      || (Array.isArray(localDb?.auditLogs) ? localDb.auditLogs : []);
    const logs = filterByOrg(rawLogs, ctx.organization_id);
    const rows = logs.map((a) => [a.time || '-', a.user || '-', a.role || '-', a.action || '-', a.details || '-']);
    setModOut({ organization_id: ctx.organization_id, logs }, {
      title: `5. سجل التدقيق (${ctx.organization_id})`,
      headers: ['الوقت', 'المستخدم', 'الدور', 'الإجراء', 'التفاصيل'],
      rows,
      summary: [
        { label: 'المنشأة', value: ctx.organization_id },
        { label: 'عدد السجلات', value: String(logs.length) }
      ]
    });
  };

  global.gcUiLoadTenancy = () => {
    const ctx = syncTenancyContext();
    const state = global.GC_LAYER1_TENANCY?.loadState?.() || { organizations: [], branches: [], warehouses: [] };
    setModOut({ context: ctx, state }, {
      title: `الطبقة 1: الشركات والفروع والمستودعات (${ctx.organization_id})`,
      headers: ['النوع', 'المعرّف', 'الاسم', 'تفاصيل'],
      rows: [
        ...(state.organizations || []).map((o) => ['شركة', o.org_id, o.name, `عملة: ${o.baseCurrency || 'SAR'}`]),
        ...(state.branches || []).map((b) => ['فرع', b.branch_id, b.name, `مدينة: ${b.city || '-'}`]),
        ...(state.warehouses || []).map((w) => ['مستودع', w.warehouse_id, w.name, `فرع: ${w.branch_id}`])
      ],
      summary: [
        { label: 'الشركة النشطة', value: ctx.organization_id },
        { label: 'الفرع النشط', value: ctx.branch_id },
        { label: 'المستخدم', value: ctx.actor }
      ]
    });
  };

  global.gcUiLoadBiSummary = () => {
    const ctx = syncTenancyContext();
    const kpi = global.GC_LAYER6_BI_REPORTS?.getExecutiveKpis?.() || {};
    const branches = global.GC_LAYER6_BI_REPORTS?.getBranchComparison?.() || [];
    if (global.GC_APP_LAUNCHER?.renderBarChart && global.GC_LAYER6_BI_REPORTS?.getChartSeries) {
      global.GC_APP_LAUNCHER.renderBarChart('gcBiChart', global.GC_LAYER6_BI_REPORTS.getChartSeries());
    }
    setModOut({ context: ctx, kpi, branches }, {
      title: `الطبقة 6: مؤشرات الأداء ومقارنة الفروع (${ctx.organization_id})`,
      headers: ['الفرع', 'المدينة', 'المبيعات', 'المشتريات', 'صافي التجارة'],
      rows: branches.map((b) => [b.branch_name, b.city, fmt(b.sales), fmt(b.purchases), fmt(b.netTrade)]),
      summary: [
        { label: 'الإيرادات', value: fmt(kpi.revenue) },
        { label: 'المصروفات', value: fmt(kpi.expenses) },
        { label: 'صافي الربح', value: fmt(kpi.netProfit) },
        { label: 'قيمة المخزون', value: fmt(kpi.stockValue) }
      ]
    });
  };

  global.gcUiLoadWorkflowsAndPortals = () => {
    const ctx = syncTenancyContext();
    const approvals = global.GC_LAYER7_WORKFLOWS?.listApprovals?.() || [];
    const alerts = global.GC_LAYER7_WORKFLOWS?.runSmartAlerts?.()?.alerts || [];
    const portals = filterByOrg(global.GC_LAYER8_PORTALS?.listPortals?.() || [], ctx.organization_id);
    setModOut({ context: ctx, approvals, alerts, portals }, {
      title: `الطبقتان 7 و 8: الاعتمادات والتنبيهات والبوابات الخارجية (${ctx.organization_id})`,
      headers: ['القسم', 'الاسم / العنوان', 'الحالة / الرمز', 'القيمة'],
      rows: [
        ...approvals.map((a) => ['اعتماد', a.title, a.status, fmt(a.amount)]),
        ...alerts.map((al) => ['تنبيه', al.message, al.severity, '-']),
        ...portals.map((p) => [`بوابة (${p.kind})`, p.partyName, p.token, fmt(p.balance)])
      ],
      summary: [
        { label: 'طلبات الاعتماد', value: String(approvals.length) },
        { label: 'التنبيهات النشطة', value: String(alerts.length) },
        { label: 'البوابات الفعالة', value: String(portals.length) }
      ]
    });
  };

  global.gcUiLoadIntegrationAndSync = () => {
    const ctx = syncTenancyContext();
    const plugins = global.GC_LAYER9_INTEGRATION?.listPlugins?.() || [];
    const webhooks = global.GC_LAYER9_INTEGRATION?.listWebhooks?.() || [];
    const queue = filterByOrg(getSyncQueueList(), ctx.organization_id);
    const pending = queue.filter((q) => q.status === 'pending').length;
    const conflicts = queue.filter((q) => q.status === 'conflict').length;
    const readiness = getPlatformReadiness(ctx.organization_id);
    const sync = {
      online: isNetworkOnline(),
      totalJobs: queue.length,
      pendingCount: pending,
      conflictCount: conflicts,
      backupsCount: global.GC_LAYER10_SYNC_BACKUP?.getSyncSummary?.()?.backupsCount || 0
    };
    setModOut({ context: ctx, readiness, plugins, webhooks, sync, queue }, {
      title: `الطبقتان 9 و 10: الجاهزية السحابية والمزامنة والنسخ (${ctx.organization_id})`,
      headers: ['النوع', 'المعرّف', 'الاسم / الحالة', 'التفاصيل'],
      rows: [
        ['الباقة والعزل', readiness.planTier, readiness.isolationMode, `الاحتفاظ بالتدقيق: ${readiness.auditRetentionDays} يوم`],
        ...plugins.map((p) => ['إضافة', p.id, p.enabled ? 'مفعّلة' : 'معطّلة', p.name]),
        ...webhooks.map((w) => ['Webhook', w.id, w.active ? 'نشط' : 'متوقف', w.event]),
        ...queue.slice(0, 10).map((q) => ['طابور مزامنة', q.idempotencyKey.slice(0, 12), q.status, q.summary])
      ],
      summary: [
        { label: 'الباقة والعزل', value: `${readiness.planTier} (${readiness.isolationMode})` },
        { label: 'الاتصال', value: isNetworkOnline() ? '🌐 متصل' : '📴 دون إنترنت' },
        { label: 'معلّق / تعارض', value: `${pending} / ${conflicts}` },
        { label: 'النسخ الاحتياطي', value: String(sync.backupsCount) }
      ]
    });
  };

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('online', () => {
      const res = runOfflineSync();
      if (res.syncedCount > 0 || res.replayedCount > 0) {
        global.gcUiCheckLayers();
      }
    });
  }

  if (global.GC_ONBOARDING?.applyProfileToUi) {
    global.GC_ONBOARDING.applyProfileToUi();
  }
  global.gcUiCheckLayers();
})(window);
