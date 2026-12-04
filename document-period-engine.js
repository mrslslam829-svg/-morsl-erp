(function (global) {
  'use strict';

  const DOC_STORAGE_PREFIX = 'gc_doc_period_v1__';

  const VALID_DOC_TYPES = Object.freeze([
    'quotation',
    'sales_order',
    'delivery_note',
    'tax_invoice',
    'credit_note',
    'debit_note'
  ]);

  const ALLOWED_FLOW_PARENTS = Object.freeze({
    quotation: [],
    sales_order: ['quotation'],
    delivery_note: ['sales_order'],
    tax_invoice: ['delivery_note', 'sales_order'],
    credit_note: ['tax_invoice'],
    debit_note: ['tax_invoice']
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
    return `${DOC_STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function toPeriodKey(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    if (Number.isNaN(d.getTime())) {
      const now = new Date();
      return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  function createEmptyState(orgId) {
    return {
      organization_id: normalizeOrgId(orgId),
      lockedPeriods: {}, // periodKey ('YYYY-MM') -> { periodKey, lockedAt, reason, lockedBy }
      documents: {}, // docId -> document object
      reversals: [], // { reversalId, originalEntryId, reversalEntryId, reason, periodKey, createdAt }
      updatedAt: null
    };
  }

  function loadState(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const fallback = createEmptyState(cleanOrg);
    try {
      const raw = global.localStorage?.getItem(getStorageKey(cleanOrg));
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        organization_id: cleanOrg,
        lockedPeriods:
          parsed.lockedPeriods && typeof parsed.lockedPeriods === 'object'
            ? parsed.lockedPeriods
            : {},
        documents:
          parsed.documents && typeof parsed.documents === 'object' ? parsed.documents : {},
        reversals: Array.isArray(parsed.reversals) ? parsed.reversals : [],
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
      lockedPeriods: state.lockedPeriods || {},
      documents: state.documents || {},
      reversals: Array.isArray(state.reversals) ? state.reversals : [],
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetDocPeriodState(orgId = 'default-org') {
    const fresh = createEmptyState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  function logAuditAndMemory(orgId, action, reference, summary, details = {}, branchId = 'main-branch') {
    try {
      if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
        global.GC_SECURITY_SYNC.recordAuditEvent(orgId, {
          action,
          resource: 'doc_period_engine',
          reference,
          branch_id: branchId,
          status: 'success',
          details
        });
      }
      if (global.GC_DEEP_MEMORY?.recordObservation) {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: orgId,
          category: 'doc_period_engine',
          title: `${action}: ${reference}`,
          summary,
          tags: ['doc_flow', 'period_lock', action],
          metadata: details
        });
      }
    } catch (_) {
      // تجاهل أخطاء الطبقات الاختيارية
    }
  }

  // ===========================================================================
  // 1. قفل وفتح الفترات المحاسبية التاريخية (Period Lock)
  // ===========================================================================
  function lockAccountingPeriod(orgId = 'default-org', periodKey = '', reason = 'إقفال فترة محاسبية') {
    const cleanOrg = normalizeOrgId(orgId);
    const key = String(periodKey || '').trim();
    if (!/^\d{4}-\d{2}$/.test(key)) {
      return { ok: false, error: 'صيغة الفترة المحاسبية يجب أن تكون YYYY-MM مثل 2026-11.' };
    }

    const auth = global.GC_SECURITY_SYNC?.authorizeAction
      ? global.GC_SECURITY_SYNC.authorizeAction(cleanOrg, 'gl:close_year', {
          resource: 'accounting_period',
          reference: key
        })
      : { ok: true, user: { name: 'system' } };

    if (auth && auth.ok === false) {
      return auth;
    }

    const state = loadState(cleanOrg);
    state.lockedPeriods[key] = {
      periodKey: key,
      locked: true,
      reason: String(reason || 'إقفال فترة محاسبية').trim(),
      lockedAt: new Date().toISOString(),
      lockedBy: auth?.user?.name || 'admin'
    };
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'period:lock',
      key,
      `قفل الفترة المحاسبية ${key} (${state.lockedPeriods[key].reason})`,
      state.lockedPeriods[key]
    );

    return { ok: true, organization_id: cleanOrg, period: state.lockedPeriods[key] };
  }

  function unlockAccountingPeriod(orgId = 'default-org', periodKey = '', reason = 'إعادة فتح فترة بتصريح') {
    const cleanOrg = normalizeOrgId(orgId);
    const key = String(periodKey || '').trim();
    const auth = global.GC_SECURITY_SYNC?.authorizeAction
      ? global.GC_SECURITY_SYNC.authorizeAction(cleanOrg, 'gl:close_year', {
          resource: 'accounting_period',
          reference: key
        })
      : { ok: true, user: { name: 'admin' } };

    if (auth && auth.ok === false) {
      return auth;
    }

    const state = loadState(cleanOrg);
    if (!state.lockedPeriods[key]) {
      return { ok: false, error: `الفترة ${key} غير مقفلة.` };
    }

    delete state.lockedPeriods[key];
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'period:unlock',
      key,
      `فتح الفترة المحاسبية ${key} (${reason})`,
      { periodKey: key, reason }
    );

    return { ok: true, organization_id: cleanOrg, periodKey: key, unlocked: true };
  }

  function isDateInLockedPeriod(orgId = 'default-org', dateInput = new Date().toISOString()) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const key = toPeriodKey(dateInput);
    const lockInfo = state.lockedPeriods[key];
    return {
      locked: Boolean(lockInfo && lockInfo.locked),
      periodKey: key,
      lockInfo: lockInfo || null
    };
  }

  function assertPeriodOpen(orgId = 'default-org', dateInput = new Date().toISOString(), reference = '') {
    const check = isDateInLockedPeriod(orgId, dateInput);
    if (check.locked) {
      if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
        global.GC_SECURITY_SYNC.recordAuditEvent(orgId, {
          action: 'period:blocked_posting',
          resource: 'accounting_period',
          reference: reference || check.periodKey,
          status: 'denied',
          details: { periodKey: check.periodKey, lockInfo: check.lockInfo }
        });
      }
      return {
        ok: false,
        error: `الفترة المحاسبية (${check.periodKey}) مقفلة؛ يُمنع الترحيل أو التعديل أو الإشعار عليها.`
      };
    }
    return { ok: true, periodKey: check.periodKey };
  }

  // ===========================================================================
  // 2. الدورة المستندية الصارمة (Quotation -> SO -> DN -> Tax Invoice -> CN/DN)
  // ===========================================================================
  function createDocument(orgId = 'default-org', docInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const docType = String(docInput.docType || '').trim();
    if (!VALID_DOC_TYPES.includes(docType)) {
      return { ok: false, error: `نوع المستند غير صالح: ${docType}` };
    }

    const docDate = docInput.date || new Date().toISOString();
    const periodCheck = assertPeriodOpen(cleanOrg, docDate, docInput.reference || docType);
    if (!periodCheck.ok) {
      return periodCheck;
    }

    const parentDocId = docInput.parentDocId ? String(docInput.parentDocId).trim() : null;
    const allowedParents = ALLOWED_FLOW_PARENTS[docType] || [];
    let parentDoc = null;

    if (parentDocId) {
      parentDoc = state.documents[parentDocId];
      if (!parentDoc) {
        return { ok: false, error: `المستند الأب غير موجود: ${parentDocId}` };
      }
      if (parentDoc.status === 'void' || parentDoc.status === 'reversed') {
        return { ok: false, error: `لا يمكن البناء على مستند ملغى أو معكوس (${parentDoc.docId}).` };
      }
      if (allowedParents.length > 0 && !allowedParents.includes(parentDoc.docType)) {
        return {
          ok: false,
          error: `تسلسل غير مسموح: لا يمكن إصدار (${docType}) مباشرة من (${parentDoc.docType}). المسموح: ${allowedParents.join(', ')}`
        };
      }
    } else if (allowedParents.length > 0 && docInput.strictFlow !== false) {
      return {
        ok: false,
        error: `المستند (${docType}) يتطلب مستنداً أساسياً سابقاً ضمن الدورة (${allowedParents.join(' أو ')}).`
      };
    }

    const lines = Array.isArray(docInput.lines) ? docInput.lines : [];
    const vatRate = typeof docInput.vatRate === 'number' ? docInput.vatRate : 0.15;

    let subtotal = 0;
    const normalizedLines = lines.map((l) => {
      const qty = Number(l.qty || 1);
      const unitPrice = roundMoney(l.unitPrice ?? l.price ?? 0);
      const lineTotal = roundMoney(l.lineTotal ?? qty * unitPrice);
      subtotal = roundMoney(subtotal + lineTotal);
      return {
        itemCode: String(l.itemCode || 'ITEM-GEN').trim(),
        name: String(l.name || l.itemCode || 'صنف').trim(),
        qty,
        unitPrice,
        lineTotal
      };
    });

    const vatAmount =
      typeof docInput.vatAmount === 'number'
        ? roundMoney(docInput.vatAmount)
        : roundMoney(subtotal * vatRate);
    const grandTotal = roundMoney(subtotal + vatAmount);

    const docId =
      String(docInput.docId || '').trim() ||
      `${docType.toUpperCase()}-${Date.now().toString().slice(-6)}-${Math.random()
        .toString(36)
        .slice(2, 5)
        .toUpperCase()}`;

    const docRecord = {
      docId,
      organization_id: cleanOrg,
      branch_id: String(docInput.branch_id || parentDoc?.branch_id || 'main-branch').trim(),
      docType,
      parentDocId: parentDoc ? parentDoc.docId : null,
      childDocIds: [],
      partyId: docInput.partyId || parentDoc?.partyId || null,
      customerName: docInput.customerName || parentDoc?.customerName || 'عميل',
      date: docDate,
      periodKey: periodCheck.periodKey,
      status: docInput.status || 'approved',
      lines: normalizedLines,
      subtotal,
      vatAmount,
      grandTotal,
      journalEntryId: null,
      createdAt: new Date().toISOString()
    };

    // أثر محاسبي أو مخزني عند الفاتورة الضريبية أو الإشعار الدائن/المدين
    if (docType === 'tax_invoice' || docType === 'credit_note' || docType === 'debit_note') {
      const gl = global.GC_GENERAL_LEDGER;
      if (gl?.postJournalEntry && grandTotal > 0) {
        const isCreditNote = docType === 'credit_note';
        const arOrCashAcc = String(docInput.receivableAccount || '1021').trim();
        const revAcc = String(docInput.revenueAccount || '4101').trim();
        const vatAcc = String(docInput.vatAccount || '2151').trim();

        const glLines = [];
        if (!isCreditNote) {
          // فاتورة ضريبية أو إشعار مدين: زيادة المدين (العملاء) مقابل الإيراد والضريبة
          glLines.push({ accountCode: arOrCashAcc, debit: grandTotal, credit: 0, memo: `${docType} ${docId}` });
          if (subtotal > 0) {
            glLines.push({ accountCode: revAcc, debit: 0, credit: subtotal, memo: 'إيراد مبيعات' });
          }
          if (vatAmount > 0) {
            glLines.push({ accountCode: vatAcc, debit: 0, credit: vatAmount, memo: 'ضريبة مخرجات' });
          }
        } else {
          // إشعار دائن: عكس أثر الفاتورة (تخفيض الإيراد والضريبة مقابل تخفيض العميل)
          if (subtotal > 0) {
            glLines.push({ accountCode: revAcc, debit: subtotal, credit: 0, memo: `مرتجع/إشعار دائن ${docId}` });
          }
          if (vatAmount > 0) {
            glLines.push({ accountCode: vatAcc, debit: vatAmount, credit: 0, memo: 'تسوية ضريبة إشعار دائن' });
          }
          glLines.push({ accountCode: arOrCashAcc, debit: 0, credit: grandTotal, memo: 'تخفيض رصيد العميل' });
        }

        const posting = gl.postJournalEntry({
          organization_id: cleanOrg,
          branch_id: docRecord.branch_id,
          reference: docId,
          eventType: `doc_${docType}`,
          date: docDate,
          idempotencyKey: docInput.idempotencyKey || `idem-doc-${cleanOrg}-${docId}`,
          memo: docInput.memo || `مستند ${docType} رقم ${docId}`,
          lines: glLines
        });

        if (posting && posting.ok === false) {
          return { ok: false, error: posting.error, posting };
        }
        docRecord.journalEntryId = posting?.entry?.id || null;
      }
    }

    state.documents[docId] = docRecord;
    if (parentDoc) {
      parentDoc.childDocIds = Array.isArray(parentDoc.childDocIds) ? parentDoc.childDocIds : [];
      parentDoc.childDocIds.push(docId);
      if (docType === 'delivery_note') parentDoc.status = 'fulfilled';
      if (docType === 'tax_invoice') parentDoc.status = 'invoiced';
      state.documents[parentDoc.docId] = parentDoc;
    }

    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      `doc:create:${docType}`,
      docId,
      `إنشاء مستند (${docType}) رقم ${docId} بإجمالي ${grandTotal} (فترة ${docRecord.periodKey})`,
      { docId, docType, parentDocId, grandTotal, periodKey: docRecord.periodKey },
      docRecord.branch_id
    );

    return { ok: true, organization_id: cleanOrg, document: docRecord };
  }

  function getDocumentFlow(orgId = 'default-org', docId = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const startDoc = state.documents[String(docId || '').trim()];
    if (!startDoc) {
      return { ok: false, error: `المستند غير موجود: ${docId}` };
    }

    // الصعود لأول مستند في السلسلة
    let root = startDoc;
    while (root.parentDocId && state.documents[root.parentDocId]) {
      root = state.documents[root.parentDocId];
    }

    const chain = [];
    const queue = [root];
    const visited = new Set();

    while (queue.length > 0) {
      const curr = queue.shift();
      if (!curr || visited.has(curr.docId)) continue;
      visited.add(curr.docId);
      chain.push(curr);
      for (const childId of curr.childDocIds || []) {
        if (state.documents[childId]) queue.push(state.documents[childId]);
      }
    }

    return { ok: true, organization_id: cleanOrg, rootDocId: root.docId, chain };
  }

  // ===========================================================================
  // 3. منع التعديل العشوائي والقيود العكسية الموثقة (Reversal Entries)
  // ===========================================================================
  function preventDirectEntryMutation(orgId = 'default-org', entryId = '') {
    const cleanOrg = normalizeOrgId(orgId);
    if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
      global.GC_SECURITY_SYNC.recordAuditEvent(cleanOrg, {
        action: 'gl:direct_mutation_blocked',
        resource: 'journal_entry',
        reference: entryId,
        status: 'denied',
        details: { reason: 'يُمنع تعديل أو حذف القيود المرحلة مباشرة؛ استخدم القيد العكسي.' }
      });
    }
    return {
      ok: false,
      blocked: true,
      error: 'ممنوع تعديل أو حذف القيد المرحّل مباشرة. يُرجى استخدام postReversalEntry لتوليد قيد عكسي موثق.'
    };
  }

  function postReversalEntry(orgId = 'default-org', reversalInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const auth = global.GC_SECURITY_SYNC?.authorizeAction
      ? global.GC_SECURITY_SYNC.authorizeAction(cleanOrg, 'gl:post', {
          resource: 'reversal_entry',
          reference: reversalInput.entryId || reversalInput.reference || ''
        })
      : { ok: true };

    if (auth && auth.ok === false) {
      return auth;
    }

    const gl = global.GC_GENERAL_LEDGER;
    const ledgerState = gl?.loadLedgerState ? gl.loadLedgerState(cleanOrg) : { entries: [] };
    const targetId = String(reversalInput.entryId || '').trim();
    const targetRef = String(reversalInput.reference || '').trim();

    const originalEntry = (ledgerState.entries || []).find(
      (e) => (targetId && e.id === targetId) || (targetRef && e.reference === targetRef)
    );

    if (!originalEntry) {
      return { ok: false, error: 'القيد المحاسبي الأصلي المراد عكسه غير موجود.' };
    }

    const alreadyReversed = state.reversals.some((r) => r.originalEntryId === originalEntry.id);
    if (alreadyReversed && reversalInput.allowMultipleReversals !== true) {
      return { ok: false, error: `القيد (${originalEntry.id}) تم عكسه مسبقاً.` };
    }

    const reversalDate = reversalInput.date || new Date().toISOString();
    const periodCheck = assertPeriodOpen(cleanOrg, reversalDate, originalEntry.id);
    if (!periodCheck.ok) {
      return periodCheck;
    }

    const reason = String(reversalInput.reason || 'قيد عكسي تصحيحي موثق').trim();
    const reversedLines = (originalEntry.lines || []).map((line) => ({
      accountCode: line.accountCode,
      debit: roundMoney(line.credit || 0),
      credit: roundMoney(line.debit || 0),
      branch_id: line.branch_id || originalEntry.branch_id || 'main-branch',
      cost_center_id: line.cost_center_id || originalEntry.cost_center_id || 'general-cc',
      itemCode: line.itemCode || null,
      memo: `عكس القيد (${originalEntry.id}): ${reason}`
    }));

    const reversalRef = String(reversalInput.reversalReference || `REV-${originalEntry.id}`).trim();
    const posting = gl.postJournalEntry({
      organization_id: cleanOrg,
      branch_id: originalEntry.branch_id || 'main-branch',
      cost_center_id: originalEntry.cost_center_id || 'general-cc',
      reference: reversalRef,
      eventType: 'reversal_entry',
      date: reversalDate,
      idempotencyKey:
        reversalInput.idempotencyKey || `idem-rev-${cleanOrg}-${originalEntry.id}`,
      memo: `قيد عكسي للقيد ${originalEntry.id} — السبب: ${reason}`,
      lines: reversedLines
    });

    if (!posting || posting.ok === false) {
      return { ok: false, error: posting?.error || 'فشل ترحيل القيد العكسي.', posting };
    }

    const reversalRecord = {
      reversalId: `RVL-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      originalEntryId: originalEntry.id,
      originalReference: originalEntry.reference,
      reversalEntryId: posting.entry?.id || null,
      reversalReference: reversalRef,
      reason,
      periodKey: periodCheck.periodKey,
      createdAt: new Date().toISOString()
    };

    state.reversals.push(reversalRecord);
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'gl:reversal_posted',
      reversalRecord.reversalEntryId || reversalRef,
      `ترحيل قيد عكسي للقيد ${originalEntry.id} (السبب: ${reason})`,
      reversalRecord,
      originalEntry.branch_id || 'main-branch'
    );

    return {
      ok: true,
      organization_id: cleanOrg,
      reversal: reversalRecord,
      posting
    };
  }

  global.GC_DOC_PERIOD_ENGINE = {
    DOC_STORAGE_PREFIX,
    VALID_DOC_TYPES,
    ALLOWED_FLOW_PARENTS,
    normalizeOrgId,
    toPeriodKey,
    loadState,
    resetDocPeriodState,
    lockAccountingPeriod,
    unlockAccountingPeriod,
    isDateInLockedPeriod,
    assertPeriodOpen,
    createDocument,
    getDocumentFlow,
    preventDirectEntryMutation,
    postReversalEntry
  };
})(window);
