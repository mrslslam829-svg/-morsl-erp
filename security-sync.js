(function (global) {
  'use strict';

  const SECURITY_PREFIX = 'gc_security_sync_v1__';

  const ROLE_PERMISSIONS = Object.freeze({
    admin: ['*'],
    accountant: [
      'gl:post',
      'gl:fx',
      'gl:close_year',
      'inv:view',
      'rep:view',
      'rep:export',
      'audit:view'
    ],
    cashier: ['pos:sell', 'receipt:post', 'inv:view', 'rep:view'],
    inventory_keeper: [
      'inv:view',
      'inv:purchase',
      'inv:sale',
      'inv:return',
      'inv:transfer',
      'inv:adjust',
      'rep:view'
    ],
    auditor: ['gl:view', 'inv:view', 'rep:view', 'rep:export', 'audit:view', 'integrity:run'],
    viewer: ['gl:view', 'inv:view', 'rep:view']
  });

  function normalizeOrgId(orgId) {
    if (global.GC_INFRA_SCALING?.normalizeTenantContext) {
      return (
        global.GC_INFRA_SCALING.normalizeTenantContext({ organization_id: orgId }).organization_id ||
        'default-org'
      );
    }
    const clean = String(orgId || '').trim();
    return clean || 'default-org';
  }

  function getStorageKey(orgId) {
    return `${SECURITY_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function computeHash(text) {
    const str = String(text || '');
    let hash = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function createDefaultState(orgId) {
    const cleanOrg = normalizeOrgId(orgId);
    return {
      organization_id: cleanOrg,
      currentUser: {
        userId: 'usr-admin-01',
        name: 'المدير العام',
        role: 'admin',
        branch_id: 'main-branch'
      },
      auditTrail: [],
      syncQueue: [],
      idempotencyMap: {},
      updatedAt: null
    };
  }

  function loadState(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const fallback = createDefaultState(cleanOrg);
    try {
      const raw = global.localStorage?.getItem(getStorageKey(cleanOrg));
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        organization_id: cleanOrg,
        currentUser:
          parsed.currentUser && typeof parsed.currentUser === 'object'
            ? { ...fallback.currentUser, ...parsed.currentUser }
            : fallback.currentUser,
        auditTrail: Array.isArray(parsed.auditTrail) ? parsed.auditTrail : [],
        syncQueue: Array.isArray(parsed.syncQueue) ? parsed.syncQueue : [],
        idempotencyMap:
          parsed.idempotencyMap && typeof parsed.idempotencyMap === 'object'
            ? parsed.idempotencyMap
            : {},
        updatedAt: parsed.updatedAt || null
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveState(orgId, state) {
    const cleanOrg = normalizeOrgId(orgId);
    const payload = {
      organization_id: cleanOrg,
      currentUser: state.currentUser,
      // الحفاظ على السجل غير قابل للتعديل بحماية كل عنصر بـ Object.freeze عند المعالجة
      auditTrail: Array.isArray(state.auditTrail) ? state.auditTrail : [],
      syncQueue: Array.isArray(state.syncQueue) ? state.syncQueue : [],
      idempotencyMap: state.idempotencyMap || {},
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetSecurityState(orgId = 'default-org') {
    const fresh = createDefaultState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  // ===========================================================================
  // 1. نظام الصلاحيات (RBAC)
  // ===========================================================================
  function getCurrentUser(orgId = 'default-org') {
    return { ...loadState(orgId).currentUser };
  }

  function setCurrentUser(orgId = 'default-org', userInfo = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const role = String(userInfo.role || state.currentUser.role || 'viewer').trim();
    const nextUser = {
      userId: String(userInfo.userId || state.currentUser.userId || 'usr-01').trim(),
      name: String(userInfo.name || state.currentUser.name || 'مستخدم النظام').trim(),
      role: ROLE_PERMISSIONS[role] ? role : 'viewer',
      branch_id: String(userInfo.branch_id || state.currentUser.branch_id || 'main-branch').trim()
    };
    state.currentUser = nextUser;
    saveState(cleanOrg, state);

    recordAuditEvent(cleanOrg, {
      action: 'rbac:set_user',
      resource: 'session',
      status: 'allowed',
      details: { user: nextUser }
    });

    return { ok: true, organization_id: cleanOrg, user: nextUser };
  }

  function hasPermission(orgId = 'default-org', permission = '', explicitUser = null) {
    const user = explicitUser || getCurrentUser(orgId);
    const perms = ROLE_PERMISSIONS[user.role] || [];
    if (perms.includes('*')) return true;
    return perms.includes(String(permission || '').trim());
  }

  function authorizeAction(orgId = 'default-org', permission = '', context = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const user = context.user || getCurrentUser(cleanOrg);
    const allowed = hasPermission(cleanOrg, permission, user);

    if (!allowed) {
      recordAuditEvent(cleanOrg, {
        action: permission,
        resource: context.resource || 'erp_operation',
        reference: context.reference || null,
        branch_id: context.branch_id || user.branch_id,
        idempotencyKey: context.idempotencyKey || null,
        status: 'denied',
        user,
        details: { reason: `الدور (${user.role}) لا يملك صلاحية ${permission}` }
      });

      return {
        ok: false,
        allowed: false,
        organization_id: cleanOrg,
        user,
        error: `مرفوض أمنياً: المستخدم (${user.name} - ${user.role}) لا يملك الصلاحية (${permission}).`
      };
    }

    return {
      ok: true,
      allowed: true,
      organization_id: cleanOrg,
      user
    };
  }

  // ===========================================================================
  // 2. سجل التدقيق غير القابل للتعديل (Immutable Audit Trail)
  // ===========================================================================
  function recordAuditEvent(orgId = 'default-org', event = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const user = event.user || state.currentUser;

    const prevRecord =
      state.auditTrail.length > 0 ? state.auditTrail[state.auditTrail.length - 1] : null;
    const prevHash = prevRecord ? prevRecord.entryHash : '00000000';

    const recordCore = {
      seq: state.auditTrail.length + 1,
      id: `AUD-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      organization_id: cleanOrg,
      branch_id: String(event.branch_id || user.branch_id || 'main-branch').trim(),
      timestamp: new Date().toISOString(),
      actor: {
        userId: user.userId,
        name: user.name,
        role: user.role
      },
      action: String(event.action || 'operation').trim(),
      resource: String(event.resource || 'ledger').trim(),
      reference: event.reference ? String(event.reference).trim() : null,
      idempotencyKey: event.idempotencyKey ? String(event.idempotencyKey).trim() : null,
      status: String(event.status || 'success').trim(),
      details: event.details || {},
      prevHash
    };

    const entryHash = computeHash(JSON.stringify(recordCore));
    const immutableRecord = Object.freeze({
      ...recordCore,
      entryHash
    });

    state.auditTrail.push(immutableRecord);
    saveState(cleanOrg, state);

    try {
      if (global.GC_DEEP_MEMORY && typeof global.GC_DEEP_MEMORY.recordObservation === 'function') {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: cleanOrg,
          category: 'audit_trail',
          title: `تدقيق (${immutableRecord.status}): ${immutableRecord.action}`,
          summary: `المستخدم=${immutableRecord.actor.name} (${immutableRecord.actor.role}) | المرجع=${immutableRecord.reference || '-'} | Hash=${entryHash}`,
          tags: ['audit_trail', immutableRecord.status, `role:${immutableRecord.actor.role}`],
          metadata: {
            auditId: immutableRecord.id,
            action: immutableRecord.action,
            status: immutableRecord.status,
            actor: immutableRecord.actor,
            reference: immutableRecord.reference,
            entryHash
          }
        });
      }
    } catch (_) {
      // تجاهل إذا لم تتوفر طبقة الذاكرة
    }

    return immutableRecord;
  }

  function getAuditTrail(orgId = 'default-org', filters = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    let list = [...state.auditTrail];

    if (filters.action) {
      list = list.filter((r) => r.action === String(filters.action).trim());
    }
    if (filters.status) {
      list = list.filter((r) => r.status === String(filters.status).trim());
    }
    if (filters.userId) {
      list = list.filter((r) => r.actor?.userId === String(filters.userId).trim());
    }
    if (filters.branch_id) {
      list = list.filter((r) => r.branch_id === String(filters.branch_id).trim());
    }

    return {
      ok: true,
      organization_id: cleanOrg,
      count: list.length,
      records: list
    };
  }

  function verifyAuditTrailIntegrity(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const trail = state.auditTrail || [];
    const errors = [];

    let expectedPrevHash = '00000000';
    for (let i = 0; i < trail.length; i += 1) {
      const rec = trail[i];
      if (rec.organization_id !== cleanOrg) {
        errors.push(`السجل #${i + 1} (${rec.id}) يحمل organization_id مخالفاً.`);
      }
      if (rec.prevHash !== expectedPrevHash) {
        errors.push(`انقطاع السلسلة في السجل #${i + 1} (${rec.id}): prevHash غير متطابق.`);
      }
      const { entryHash, ...core } = rec;
      const recomputed = computeHash(JSON.stringify(core));
      if (entryHash !== recomputed) {
        errors.push(`تم التلاعب بمحتوى السجل #${i + 1} (${rec.id}): entryHash غير متطابق.`);
      }
      expectedPrevHash = entryHash;
    }

    return {
      ok: errors.length === 0,
      organization_id: cleanOrg,
      verifiedCount: trail.length,
      errors
    };
  }

  // ===========================================================================
  // 3. طابور المزامنة الموحد (Sync Queue) مع Idempotency Key والعمل دون إنترنت
  // ===========================================================================
  function isOnline() {
    if (typeof global.navigator?.onLine === 'boolean') {
      return global.navigator.onLine;
    }
    return true;
  }

  function executeQueuedOperationLocally(orgId, op) {
    const gl = global.GC_GENERAL_LEDGER;
    const inv = global.GC_INVENTORY_WAC;

    if (op.operationType === 'post_journal_entry' && gl?.postJournalEntry) {
      return gl.postJournalEntry({
        organization_id: orgId,
        ...op.payload,
        idempotencyKey: op.idempotencyKey
      });
    }
    if (op.operationType === 'post_event' && gl?.postEvent) {
      return gl.postEvent(
        op.payload.eventType,
        { ...op.payload.data, idempotencyKey: op.idempotencyKey },
        { organization_id: orgId, ...(op.payload.meta || {}) }
      );
    }
    if (op.operationType === 'purchase_receipt' && inv?.recordPurchaseReceipt) {
      return inv.recordPurchaseReceipt(
        { organization_id: orgId, ...op.payload, idempotencyKey: op.idempotencyKey },
        { organization_id: orgId }
      );
    }
    if (op.operationType === 'sale_issue' && inv?.recordSaleIssue) {
      return inv.recordSaleIssue(
        { organization_id: orgId, ...op.payload, idempotencyKey: op.idempotencyKey },
        { organization_id: orgId }
      );
    }
    if (op.operationType === 'stock_adjustment' && inv?.recordStockAdjustment) {
      return inv.recordStockAdjustment(
        { organization_id: orgId, ...op.payload, idempotencyKey: op.idempotencyKey },
        { organization_id: orgId }
      );
    }

    return { ok: false, error: `نوع عملية غير مدعوم في طابور المزامنة: ${op.operationType}` };
  }

  function enqueueOperation(orgId = 'default-org', opInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const user = getCurrentUser(cleanOrg);

    const operationType = String(opInput.operationType || '').trim();
    const requiredPermission = String(opInput.permission || 'gl:post').trim();
    const idempotencyKey =
      String(opInput.idempotencyKey || '').trim() ||
      `idem-${cleanOrg}-${operationType}-${computeHash(JSON.stringify(opInput.payload || {}))}`;

    const auth = authorizeAction(cleanOrg, requiredPermission, {
      user,
      resource: 'sync_queue',
      reference: opInput.reference || null,
      branch_id: opInput.branch_id || user.branch_id,
      idempotencyKey
    });

    if (!auth.ok) {
      return auth;
    }

    // منع التكرار عبر Idempotency Key
    if (state.idempotencyMap[idempotencyKey]) {
      const existingId = state.idempotencyMap[idempotencyKey];
      const existingItem = state.syncQueue.find((q) => q.id === existingId) || null;
      recordAuditEvent(cleanOrg, {
        action: 'sync:deduplicated',
        resource: 'sync_queue',
        reference: opInput.reference || existingItem?.reference || null,
        idempotencyKey,
        status: 'duplicate_prevented',
        user
      });
      return {
        ok: true,
        duplicate: true,
        organization_id: cleanOrg,
        idempotencyKey,
        queueItem: existingItem
      };
    }

    const queueItem = {
      id: `Q-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      organization_id: cleanOrg,
      branch_id: String(opInput.branch_id || user.branch_id || 'main-branch').trim(),
      operationType,
      reference: opInput.reference ? String(opInput.reference).trim() : null,
      idempotencyKey,
      payload: opInput.payload || {},
      status: 'pending', // 'pending' | 'synced' | 'failed'
      attempts: 0,
      lastError: null,
      createdAt: new Date().toISOString(),
      syncedAt: null,
      createdBy: { userId: user.userId, name: user.name, role: user.role }
    };

    state.syncQueue.push(queueItem);
    state.idempotencyMap[idempotencyKey] = queueItem.id;
    saveState(cleanOrg, state);

    recordAuditEvent(cleanOrg, {
      action: 'sync:enqueue',
      resource: 'sync_queue',
      reference: queueItem.reference,
      branch_id: queueItem.branch_id,
      idempotencyKey,
      status: 'queued',
      user,
      details: { queueId: queueItem.id, operationType, online: isOnline() }
    });

    // إذا طُلب التنفيذ الفوري وكان النظام متصلاً أو سُمح بالتنفيذ المحلي
    if (opInput.immediate !== false && (isOnline() || opInput.allowOfflineLocal !== false)) {
      return flushSyncQueue(cleanOrg, { targetQueueId: queueItem.id });
    }

    return {
      ok: true,
      duplicate: false,
      organization_id: cleanOrg,
      queueItem
    };
  }

  function flushSyncQueue(orgId = 'default-org', options = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const user = getCurrentUser(cleanOrg);

    let processedCount = 0;
    let syncedCount = 0;
    let failedCount = 0;
    const results = [];

    for (const item of state.syncQueue) {
      if (options.targetQueueId && item.id !== options.targetQueueId) continue;
      if (item.status === 'synced') continue;

      processedCount += 1;
      item.attempts = Number(item.attempts || 0) + 1;

      const execRes = executeQueuedOperationLocally(cleanOrg, item);
      if (execRes && execRes.ok) {
        item.status = 'synced';
        item.lastError = null;
        item.syncedAt = new Date().toISOString();
        syncedCount += 1;

        recordAuditEvent(cleanOrg, {
          action: `sync:executed:${item.operationType}`,
          resource: 'sync_queue',
          reference: item.reference,
          branch_id: item.branch_id,
          idempotencyKey: item.idempotencyKey,
          status: 'synced',
          user,
          details: { queueId: item.id, attempts: item.attempts }
        });
      } else {
        item.status = 'failed';
        item.lastError = execRes?.error || 'فشل تنفيذ العملية';
        failedCount += 1;

        recordAuditEvent(cleanOrg, {
          action: `sync:failed:${item.operationType}`,
          resource: 'sync_queue',
          reference: item.reference,
          branch_id: item.branch_id,
          idempotencyKey: item.idempotencyKey,
          status: 'failed',
          user,
          details: { queueId: item.id, error: item.lastError }
        });
      }

      results.push({ queueId: item.id, status: item.status, result: execRes });
    }

    saveState(cleanOrg, state);

    return {
      ok: failedCount === 0,
      organization_id: cleanOrg,
      online: isOnline(),
      processedCount,
      syncedCount,
      failedCount,
      pendingCount: state.syncQueue.filter((q) => q.status !== 'synced').length,
      results
    };
  }

  function getSyncQueueStatus(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const pending = state.syncQueue.filter((q) => q.status === 'pending');
    const synced = state.syncQueue.filter((q) => q.status === 'synced');
    const failed = state.syncQueue.filter((q) => q.status === 'failed');

    return {
      ok: true,
      organization_id: cleanOrg,
      online: isOnline(),
      total: state.syncQueue.length,
      pendingCount: pending.length,
      syncedCount: synced.length,
      failedCount: failed.length,
      queue: state.syncQueue
    };
  }

  global.GC_SECURITY_SYNC = {
    SECURITY_PREFIX,
    ROLE_PERMISSIONS,
    normalizeOrgId,
    loadState,
    resetSecurityState,
    getCurrentUser,
    setCurrentUser,
    hasPermission,
    authorizeAction,
    recordAuditEvent,
    getAuditTrail,
    verifyAuditTrailIntegrity,
    isOnline,
    enqueueOperation,
    flushSyncQueue,
    getSyncQueueStatus
  };
})(window);
