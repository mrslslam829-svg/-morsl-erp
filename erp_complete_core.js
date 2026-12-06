// =============================================================================
// morsl_erp - Complete Core Engine (JavaScript) - v1.1
// متطابق مع طبقات: GL, Inventory WAC, Security/Audit/Sync, Parties/POS, Reports, AI/Memory
// =============================================================================

(function (global) {
  'use strict';

  const STORAGE_PREFIX = 'morsl_erp_v1_';

  const DEFAULT_STATE = {
    organization: {
      organization_id: 'default-org',
      name: 'المنشأة الرئيسية',
      default_currency: 'SAR',
      vat_number: '',
      is_active: true
    },
    branches: [
      {
        branch_id: 'main-branch',
        name: 'الفرع الرئيسي',
        is_active: true
      }
    ],
    journalEntries: [],
    journalEntryLines: [],
    closedFiscalYears: [],
    inventoryItems: [],
    inventoryMovements: [],
    parties: [],
    vouchers: [],
    posInvoices: [],
    auditTrail: [],
    auditSeq: 0,
    lastAuditHash: 'GENESIS',
    syncQueue: [],
    deepMemoryRecords: [],
    systemSnapshots: []
  };

  function safeClone(obj) {
    try {
      return JSON.parse(JSON.stringify(obj));
    } catch (_) {
      return obj;
    }
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function round2(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function round6(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 1000000) / 1000000;
  }

  function simpleHash(inputStr) {
    const str = String(inputStr || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch + i;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
  }

  function getOrgStorageKey(orgId) {
    const cleanOrg = String(orgId || 'default-org').trim() || 'default-org';
    return STORAGE_PREFIX + cleanOrg;
  }

  function loadState(orgId) {
    const targetOrg = String(orgId || DEFAULT_STATE.organization.organization_id).trim() || 'default-org';
    const base = safeClone(DEFAULT_STATE);
    base.organization.organization_id = targetOrg;

    try {
      if (typeof global.localStorage !== 'undefined') {
        const raw = global.localStorage.getItem(getOrgStorageKey(targetOrg));
        if (raw) {
          const parsed = JSON.parse(raw);
          return Object.assign(base, parsed, {
            organization: Object.assign({}, base.organization, parsed.organization || {}, {
              organization_id: targetOrg
            })
          });
        }
      }
    } catch (err) {
      if (typeof global.addLog === 'function') {
        global.addLog('تحذير أثناء قراءة حالة النظام المحلية: ' + err.message);
      }
    }
    return base;
  }

  function saveState(state, orgId) {
    const targetOrg = String(
      orgId ||
      (state && state.organization && state.organization.organization_id) ||
      DEFAULT_STATE.organization.organization_id
    ).trim() || 'default-org';

    const payload = safeClone(state || DEFAULT_STATE);
    payload.organization = Object.assign({}, DEFAULT_STATE.organization, payload.organization || {}, {
      organization_id: targetOrg
    });

    try {
      if (typeof global.localStorage !== 'undefined') {
        global.localStorage.setItem(getOrgStorageKey(targetOrg), JSON.stringify(payload));
      }
      return true;
    } catch (err) {
      if (typeof global.addLog === 'function') {
        global.addLog('خطأ أثناء حفظ حالة النظام: ' + err.message);
      }
      return false;
    }
  }

  function appendAudit(state, entryData) {
    const nextSeq = Number(state.auditSeq || 0) + 1;
    const prevHash = String(state.lastAuditHash || 'GENESIS');
    const eventTimestamp = entryData.event_timestamp || nowIso();
    const rawForHash = JSON.stringify({
      seq: nextSeq,
      prevHash: prevHash,
      ts: eventTimestamp,
      action: entryData.action || 'event',
      resource: entryData.resource || 'system',
      reference: entryData.reference || null,
      status: entryData.status || 'ok',
      details: entryData.details || {}
    });
    const entryHash = simpleHash(rawForHash);

    const record = {
      id: entryData.id || 'AUD-' + nextSeq + '-' + Date.now().toString(36),
      organization_id: state.organization.organization_id,
      branch_id: entryData.branch_id || 'main-branch',
      seq: nextSeq,
      event_timestamp: eventTimestamp,
      actor: entryData.actor || { role: 'system' },
      action: String(entryData.action || 'action'),
      resource: String(entryData.resource || 'core'),
      reference: entryData.reference || null,
      idempotency_key: entryData.idempotency_key || null,
      status: String(entryData.status || 'success'),
      details: entryData.details || {},
      prev_hash: prevHash,
      entry_hash: entryHash
    };

    state.auditSeq = nextSeq;
    state.lastAuditHash = entryHash;
    state.auditTrail.push(record);
    return record;
  }

  function enqueueSync(state, opData) {
    const orgId = state.organization.organization_id;
    const idempKey = String(opData.idempotency_key || ('IDEMP-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)));

    const existing = state.syncQueue.find(function (item) {
      return item.organization_id === orgId && item.idempotency_key === idempKey;
    });
    if (existing) {
      return existing;
    }

    const job = {
      id: opData.id || 'SYNC-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      organization_id: orgId,
      branch_id: opData.branch_id || 'main-branch',
      operation_type: String(opData.operation_type || 'upsert'),
      reference: opData.reference || null,
      idempotency_key: idempKey,
      payload: opData.payload || {},
      status: 'pending',
      attempts: 0,
      last_error: null,
      created_at: nowIso(),
      updated_at: nowIso(),
      synced_at: null,
      created_by: opData.created_by || {}
    };

    state.syncQueue.push(job);
    return job;
  }

  function postJournalEntry(state, entryInput) {
    const linesInput = Array.isArray(entryInput.lines) ? entryInput.lines : [];
    if (linesInput.length < 2) {
      throw new Error('القيد المحاسبي يجب أن يحتوي على سطرين على الأقل.');
    }

    let totalDebit = 0;
    let totalCredit = 0;

    const normalizedLines = linesInput.map(function (ln, idx) {
      const debit = round2(ln.debit || 0);
      const credit = round2(ln.credit || 0);
      if (debit < 0 || credit < 0) {
        throw new Error('لا يُسمح بقيم مدينة أو دائنة سالبة.');
      }
      totalDebit = round2(totalDebit + debit);
      totalCredit = round2(totalCredit + credit);

      return {
        entry_id: entryInput.id || ('JE-' + Date.now()),
        organization_id: state.organization.organization_id,
        line_no: idx + 1,
        account_code: String(ln.account_code || ''),
        account_name: String(ln.account_name || ''),
        account_type: String(ln.account_type || 'general'),
        normal_balance: String(ln.normal_balance || (debit >= credit ? 'debit' : 'credit')),
        debit: debit,
        credit: credit,
        branch_id: ln.branch_id || entryInput.branch_id || 'main-branch',
        cost_center_id: ln.cost_center_id || entryInput.cost_center_id || 'general-cc',
        item_code: ln.item_code || null,
        memo: ln.memo || entryInput.memo || ''
      };
    });

    if (Math.abs(totalDebit - totalCredit) > 0.009) {
      throw new Error('القيد المحاسبي غير متوازن: المدين لا يساوي الدائن.');
    }

    const entryId = normalizedLines[0].entry_id;
    const entry = {
      id: entryId,
      organization_id: state.organization.organization_id,
      branch_id: entryInput.branch_id || 'main-branch',
      cost_center_id: entryInput.cost_center_id || 'general-cc',
      reference: String(entryInput.reference || entryId),
      event_type: String(entryInput.event_type || 'manual_journal'),
      posting_date: entryInput.posting_date || nowIso(),
      idempotency_key: entryInput.idempotency_key || ('JE-KEY-' + entryId),
      total_debit: totalDebit,
      total_credit: totalCredit,
      memo: entryInput.memo || '',
      created_at: nowIso()
    };

    const duplicate = state.journalEntries.find(function (je) {
      return je.organization_id === entry.organization_id && je.idempotency_key === entry.idempotency_key;
    });
    if (duplicate) {
      return { entry: duplicate, lines: state.journalEntryLines.filter(function (l) { return l.entry_id === duplicate.id; }) };
    }

    state.journalEntries.push(entry);
    normalizedLines.forEach(function (l) {
      state.journalEntryLines.push(l);
    });

    appendAudit(state, {
      branch_id: entry.branch_id,
      action: 'post_journal_entry',
      resource: 'journal_entries',
      reference: entry.reference,
      idempotency_key: entry.idempotency_key,
      status: 'posted',
      details: { entry_id: entry.id, total_debit: totalDebit, total_credit: totalCredit }
    });

    enqueueSync(state, {
      branch_id: entry.branch_id,
      operation_type: 'journal_entry',
      reference: entry.reference,
      idempotency_key: entry.idempotency_key,
      payload: { entry: entry, lines: normalizedLines }
    });

    return { entry: entry, lines: normalizedLines };
  }

  function recordInventoryMovement(state, movInput) {
    const itemCode = String(movInput.item_code || '').trim();
    if (!itemCode) {
      throw new Error('رمز الصنف (item_code) مطلوب.');
    }

    const branchId = String(movInput.branch_id || 'main-branch');
    const enteredQty = Number(movInput.entered_qty || 0);
    const factor = Number(movInput.factor_to_base || 1) || 1;
    const baseQty = Number(movInput.base_qty !== undefined ? movInput.base_qty : enteredQty * factor);
    const movementType = String(movInput.movement_type || 'in');

    let item = state.inventoryItems.find(function (it) {
      return it.organization_id === state.organization.organization_id && it.item_code === itemCode;
    });

    if (!item) {
      item = {
        organization_id: state.organization.organization_id,
        item_code: itemCode,
        name: movInput.item_name || itemCode,
        barcode: movInput.barcode || null,
        base_unit: movInput.unit || 'piece',
        uoms: movInput.uoms || {},
        wac: 0,
        balances_by_branch: {},
        updated_at: nowIso()
      };
      state.inventoryItems.push(item);
    }

    const prevWac = round6(item.wac || 0);
    const prevBranchQty = Number(item.balances_by_branch[branchId] || 0);
    const prevTotalQty = Object.keys(item.balances_by_branch).reduce(function (acc, k) {
      return acc + Number(item.balances_by_branch[k] || 0);
    }, 0);

    const deltaQty = movementType === 'out' ? -Math.abs(baseQty) : baseQty;
    const unitCost = movInput.unit_cost !== undefined ? Number(movInput.unit_cost) : prevWac;
    const totalCost = round2(Math.abs(deltaQty) * unitCost);

    let newWac = prevWac;
    if (movementType === 'in' && deltaQty > 0) {
      const nextTotalQty = prevTotalQty + deltaQty;
      if (nextTotalQty > 0) {
        newWac = round6(((prevTotalQty * prevWac) + totalCost) / nextTotalQty);
      }
    }

    const afterBranchQty = round2(prevBranchQty + deltaQty);
    const afterTotalQty = round2(prevTotalQty + deltaQty);

    item.balances_by_branch[branchId] = afterBranchQty;
    item.wac = newWac;
    item.updated_at = nowIso();

    const movId = movInput.id || ('MOV-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6));
    const movement = {
      id: movId,
      organization_id: state.organization.organization_id,
      branch_id: branchId,
      target_branch_id: movInput.target_branch_id || null,
      cost_center_id: movInput.cost_center_id || 'general-cc',
      reference: String(movInput.reference || movId),
      movement_type: movementType,
      movement_date: movInput.movement_date || nowIso(),
      item_code: itemCode,
      unit: movInput.unit || 'piece',
      entered_qty: enteredQty,
      factor_to_base: factor,
      base_qty: baseQty,
      batch_id: movInput.batch_id || null,
      expiry_date: movInput.expiry_date || null,
      prev_wac: prevWac,
      new_wac: newWac,
      total_cost: totalCost,
      after_branch_qty: afterBranchQty,
      after_total_qty: afterTotalQty,
      journal_entry_id: movInput.journal_entry_id || null
    };

    state.inventoryMovements.push(movement);

    appendAudit(state, {
      branch_id: branchId,
      action: 'inventory_movement',
      resource: 'inventory_movements',
      reference: movement.reference,
      status: 'recorded',
      details: { item_code: itemCode, movement_type: movementType, base_qty: baseQty, new_wac: newWac }
    });

    enqueueSync(state, {
      branch_id: branchId,
      operation_type: 'inventory_movement',
      reference: movement.reference,
      idempotency_key: 'MOV-KEY-' + movId,
      payload: { item: item, movement: movement }
    });

    return { item: item, movement: movement };
  }

  function createSnapshot(state) {
    const snapPayload = safeClone(state);
    const checksum = simpleHash(JSON.stringify(snapPayload));
    const snap = {
      organization_id: state.organization.organization_id,
      checksum: checksum,
      snapshot: snapPayload,
      created_at: nowIso()
    };
    state.systemSnapshots.push(snap);
    return snap;
  }

  const MorslErpCore = {
    version: '1.1.0',
    DEFAULT_STATE: DEFAULT_STATE,
    loadState: loadState,
    saveState: saveState,
    postJournalEntry: postJournalEntry,
    recordInventoryMovement: recordInventoryMovement,
    appendAudit: appendAudit,
    enqueueSync: enqueueSync,
    createSnapshot: createSnapshot,
    round2: round2,
    round6: round6
  };

  global.MorslErpCore = MorslErpCore;
})(typeof window !== 'undefined' ? window : globalThis);
