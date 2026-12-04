(function (global) {
  'use strict';

  const LOC_STORAGE_PREFIX = 'gc_loc_tax_v1__';

  const COUNTRY_PACKS = Object.freeze({
    YE: {
      countryCode: 'YE',
      countryName: 'اليمن',
      baseCurrency: 'YER',
      supportedCurrencies: ['YER', 'USD', 'SAR'],
      defaultRates: {
        YER: 1,
        USD: 530,
        SAR: 140
      },
      vatRate: 0.05,
      zatcaEnabled: false,
      withholdingDefaultRate: 0.03
    },
    SA: {
      countryCode: 'SA',
      countryName: 'السعودية',
      baseCurrency: 'SAR',
      supportedCurrencies: ['SAR', 'USD', 'AED'],
      defaultRates: {
        SAR: 1,
        USD: 3.75,
        AED: 1.021
      },
      vatRate: 0.15,
      zatcaEnabled: true,
      withholdingDefaultRate: 0.05
    },
    AE: {
      countryCode: 'AE',
      countryName: 'الإمارات',
      baseCurrency: 'AED',
      supportedCurrencies: ['AED', 'USD', 'SAR'],
      defaultRates: {
        AED: 1,
        USD: 3.6725,
        SAR: 0.9793
      },
      vatRate: 0.05,
      zatcaEnabled: false,
      withholdingDefaultRate: 0
    },
    EG: {
      countryCode: 'EG',
      countryName: 'مصر',
      baseCurrency: 'EGP',
      supportedCurrencies: ['EGP', 'USD', 'SAR'],
      defaultRates: {
        EGP: 1,
        USD: 50,
        SAR: 13.3
      },
      vatRate: 0.14,
      zatcaEnabled: false,
      withholdingDefaultRate: 0.03
    }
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
    return `${LOC_STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function createEmptyState(orgId) {
    const cleanOrg = normalizeOrgId(orgId);
    const sa = COUNTRY_PACKS.SA;
    return {
      organization_id: cleanOrg,
      activeCountry: 'SA',
      baseCurrency: sa.baseCurrency,
      vatRate: sa.vatRate,
      zatcaEnabled: sa.zatcaEnabled,
      exchangeRates: { ...sa.defaultRates },
      taxRules: [
        {
          code: 'VAT',
          name: 'ضريبة القيمة المضافة',
          rate: sa.vatRate,
          mode: 'on_net', // 'on_net' | 'compound_on_running_total'
          accountCode: '2151',
          active: true
        }
      ],
      withholdingRecords: [],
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
        activeCountry: parsed.activeCountry || fallback.activeCountry,
        baseCurrency: parsed.baseCurrency || fallback.baseCurrency,
        vatRate: typeof parsed.vatRate === 'number' ? parsed.vatRate : fallback.vatRate,
        zatcaEnabled: Boolean(parsed.zatcaEnabled),
        exchangeRates:
          parsed.exchangeRates && typeof parsed.exchangeRates === 'object'
            ? parsed.exchangeRates
            : fallback.exchangeRates,
        taxRules: Array.isArray(parsed.taxRules) ? parsed.taxRules : fallback.taxRules,
        withholdingRecords: Array.isArray(parsed.withholdingRecords)
          ? parsed.withholdingRecords
          : [],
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
      activeCountry: state.activeCountry || 'SA',
      baseCurrency: state.baseCurrency || 'SAR',
      vatRate: typeof state.vatRate === 'number' ? state.vatRate : 0.15,
      zatcaEnabled: Boolean(state.zatcaEnabled),
      exchangeRates: state.exchangeRates || {},
      taxRules: Array.isArray(state.taxRules) ? state.taxRules : [],
      withholdingRecords: Array.isArray(state.withholdingRecords) ? state.withholdingRecords : [],
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة إذا تعذر التخزين المحلي
    }
    return payload;
  }

  function resetLocalizationState(orgId = 'default-org') {
    const fresh = createEmptyState(orgId);
    saveState(orgId, fresh);
    return fresh;
  }

  function logAuditAndMemory(orgId, action, reference, summary, details = {}) {
    try {
      if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
        global.GC_SECURITY_SYNC.recordAuditEvent(orgId, {
          action,
          resource: 'localization_tax',
          reference,
          status: 'success',
          details
        });
      }
      if (global.GC_DEEP_MEMORY?.recordObservation) {
        global.GC_DEEP_MEMORY.recordObservation({
          organization_id: orgId,
          category: 'localization_tax',
          title: `${action}: ${reference}`,
          summary,
          tags: ['localization', 'tax', action],
          metadata: details
        });
      }
    } catch (_) {
      // تجاهل أخطاء الطبقات الاختيارية
    }
  }

  // ===========================================================================
  // 1. حزم التوطين حسب الدولة وأسعار الصرف
  // ===========================================================================
  function listCountryPacks() {
    return Object.values(COUNTRY_PACKS);
  }

  function applyCountryPack(orgId = 'default-org', countryCode = 'SA', customRates = null) {
    const cleanOrg = normalizeOrgId(orgId);
    const code = String(countryCode || 'SA').trim().toUpperCase();
    const pack = COUNTRY_PACKS[code];
    if (!pack) {
      return { ok: false, error: `حزمة الدولة غير مدعومة: ${code}` };
    }

    const state = loadState(cleanOrg);
    state.activeCountry = pack.countryCode;
    state.baseCurrency = pack.baseCurrency;
    state.vatRate = pack.vatRate;
    state.zatcaEnabled = pack.zatcaEnabled;
    state.exchangeRates = {
      ...pack.defaultRates,
      ...(customRates && typeof customRates === 'object' ? customRates : {})
    };
    state.taxRules = [
      {
        code: 'VAT',
        name: `ضريبة القيمة المضافة (${pack.countryName})`,
        rate: pack.vatRate,
        mode: 'on_net',
        accountCode: '2151',
        active: true
      }
    ];

    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'localization:apply_pack',
      code,
      `تطبيق حزمة التوطين (${pack.countryName}) بعملة أساس ${pack.baseCurrency} وضريبة ${pack.vatRate * 100}%`,
      { countryCode: code, baseCurrency: pack.baseCurrency, vatRate: pack.vatRate }
    );

    return { ok: true, organization_id: cleanOrg, countryPack: pack, state };
  }

  function setExchangeRate(orgId = 'default-org', currencyCode = '', rateToBase = 1) {
    const cleanOrg = normalizeOrgId(orgId);
    const curr = String(currencyCode || '').trim().toUpperCase();
    const rate = Number(rateToBase);
    if (!curr || !Number.isFinite(rate) || rate <= 0) {
      return { ok: false, error: 'رمز العملة وسعر الصرف يجب أن يكونا صحيحين وأكبر من صفر.' };
    }

    const state = loadState(cleanOrg);
    state.exchangeRates[curr] = rate;
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'fx:set_rate',
      curr,
      `تحديث سعر صرف ${curr} مقابل ${state.baseCurrency} إلى ${rate}`,
      { currency: curr, rate, baseCurrency: state.baseCurrency }
    );

    return { ok: true, organization_id: cleanOrg, currency: curr, rate, baseCurrency: state.baseCurrency };
  }

  function convertCurrency(orgId = 'default-org', amount = 0, fromCurrency = '', toCurrency = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const val = Number(amount || 0);
    const from = String(fromCurrency || state.baseCurrency).trim().toUpperCase();
    const to = String(toCurrency || state.baseCurrency).trim().toUpperCase();

    if (from === to) {
      return { ok: true, from, to, amount: roundMoney(val), convertedAmount: roundMoney(val), rate: 1 };
    }

    const fromRate = from === state.baseCurrency ? 1 : Number(state.exchangeRates[from] || 0);
    const toRate = to === state.baseCurrency ? 1 : Number(state.exchangeRates[to] || 0);

    if (!fromRate || !toRate) {
      return { ok: false, error: `سعر الصرف غير متوفر للعملتين (${from} -> ${to}).` };
    }

    // التحويل عبر عملة الأساس للمنشأة
    const inBase = from === state.baseCurrency ? val : val * fromRate;
    const converted = to === state.baseCurrency ? inBase : inBase / toRate;
    const effectiveRate = fromRate / toRate;

    return {
      ok: true,
      organization_id: cleanOrg,
      from,
      to,
      amount: roundMoney(val),
      convertedAmount: roundMoney(converted),
      rate: effectiveRate
    };
  }

  // ===========================================================================
  // 2. الضرائب المركبة وضريبة الاستقطاع (Multi-Tax & Withholding Tax)
  // ===========================================================================
  function upsertTaxRule(orgId = 'default-org', rule = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const code = String(rule.code || '').trim().toUpperCase();
    if (!code) {
      return { ok: false, error: 'رمز الضريبة/الرسم مطلوب.' };
    }

    const nextRule = {
      code,
      name: String(rule.name || code).trim(),
      rate: Number(rule.rate || 0),
      mode: rule.mode === 'compound_on_running_total' ? 'compound_on_running_total' : 'on_net',
      accountCode: String(rule.accountCode || '2151').trim(),
      active: rule.active !== false
    };

    const idx = state.taxRules.findIndex((r) => r.code === code);
    if (idx >= 0) {
      state.taxRules[idx] = nextRule;
    } else {
      state.taxRules.push(nextRule);
    }

    saveState(cleanOrg, state);
    return { ok: true, organization_id: cleanOrg, rule: nextRule, taxRules: state.taxRules };
  }

  function calculateCompoundTaxes(orgId = 'default-org', netAmount = 0, customRules = null) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const net = roundMoney(netAmount || 0);
    const rules = (Array.isArray(customRules) ? customRules : state.taxRules).filter(
      (r) => r && r.active !== false
    );

    let runningBase = net;
    let totalTax = 0;
    const breakdown = [];

    for (const r of rules) {
      const rate = Number(r.rate || 0);
      const taxableBase = r.mode === 'compound_on_running_total' ? runningBase : net;
      const taxVal = roundMoney(taxableBase * rate);
      totalTax = roundMoney(totalTax + taxVal);
      if (r.mode === 'compound_on_running_total') {
        runningBase = roundMoney(runningBase + taxVal);
      }
      breakdown.push({
        code: r.code,
        name: r.name,
        rate,
        mode: r.mode || 'on_net',
        taxableBase: roundMoney(taxableBase),
        taxAmount: taxVal,
        accountCode: r.accountCode || '2151'
      });
    }

    return {
      ok: true,
      organization_id: cleanOrg,
      netAmount: net,
      totalTax,
      grossAmount: roundMoney(net + totalTax),
      breakdown
    };
  }

  function postWithholdingTax(orgId = 'default-org', whtInput = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);

    const grossAmount = roundMoney(whtInput.grossAmount || 0);
    const rate =
      typeof whtInput.rate === 'number'
        ? whtInput.rate
        : COUNTRY_PACKS[state.activeCountry]?.withholdingDefaultRate ?? 0.05;
    const whtAmount =
      typeof whtInput.whtAmount === 'number'
        ? roundMoney(whtInput.whtAmount)
        : roundMoney(grossAmount * rate);

    if (grossAmount <= 0 || whtAmount <= 0) {
      return { ok: false, error: 'مبلغ الفاتورة وضريبة الاستقطاع يجب أن يكونا أكبر من صفر.' };
    }

    const netPayable = roundMoney(grossAmount - whtAmount);
    const expenseOrVendorAcc = String(whtInput.vendorOrExpenseAccount || '2111').trim();
    const whtLiabilityAcc = String(whtInput.whtLiabilityAccount || '2152').trim();
    const cashOrPayableAcc = String(whtInput.paymentOrPayableAccount || '1011').trim();
    const reference = String(whtInput.reference || `WHT-${Date.now()}`).trim();

    const gl = global.GC_GENERAL_LEDGER;
    let posting = { ok: true, entry: null };
    if (gl?.postJournalEntry) {
      posting = gl.postJournalEntry({
        organization_id: cleanOrg,
        branch_id: String(whtInput.branch_id || 'main-branch').trim(),
        reference,
        eventType: 'withholding_tax',
        date: whtInput.date,
        idempotencyKey: whtInput.idempotencyKey || `idem-wht-${cleanOrg}-${reference}`,
        memo: whtInput.memo || `ضريبة استقطاع (${rate * 100}%) للمرجع ${reference}`,
        lines: [
          { accountCode: expenseOrVendorAcc, debit: grossAmount, credit: 0, memo: 'إجمالي المستحق قبل الاستقطاع' },
          { accountCode: whtLiabilityAcc, debit: 0, credit: whtAmount, memo: 'مستحقات ضريبة الاستقطاع' },
          { accountCode: cashOrPayableAcc, debit: 0, credit: netPayable, memo: 'صافي المبلغ المسدد بعد الاستقطاع' }
        ]
      });

      if (posting && posting.ok === false) {
        return { ok: false, error: posting.error, posting };
      }
    }

    const record = {
      id: `WHT-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      reference,
      countryCode: state.activeCountry,
      grossAmount,
      rate,
      whtAmount,
      netPayable,
      journalEntryId: posting?.entry?.id || null,
      createdAt: new Date().toISOString()
    };

    state.withholdingRecords.push(record);
    saveState(cleanOrg, state);

    logAuditAndMemory(
      cleanOrg,
      'tax:withholding',
      reference,
      `ترحيل ضريبة استقطاع ${whtAmount} بنسبة ${rate * 100}% على مبلغ ${grossAmount}`,
      record
    );

    return { ok: true, organization_id: cleanOrg, withholding: record, posting };
  }

  function getTaxReturnSummary(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const tb = global.GC_REPORTS_ENGINE?.getDetailedTrialBalance
      ? global.GC_REPORTS_ENGINE.getDetailedTrialBalance(cleanOrg)
      : { rows: [] };

    const getEnding = (code) => {
      const r = (tb.rows || []).find((x) => String(x.accountCode) === String(code));
      return roundMoney(r?.endingBalance || 0);
    };

    const outputVat = getEnding('2151');
    const inputVat = getEnding('1041');
    const totalWithholding = roundMoney(
      (state.withholdingRecords || []).reduce((acc, r) => acc + Number(r.whtAmount || 0), 0)
    );

    return {
      ok: true,
      organization_id: cleanOrg,
      activeCountry: state.activeCountry,
      baseCurrency: state.baseCurrency,
      zatcaEnabled: state.zatcaEnabled,
      outputVat,
      inputVat,
      netVatPayable: roundMoney(outputVat - inputVat),
      totalWithholding,
      withholdingCount: (state.withholdingRecords || []).length
    };
  }

  // ===========================================================================
  // 3. الفوترة الإلكترونية الخليجية (ZATCA QR TLV Helper)
  // ===========================================================================
  function generateZatcaInvoicePayload(orgId = 'default-org', invoiceFields = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadState(cleanOrg);
    const encoder = global.GC_PARTIES_POS?.encodeQrTlv;
    if (typeof encoder !== 'function') {
      return { ok: false, error: 'مولد QR TLV غير متوفر في GC_PARTIES_POS.' };
    }

    const qr = encoder({
      sellerName: invoiceFields.sellerName || cleanOrg,
      vatNumber: invoiceFields.vatNumber || '300000000000003',
      timestamp: invoiceFields.timestamp || new Date().toISOString(),
      totalWithVat: invoiceFields.totalWithVat ?? 0,
      vatAmount: invoiceFields.vatAmount ?? 0
    });

    return {
      ok: true,
      organization_id: cleanOrg,
      countryCode: state.activeCountry,
      zatcaCompliantFormat: state.activeCountry === 'SA' || state.zatcaEnabled,
      qrTlv: qr
    };
  }

  global.GC_LOCALIZATION_TAX_ENGINE = {
    LOC_STORAGE_PREFIX,
    COUNTRY_PACKS,
    normalizeOrgId,
    loadState,
    resetLocalizationState,
    listCountryPacks,
    applyCountryPack,
    setExchangeRate,
    convertCurrency,
    upsertTaxRule,
    calculateCompoundTaxes,
    postWithholdingTax,
    getTaxReturnSummary,
    generateZatcaInvoicePayload
  };
})(window);
