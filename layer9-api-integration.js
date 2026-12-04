(function (global) {
  'use strict';

  const STORAGE_KEY = 'GC_LAYER9_INTEGRATION_V1';

  const resolveOrg = (orgId) => {
    return orgId
      || global.GC_ERP?.getTenantContext?.()?.organization_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.org_id
      || 'default-org';
  };

  const resolveBranch = (branchId) => {
    return branchId
      || global.GC_ERP?.getTenantContext?.()?.branch_id
      || global.GC_LAYER1_TENANCY?.getContext?.()?.branch_id
      || 'الفرع الرئيسي';
  };

  const createKey = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `api-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  };

  const defaultState = () => ({
    plugins: [
      { id: 'PLG-ZATCA', name: 'الربط الضريبي والفوترة الإلكترونية', enabled: true, organization_id: 'default-org' },
      { id: 'PLG-POS', name: 'نقطة البيع السريعة (POS)', enabled: true, organization_id: 'default-org' },
      { id: 'PLG-BI-EXPORT', name: 'تصدير التقارير التنفيذية', enabled: true, organization_id: 'default-org' }
    ],
    webhooks: [
      {
        id: 'WHK-01',
        event: 'invoice.created',
        url: 'https://hooks.example.com/gc-erp/invoices',
        active: true,
        organization_id: 'default-org',
        lastTriggeredAt: null
      }
    ],
    dispatches: []
  });

  const loadState = () => {
    try {
      const raw = global.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        plugins: Array.isArray(parsed?.plugins) && parsed.plugins.length ? parsed.plugins : defaultState().plugins,
        webhooks: Array.isArray(parsed?.webhooks) ? parsed.webhooks : defaultState().webhooks,
        dispatches: Array.isArray(parsed?.dispatches) ? parsed.dispatches : []
      };
    } catch (_) {
      return defaultState();
    }
  };

  const saveState = (state) => {
    try {
      global.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
    return state;
  };

  const filterByOrg = (list, orgId) => {
    const target = resolveOrg(orgId);
    return (Array.isArray(list) ? list : []).filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const rowOrg = row.organization_id || row.org_id || null;
      if (!rowOrg) return target === 'default-org';
      return String(rowOrg) === String(target);
    });
  };

  const listPlugins = (organization_id) => filterByOrg(loadState().plugins, organization_id);

  const togglePlugin = (pluginId, enabled = null, organization_id) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('api.manage', 'تغيير حالة إضافة تكامل');
      if (!access.ok) return access;
    }

    const orgId = resolveOrg(organization_id);
    const state = loadState();
    const plugin = state.plugins.find((p) => String(p.id) === String(pluginId));
    if (!plugin) return { ok: false, message: 'الإضافة غير موجودة.' };

    plugin.enabled = typeof enabled === 'boolean' ? enabled : !plugin.enabled;
    saveState(state);

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit(
        'plugin_toggled',
        `الإضافة (${plugin.name}) أصبحت (${plugin.enabled ? 'مفعّلة' : 'معطّلة'})`,
        plugin.organization_id || orgId
      );
    }

    return { ok: true, plugin };
  };

  const listWebhooks = (organization_id) => filterByOrg(loadState().webhooks, organization_id);

  const registerWebhook = ({ event, url, active = true, organization_id }) => {
    if (global.GC_ERP?.security?.assertAccess) {
      const access = global.GC_ERP.security.assertAccess('api.manage', 'تسجيل Webhook');
      if (!access.ok) return access;
    }

    const cleanEvent = String(event || '').trim();
    const cleanUrl = String(url || '').trim();
    if (!cleanEvent || !cleanUrl) return { ok: false, message: 'اسم الحدث وعنوان الاستقبال مطلوبان.' };

    const orgId = resolveOrg(organization_id);
    const state = loadState();
    const hook = {
      id: `WHK-${(state.webhooks.length + 1).toString().padStart(2, '0')}`,
      organization_id: orgId,
      event: cleanEvent,
      url: cleanUrl,
      active: Boolean(active),
      lastTriggeredAt: null
    };

    state.webhooks.unshift(hook);
    saveState(state);

    if (global.GC_LAYER2_SECURITY?.appendAudit) {
      global.GC_LAYER2_SECURITY.appendAudit('webhook_registered', `تسجيل Webhook للحدث (${cleanEvent})`, orgId);
    }

    return { ok: true, webhook: hook };
  };

  const buildEnvelope = (eventType, payload = {}, idempotencyKey = createKey()) => {
    if (global.GC_ERP?.cloud?.buildEnvelope) {
      return global.GC_ERP.cloud.buildEnvelope(eventType, payload, idempotencyKey);
    }
    return {
      idempotencyKey,
      eventType,
      context: {
        organization_id: resolveOrg(),
        branch_id: resolveBranch(),
        actor: global.GC_ERP?.getTenantContext?.()?.actor || 'system'
      },
      timestamp: new Date().toISOString(),
      payload
    };
  };

  const dispatchWebhook = (event, payload = {}, organization_id) => {
    const orgId = resolveOrg(organization_id);
    const state = loadState();
    const hooks = listWebhooks(orgId).filter((w) => w.active && String(w.event) === String(event));
    const envelope = buildEnvelope(event, payload, createKey());
    const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');

    for (const h of hooks) {
      h.lastTriggeredAt = nowStr;
    }

    state.dispatches.unshift({
      id: `DSP-${(state.dispatches.length + 1).toString().padStart(3, '0')}`,
      organization_id: orgId,
      event,
      matchedHooks: hooks.length,
      idempotencyKey: envelope.idempotencyKey,
      dispatchedAt: nowStr
    });
    if (state.dispatches.length > 100) state.dispatches.length = 100;
    saveState(state);

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'webhook_dispatch',
        refId: envelope.idempotencyKey,
        idempotencyKey: envelope.idempotencyKey,
        summary: `[${orgId}] حدث تكامل: ${event} (${hooks.length} ويب هوك)`,
        payload: envelope,
        organization_id: orgId,
        branch_id: resolveBranch()
      });
    }

    return { ok: true, matchedHooks: hooks.length, envelope };
  };

  const pushCloudEnvelope = async (endpointPath = '/api/v1/sync/batch', payload = {}, organization_id) => {
    const orgId = resolveOrg(organization_id);
    const cfg = global.GC_ERP?.cloud?.getEnterpriseConfig ? global.GC_ERP.cloud.getEnterpriseConfig(orgId) : {};
    const envelope = buildEnvelope('cloud_sync_push', { endpointPath, ...payload }, createKey());

    if (global.GC_ERP?.sync?.enqueue) {
      global.GC_ERP.sync.enqueue({
        entityType: 'cloud_envelope',
        refId: envelope.idempotencyKey,
        idempotencyKey: envelope.idempotencyKey,
        summary: `[${orgId}] حزمة سحابية: ${endpointPath}`,
        payload: envelope,
        organization_id: orgId,
        branch_id: resolveBranch()
      });
    }

    const baseUrl = String(cfg.apiBaseUrl || '').trim().replace(/\/+$/, '');
    const online = typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true;

    if (!baseUrl || !online || typeof global.fetch !== 'function') {
      return {
        ok: true,
        queuedOnly: true,
        reason: !baseUrl ? 'NO_API_BASE_URL' : 'OFFLINE_OR_NO_FETCH',
        envelope
      };
    }

    try {
      const res = await global.fetch(`${baseUrl}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Organization-Id': orgId,
          'X-Idempotency-Key': envelope.idempotencyKey
        },
        body: JSON.stringify(envelope)
      });
      return { ok: res.ok, status: res.status, envelope };
    } catch (err) {
      return { ok: false, queuedOnly: true, error: err?.message || 'FETCH_ERROR', envelope };
    }
  };

  global.GC_LAYER9_INTEGRATION = {
    loadState,
    saveState,
    listPlugins,
    togglePlugin,
    listWebhooks,
    registerWebhook,
    buildEnvelope,
    dispatchWebhook,
    pushCloudEnvelope
  };
})(window);
