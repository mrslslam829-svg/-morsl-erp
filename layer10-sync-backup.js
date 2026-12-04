  async function sendAuditTrailToSupabase(options = {}) {
    var resolveOrg =
      window.MorslSupabaseConfig &&
      typeof window.MorslSupabaseConfig.resolveOrganizationUuid === 'function'
        ? window.MorslSupabaseConfig.resolveOrganizationUuid
        : function (val) {
            return val || '3d0bb72c-eb88-4987-8683-dc63d452a26c';
          };

    var orgId = resolveOrg(options.organization_id);

    var client =
      (window.MorslSupabaseConfig &&
        typeof window.MorslSupabaseConfig.getSupabaseClient === 'function' &&
        window.MorslSupabaseConfig.getSupabaseClient()) ||
      window.supabaseClient ||
      null;

    if (!client && window.supabase && typeof window.supabase.createClient === 'function') {
      var sbUrl =
        window.SUPABASE_URL ||
        (window.localStorage && window.localStorage.getItem('SUPABASE_URL')) ||
        '';
      var sbKey =
        window.SUPABASE_ANON_KEY ||
        (window.localStorage && window.localStorage.getItem('SUPABASE_ANON_KEY')) ||
        '';
      if (sbUrl && sbKey) {
        client = window.supabase.createClient(sbUrl, sbKey);
        window.supabaseClient = client;
      }
    }

    if (!client) {
      notifyUiError('تعذر الإرسال إلى audit_trail: عميل Supabase غير مهيأ.');
      return { ok: false, error: 'Client not initialized' };
    }

    var row = {
      organization_id: orgId,
      action: String(options.action || 'ERP_ACTION'),
      details:
        options.details && typeof options.details === 'object'
          ? options.details
          : { value: options.details ?? null },
    };

    var res = await client
      .from('audit_trail')
      .insert([row])
      .select('id, organization_id, action, created_at');

    if (res && res.error) {
      notifyUiError('فشل الإرسال إلى audit_trail — ' + (res.error.message || 'خطأ غير معروف'));
      return { ok: false, error: res.error.message || 'Insert failed' };
    }

    return { ok: true, data: res && res.data ? res.data : [row] };
  }
