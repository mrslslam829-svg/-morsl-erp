(function () {
  const EXPECTED_ORG_ID = window.MORSL_ERP_ORG_ID || '3d0bb72c-eb88-4987-8683-dc63d452a26c';
  const SUPABASE_URL = window.SUPABASE_URL;
  const SUPABASE_ANON_KEY = window.SUPABASE_ANON_KEY;

  const styleEl = document.createElement('style');
  styleEl.id = 'morsl-auth-gate-style';
  styleEl.textContent = `
    body.morsl-locked #app {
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
  document.head.appendChild(styleEl);
  document.body.classList.add('morsl-locked');

  const gateEl = document.createElement('div');
  gateEl.id = 'morsl-login-gate';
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

  const logoutBtn = document.createElement('button');
  logoutBtn.id = 'morsl-logout-btn';
  logoutBtn.className = 'morsl-logout-btn';
  logoutBtn.type = 'button';
  logoutBtn.textContent = 'تسجيل الخروج';
  document.body.appendChild(logoutBtn);

  const formEl = document.getElementById('morsl-login-form');
  const emailEl = document.getElementById('morsl-email');
  const passwordEl = document.getElementById('morsl-password');
  const submitEl = document.getElementById('morsl-login-submit');
  const offlineBtn = document.getElementById('morsl-offline-login');
  const msgEl = document.getElementById('morsl-gate-msg');

  function setMessage(text) {
    msgEl.textContent = text || '';
  }

  function lockApp(reasonMessage) {
    document.body.classList.remove('morsl-unlocked');
    document.body.classList.add('morsl-locked');
    gateEl.classList.remove('hidden');
    if (reasonMessage) setMessage(reasonMessage);
  }

  function unlockApp() {
    setMessage('');
    gateEl.classList.add('hidden');
    document.body.classList.remove('morsl-locked');
    document.body.classList.add('morsl-unlocked');
    window.dispatchEvent(new CustomEvent('morsl:auth-verified', { detail: { orgId: EXPECTED_ORG_ID } }));
  }

  function getClient() {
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
    try {
      if (localStorage.getItem('morsl_local_session') === EXPECTED_ORG_ID) {
        unlockApp();
        return;
      }
      const client = getClient();
      const { data, error } = await client.auth.getSession();
      if (error || !data.session) {
        lockApp('');
        return;
      }
      unlockApp();
    } catch (err) {
      lockApp(err.message || 'تعذر التحقق من الجلسة.');
    }
  }

  offlineBtn.addEventListener('click', function () {
    localStorage.setItem('morsl_local_session', EXPECTED_ORG_ID);
    unlockApp();
  });

  formEl.addEventListener('submit', async function (e) {
    e.preventDefault();
    setMessage('');
    submitEl.disabled = true;
    submitEl.textContent = 'جاري التحقق...';

    try {
      const client = getClient();
      const email = emailEl.value.trim();
      const password = passwordEl.value;

      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error || !data.session) {
        const detail = error && error.message ? ' (' + error.message + ')' : '';
        lockApp('بيانات الدخول غير صحيحة أو الحساب غير مفعل' + detail);
        return;
      }

      passwordEl.value = '';
      unlockApp();
    } catch (err) {
      lockApp(err.message || 'حدث خطأ أثناء تسجيل الدخول.');
    } finally {
      submitEl.disabled = false;
      submitEl.textContent = 'تسجيل الدخول';
    }
  });

  logoutBtn.addEventListener('click', async function () {
    localStorage.removeItem('morsl_local_session');
    try {
      const client = getClient();
      await client.auth.signOut();
    } finally {
      lockApp('تم تسجيل الخروج.');
    }
  });

  window.addEventListener('load', async function () {
    await checkInitialSession();
    try {
      const client = getClient();
      client.auth.onAuthStateChange(async function (_event, session) {
        if (!session && localStorage.getItem('morsl_local_session') !== EXPECTED_ORG_ID) {
          lockApp('');
          return;
        }
        unlockApp();
      });
    } catch (_) {}
  });
})();
