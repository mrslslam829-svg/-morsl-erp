/**
 * اسم الملف: onboarding.js
 * المسار: /storage/emulated/0/morsl_erp/onboarding.js
 * الوصف: معالج الإعداد السريع للشركة الجديدة (Onboarding Wizard)
 * يهيئ المنشأة الجديدة، حزمة الدولة والعملة والضريبة، وحساب المالك أو العضو
 */
(function (global) {
  'use strict';

  const PROFILE_STORAGE_KEY = 'GC_ONBOARDING_PROFILE_V1';

  const LOCALIZATION_PRESETS = {
    SA: { countryCode: 'SA', nameAr: 'السعودية', currency: 'SAR', vatPct: 15, standard: 'IFRS', einvoice: 'ZATCA-TLV-QR' },
    YE: { countryCode: 'YE', nameAr: 'اليمن', currency: 'YER', vatPct: 5, standard: 'IFRS-SME', einvoice: 'Standard-Invoice' },
    AE: { countryCode: 'AE', nameAr: 'الإمارات', currency: 'AED', vatPct: 5, standard: 'IFRS', einvoice: 'FTA-eInvoice' },
    EG: { countryCode: 'EG', nameAr: 'مصر', currency: 'EGP', vatPct: 14, standard: 'IFRS', einvoice: 'ETA-eInvoice' },
    US: { countryCode: 'US', nameAr: 'أمريكا', currency: 'USD', vatPct: 0, standard: 'US-GAAP-IFRS', einvoice: 'US-Sales-Tax' },
    EU: { countryCode: 'EU', nameAr: 'أوروبا', currency: 'EUR', vatPct: 20, standard: 'IFRS', einvoice: 'EU-EN16931' }
  };

  function sanitizeSlug(text) {
    const raw = String(text || 'company').toLowerCase().trim();
    const cleaned = raw
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
    return cleaned || 'company';
  }

  function readProfile() {
    try {
      const storage = typeof localStorage !== 'undefined' ? localStorage : null;
      const raw = storage ? storage.getItem(PROFILE_STORAGE_KEY) : null;
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeProfile(profile) {
    try {
      const storage = typeof localStorage !== 'undefined' ? localStorage : null;
      if (storage) {
        storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
      }
    } catch (_) {}
  }

  function buildOnboardingPayload(input = {}) {
    const countryKey = String(input.countryCode || 'SA').toUpperCase().trim();
    const preset = LOCALIZATION_PRESETS[countryKey] || LOCALIZATION_PRESETS.SA;
    const orgName = String(input.orgName || '').trim();
    const ownerEmail = String(input.ownerEmail || '').trim().toLowerCase();

    if (!orgName) {
      throw new Error('اسم الشركة أو المنشأة مطلوب لإتمام الإعداد');
    }
    if (!ownerEmail || !ownerEmail.includes('@')) {
      throw new Error('البريد الإلكتروني للمالك أو المسؤول غير صالح');
    }

    const planCode = ['starter', 'growth', 'enterprise'].includes(input.planCode)
      ? input.planCode
      : 'starter';
    const billingCycle = input.billingCycle === 'yearly' ? 'yearly' : 'monthly';
    const baseSlugPart = sanitizeSlug(input.slug || orgName);
    const suffix = Date.now().toString(36);

    return {
      rpcName: 'create_organization_with_owner',
      params: {
        p_name: orgName,
        p_slug: `${baseSlugPart}-${suffix}`,
        p_owner_user_id: input.ownerUserId || null,
        p_owner_email: ownerEmail,
        p_country_code: preset.countryCode,
        p_plan_code: planCode,
        p_billing_cycle: billingCycle
      },
      preset
    };
  }

  function applyProfileToUi(profile = null) {
    const prof = profile || readProfile();
    if (!prof || typeof document === 'undefined') return prof;

    const orgInput = document.getElementById('gc-erp-org-id');
    if (orgInput && prof.organizationId) {
      orgInput.value = prof.organizationId;
    }

    const actorInput = document.getElementById('gc-erp-actor-name');
    if (actorInput && prof.ownerEmail) {
      actorInput.value = prof.ownerEmail;
    }

    if (global.GC_LAYER1_TENANCY && typeof global.GC_LAYER1_TENANCY.setContext === 'function') {
      try {
        global.GC_LAYER1_TENANCY.setContext({
          org_id: prof.organizationId || 'default-org'
        });
      } catch (_) {}
    }

    return prof;
  }

  async function runOnboarding(input = {}, options = {}) {
    const payload = buildOnboardingPayload(input);
    const w = typeof global !== 'undefined' ? global : {};
    const ctrl = w.GC_ERP || w.ERPAppController || null;

    const client =
      options.supabase ||
      (ctrl && typeof ctrl.initSupabase === 'function' ? ctrl.initSupabase() : null) ||
      (w.GC_CLOUD && typeof w.GC_CLOUD.getClient === 'function' ? w.GC_CLOUD.getClient() : null) ||
      w.supabaseClient ||
      w.sb ||
      null;

    let result = null;
    if (client && typeof client.rpc === 'function') {
      const { data, error } = await client.rpc(payload.rpcName, payload.params);
      if (error) throw new Error(error.message || 'فشل تنفيذ معالج الإعداد في قاعدة البيانات');
      result = data;
    } else {
      result = {
        status: 'local_configured',
        organization_id: input.organizationId || `org-${Date.now()}`,
        name: payload.params.p_name,
        country_code: payload.preset.countryCode,
        base_currency: payload.preset.currency,
        default_vat_pct: payload.preset.vatPct,
        plan_code: payload.params.p_plan_code,
        billing_cycle: payload.params.p_billing_cycle
      };
    }

    const resolvedOrgId =
      (result && (result.organization_id || result.id)) || input.organizationId || 'default-org';

    const savedProfile = {
      organizationId: resolvedOrgId,
      companyName: payload.params.p_name,
      ownerEmail: payload.params.p_owner_email,
      countryCode: payload.preset.countryCode,
      baseCurrency: payload.preset.currency,
      defaultVatPct: payload.preset.vatPct,
      standard: payload.preset.standard,
      einvoice: payload.preset.einvoice,
      planCode: payload.params.p_plan_code,
      billingCycle: payload.params.p_billing_cycle,
      updatedAt: new Date().toISOString()
    };
    writeProfile(savedProfile);

    if (w.GC_LAYER1_TENANCY && typeof w.GC_LAYER1_TENANCY.setContext === 'function') {
      try {
        w.GC_LAYER1_TENANCY.setContext({ org_id: resolvedOrgId });
      } catch (_) {}
    }

    if (ctrl) {
      if (resolvedOrgId && typeof ctrl.setOrganizationId === 'function') {
        ctrl.setOrganizationId(resolvedOrgId);
      }
      if (typeof ctrl.setActor === 'function') {
        ctrl.setActor(payload.params.p_owner_email);
      }
      const coreDb =
        (w.GC_CORE && typeof w.GC_CORE.getDb === 'function' ? w.GC_CORE.getDb() : null) ||
        ctrl.db ||
        null;

      if (coreDb) {
        coreDb.meta = coreDb.meta || {};
        coreDb.meta.companyName = payload.params.p_name;
        coreDb.meta.baseCurrency = payload.preset.currency;
        coreDb.meta.defaultVatPct = payload.preset.vatPct;
        coreDb.meta.countryCode = payload.preset.countryCode;
        coreDb.meta.organizationId = resolvedOrgId;

        if (w.GC_CORE && typeof w.GC_CORE.saveDb === 'function') {
          w.GC_CORE.saveDb();
        } else if (typeof ctrl.saveDb === 'function') {
          ctrl.saveDb();
        }
      }
    }

    applyProfileToUi(savedProfile);

    if (w.GC_CORE && typeof w.GC_CORE.renderAll === 'function') {
      try { w.GC_CORE.renderAll(); } catch (_) {}
    }

    return {
      ok: true,
      payload,
      result,
      profile: savedProfile
    };
  }

  const api = {
    LOCALIZATION_PRESETS,
    sanitizeSlug,
    buildOnboardingPayload,
    runOnboarding,
    readProfile,
    writeProfile,
    applyProfileToUi
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  if (typeof global !== 'undefined') {
    global.GC_ONBOARDING = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
