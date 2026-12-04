(function (global) {
  'use strict';

  function hookWorkflows() {
    const wf = global.GC_ENTERPRISE_WORKFLOWS;
    const mem = global.GC_DEEP_MEMORY;
    if (!wf || !mem || typeof wf.decideApprovalRequest !== 'function' || wf._memoryHooked) {
      return false;
    }

    const originalDecide = wf.decideApprovalRequest.bind(wf);
    wf.decideApprovalRequest = function (requestId, decision = 'approved', note = '', input = {}) {
      const res = originalDecide(requestId, decision, note, input);
      if (res && res.ok && res.request) {
        try {
          mem.rememberDecision({
            organization_id: res.request.organization_id,
            branch_id: res.request.branch_id,
            actor: res.request.decidedBy || input.actor || 'مرسل',
            topic: 'workflow_approval',
            entityType: res.request.module || 'workflow',
            entityId: res.request.id,
            decision: res.request.status,
            rationale: res.request.decisionNote || `قرار ${res.request.status} للطلب ${res.request.id}`,
            afterSnapshot: {
              status: res.request.status,
              amount: res.request.amount,
              refId: res.request.refId || null
            }
          });
        } catch (_) {}
      }
      return res;
    };

    wf._memoryHooked = true;
    return true;
  }

  function hookSyncConflicts() {
    const sync = global.GC_SYNC_LAYER10;
    const mem = global.GC_DEEP_MEMORY;
    if (!sync || !mem || sync._memoryHooked) return false;

    if (typeof sync.markConflict === 'function') {
      const origMark = sync.markConflict.bind(sync);
      sync.markConflict = function (idempotencyKey, reason = '', serverPayload = null, orgId = null) {
        const res = origMark(idempotencyKey, reason, serverPayload, orgId);
        if (res && res.ok && res.task) {
          try {
            mem.rememberObservation({
              organization_id: res.task.organization_id || orgId || 'default-org',
              branch_id: res.task.branch_id || 'الفرع الرئيسي',
              category: 'sync_conflict',
              severity: 'error',
              entityType: res.task.entityType || 'sync_task',
              entityId: String(idempotencyKey),
              summary: `تعارض مزامنة في المهمة ${idempotencyKey}: ${reason || 'تعارض نسخة'}`,
              metrics: { hasServerPayload: Boolean(serverPayload) }
            });
          } catch (_) {}
        }
        return res;
      };
    }

    if (typeof sync.resolveConflict === 'function') {
      const origResolve = sync.resolveConflict.bind(sync);
      sync.resolveConflict = function (idempotencyKey, strategy = 'latest', orgId = null) {
        const res = origResolve(idempotencyKey, strategy, orgId);
        if (res && res.ok && res.task) {
          try {
            mem.rememberDecision({
              organization_id: res.task.organization_id || orgId || 'default-org',
              branch_id: res.task.branch_id || 'الفرع الرئيسي',
              topic: 'sync_conflict_resolution',
              entityType: res.task.entityType || 'sync_task',
              entityId: String(idempotencyKey),
              decision: `resolved_via_${res.strategy || strategy}`,
              rationale: `تسوية تعارض المهمة ${idempotencyKey} باستخدام استراتيجية ${res.strategy || strategy}`,
              afterSnapshot: { status: res.task.status, resolvedAt: res.task.resolvedAt }
            });
          } catch (_) {}
        }
        return res;
      };
    }

    sync._memoryHooked = true;
    return true;
  }

  function captureSystemSnapshotMemory(orgId = null) {
    const mem = global.GC_DEEP_MEMORY;
    if (!mem || typeof mem.scanOperationalPatterns !== 'function') {
      return { ok: false, message: 'ذاكرة النظام غير متاحة.' };
    }

    const scan = mem.scanOperationalPatterns(orgId);
    const recorded = [];

    for (const p of scan.patterns || []) {
      const obsRes = mem.rememberObservation({
        organization_id: scan.organization_id,
        category: 'operational_pattern',
        severity: p.severity || 'warning',
        entityType: 'organization',
        entityId: scan.organization_id,
        summary: p.summary,
        metrics: { code: p.code, count: p.count || 0, totalAmount: p.totalAmount || 0 }
      });
      if (obsRes && obsRes.ok) recorded.push(obsRes.observation.id);
    }

    return {
      ok: true,
      organization_id: scan.organization_id,
      patternsFound: (scan.patterns || []).length,
      observationsRecorded: recorded.length,
      recordedIds: recorded
    };
  }

  function initAutoLink() {
    const wfHooked = hookWorkflows();
    const syncHooked = hookSyncConflicts();
    return {
      ok: true,
      workflowHooked: wfHooked,
      syncHooked: syncHooked
    };
  }

  initAutoLink();

  global.GC_MEMORY_AUTOLINK = {
    initAutoLink,
    hookWorkflows,
    hookSyncConflicts,
    captureSystemSnapshotMemory
  };
})(window);
