(function (window) {
  'use strict';

  var SUPABASE_PROJECT_URL = 'https://' + 'awbqvczccdnxgsqdlknr' + '.supabase.co';
  var SUPABASE_PUBLIC_ANON_KEY = 'sb_publishable_I449czKOE_xe1OuEq3D_CA_OT276FS7';

  window.SUPABASE_URL = SUPABASE_PROJECT_URL;
  window.SUPABASE_ANON_KEY = SUPABASE_PUBLIC_ANON_KEY;

  try {
    if (window.localStorage) {
      window.localStorage.setItem('SUPABASE_URL', SUPABASE_PROJECT_URL);
      window.localStorage.setItem('SUPABASE_ANON_KEY', SUPABASE_PUBLIC_ANON_KEY);
    }
  } catch (_) {}

  var PRODUCTION_MODE = true;
  var DEFAULT_ORG_UUID = '3d0bb72c-eb88-4987-8683-dc63d452a26c';
  var DEFAULT_SOURCE_APP = 'morsl_erp';
  var UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  var SYNC_TABLE = 'erp_sync_logs';

  function isValidUuid(value) {
    return typeof value === 'string' && UUID_REGEX.test(value.trim());
  }

  function resolveOrganizationUuid(explicitOrgId) {
    if (isValidUuid(explicitOrgId)) {
      return explicitOrgId.trim();
    }

    try {
      var candidates = [
        window.MORSL_ERP_ORG_ID,
        window.currentUser && window.currentUser.organization_id,
        window.currentUser && window.currentUser.orgId,
        window.localStorage && window.localStorage.getItem('morsl_org_id'),
        window.localStorage && window.localStorage.getItem('organization_id'),
      ];

      for (var i = 0; i < candidates.length; i++) {
        if (isValidUuid(candidates[i])) {
          return candidates[i].trim();
        }
      }
    } catch (_) {}

    return DEFAULT_ORG_UUID;
  }

  function getSupabaseCredentials() {
    var supabaseUrl = '';
    var supabaseAnonKey = '';

    try {
      supabaseUrl =
        window.SUPABASE_URL ||
        (window.localStorage && window.localStorage.getItem('SUPABASE_URL')) ||
        '';
      supabaseAnonKey =
        window.SUPABASE_ANON_KEY ||
        (window.localStorage && window.localStorage.getItem('SUPABASE_ANON_KEY')) ||
        '';
    } catch (_) {}

    return {
      url: String(supabaseUrl || '').trim(),
      anonKey: String(supabaseAnonKey || '').trim(),
    };
  }

  function getSupabaseClient() {
    if (window.supabaseClient) {
      window.GC_SUPABASE = window.supabaseClient;
      return window.supabaseClient;
    }

    var creds = getSupabaseCredentials();

    if (
      window.supabase &&
      typeof window.supabase.createClient === 'function' &&
      creds.url &&
      creds.anonKey
    ) {
      window.supabaseClient = window.supabase.createClient(
        creds.url,
        creds.anonKey
      );
      window.GC_SUPABASE = window.supabaseClient;
      return window.supabaseClient;
    }

    return null;
  }

  function normalizeNumber(val, fallback) {
    var def = typeof fallback === 'number' && isFinite(fallback) ? fallback : 0;
    if (typeof val === 'number') {
      return isFinite(val) ? val : def;
    }
    if (val === null || val === undefined || val === '') {
      return def;
    }
    var cleaned = String(val).replace(/[^0-9.-]+/g, '');
    var parsed = Number(cleaned);
    return isFinite(parsed) ? parsed : def;
  }

  function normalizeEnginesStatus(enginesStatus) {
    if (enginesStatus === null || enginesStatus === undefined) {
      return '';
    }
    if (typeof enginesStatus === 'string') {
      return enginesStatus.trim();
    }
    try {
      return JSON.stringify(enginesStatus);
    } catch (_) {
      return String(enginesStatus);
    }
  }

  function buildSyncPayload(summary) {
    var data = summary || {};
    var orgId = resolveOrganizationUuid(
      data.facility_id || data.organization_id || data.orgId
    );
    var sourceAppRaw =
      data.source_app ||
      data.sourceApp ||
      window.MORSL_SOURCE_APP ||
      DEFAULT_SOURCE_APP;

    return {
      period: String(data.period || '12-2026').trim(),
      currency: String(data.currency || 'YER').trim(),
      net_assets: normalizeNumber(data.net_assets, 0),
      net_payroll: normalizeNumber(data.net_payroll, 0),
      completed_manufacturing: normalizeNumber(data.completed_manufacturing, 0),
      engines_status: normalizeEnginesStatus(data.engines_status),
      source_app: String(sourceAppRaw || DEFAULT_SOURCE_APP).trim(),
      organization_id: orgId,
    };
  }

  function filterPayloadToExistingColumns(payload) {
    var cleanPayload = {};
    var allowedKeys = [
      'period',
      'currency',
      'net_assets',
      'net_payroll',
      'completed_manufacturing',
      'engines_status',
      'source_app',
    ];

    for (var i = 0; i < allowedKeys.length; i++) {
      var key = allowedKeys[i];
      if (Object.prototype.hasOwnProperty.call(payload, key)) {
        cleanPayload[key] = payload[key];
      }
    }

    return cleanPayload;
  }

  async function syncErpSummaryToSupabase(summary) {
    var creds = getSupabaseCredentials();
    if (!creds.url || !creds.anonKey) {
      throw new Error('مفقود SUPABASE_URL أو SUPABASE_ANON_KEY');
    }

    var builtPayload = buildSyncPayload(summary);
    var payload = filterPayloadToExistingColumns(builtPayload);
    var endpoint = creds.url.replace(/\/+$/, '') + '/rest/v1/' + SYNC_TABLE;

    var response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: creds.anonKey,
        Authorization: 'Bearer ' + creds.anonKey,
        Prefer: 'return=representation',
      },
      body: JSON.stringify(payload),
    });

    var rawText = await response.text();
    var parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
      parsed = rawText;
    }

    if (!response.ok) {
      var errMessage =
        (parsed && (parsed.message || parsed.error || parsed.hint)) ||
        'فشل إرسال المزامنة إلى Supabase (HTTP ' + response.status + ')';
      throw new Error(errMessage);
    }

    var savedRecord = Array.isArray(parsed) ? parsed[0] : parsed || payload;

    try {
      if (window.localStorage) {
        window.localStorage.setItem(
          'morsl_last_erp_sync_log',
          JSON.stringify({
            synced_at: new Date().toISOString(),
            org_id: builtPayload.organization_id,
            record: savedRecord,
          })
        );
      }
    } catch (_) {}

    try {
      window.dispatchEvent(
        new CustomEvent('morsl:erp-synced', { detail: savedRecord })
      );
    } catch (_) {}

    return savedRecord;
  }

  function triggerAutoErpSync(getSummaryFn) {
    var inFlight = false;
    var lastSignature = '';

    return async function runSync(overrideSummary) {
      if (inFlight) {
        return null;
      }
      inFlight = true;

      try {
        var rawSummary =
          overrideSummary ||
          (typeof getSummaryFn === 'function' ? await getSummaryFn() : {});
        var built = buildSyncPayload(rawSummary);
        var payload = filterPayloadToExistingColumns(built);
        var signature = JSON.stringify(payload);

        if (signature === lastSignature) {
          return {
            skipped: true,
            reason: 'duplicate_payload',
            payload: payload,
          };
        }

        var saved = await syncErpSummaryToSupabase(payload);
        lastSignature = signature;
        return saved;
      } catch (err) {
        try {
          window.dispatchEvent(
            new CustomEvent('morsl:erp-sync-error', { detail: err })
          );
        } catch (_) {}
        throw err;
      } finally {
        inFlight = false;
      }
    };
  }

  getSupabaseClient();

  window.PRODUCTION_MODE = PRODUCTION_MODE;
  window.MorslSupabaseConfig = {
    PRODUCTION_MODE: PRODUCTION_MODE,
    DEFAULT_ORG_UUID: DEFAULT_ORG_UUID,
    DEFAULT_SOURCE_APP: DEFAULT_SOURCE_APP,
    isValidUuid: isValidUuid,
    resolveOrganizationUuid: resolveOrganizationUuid,
    getSupabaseClient: getSupabaseClient,
  };
  window.MorslSupabaseSync = {
    table: SYNC_TABLE,
    buildSyncPayload: buildSyncPayload,
    syncErpSummaryToSupabase: syncErpSummaryToSupabase,
    triggerAutoErpSync: triggerAutoErpSync,
  };
})(window);
