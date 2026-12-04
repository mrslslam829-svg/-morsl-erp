(function (global) {
  'use strict';

  const SAAS_STORAGE_KEY = 'gc_saas_super_admin_v1';
  const TENANT_EXT_PREFIX = 'gc_saas_ext_v1__';

  const SUBSCRIPTION_PLANS = Object.freeze({
    starter: {
      planId: 'starter',
      name: 'الباقة الأساسية',
      maxUsers: 3,
      maxBranches: 1,
      monthlyPrice: 29
    },
    growth: {
      planId: 'growth',
      name: 'باقة النمو',
      maxUsers: 15,
      maxBranches: 5,
      monthlyPrice: 79
    },
    enterprise: {
      planId: 'enterprise',
      name: 'باقة المؤسسات',
      maxUsers: 100,
      maxBranches: 50,
      monthlyPrice: 199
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

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  // ===========================================================================
  // 1. لوحة اشتراكات الشركات (Super Admin)
  // ===========================================================================
  function loadSuperAdminState() {
    const fallback = {
      tenants: {
        'default-org': {
          organization_id: 'default-org',
          name: 'المنشأة الافتراضية',
          planId: 'growth',
          active: true,
          usersCount: 2,
          branchesCount: 1,
          updatedAt: new Date().toISOString()
        }
      },
      updatedAt: null
    };
    try {
      const raw = global.localStorage?.getItem(SAAS_STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        tenants:
          parsed.tenants && typeof parsed.tenants === 'object' ? parsed.tenants : fallback.tenants,
        updatedAt: parsed.updatedAt || null
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveSuperAdminState(state) {
    const payload = {
      tenants: state.tenants || {},
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(SAAS_STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة
    }
    return payload;
  }

  function provisionOrUpdateTenant(input = {}) {
    const cleanOrg = normalizeOrgId(input.organization_id || input.orgId);
    const planId = String(input.planId || 'growth').trim().toLowerCase();
    const plan = SUBSCRIPTION_PLANS[planId] || SUBSCRIPTION_PLANS.growth;

    const state = loadSuperAdminState();
    const prev = state.tenants[cleanOrg] || {};

    const tenant = {
      organization_id: cleanOrg,
      name: String(input.name || prev.name || cleanOrg).trim(),
      planId: plan.planId,
      maxUsers: Number(input.maxUsers ?? plan.maxUsers),
      maxBranches: Number(input.maxBranches ?? plan.maxBranches),
      usersCount: Number(input.usersCount ?? prev.usersCount ?? 1),
      branchesCount: Number(input.branchesCount ?? prev.branchesCount ?? 1),
      active: typeof input.active === 'boolean' ? input.active : prev.active !== false,
      updatedAt: new Date().toISOString()
    };

    state.tenants[cleanOrg] = tenant;
    saveSuperAdminState(state);
    return { ok: true, tenant, plan };
  }

  function setTenantActiveStatus(orgId = 'default-org', active = true) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadSuperAdminState();
    const existing = state.tenants[cleanOrg] || {
      organization_id: cleanOrg,
      name: cleanOrg,
      planId: 'growth',
      maxUsers: 15,
      maxBranches: 5,
      usersCount: 1,
      branchesCount: 1
    };
    existing.active = Boolean(active);
    existing.updatedAt = new Date().toISOString();
    state.tenants[cleanOrg] = existing;
    saveSuperAdminState(state);
    return { ok: true, tenant: existing };
  }

  function checkTenantQuota(orgId = 'default-org', metric = 'users', requestedCount = 1) {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadSuperAdminState();
    const tenant = state.tenants[cleanOrg] || provisionOrUpdateTenant({ organization_id: cleanOrg }).tenant;

    if (!tenant.active) {
      return { ok: false, error: `اشتراك المنشأة (${cleanOrg}) متوقف حالياً.` };
    }

    if (metric === 'branches') {
      const nextBranches = Number(tenant.branchesCount || 0) + Number(requestedCount || 1);
      if (nextBranches > tenant.maxBranches) {
        return {
          ok: false,
          error: `تم تجاوز حد الفروع المسموح في الباقة (${tenant.maxBranches}).`
        };
      }
      return { ok: true, metric: 'branches', nextBranches, maxBranches: tenant.maxBranches };
    }

    const nextUsers = Number(tenant.usersCount || 0) + Number(requestedCount || 1);
    if (nextUsers > tenant.maxUsers) {
      return {
        ok: false,
        error: `تم تجاوز حد المستخدمين المسموح في الباقة (${tenant.maxUsers}).`
      };
    }
    return { ok: true, metric: 'users', nextUsers, maxUsers: tenant.maxUsers };
  }

  // ===========================================================================
  // 2. بوابات العملاء والموردين + مفاتيح API و Webhooks
  // ===========================================================================
  function loadTenantExt(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const fallback = {
      organization_id: cleanOrg,
      portalTokens: {}, // partyId -> { partyId, token, portalUrl, balanceSnapshot, confirmedAt, confirmedBalance }
      apiKeys: [], // { id, name, keyPrefix, scopes, active, createdAt }
      webhooks: [] // { id, event, targetUrl, active, createdAt, lastTriggeredAt }
    };
    try {
      const raw = global.localStorage?.getItem(`${TENANT_EXT_PREFIX}${cleanOrg}`);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        organization_id: cleanOrg,
        portalTokens:
          parsed.portalTokens && typeof parsed.portalTokens === 'object' ? parsed.portalTokens : {},
        apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
        webhooks: Array.isArray(parsed.webhooks) ? parsed.webhooks : []
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveTenantExt(orgId, ext) {
    const cleanOrg = normalizeOrgId(orgId);
    try {
      global.localStorage?.setItem(`${TENANT_EXT_PREFIX}${cleanOrg}`, JSON.stringify(ext));
    } catch (_) {
      // استمرار العمل في الذاكرة
    }
    return ext;
  }

  function generatePortalAccess(orgId = 'default-org', partyId = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const cleanParty = String(partyId || '').trim();
    if (!cleanParty) return { ok: false, error: 'معرّف العميل أو المورد مطلوب.' };

    const partiesState = global.GC_PARTIES_POS?.loadState
      ? global.GC_PARTIES_POS.loadState(cleanOrg)
      : { parties: {} };
    const party = partiesState.parties?.[cleanParty];
    const currentBalance = roundMoney(party?.balance || 0);

    const ext = loadTenantExt(cleanOrg);
    const token = `PRT-${cleanOrg.slice(0, 6).toUpperCase()}-${cleanParty}-${Math.random()
      .toString(36)
      .slice(2, 8)
      .toUpperCase()}`;

    const portalRecord = {
      partyId: cleanParty,
      partyName: party?.name || cleanParty,
      partyType: party?.type || 'customer',
      token,
      portalUrl: `?portal_org=${encodeURIComponent(cleanOrg)}&party=${encodeURIComponent(
        cleanParty
      )}&token=${encodeURIComponent(token)}`,
      balanceSnapshot: currentBalance,
      confirmedAt: null,
      confirmedBalance: null,
      createdAt: new Date().toISOString()
    };

    ext.portalTokens[cleanParty] = portalRecord;
    saveTenantExt(cleanOrg, ext);

    return { ok: true, organization_id: cleanOrg, portal: portalRecord };
  }

  function confirmPartyBalance(orgId = 'default-org', partyId = '', token = '', confirmedAmount = null) {
    const cleanOrg = normalizeOrgId(orgId);
    const cleanParty = String(partyId || '').trim();
    const ext = loadTenantExt(cleanOrg);
    const rec = ext.portalTokens[cleanParty];

    if (!rec || (token && rec.token !== String(token).trim())) {
      return { ok: false, error: 'رمز الدخول لبوابة الطرف غير صالح أو منتهي.' };
    }

    const partiesState = global.GC_PARTIES_POS?.loadState
      ? global.GC_PARTIES_POS.loadState(cleanOrg)
      : { parties: {} };
    const liveBalance = roundMoney(partiesState.parties?.[cleanParty]?.balance ?? rec.balanceSnapshot);
    const agreedBalance =
      typeof confirmedAmount === 'number' ? roundMoney(confirmedAmount) : liveBalance;

    rec.confirmedAt = new Date().toISOString();
    rec.confirmedBalance = agreedBalance;
    ext.portalTokens[cleanParty] = rec;
    saveTenantExt(cleanOrg, ext);

    if (global.GC_SECURITY_SYNC?.recordAuditEvent) {
      global.GC_SECURITY_SYNC.recordAuditEvent(cleanOrg, {
        action: 'portal:balance_confirmed',
        resource: 'party_portal',
        reference: cleanParty,
        status: 'success',
        details: { agreedBalance, liveBalance }
      });
    }

    return { ok: true, organization_id: cleanOrg, portal: rec };
  }

  function createApiKey(orgId = 'default-org', name = 'Integration Key', scopes = ['read:write']) {
    const cleanOrg = normalizeOrgId(orgId);
    const ext = loadTenantExt(cleanOrg);
    const secret = `morsl_live_${Math.random().toString(36).slice(2, 12)}${Math.random()
      .toString(36)
      .slice(2, 12)}`;

    const record = {
      id: `KEY-${Date.now().toString().slice(-6)}`,
      name: String(name || 'Integration Key').trim(),
      keyPrefix: secret.slice(0, 16) + '...',
      secret,
      scopes: Array.isArray(scopes) ? scopes : ['read:write'],
      active: true,
      createdAt: new Date().toISOString()
    };

    ext.apiKeys.push(record);
    saveTenantExt(cleanOrg, ext);
    return { ok: true, organization_id: cleanOrg, apiKey: record };
  }

  function registerWebhook(orgId = 'default-org', eventName = 'invoice.created', targetUrl = '') {
    const cleanOrg = normalizeOrgId(orgId);
    const url = String(targetUrl || '').trim();
    if (!url) return { ok: false, error: 'رابط Webhook مطلوب.' };

    const ext = loadTenantExt(cleanOrg);
    const hook = {
      id: `WH-${Date.now().toString().slice(-6)}`,
      event: String(eventName || 'invoice.created').trim(),
      targetUrl: url,
      active: true,
      createdAt: new Date().toISOString(),
      lastTriggeredAt: null
    };

    ext.webhooks.push(hook);
    saveTenantExt(cleanOrg, ext);
    return { ok: true, organization_id: cleanOrg, webhook: hook };
  }

  // ===========================================================================
  // 3. الذكاء التنبؤي واكتشاف التلاعب والقيود المشبوهة
  // ===========================================================================
  function runAnomalyAndForecastAnalysis(orgId = 'default-org', options = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const glState = global.GC_GENERAL_LEDGER?.loadLedgerState
      ? global.GC_GENERAL_LEDGER.loadLedgerState(cleanOrg)
      : { entries: [] };
    const invState = global.GC_INVENTORY_WAC?.loadInventoryState
      ? global.GC_INVENTORY_WAC.loadInventoryState(cleanOrg)
      : { items: {}, movements: [] };
    const partiesState = global.GC_PARTIES_POS?.loadState
      ? global.GC_PARTIES_POS.loadState(cleanOrg)
      : { invoices: [] };

    const anomalies = [];

    // 1. فحص القيود غير المتوازنة أو المبالغ الضخمة الشاذة
    const entries = glState.entries || [];
    const amounts = entries.map((e) => Number(e.totalDebit || 0)).filter((n) => n > 0);
    const avgAmount =
      amounts.length > 0 ? amounts.reduce((a, b) => a + b, 0) / amounts.length : 0;
    const spikeFactor = Number(options.spikeFactor || 5);

    for (const e of entries) {
      const dr = roundMoney(e.totalDebit || 0);
      const cr = roundMoney(e.totalCredit || 0);
      if (Math.abs(dr - cr) > 0.01) {
        anomalies.push({
          type: 'unbalanced_entry',
          severity: 'high',
          reference: e.id,
          message: `القيد (${e.id}) غير متوازن: مدين ${dr} مقابل دائن ${cr}.`
        });
      }
      if (avgAmount > 0 && dr > avgAmount * spikeFactor && entries.length >= 3) {
        anomalies.push({
          type: 'amount_spike',
          severity: 'medium',
          reference: e.id,
          message: `قيمة القيد (${dr}) أعلى بكثير من المتوسط المعتاد (${roundMoney(avgAmount)}).`
        });
      }
    }

    // 2. فحص البيع بأقل من متوسط التكلفة (WAC) في الفواتير
    for (const inv of partiesState.invoices || []) {
      for (const line of inv.items || []) {
        const item = invState.items?.[line.itemCode];
        const wac = Number(item?.wac || 0);
        const unitPrice = Number(line.unitPrice || 0);
        if (wac > 0 && unitPrice > 0 && unitPrice < wac) {
          anomalies.push({
            type: 'below_cost_sale',
            severity: 'high',
            reference: inv.invoiceId || inv.reference,
            message: `بيع الصنف (${line.itemCode}) بسعر (${unitPrice}) أقل من متوسط التكلفة WAC (${wac}).`
          });
        }
      }
    }

    // 3. التنبؤ بالتدفق النقدي للأشهر القادمة (3 أشهر افتراضياً)
    const monthsAhead = Number(options.monthsAhead || 3);
    const tb = global.GC_REPORTS_ENGINE?.getDetailedTrialBalance
      ? global.GC_REPORTS_ENGINE.getDetailedTrialBalance(cleanOrg)
      : { rows: [] };

    const getEnding = (code) => {
      const r = (tb.rows || []).find((x) => String(x.accountCode) === String(code));
      return roundMoney(r?.endingBalance || 0);
    };

    const currentCash = roundMoney(getEnding('1011') + getEnding('1012'));
    const revenue = getEnding('4101');
    const cogsAndExp = roundMoney(getEnding('5101') + getEnding('5110') + getEnding('5120'));
    const monthlyNetFlowEstimate = roundMoney((revenue - cogsAndExp) / 6);

    const forecast = [];
    let runningCash = currentCash;
    for (let m = 1; m <= monthsAhead; m++) {
      runningCash = roundMoney(runningCash + monthlyNetFlowEstimate);
      forecast.push({
        monthOffset: m,
        projectedNetCashChange: monthlyNetFlowEstimate,
        projectedCashBalance: runningCash
      });
    }

    return {
      ok: true,
      organization_id: cleanOrg,
      anomaliesCount: anomalies.length,
      anomalies,
      currentCash,
      monthlyNetFlowEstimate,
      forecast
    };
  }

  global.GC_SAAS_AI_API_ENGINE = {
    SAAS_STORAGE_KEY,
    SUBSCRIPTION_PLANS,
    normalizeOrgId,
    loadSuperAdminState,
    provisionOrUpdateTenant,
    setTenantActiveStatus,
    checkTenantQuota,
    loadTenantExt,
    generatePortalAccess,
    confirmPartyBalance,
    createApiKey,
    registerWebhook,
    runAnomalyAndForecastAnalysis
  };
})(window);
