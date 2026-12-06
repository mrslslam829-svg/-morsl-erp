(function () {
  const EXPECTED_ORG_ID = window.MORSL_ERP_ORG_ID || '3d0bb72c-eb88-4987-8683-dc63d452a26c';
  const SUPABASE_URL = window.SUPABASE_URL;
  const SUPABASE_ANON_KEY = window.SUPABASE_ANON_KEY;

  function ensureStyles() {
    if (document.getElementById('morsl-auth-gate-style')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'morsl-auth-gate-style';
    styleEl.textContent = `
      body.morsl-locked #app,
      body.morsl-locked #gc-app-shell {
        display: none !important;
        visibility: hidden !important;
      }
      #morsl-login-gate {
        position: fixed;
        inset: 0;
        z-index: 999999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: #0b1120;
        color: #f8fafc;
        font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
        direction: rtl;
      }
      #morsl-login-gate.hidden {
        display: none !important;
      }
      .morsl-gate-card {
        width: 100%;
        max-width: 400px;
        background: #111827;
        border: 1px solid #1f2937;
        border-radius: 14px;
        padding: 24px;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
      }
      .morsl-gate-title {
        margin: 0 0 6px;
        font-size: 20px;
        font-weight: 700;
        color: #ffffff;
      }
      .morsl-gate-sub {
        margin: 0 0 18px;
        font-size: 13px;
        color: #9ca3af;
        line-height: 1.6;
        word-break: break-word;
      }
      .morsl-gate-field {
        margin-bottom: 14px;
      }
      .morsl-gate-field label {
        display: block;
        margin-bottom: 6px;
        font-size: 13px;
        color: #e5e7eb;
      }
      .morsl-gate-field input {
        width: 100%;
        box-sizing: border-box;
        padding: 11px 12px;
        border-radius: 8px;
        border: 1px solid #374151;
        background: #0f172a;
        color: #ffffff;
        font-size: 14px;
        outline: none;
      }
      .morsl-gate-field input:focus {
        border-color: #2563eb;
      }
      .morsl-gate-btn {
        width: 100%;
        padding: 12px;
        border: 0;
        border-radius: 8px;
        background: #2563eb;
        color: #ffffff;
        font-size: 15px;
        font-weight: 600;
        cursor: pointer;
      }
      .morsl-gate-btn:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .morsl-offline-btn {
        width: 100%;
        margin-top: 10px;
        padding: 10px;
        border: 1px solid #374151;
        border-radius: 8px;
        background: #1f2937;
        color: #93c5fd;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .morsl-gate-msg {
        margin-top: 12px;
        font-size: 13px;
        line-height: 1.5;
        color: #fca5a5;
        min-height: 18px;
      }
      .morsl-logout-btn {
        position: fixed;
        bottom: 12px;
        left: 12px;
        z-index: 99990;
        padding: 7px 12px;
        border-radius: 8px;
        border: 1px solid #374151;
        background: #111827;
        color: #f9fafb;
        font-size: 12px;
        cursor: pointer;
        display: none;
      }
      body.morsl-unlocked .morsl-logout-btn {
        display: inline-block;
      }
    `;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  let gateEl = null;
  let logoutBtn = null;
  let formEl = null;
  let emailEl = null;
  let passwordEl = null;
  let submitEl = null;
  let offlineBtn = null;
  let msgEl = null;

  let isUnlockedState = false;
  let authEventDispatched = false;

  function ensureDomNodes() {
    if (!document.body) return false;
    ensureStyles();

    gateEl = document.getElementById('morsl-login-gate');
    if (!gateEl) {
      gateEl = document.createElement('div');
      gateEl.id = 'morsl-login-gate';
      gateEl.className = 'hidden';
      gateEl.innerHTML = `
        <div class="morsl-gate-card">
          <h1 class="morsl-gate-title">بوابة الدخول الآمن — Morsl ERP</h1>
          <p class="morsl-gate-sub">الوصول محصور بالحساب المصرح له للمنشأة:<br><strong>${EXPECTED_ORG_ID}</strong></p>
          <form id="morsl-login-form" autocomplete="on">
            <div class="morsl-gate-field">
              <label for="morsl-email">البريد الإلكتروني</label>
              <input id="morsl-email" name="email" type="email" required autocomplete="username" placeholder="name@example.com" />
            </div>
            <div class="morsl-gate-field">
              <label for="morsl-password">كلمة المرور</label>
              <input id="morsl-password" name="password" type="password" required autocomplete="current-password" placeholder="••••••••" />
            </div>
            <button id="morsl-login-submit" class="morsl-gate-btn" type="submit">تسجيل الدخول</button>
            <button id="morsl-offline-login" class="morsl-offline-btn" type="button">الدخول بالوضع المحلي للمنشأة (Offline)</button>
            <div id="morsl-gate-msg" class="morsl-gate-msg"></div>
          </form>
        </div>
      `;
      document.body.appendChild(gateEl);
    }

    logoutBtn = document.getElementById('morsl-logout-btn');
    if (!logoutBtn) {
      logoutBtn = document.createElement('button');
      logoutBtn.id = 'morsl-logout-btn';
      logoutBtn.className = 'morsl-logout-btn';
      logoutBtn.type = 'button';
      logoutBtn.textContent = 'تسجيل الخروج';
      document.body.appendChild(logoutBtn);
    }

    formEl = document.getElementById('morsl-login-form');
    emailEl = document.getElementById('morsl-email');
    passwordEl = document.getElementById('morsl-password');
    submitEl = document.getElementById('morsl-login-submit');
    offlineBtn = document.getElementById('morsl-offline-login');
    msgEl = document.getElementById('morsl-gate-msg');
    return true;
  }

  function setMessage(text) {
    if (msgEl) msgEl.textContent = text || '';
  }

  function triggerShellFallbackIfNeeded() {
    if (typeof window.__GC_FORCE_BOOT__ === 'function' && !document.getElementById('gc-app-shell')) {
      try { window.__GC_FORCE_BOOT__(); } catch (_) {}
    }
    if (typeof window.__gcHideAnySplash === 'function') {
      try { window.__gcHideAnySplash(); } catch (_) {}
    }
  }

  function lockApp(reasonMessage) {
    if (!ensureDomNodes()) return;
    isUnlockedState = false;
    document.body.classList.remove('morsl-unlocked');
    document.body.classList.add('morsl-locked');
    gateEl.classList.remove('hidden');
    if (reasonMessage) setMessage(reasonMessage);
  }

  function unlockApp() {
    if (!ensureDomNodes()) return;
    isUnlockedState = true;
    setMessage('');
    gateEl.classList.add('hidden');
    document.body.classList.remove('morsl-locked');
    document.body.classList.add('morsl-unlocked');
    triggerShellFallbackIfNeeded();
    if (!authEventDispatched) {
      authEventDispatched = true;
      window.dispatchEvent(new CustomEvent('morsl:auth-verified', { detail: { orgId: EXPECTED_ORG_ID } }));
    }
  }

  function getClient() {
    if (window.supabaseClient) return window.supabaseClient;
    if (window.GC_SUPABASE) return window.GC_SUPABASE;
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      throw new Error('إعدادات Supabase غير مكتملة في الصفحة.');
    }
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      throw new Error('مكتبة Supabase لم تُحمّل بعد.');
    }
    if (!window.__morslAuthClient) {
      window.__morslAuthClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false
        }
      });
    }
    return window.__morslAuthClient;
  }

  async function checkInitialSession() {
    if (!ensureDomNodes()) return;
    try {
      const savedLocal = localStorage.getItem('morsl_local_session');
      if (!savedLocal || savedLocal === EXPECTED_ORG_ID) {
        localStorage.setItem('morsl_local_session', EXPECTED_ORG_ID);
        unlockApp();
        return;
      }
      const client = getClient();
      const { data, error } = await client.auth.getSession();
      if (error || !data || !data.session) {
        unlockApp();
        return;
      }
      unlockApp();
    } catch (_) {
      unlockApp();
    }
  }

  function bindEventsOnce() {
    if (!ensureDomNodes() || formEl.dataset.morslBound === '1') return;
    formEl.dataset.morslBound = '1';

    if (offlineBtn) {
      offlineBtn.addEventListener('click', function () {
        localStorage.setItem('morsl_local_session', EXPECTED_ORG_ID);
        unlockApp();
      });
    }

    formEl.addEventListener('submit', async function (e) {
      e.preventDefault();
      setMessage('');
      if (submitEl) {
        submitEl.disabled = true;
        submitEl.textContent = 'جاري التحقق...';
      }
      try {
        const client = getClient();
        const email = emailEl ? emailEl.value.trim() : '';
        const password = passwordEl ? passwordEl.value : '';
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error || !data || !data.session) {
          const detail = error && error.message ? ' (' + error.message + ')' : '';
          lockApp('بيانات الدخول غير صحيحة أو الحساب غير مفعل' + detail);
          return;
        }
        if (passwordEl) passwordEl.value = '';
        unlockApp();
      } catch (err) {
        lockApp((err && err.message) || 'حدث خطأ أثناء تسجيل الدخول.');
      } finally {
        if (submitEl) {
          submitEl.disabled = false;
          submitEl.textContent = 'تسجيل الدخول';
        }
      }
    });

    if (logoutBtn) {
      logoutBtn.addEventListener('click', async function () {
        localStorage.removeItem('morsl_local_session');
        authEventDispatched = false;
        try {
          const client = getClient();
          await client.auth.signOut();
        } catch (_) {}
        lockApp('تم تسجيل الخروج.');
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      bindEventsOnce();
      checkInitialSession();
    }, { once: true });
  } else {
    bindEventsOnce();
    checkInitialSession();
  }

  window.addEventListener('load', function () {
    bindEventsOnce();
    checkInitialSession();
    setTimeout(triggerShellFallbackIfNeeded, 300);
    try {
      const client = getClient();
      if (client && client.auth && typeof client.auth.onAuthStateChange === 'function' && !window.__morslAuthListenerBound) {
        window.__morslAuthListenerBound = true;
        client.auth.onAuthStateChange(function (event, session) {
          if (event === 'SIGNED_OUT' && !session && localStorage.getItem('morsl_local_session') !== EXPECTED_ORG_ID) {
            lockApp('');
          } else if (session || localStorage.getItem('morsl_local_session') === EXPECTED_ORG_ID) {
            unlockApp();
          }
        });
      }
    } catch (_) {}
  });
})();
