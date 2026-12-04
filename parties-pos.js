(function (global) {
  'use strict';

  const STORAGE_PREFIX = 'gc_parties_pos_v1__';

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
    return `${STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function createEmptyState(orgId) {
    return {
      organization_id: normalizeOrgId(orgId),
      parties: {}, // partyId -> { partyId, type: 'customer'|'vendor', name, phone, vatNumber, balance, transactions: [] }
      vouchers: [],
      invoices: [],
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
        parties: parsed.parties && typeof parsed.parties === 'object' ? parsed.parties : {},
        vouchers: Array.isArray(parsed.vouchers) ? parsed.vouchers : [],
        invoices: Array.isArray(parsed.invoices) ? parsed.invoices : [],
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
      parties: state.parties || {},
      vouchers: Array.isArray(state.vouchers) ? state.vouchers : [],
      invoices: Array.isArray(state.invoices) ? state.invoices : [],
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetPartiesPos(orgId = 'default-org') {
    const fresh = createEmptyState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  function linkToMemoryAndAudit(orgId, actionName, reference, summaryText, extra = {}) {
    try {
      if (global.GC_SECURITY_SYNC && typeof global.GC_SECURITY_SYNC.recordAuditEvent === 'function') {
        global.GC_SECURITY_SYNC.recordAuditEvent(orgId, {
          action: actionName,
          resource: 'parties_pos',
          reference,
          branch_id: extra.branch_id || 'main-branch',
          idempotencyKey: extra.idempotencyKey || null,
          status: 'success',
          details: extra.details || { summary: summaryText }
        });
      }
      if (global.GC_DEEP_MEMORY && typeof global.GC_DEEP_MEMORY.recordObservation === 'function') {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: orgId,
          category: 'parties_pos',
          title: `${actionName}: ${reference}`,
          summary: summaryText,
          tags: ['parties', 'pos', actionName],
          metadata: extra.details || {}
        });
      }
    } catch (_) {
      // تجاهل أخطاء الطبقات الاختيارية
    }
  }

  // ===========================================================================
  // 1. دليل العملاء والموردين
  // ===========================================================================
  function upsertParty(orgId = 'default-org', partyInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const type = partyInput.type === 'vendor' || partyInput.type === 'supplier' ? 'vendor' : 'customer';
    const name = String(partyInput.name || '').trim();
    if (!name) {
      return { ok: false, error: 'اسم العميل أو المورد مطلوب.' };
    }

    const partyId =
      String(partyInput.partyId || partyInput.id || '').trim() ||
      `${type === 'vendor' ? 'VND' : 'CUS'}-${Date.now().toString().slice(-6)}-${Math.random()
        .toString(36)
        .slice(2, 5)
        .toUpperCase()}`;

    const existing = state.parties[partyId];
    const partyRecord = {
      partyId,
      type,
      name,
      phone: String(partyInput.phone || existing?.phone || '').trim(),
      vatNumber: String(partyInput.vatNumber || existing?.vatNumber || '').trim(),
      balance: existing ? roundMoney(existing.balance) : roundMoney(partyInput.openingBalance || 0),
      transactions: existing && Array.isArray(existing.transactions) ? existing.transactions : []
    };

    state.parties[partyId] = partyRecord;
    saveState(cleanOrg, state);

    linkToMemoryAndAudit(
      cleanOrg,
      'party:upsert',
      partyId,
      `حفظ طرف (${type}): ${name} | الرصيد=${partyRecord.balance}`,
      { details: { partyId, type, name } }
    );

    return { ok: true, organization_id: cleanOrg, party: partyRecord };
  }

  function listParties(orgId = 'default-org', typeFilter = null) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    let list = Object.values(state.parties || {});
    if (typeFilter) {
      const normalizedType = typeFilter === 'vendor' || typeFilter === 'supplier' ? 'vendor' : 'customer';
      list = list.filter((p) => p.type === normalizedType);
    }
    return { ok: true, organization_id: cleanOrg, count: list.length, parties: list };
  }

  function recordPartyMovement(state, partyId, mov = {}) {
    if (!partyId || !state.parties[partyId]) return null;
    const party = state.parties[partyId];
    const amount = roundMoney(mov.amount || 0);
    const delta = roundMoney(mov.delta ?? 0);
    party.balance = roundMoney(Number(party.balance || 0) + delta);
    const record = {
      id: `PTX-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      date: mov.date || new Date().toISOString(),
      type: mov.type || 'movement',
      reference: mov.reference || '',
      amount,
      delta,
      runningBalance: party.balance,
      memo: mov.memo || ''
    };
    party.transactions.push(record);
    return record;
  }

  function getPartyStatement(orgId = 'default-org', partyId = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const party = state.parties[String(partyId || '').trim()];
    if (!party) {
      return { ok: false, error: `الطرف غير موجود: ${partyId}` };
    }
    return {
      ok: true,
      organization_id: cleanOrg,
      party,
      endingBalance: roundMoney(party.balance),
      transactions: party.transactions || []
    };
  }

  // ===========================================================================
  // 2. سندات القبض والصرف
  // ===========================================================================
  function createReceiptVoucher(orgId = 'default-org', payload = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const amount = roundMoney(payload.amount || 0);
    if (amount <= 0) {
      return { ok: false, error: 'مبلغ سند القبض يجب أن يكون أكبر من صفر.' };
    }

    const partyId = payload.partyId ? String(payload.partyId).trim() : null;
    if (partyId && !state.parties[partyId]) {
      return { ok: false, error: `العميل غير موجود: ${partyId}` };
    }

    const methodAccount = String(payload.methodAccount || '1011').trim(); // 1011 صندوق أو 1013 بنك
    const creditAccount = String(payload.creditAccount || '1021').trim(); // 1021 عملاء
    const branchId = String(payload.branch_id || 'main-branch').trim();
    const costCenterId = String(payload.cost_center_id || 'general-cc').trim();
    const reference = String(payload.reference || `RCV-${Date.now()}`).trim();
    const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim() : '';

    const gl = global.GC_GENERAL_LEDGER;
    const posting = gl?.postJournalEntry
      ? gl.postJournalEntry({
          organization_id: cleanOrg,
          branch_id: branchId,
          cost_center_id: costCenterId,
          reference,
          eventType: 'customer_receipt',
          date: payload.date,
          idempotencyKey,
          memo: payload.memo || `سند قبض رقم ${reference}`,
          lines: [
            { accountCode: methodAccount, debit: amount, credit: 0, memo: 'تحصيل نقدي/بنكي' },
            { accountCode: creditAccount, debit: 0, credit: amount, memo: 'تخفيض رصيد العميل' }
          ]
        })
      : { ok: true, entry: null };

    if (posting && posting.ok === false) {
      return { ok: false, error: posting.error, posting };
    }

    if (partyId) {
      // تقليل مديونية العميل عند القبض
      recordPartyMovement(state, partyId, {
        date: payload.date,
        type: 'receipt_voucher',
        reference,
        amount,
        delta: -amount,
        memo: payload.memo || `سند قبض ${reference}`
      });
    }

    const voucher = {
      voucherId: `VCH-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      voucherType: 'receipt',
      reference,
      date: payload.date || new Date().toISOString(),
      partyId,
      amount,
      methodAccount,
      branch_id: branchId,
      journalEntryId: posting?.entry?.id || null
    };

    state.vouchers.push(voucher);
    saveState(cleanOrg, state);

    linkToMemoryAndAudit(
      cleanOrg,
      'voucher:receipt',
      reference,
      `سند قبض بقيمة ${amount} على الحساب ${methodAccount}${partyId ? ` للعميل ${partyId}` : ''}`,
      { branch_id: branchId, idempotencyKey, details: voucher }
    );

    return { ok: true, organization_id: cleanOrg, voucher, posting };
  }

  function createPaymentVoucher(orgId = 'default-org', payload = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const amount = roundMoney(payload.amount || 0);
    if (amount <= 0) {
      return { ok: false, error: 'مبلغ سند الصرف يجب أن يكون أكبر من صفر.' };
    }

    const partyId = payload.partyId ? String(payload.partyId).trim() : null;
    if (partyId && !state.parties[partyId]) {
      return { ok: false, error: `المورد غير موجود: ${partyId}` };
    }

    const methodAccount = String(payload.methodAccount || '1011').trim();
    const debitAccount = String(payload.debitAccount || '2111').trim(); // 2111 موردون
    const branchId = String(payload.branch_id || 'main-branch').trim();
    const costCenterId = String(payload.cost_center_id || 'general-cc').trim();
    const reference = String(payload.reference || `PAY-${Date.now()}`).trim();
    const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim() : '';

    const gl = global.GC_GENERAL_LEDGER;
    const posting = gl?.postJournalEntry
      ? gl.postJournalEntry({
          organization_id: cleanOrg,
          branch_id: branchId,
          cost_center_id: costCenterId,
          reference,
          eventType: 'vendor_payment',
          date: payload.date,
          idempotencyKey,
          memo: payload.memo || `سند صرف رقم ${reference}`,
          lines: [
            { accountCode: debitAccount, debit: amount, credit: 0, memo: 'سداد مستحقات مورد' },
            { accountCode: methodAccount, debit: 0, credit: amount, memo: 'صرف نقدي/بنكي' }
          ]
        })
      : { ok: true, entry: null };

    if (posting && posting.ok === false) {
      return { ok: false, error: posting.error, posting };
    }

    if (partyId) {
      // تقليل مستحقات المورد عند الصرف
      recordPartyMovement(state, partyId, {
        date: payload.date,
        type: 'payment_voucher',
        reference,
        amount,
        delta: -amount,
        memo: payload.memo || `سند صرف ${reference}`
      });
    }

    const voucher = {
      voucherId: `VCH-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      voucherType: 'payment',
      reference,
      date: payload.date || new Date().toISOString(),
      partyId,
      amount,
      methodAccount,
      branch_id: branchId,
      journalEntryId: posting?.entry?.id || null
    };

    state.vouchers.push(voucher);
    saveState(cleanOrg, state);

    linkToMemoryAndAudit(
      cleanOrg,
      'voucher:payment',
      reference,
      `سند صرف بقيمة ${amount} من الحساب ${methodAccount}${partyId ? ` للمورد ${partyId}` : ''}`,
      { branch_id: branchId, idempotencyKey, details: voucher }
    );

    return { ok: true, organization_id: cleanOrg, voucher, posting };
  }

  // ===========================================================================
  // 4. توليد رمز الفاتورة الإلكترونية (QR TLV)
  // ===========================================================================
  function encodeTlvField(tag, valueStr) {
    const encoder = typeof global.TextEncoder !== 'undefined' ? new global.TextEncoder() : null;
    const bytes = encoder ? encoder.encode(String(valueStr ?? '')) : [];
    const len = bytes.length;
    return [tag, len, ...bytes];
  }

  function bytesToBase64(byteArray) {
    let binary = '';
    for (let i = 0; i < byteArray.length; i += 1) {
      binary += String.fromCharCode(byteArray[i]);
    }
    if (typeof global.btoa === 'function') {
      return global.btoa(binary);
    }
    return '';
  }

  function base64ToBytes(base64Str) {
    if (typeof global.atob !== 'function') return [];
    const binary = global.atob(String(base64Str || '').trim());
    const out = [];
    for (let i = 0; i < binary.length; i += 1) {
      out.push(binary.charCodeAt(i));
    }
    return out;
  }

  function encodeQrTlv(fields = {}) {
    const sellerName = String(fields.sellerName || 'منشأة مرسل').trim();
    const vatNumber = String(fields.vatNumber || '300000000000003').trim();
    const timestamp = String(fields.timestamp || new Date().toISOString()).trim();
    const totalWithVat = roundMoney(fields.totalWithVat ?? 0).toFixed(2);
    const vatAmount = roundMoney(fields.vatAmount ?? 0).toFixed(2);

    const tlvBytes = [
      ...encodeTlvField(1, sellerName),
      ...encodeTlvField(2, vatNumber),
      ...encodeTlvField(3, timestamp),
      ...encodeTlvField(4, totalWithVat),
      ...encodeTlvField(5, vatAmount)
    ];

    const base64 = bytesToBase64(tlvBytes);
    return {
      ok: true,
      base64,
      fields: {
        sellerName,
        vatNumber,
        timestamp,
        totalWithVat,
        vatAmount
      }
    };
  }

  function decodeQrTlv(base64Str) {
    const decoder = typeof global.TextDecoder !== 'undefined' ? new global.TextDecoder() : null;
    const bytes = base64ToBytes(base64Str);
    const tags = {};
    let idx = 0;
    while (idx + 1 < bytes.length) {
      const tag = bytes[idx];
      const len = bytes[idx + 1];
      const slice = bytes.slice(idx + 2, idx + 2 + len);
      tags[tag] = decoder ? decoder.decode(new Uint8Array(slice)) : String.fromCharCode(...slice);
      idx += 2 + len;
    }
    return {
      ok: true,
      sellerName: tags[1] || '',
      vatNumber: tags[2] || '',
      timestamp: tags[3] || '',
      totalWithVat: tags[4] || '0.00',
      vatAmount: tags[5] || '0.00'
    };
  }

  // ===========================================================================
  // 3. شاشة نقاط البيع السريعة (POS)
  // ===========================================================================
  function executePosSale(orgId = 'default-org', posInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const cartItems = Array.isArray(posInput.items) ? posInput.items : [];
    if (cartItems.length === 0) {
      return { ok: false, error: 'سلة نقاط البيع فارغة.' };
    }

    const branchId = String(posInput.branch_id || 'main-branch').trim();
    const costCenterId = String(posInput.cost_center_id || 'cc-pos').trim();
    const reference = String(posInput.reference || `POS-${Date.now()}`).trim();
    const isCredit = Boolean(posInput.isCredit);
    const partyId = posInput.partyId ? String(posInput.partyId).trim() : null;
    const vatRate = typeof posInput.vatRate === 'number' ? posInput.vatRate : 0.15;

    const inv = global.GC_INVENTORY_WAC;
    if (!inv || typeof inv.recordSaleIssue !== 'function') {
      return { ok: false, error: 'محرك المخزون GC_INVENTORY_WAC غير محمّل.' };
    }

    let subtotal = 0;
    let totalVat = 0;
    let totalCogs = 0;
    const lineResults = [];

    for (let i = 0; i < cartItems.length; i += 1) {
      const item = cartItems[i];
      const qty = Number(item.qty || 1);
      const unitPrice = roundMoney(item.unitPrice ?? item.price ?? 0);
      const lineNet = roundMoney(item.netAmount ?? qty * unitPrice);
      const lineVat = roundMoney(item.vatAmount ?? lineNet * vatRate);

      const saleRes = inv.recordSaleIssue(
        {
          organization_id: cleanOrg,
          branch_id: branchId,
          cost_center_id: costCenterId,
          itemCode: item.itemCode,
          unit: item.unit,
          qty,
          netAmount: lineNet,
          vatAmount: lineVat,
          isCash: !isCredit,
          cashAccount: posInput.cashAccount || '1011',
          reference: `${reference}-I${i + 1}`,
          idempotencyKey: posInput.idempotencyKey ? `${posInput.idempotencyKey}-I${i + 1}` : ''
        },
        { organization_id: cleanOrg }
      );

      if (!saleRes.ok) {
        return { ok: false, error: saleRes.error, saleRes };
      }

      subtotal = roundMoney(subtotal + lineNet);
      totalVat = roundMoney(totalVat + lineVat);
      totalCogs = roundMoney(totalCogs + roundMoney(saleRes.cogsAmount || 0));
      lineResults.push({
        itemCode: item.itemCode,
        name: item.name || item.itemCode,
        qty,
        unitPrice,
        lineNet,
        lineVat,
        cogsAmount: saleRes.cogsAmount
      });
    }

    const grandTotal = roundMoney(subtotal + totalVat);

    if (isCredit && partyId && state.parties[partyId]) {
      recordPartyMovement(state, partyId, {
        date: posInput.date,
        type: 'pos_credit_invoice',
        reference,
        amount: grandTotal,
        delta: grandTotal,
        memo: `فاتورة POS آجلة رقم ${reference}`
      });
    }

    const timestamp = posInput.date || new Date().toISOString();
    const qrTlv = encodeQrTlv({
      sellerName: posInput.sellerName || cleanOrg,
      vatNumber: posInput.vatNumber || '300000000000003',
      timestamp,
      totalWithVat: grandTotal,
      vatAmount: totalVat
    });

    const invoice = {
      invoiceId: `INV-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      reference,
      date: timestamp,
      organization_id: cleanOrg,
      branch_id: branchId,
      partyId,
      customerName: posInput.customerName || (partyId ? state.parties[partyId]?.name : 'عميل نقدي'),
      customerPhone: posInput.customerPhone || (partyId ? state.parties[partyId]?.phone : ''),
      items: lineResults,
      subtotal,
      vatAmount: totalVat,
      grandTotal,
      totalCogs,
      qrTlv
    };

    state.invoices.push(invoice);
    saveState(cleanOrg, state);

    linkToMemoryAndAudit(
      cleanOrg,
      'pos:sale',
      reference,
      `فاتورة POS رقم ${reference} بإجمالي ${grandTotal} (شامل الضريبة ${totalVat}) | COGS=${totalCogs}`,
      { branch_id: branchId, idempotencyKey: posInput.idempotencyKey, details: invoice }
    );

    return {
      ok: true,
      organization_id: cleanOrg,
      invoice,
      qrTlv
    };
  }

  // ===========================================================================
  // 5. إرسال الفاتورة وكشف الحساب عبر واتساب
  // ===========================================================================
  function buildWhatsAppShareUrl(phoneNumber = '', messageText = '') {
    const cleanPhone = String(phoneNumber || '').replace(/[^\d]/g, '');
    const encodedText = encodeURIComponent(String(messageText || ''));
    return cleanPhone
      ? `https://wa.me/${cleanPhone}?text=${encodedText}`
      : `https://wa.me/?text=${encodedText}`;
  }

  function shareInvoiceOnWhatsApp(invoiceOrRef, orgId = 'default-org', phoneOverride = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const invoice =
      typeof invoiceOrRef === 'object' && invoiceOrRef !== null
        ? invoiceOrRef
        : state.invoices.find(
            (inv) => inv.reference === String(invoiceOrRef) || inv.invoiceId === String(invoiceOrRef)
          );

    if (!invoice) {
      return { ok: false, error: 'الفاتورة المطلوبة للمشاركة غير موجودة.' };
    }

    const linesSummary = (invoice.items || [])
      .map((it) => `- ${it.name || it.itemCode}: ${it.qty} × ${it.unitPrice} = ${it.lineNet}`)
      .join('\n');

    const message =
      `فاتورة إلكترونية (${invoice.reference})\n` +
      `المنشأة: ${invoice.organization_id}\n` +
      `العميل: ${invoice.customerName || 'عميل'}\n` +
      `التاريخ: ${String(invoice.date).slice(0, 10)}\n` +
      `الأصناف:\n${linesSummary}\n` +
      `الصافي: ${invoice.subtotal} | الضريبة: ${invoice.vatAmount}\n` +
      `الإجمالي المستحق: ${invoice.grandTotal}\n` +
      `رمز QR (TLV): ${invoice.qrTlv?.base64 || ''}`;

    const phone = phoneOverride || invoice.customerPhone || '';
    const url = buildWhatsAppShareUrl(phone, message);

    return {
      ok: true,
      url,
      message,
      phone
    };
  }

  function shareStatementOnWhatsApp(orgId = 'default-org', partyId = '', phoneOverride = '') {
    const stmt = getPartyStatement(orgId, partyId);
    if (!stmt.ok) return stmt;

    const { party, endingBalance, transactions } = stmt;
    const recentTx = (transactions || [])
      .slice(-5)
      .map((t) => `- ${String(t.date).slice(0, 10)} | ${t.reference || t.type}: ${t.delta}`)
      .join('\n');

    const message =
      `كشف حساب (${party.type === 'vendor' ? 'مورد' : 'عميل'}: ${party.name})\n` +
      `المنشأة: ${normalizeOrgId(orgId)}\n` +
      `الرصيد الختامي: ${endingBalance}\n` +
      (recentTx ? `أحدث الحركات:\n${recentTx}` : '');

    const phone = phoneOverride || party.phone || '';
    const url = buildWhatsAppShareUrl(phone, message);

    return {
      ok: true,
      url,
      message,
      phone,
      endingBalance
    };
  }

  global.GC_PARTIES_POS = {
    STORAGE_PREFIX,
    normalizeOrgId,
    loadState,
    resetPartiesPos,
    upsertParty,
    listParties,
    getPartyStatement,
    createReceiptVoucher,
    createPaymentVoucher,
    encodeQrTlv,
    decodeQrTlv,
    executePosSale,
    buildWhatsAppShareUrl,
    shareInvoiceOnWhatsApp,
    shareStatementOnWhatsApp
  };
})(window);
