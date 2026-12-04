(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_ERP_COMPLETE_CORE_V1';

  const DEFAULT_ACCOUNTS = [
    { code: '1010', name: 'الصندوق والبنك', type: 'asset' },
    { code: '1120', name: 'العملاء والذمم المدينة', type: 'asset' },
    { code: '1200', name: 'المخزون', type: 'asset' },
    { code: '2010', name: 'الموردون والذمم الدائنة', type: 'liability' },
    { code: '2150', name: 'ضريبة القيمة المضافة', type: 'liability' },
    { code: '3010', name: 'رأس المال', type: 'equity' },
    { code: '3090', name: 'الأرباح المبقاة', type: 'equity' },
    { code: '4010', name: 'إيرادات المبيعات', type: 'revenue' },
    { code: '4090', name: 'أرباح فروق العملة', type: 'revenue' },
    { code: '5010', name: 'تكلفة البضاعة والمشتريات', type: 'expense' },
    { code: '5090', name: 'خسائر فروق العملة', type: 'expense' }
  ];

  const DEFAULT_ITEMS = [
    { sku: 'ITM-01', name: 'باقة خدمات رقمية', price: 150, avgCost: 90, qty: 25 },
    { sku: 'ITM-02', name: 'منتج مكتبي أساسي', price: 80, avgCost: 50, qty: 40 }
  ];

  function round2(n) {
    return Number(Number(n || 0).toFixed(2));
  }

  function round4(n) {
    return Number(Number(n || 0).toFixed(4));
  }

  function createUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `idemp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function createInitialState() {
    return {
      meta: {
        companyName: 'منشأة مرسل التجارية',
        countryCode: 'SA',
        baseCurrency: 'SAR',
        defaultVatPct: 15,
        organizationId: 'default-org'
      },
      accounts: DEFAULT_ACCOUNTS.map((a) => ({ ...a, organization_id: 'default-org' })),
      items: DEFAULT_ITEMS.map((i) => ({ ...i, organization_id: 'default-org' })),
      sales: [],
      purchases: [],
      returns: [],
      journals: [],
      closedPeriods: [],
      syncQueue: [],
      auditLogs: [],
      seq: { sale: 1, purchase: 1, journal: 1, ret: 1 }
    };
  }

  function getBackingDb() {
    if (global.GC_CORE && typeof global.GC_CORE.getDb === 'function') {
      try {
        const coreDb = global.GC_CORE.getDb();
        if (coreDb && typeof coreDb === 'object') {
          coreDb.meta = coreDb.meta || createInitialState().meta;
          coreDb.accounts = Array.isArray(coreDb.accounts) ? coreDb.accounts : DEFAULT_ACCOUNTS.slice();
          coreDb.items = Array.isArray(coreDb.items) ? coreDb.items : DEFAULT_ITEMS.slice();
          coreDb.sales = Array.isArray(coreDb.sales) ? coreDb.sales : [];
          coreDb.purchases = Array.isArray(coreDb.purchases) ? coreDb.purchases : [];
          coreDb.returns = Array.isArray(coreDb.returns) ? coreDb.returns : [];
          coreDb.journals = Array.isArray(coreDb.journals) ? coreDb.journals : [];
          coreDb.closedPeriods = Array.isArray(coreDb.closedPeriods) ? coreDb.closedPeriods : [];
          coreDb.syncQueue = Array.isArray(coreDb.syncQueue) ? coreDb.syncQueue : [];
          coreDb.auditLogs = Array.isArray(coreDb.auditLogs) ? coreDb.auditLogs : [];
          coreDb.seq = coreDb.seq || { sale: 1, purchase: 1, journal: 1, ret: 1 };
          return coreDb;
        }
      } catch (_) {}
    }

    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw);
      }
    } catch (_) {}

    return createInitialState();
  }

  let state = getBackingDb();

  function saveState() {
    if (global.GC_CORE && typeof global.GC_CORE.saveDb === 'function') {
      try {
        global.GC_CORE.saveDb();
      } catch (_) {}
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      }
    } catch (_) {}
  }

  function getContext(override = {}) {
    const ctx = global.GC_ERP?.getTenantContext ? global.GC_ERP.getTenantContext() : {};
    const orgId = String(
      override.organization_id ||
      override.orgId ||
      ctx.organization_id ||
      state.meta?.organizationId ||
      'default-org'
    ).trim();
    const branchId = String(
      override.branch_id ||
      override.branchId ||
      override.branch ||
      ctx.branch_id ||
      'الفرع الرئيسي'
    ).trim();
    const actor = String(
      override.actor ||
      ctx.actor ||
      'مرسل'
    ).trim();

    return { organization_id: orgId, branch_id: branchId, actor };
  }

  function checkPermission(perm, label) {
    if (global.GC_ERP?.security?.assertAccess) {
      return global.GC_ERP.security.assertAccess(perm, label);
    }
    return { ok: true };
  }

  function checkPeriodOpen(dateStr, orgId) {
    if (global.GC_ERP?.accounting?.isPeriodOpen) {
      return global.GC_ERP.accounting.isPeriodOpen(dateStr, orgId);
    }
    const period = String(dateStr || new Date().toISOString().slice(0, 7)).slice(0, 7);
    return !(state.closedPeriods || []).some(
      (p) => String(p.organization_id || 'default-org') === String(orgId) && p.period === period
    );
  }

  function addAudit(action, details, orgId) {
    state.auditLogs = Array.isArray(state.auditLogs) ? state.auditLogs : [];
    const ctx = getContext({ organization_id: orgId });
    state.auditLogs.unshift({
      time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      user: ctx.actor,
      role: global.GC_ERP?.security?.getSession?.()?.role || 'operator',
      action,
      details,
      organization_id: ctx.organization_id
    });
    if (state.auditLogs.length > 120) state.auditLogs.length = 120;
  }

  function enqueueTask(entityType, refId, summary, payload, ctx) {
    if (global.GC_ERP?.sync?.enqueue) {
      return global.GC_ERP.sync.enqueue({
        entityType,
        refId,
        summary,
        payload,
        organization_id: ctx.organization_id,
        branch_id: ctx.branch_id
      });
    }
    state.syncQueue.unshift({
      idempotencyKey: payload.idempotencyKey || createUuid(),
      organization_id: ctx.organization_id,
      branch_id: ctx.branch_id,
      entityType,
      refId,
      summary,
      status: 'pending',
      createdAt: new Date().toISOString()
    });
    return null;
  }

  function appendJournalEntry({
    idempotencyKey = createUuid(),
    organization_id,
    branch = 'الفرع الرئيسي',
    date = new Date().toISOString().slice(0, 10),
    description,
    debitAcc,
    creditAcc,
    amount,
    currency = 'SAR',
    fxRate = 1,
    actor = 'system'
  }) {
    if (!checkPeriodOpen(date, organization_id)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${String(date).slice(0, 7)}) مقفلة.` };
    }
    if (!debitAcc || !creditAcc || String(debitAcc) === String(creditAcc)) {
      return { ok: false, code: 'INVALID_ACCOUNTS', message: 'حساب المدين والدائن يجب أن يكونا مختلفين.' };
    }
    const val = round2(Number(amount || 0) * Number(fxRate || 1));
    if (val <= 0) {
      return { ok: false, code: 'INVALID_AMOUNT', message: 'مبلغ القيد يجب أن يكون أكبر من صفر.' };
    }

    const existing = state.journals.find((j) => j.idempotencyKey === idempotencyKey);
    if (existing) {
      return { ok: true, idempotentReplay: true, entry: existing };
    }

    state.seq = state.seq || { sale: 1, purchase: 1, journal: 1, ret: 1 };
    const id = state.seq.journal++;
    const entry = {
      id,
      idempotencyKey,
      organization_id,
      branch,
      date,
      desc: description || 'قيد محاسبي',
      debitAcc: String(debitAcc),
      creditAcc: String(creditAcc),
      amount: val,
      currency,
      fxRate: Number(fxRate || 1),
      user: actor,
      createdAt: new Date().toISOString()
    };
    state.journals.push(entry);
    return { ok: true, entry };
  }

  function findOrCreateItem(sku, name, orgId, fallbackPrice = 0, fallbackCost = 0) {
    const cleanSku = String(sku || '').trim();
    let item = state.items.find(
      (i) => String(i.sku) === cleanSku && String(i.organization_id || 'default-org') === String(orgId)
    );
    if (!item) {
      item = state.items.find((i) => String(i.sku) === cleanSku);
    }
    if (!item && cleanSku) {
      item = {
        sku: cleanSku,
        name: name || cleanSku,
        price: round2(fallbackPrice),
        avgCost: round4(fallbackCost),
        qty: 0,
        organization_id: orgId
      };
      state.items.push(item);
    }
    return item;
  }

  function postSaleInvoice(input = {}) {
    const access = checkPermission('sales.create', 'ترحيل فاتورة مبيعات');
    if (!access.ok) return access;

    const ctx = getContext(input);
    const txDate = String(input.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    if (!checkPeriodOpen(txDate, ctx.organization_id)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${txDate.slice(0, 7)}) مقفلة.` };
    }

    const idempotencyKey = String(input.idempotencyKey || createUuid());
    const replay = state.sales.find((s) => s.idempotencyKey === idempotencyKey);
    if (replay) {
      return { ok: true, idempotentReplay: true, invoice: replay };
    }

    const qty = Number(input.qty || 0);
    const unitPrice = Number(input.unitPrice ?? input.price ?? 0);
    const fxRate = Number(input.fxRate || 1);
    const taxPct = Number(input.taxPct ?? state.meta?.defaultVatPct ?? 15);
    const currency = String(input.currency || state.meta?.baseCurrency || 'SAR');

    if (qty <= 0 || unitPrice < 0 || fxRate <= 0 || taxPct < 0) {
      return { ok: false, code: 'INVALID_INPUT', message: 'بيانات فاتورة المبيعات أو السعر أو الضريبة غير صالحة.' };
    }

    const item = findOrCreateItem(input.sku || input.itemSku, input.itemName, ctx.organization_id, unitPrice, 0);
    if (!item) {
      return { ok: false, code: 'ITEM_NOT_FOUND', message: 'الصنف غير موجود.' };
    }
    if (Number(item.qty || 0) < qty) {
      return { ok: false, code: 'INSUFFICIENT_STOCK', message: `الرصيد غير كافٍ للصنف ${item.sku} (المتاح: ${item.qty}).` };
    }

    const netForeign = round2(qty * unitPrice);
    const taxForeign = round2(netForeign * (taxPct / 100));
    const netBase = round2(netForeign * fxRate);
    const taxBase = round2(taxForeign * fxRate);
    const grossBase = round2(netBase + taxBase);
    const cogsBase = round2(qty * Number(item.avgCost || 0));

    item.qty = round4(Number(item.qty || 0) - qty);
    item.updatedAt = new Date().toISOString();

    state.seq.sale = (state.seq.sale || 1);
    const id = state.seq.sale++;
    const invoice = {
      id,
      idempotencyKey,
      organization_id: ctx.organization_id,
      branch: ctx.branch_id,
      customer: String(input.customer || 'عميل نقدي'),
      sku: item.sku,
      itemName: item.name,
      qty,
      unitPrice: round2(unitPrice),
      currency,
      fxRate,
      taxPct,
      netForeign,
      taxForeign,
      netBase,
      taxBase,
      grossBase,
      cogsBase,
      date: txDate,
      user: ctx.actor,
      qrPayload: buildInvoiceQrData({
        sellerName: state.meta?.companyName || ctx.organization_id,
        invoiceDate: txDate,
        totalWithVat: grossBase,
        vatAmount: taxBase
      })
    };

    state.sales.unshift(invoice);

    if (netBase > 0) {
      appendJournalEntry({
        idempotencyKey: `${idempotencyKey}-rev`,
        organization_id: ctx.organization_id,
        branch: ctx.branch_id,
        date: txDate,
        description: `مبيعات فاتورة #${id} — ${item.name}`,
        debitAcc: '1010',
        creditAcc: '4010',
        amount: netBase,
        currency,
        fxRate,
        actor: ctx.actor
      });
    }

    if (taxBase > 0) {
      appendJournalEntry({
        idempotencyKey: `${idempotencyKey}-tax`,
        organization_id: ctx.organization_id,
        branch: ctx.branch_id,
        date: txDate,
        description: `ضريبة مبيعات ${taxPct}% فاتورة #${id}`,
        debitAcc: '1010',
        creditAcc: '2150',
        amount: taxBase,
        currency,
        fxRate,
        actor: ctx.actor
      });
    }

    if (cogsBase > 0) {
      appendJournalEntry({
        idempotencyKey: `${idempotencyKey}-cogs`,
        organization_id: ctx.organization_id,
        branch: ctx.branch_id,
        date: txDate,
        description: `تكلفة بضاعة مباعة (WAC) فاتورة #${id} — ${item.name}`,
        debitAcc: '5010',
        creditAcc: '1200',
        amount: cogsBase,
        currency: state.meta?.baseCurrency || 'SAR',
        fxRate: 1,
        actor: ctx.actor
      });
    }

    enqueueTask('sale_invoice', id, `[${ctx.organization_id}] فاتورة مبيعات #${id} (${invoice.customer}) — ${grossBase} ${currency}`, invoice, ctx);
    addAudit('sale_posted', `ترحيل فاتورة مبيعات #${id} بقيمة ${grossBase} ${currency} وتكلفة ${cogsBase}`, ctx.organization_id);
    saveState();

    return { ok: true, invoice };
  }

  function postPurchaseInvoice(input = {}) {
    const access = checkPermission('purch.create', 'ترحيل فاتورة مشتريات');
    if (!access.ok) return access;

    const ctx = getContext(input);
    const txDate = String(input.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    if (!checkPeriodOpen(txDate, ctx.organization_id)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${txDate.slice(0, 7)}) مقفلة.` };
    }

    const idempotencyKey = String(input.idempotencyKey || createUuid());
    const replay = state.purchases.find((p) => p.idempotencyKey === idempotencyKey);
    if (replay) {
      return { ok: true, idempotentReplay: true, invoice: replay };
    }

    const qty = Number(input.qty || 0);
    const unitCost = Number(input.unitCost ?? input.cost ?? 0);
    const fxRate = Number(input.fxRate || 1);
    const taxPct = Number(input.taxPct ?? state.meta?.defaultVatPct ?? 15);
    const currency = String(input.currency || state.meta?.baseCurrency || 'SAR');

    if (qty <= 0 || unitCost < 0 || fxRate <= 0 || taxPct < 0) {
      return { ok: false, code: 'INVALID_INPUT', message: 'بيانات فاتورة المشتريات أو التكلفة أو الضريبة غير صالحة.' };
    }

    const item = findOrCreateItem(input.sku || input.itemSku, input.itemName, ctx.organization_id, input.salePrice || unitCost, unitCost);
    if (!item) {
      return { ok: false, code: 'ITEM_NOT_FOUND', message: 'تعذر تحديد الصنف.' };
    }

    const netForeign = round2(qty * unitCost);
    const taxForeign = round2(netForeign * (taxPct / 100));
    const netBase = round2(netForeign * fxRate);
    const taxBase = round2(taxForeign * fxRate);
    const grossBase = round2(netBase + taxBase);

    const oldQty = Math.max(Number(item.qty || 0), 0);
    const oldWac = Number(item.avgCost || 0);
    const unitCostBase = unitCost * fxRate;
    const newQty = round4(oldQty + qty);
    const newWac = newQty > 0 ? round4(((oldQty * oldWac) + (qty * unitCostBase)) / newQty) : oldWac;

    item.qty = newQty;
    item.avgCost = newWac;
    item.updatedAt = new Date().toISOString();

    state.seq.purchase = (state.seq.purchase || 1);
    const id = state.seq.purchase++;
    const invoice = {
      id,
      idempotencyKey,
      organization_id: ctx.organization_id,
      branch: ctx.branch_id,
      supplier: String(input.supplier || 'مورد عام'),
      sku: item.sku,
      itemName: item.name,
      qty,
      unitCost: round2(unitCost),
      newWac,
      currency,
      fxRate,
      taxPct,
      netForeign,
      taxForeign,
      netBase,
      taxBase,
      grossBase,
      date: txDate,
      user: ctx.actor
    };

    state.purchases.unshift(invoice);

    if (netBase > 0) {
      appendJournalEntry({
        idempotencyKey: `${idempotencyKey}-inv`,
        organization_id: ctx.organization_id,
        branch: ctx.branch_id,
        date: txDate,
        description: `مشتريات مخزون فاتورة #${id} — ${item.name}`,
        debitAcc: '1200',
        creditAcc: '2010',
        amount: netBase,
        currency,
        fxRate,
        actor: ctx.actor
      });
    }

    if (taxBase > 0) {
      appendJournalEntry({
        idempotencyKey: `${idempotencyKey}-tax`,
        organization_id: ctx.organization_id,
        branch: ctx.branch_id,
        date: txDate,
        description: `ضريبة مشتريات ${taxPct}% فاتورة #${id}`,
        debitAcc: '2150',
        creditAcc: '2010',
        amount: taxBase,
        currency,
        fxRate,
        actor: ctx.actor
      });
    }

    enqueueTask('purchase_invoice', id, `[${ctx.organization_id}] فاتورة مشتريات #${id} (${invoice.supplier}) — ${grossBase} ${currency}`, invoice, ctx);
    addAudit('purchase_posted', `ترحيل فاتورة مشتريات #${id} بقيمة ${grossBase} ${currency} — WAC الجديد: ${newWac}`, ctx.organization_id);
    saveState();

    return { ok: true, invoice };
  }

  function postReturnTransaction(input = {}) {
    const access = checkPermission('returns.create', 'ترحيل مرتجع');
    if (!access.ok) return access;

    const ctx = getContext(input);
    const txDate = String(input.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    if (!checkPeriodOpen(txDate, ctx.organization_id)) {
      return { ok: false, code: 'PERIOD_CLOSED', message: `الفترة المالية (${txDate.slice(0, 7)}) مقفلة.` };
    }

    const type = input.type === 'مرتجع مشتريات' ? 'مرتجع مشتريات' : 'مرتجع مبيعات';
    const qty = Number(input.qty || 1);
    const amount = round2(Number(input.amount || 0));
    const taxPct = Number(input.taxPct ?? 0);
    if (qty <= 0 || amount <= 0) {
      return { ok: false, code: 'INVALID_RETURN', message: 'الكمية وقيمة المرتجع يجب أن تكونا أكبر من صفر.' };
    }

    const taxPart = round2(amount * (taxPct / 100));
    const netPart = round2(amount - taxPart);
    const item = input.sku ? findOrCreateItem(input.sku, input.itemName, ctx.organization_id, 0, 0) : null;
    const idempotencyKey = String(input.idempotencyKey || createUuid());

    state.seq.ret = (state.seq.ret || 1);
    const id = `RET-${String(state.seq.ret++).padStart(4, '0')}`;

    if (type === 'مرتجع مبيعات') {
      if (item) {
        item.qty = round4(Number(item.qty || 0) + qty);
      }
      if (netPart > 0) {
        appendJournalEntry({
          idempotencyKey: `${idempotencyKey}-sret-rev`,
          organization_id: ctx.organization_id,
          branch: ctx.branch_id,
          date: txDate,
          description: `عكس إيراد مرتجع مبيعات ${id}`,
          debitAcc: '4010',
          creditAcc: '1010',
          amount: netPart,
          actor: ctx.actor
        });
      }
      if (taxPart > 0) {
        appendJournalEntry({
          idempotencyKey: `${idempotencyKey}-sret-tax`,
          organization_id: ctx.organization_id,
          branch: ctx.branch_id,
          date: txDate,
          description: `عكس ضريبة مرتجع مبيعات ${id}`,
          debitAcc: '2150',
          creditAcc: '1010',
          amount: taxPart,
          actor: ctx.actor
        });
      }
      const cogsReturn = item ? round2(qty * Number(item.avgCost || 0)) : 0;
      if (cogsReturn > 0) {
        appendJournalEntry({
          idempotencyKey: `${idempotencyKey}-sret-cogs`,
          organization_id: ctx.organization_id,
          branch: ctx.branch_id,
          date: txDate,
          description: `إعادة مخزون مرتجع مبيعات ${id}`,
          debitAcc: '1200',
          creditAcc: '5010',
          amount: cogsReturn,
          actor: ctx.actor
        });
      }
    } else {
      if (item) {
        if (Number(item.qty || 0) < qty) {
          return { ok: false, code: 'INSUFFICIENT_STOCK', message: `الرصيد المتاح للصنف ${item.sku} أقل من كمية المرتجع.` };
        }
        item.qty = round4(Number(item.qty || 0) - qty);
      }
      if (netPart > 0) {
        appendJournalEntry({
          idempotencyKey: `${idempotencyKey}-pret-inv`,
          organization_id: ctx.organization_id,
          branch: ctx.branch_id,
          date: txDate,
          description: `عكس مشتريات مخزون مرتجع ${id}`,
          debitAcc: '2010',
          creditAcc: '1200',
          amount: netPart,
          actor: ctx.actor
        });
      }
      if (taxPart > 0) {
        appendJournalEntry({
          idempotencyKey: `${idempotencyKey}-pret-tax`,
          organization_id: ctx.organization_id,
          branch: ctx.branch_id,
          date: txDate,
          description: `عكس ضريبة مشتريات مرتجع ${id}`,
          debitAcc: '2010',
          creditAcc: '2150',
          amount: taxPart,
          actor: ctx.actor
        });
      }
    }

    const note = {
      id,
      idempotencyKey,
      organization_id: ctx.organization_id,
      branch_id: ctx.branch_id,
      type,
      ref: String(input.ref || '-'),
      partyName: String(input.partyName || '-'),
      sku: item ? item.sku : null,
      qty,
      amount,
      date: txDate,
      user: ctx.actor
    };

    state.returns.unshift(note);
    enqueueTask('return_note', id, `[${ctx.organization_id}] ${type} (${note.partyName}) — ${amount}`, note, ctx);
    addAudit('return_posted', `${type} ${id} بقيمة ${amount}`, ctx.organization_id);
    saveState();

    return { ok: true, note };
  }

  function reverseJournalById(journalId, reason = 'قيد عكسي') {
    const access = checkPermission('gl.create', 'ترحيل قيد عكسي');
    if (!access.ok) return access;

    const ctx = getContext();
    const orig = state.journals.find((j) => Number(j.id) === Number(journalId));
    if (!orig) {
      return { ok: false, code: 'NOT_FOUND', message: `القيد #${journalId} غير موجود.` };
    }

    const revDate = new Date().toISOString().slice(0, 10);
    const res = appendJournalEntry({
      idempotencyKey: `rev-${orig.idempotencyKey}`,
      organization_id: orig.organization_id || ctx.organization_id,
      branch: orig.branch || ctx.branch_id,
      date: revDate,
      description: `قيد عكسي للقيد #${orig.id} — ${reason}`,
      debitAcc: orig.creditAcc,
      creditAcc: orig.debitAcc,
      amount: orig.amount,
      currency: orig.currency || 'SAR',
      fxRate: orig.fxRate || 1,
      actor: ctx.actor
    });

    if (res.ok) {
      addAudit('journal_reversed', `عكس القيد #${orig.id} بقيد #${res.entry.id}`, ctx.organization_id);
      saveState();
    }
    return res;
  }

  function buildInvoiceQrData({ sellerName = '', vatNumber = '', invoiceDate = '', totalWithVat = 0, vatAmount = 0 }) {
    const tags = [
      [1, String(sellerName || '')],
      [2, String(vatNumber || '')],
      [3, String(invoiceDate || new Date().toISOString())],
      [4, round2(totalWithVat).toFixed(2)],
      [5, round2(vatAmount).toFixed(2)]
    ];
    const bytes = [];
    for (const [tag, val] of tags) {
      const encoded = typeof TextEncoder !== 'undefined'
        ? new TextEncoder().encode(val)
        : Array.from(val).map((ch) => ch.charCodeAt(0) & 0xff);
      bytes.push(tag, encoded.length, ...encoded);
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    const base64Tlv = typeof btoa === 'function' ? btoa(binary) : binary;
    return {
      format: 'ZATCA-TLV-BASE64',
      base64: base64Tlv,
      fields: {
        sellerName: String(sellerName || ''),
        vatNumber: String(vatNumber || ''),
        invoiceDate: String(invoiceDate || ''),
        totalWithVat: round2(totalWithVat),
        vatAmount: round2(vatAmount)
      }
    };
  }

  function exportBackup() {
    const ctx = getContext();
    const snapshot = {
      exportedAt: new Date().toISOString(),
      organization_id: ctx.organization_id,
      data: JSON.parse(JSON.stringify(state))
    };
    addAudit('backup_exported', `تصدير نسخة احتياطية للمنشأة (${ctx.organization_id})`, ctx.organization_id);
    saveState();
    return { ok: true, snapshot };
  }

  function restoreBackup(snapshot) {
    const access = checkPermission('api.manage', 'استعادة نسخة احتياطية');
    if (!access.ok) return access;

    const payload = snapshot && snapshot.data && typeof snapshot.data === 'object' ? snapshot.data : snapshot;
    if (!payload || !Array.isArray(payload.journals) || !Array.isArray(payload.items)) {
      return { ok: false, code: 'INVALID_BACKUP', message: 'بنية النسخة الاحتياطية غير صالحة.' };
    }

    state = {
      ...createInitialState(),
      ...payload,
      meta: { ...createInitialState().meta, ...(payload.meta || {}) },
      seq: { ...createInitialState().seq, ...(payload.seq || {}) }
    };

    if (global.GC_CORE && typeof global.GC_CORE.getDb === 'function') {
      const target = global.GC_CORE.getDb();
      if (target && typeof target === 'object') {
        Object.assign(target, state);
      }
    }

    addAudit('backup_restored', 'استعادة نسخة احتياطية كاملة للنظام', getContext().organization_id);
    saveState();
    return { ok: true, restoredAt: new Date().toISOString() };
  }

  global.GC_ERP_CORE = {
    getState: () => state,
    postSaleInvoice,
    postPurchaseInvoice,
    postReturnTransaction,
    reverseJournalById,
    buildInvoiceQrData,
    exportBackup,
    restoreBackup
  };
})(window);
