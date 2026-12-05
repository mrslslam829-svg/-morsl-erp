(function (window, document) {
  'use strict';

  const OWNER_MASTER_PIN = '2026';
  const STORAGE_KEY = 'morsl_erp_live_v1';
  const GEMINI_MODEL = 'gemini-2.5-flash';

  const TABS = [
    { id: 'control', ar: 'غرفة الحرب والعقل الاصطناعي', en: 'AI Command & War-Room' },
    { id: 'pos', ar: 'نقاط البيع POS', en: 'POS Cashier' },
    { id: 'sales', ar: 'المبيعات والفوترة', en: 'Sales Invoices' },
    { id: 'purchases', ar: 'المشتريات والمخزون', en: 'Purchases & Stock' },
    { id: 'inventory', ar: 'المخزون وExcel', en: 'Inventory & Excel' },
    { id: 'gl', ar: 'الأستاذ العام وميزان المراجعة', en: 'GL & Trial Balance' },
    { id: 'vouchers', ar: 'سندات القبض والصرف', en: 'Vouchers' },
    { id: 'settings', ar: 'الإعدادات والربط', en: 'Settings & Cloud' },
    { id: 'sovereign', ar: 'بوابة المالك السيادية', en: 'Sovereign Owner Gate' }
  ];

  let activeTab = 'control';
  let sovereignUnlocked = false;
  let ghostTenantId = null;
  let isListeningVoice = false;
  let activeSpeechRec = null;

  let sysState = {
    lang: 'ar',
    orgName: 'الحاسوب العالمي',
    orgId: 'org-global-computer',
    currency: 'YER',
    taxRate: 15,
    geminiApiKey: '',
    autoSyncSupabase: true,
    docType: 'sale',
    docNo: 'INV-2026-1001',
    docDate: new Date().toISOString().slice(0, 10),
    partyName: 'عميل نقدي',
    paymentMethod: 'نقد',
    paidAmount: 0,
    discount: 0,
    lines: [
      { sku: 'ITM-001', barcode: '628100000001', name: 'دقيق أبيض', unit: 'كيس', qty: 1, price: 5000 }
    ],
    accounts: [
      { code: '1101', name: 'الصندوق الرئيسي', type: 'أصول', balance: 0 },
      { code: '1102', name: 'البنك / الحساب الجاري', type: 'أصول', balance: 0 },
      { code: '1103', name: 'العملاء (المدينون)', type: 'أصول', balance: 0 },
      { code: '1104', name: 'المخزون السلعي', type: 'أصول', balance: 180000 },
      { code: '2101', name: 'الموردون (الدائنون)', type: 'خصوم', balance: 0 },
      { code: '4101', name: 'إيرادات المبيعات', type: 'إيرادات', balance: 0 },
      { code: '5101', name: 'تكلفة البضاعة المباعة / مصروفات', type: 'مصروفات', balance: 0 }
    ],
    items: [
      { sku: 'ITM-001', barcode: '628100000001', name: 'دقيق أبيض', unit: 'كيس', qty: 20, avgCost: 4000, price: 5000 },
      { sku: 'ITM-002', barcode: '628100000002', name: 'زيت طعام', unit: 'كرتون', qty: 10, avgCost: 10000, price: 12500 }
    ],
    sales: [],
    purchases: [],
    vouchers: [],
    journals: [],
    tenants: [
      {
        id: 'LIC-101',
        companyName: 'مجموعة النهضة التجارية',
        ownerEmail: 'sales@nahda-group.com',
        plan: 'Enterprise Pro',
        status: 'ACTIVE',
        maxUsers: 25,
        expiresAt: '2027-12-31'
      },
      {
        id: 'LIC-102',
        companyName: 'مؤسسة الأفق للإمداد',
        ownerEmail: 'info@ofoq-supply.com',
        plan: 'Growth Cloud',
        status: 'ACTIVE',
        maxUsers: 10,
        expiresAt: '2026-12-31'
      }
    ],
    activityLog: [],
    aiChat: [
      {
        role: 'ai',
        text: 'مرحباً بك في العقل الاصطناعي لنظام الحاسوب العالمي. اطلب فتح أي شاشة، أو الاستعلام عن الأرصدة والفواتير، أو إصدار فاتورة/سند مباشرة.'
      }
    ]
  };

  const t = (ar, en) => (sysState.lang === 'en' ? en : ar);

  function logEvent(msg, level = 'info') {
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    sysState.activityLog.unshift({ time, msg, level });
    if (sysState.activityLog.length > 100) sysState.activityLog.pop();
    saveState();
    try {
      window.dispatchEvent(new CustomEvent('gc:event-added', {
        detail: { eventName: level, message: msg, time }
      }));
    } catch (_) {}
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sysState));
    } catch (_) {}
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        sysState = Object.assign({}, sysState, parsed);
        if (!Array.isArray(sysState.lines) || !sysState.lines.length) {
          sysState.lines = [{ sku: 'ITM-001', barcode: '628100000001', name: 'دقيق أبيض', unit: 'كيس', qty: 1, price: 5000 }];
        }
        if (!Array.isArray(sysState.aiChat) || !sysState.aiChat.length) {
          sysState.aiChat = [{ role: 'ai', text: 'جاهز لتنفيذ أوامرك.' }];
        }
      }
    } catch (_) {}
  }

  function getSupabaseClient() {
    if (window.supabaseClient) return window.supabaseClient;
    if (window.GC_SUPABASE) return window.GC_SUPABASE;
    if (window.supabase && typeof window.supabase.createClient === 'function' && window.SUPABASE_URL && window.SUPABASE_ANON_KEY) {
      try {
        window.supabaseClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
        return window.supabaseClient;
      } catch (_) {}
    }
    return null;
  }

  async function syncRecordToSupabase(table, rowObj) {
    saveState();
    const client = getSupabaseClient();
    if (!client || !sysState.autoSyncSupabase || !navigator.onLine) return { synced: false, reason: 'offline_or_no_client' };
    try {
      const { error } = await client.from(table).upsert([rowObj]);
      if (error) {
        logEvent(t(`تعذر حفظ ${table} في Supabase: ${error.message}`, `Supabase error on ${table}: ${error.message}`), 'warn');
        return { synced: false, error: error.message };
      }
      return { synced: true };
    } catch (err) {
      logEvent(t(`خطأ اتصال Supabase في ${table}`, `Network error syncing ${table}`), 'warn');
      return { synced: false, error: String(err) };
    }
  }

  function applyAccountDelta(accCode, delta) {
    const codeStr = String(accCode || '').split(' ')[0].trim();
    let acc = sysState.accounts.find((a) => String(a.code) === codeStr);
    if (!acc) {
      acc = { code: codeStr || '1101', name: `حساب ${codeStr}`, type: 'أصول', balance: 0 };
      sysState.accounts.push(acc);
    }
    acc.balance = (parseFloat(acc.balance) || 0) + (parseFloat(delta) || 0);
    return acc;
  }

  function postJournalEntry(entryDate, description, lines) {
    const validLines = (lines || []).filter((l) => (parseFloat(l.debit) || 0) > 0 || (parseFloat(l.credit) || 0) > 0);
    if (!validLines.length) return null;

    const totalDebit = validLines.reduce((s, l) => s + (parseFloat(l.debit) || 0), 0);
    const totalCredit = validLines.reduce((s, l) => s + (parseFloat(l.credit) || 0), 0);

    const journal = {
      id: 'JRN-' + Date.now().toString().slice(-6) + '-' + Math.floor(10 + Math.random() * 89),
      date: entryDate || new Date().toISOString().slice(0, 10),
      desc: description || 'قيد محاسبي',
      lines: validLines.map((l) => ({
        accCode: String(l.accCode).split(' ')[0],
        accName: l.accName || l.accCode,
        debit: parseFloat(l.debit) || 0,
        credit: parseFloat(l.credit) || 0
      })),
      totalDebit,
      totalCredit,
      balanced: Math.abs(totalDebit - totalCredit) < 0.001
    };

    journal.lines.forEach((jl) => {
      const acc = sysState.accounts.find((a) => String(a.code) === String(jl.accCode));
      const isDebitNormal = !acc || ['أصول', 'مصروفات', 'asset', 'expense'].includes(String(acc.type || '').toLowerCase());
      const netEffect = isDebitNormal ? (jl.debit - jl.credit) : (jl.credit - jl.debit);
      applyAccountDelta(jl.accCode, netEffect);
    });

    sysState.journals.unshift(journal);
    syncRecordToSupabase('journal_entries', {
      journal_no: journal.id,
      org_id: sysState.orgId,
      entry_date: journal.date,
      description: journal.desc,
      amount: totalDebit,
      payload: journal
    });
    return journal;
  }

  function calcInvoiceTotals(lines, discountVal) {
    const gross = (lines || []).reduce((sum, l) => sum + ((parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)), 0);
    const discount = Math.max(0, parseFloat(discountVal) || 0);
    const net = Math.max(0, gross - discount);
    const tax = Math.round(net * ((parseFloat(sysState.taxRate) || 0) / 100));
    const grandTotal = net + tax;
    return { gross, discount, net, tax, grandTotal };
  }

  function applyStockMovement(lines, isSale) {
    (lines || []).forEach((line) => {
      const qty = parseFloat(line.qty) || 0;
      const price = parseFloat(line.price) || 0;
      if (qty <= 0) return;

      const skuClean = String(line.sku || '').trim();
      const bcClean = String(line.barcode || '').trim();
      let item = sysState.items.find(
        (it) => (skuClean && it.sku.toLowerCase() === skuClean.toLowerCase()) || (bcClean && String(it.barcode) === bcClean)
      );

      if (!item) {
        item = {
          sku: skuClean || ('ITM-' + Date.now().toString().slice(-4)),
          barcode: bcClean,
          name: line.name || skuClean || 'صنف جديد',
          unit: line.unit || 'حبة',
          qty: 0,
          avgCost: isSale ? Math.round(price * 0.8) : price,
          price: price || 1000
        };
        sysState.items.push(item);
      }

      if (isSale) {
        item.qty = Math.max(0, (parseFloat(item.qty) || 0) - qty);
        if (price > 0) item.price = price;
      } else {
        const oldQty = parseFloat(item.qty) || 0;
        const oldCost = parseFloat(item.avgCost) || price;
        const newQty = oldQty + qty;
        item.avgCost = newQty > 0 ? Math.round(((oldQty * oldCost) + (qty * price)) / newQty) : price;
        item.qty = newQty;
      }

      syncRecordToSupabase('inventory_items', {
        sku: item.sku,
        barcode: item.barcode || '',
        org_id: sysState.orgId,
        name: item.name,
        unit: item.unit,
        qty: item.qty,
        avg_cost: item.avgCost,
        price: item.price,
        payload: item
      });
    });
  }

  async function saveAndPostInvoice(isSale, isPos) {
    const totals = calcInvoiceTotals(sysState.lines, sysState.discount);
    if (totals.grandTotal <= 0) {
      logEvent(t('لا يمكن ترحيل فاتورة بإجمالي صفر.', 'Cannot post an invoice with zero total.'), 'warn');
      return;
    }

    const invoice = {
      id: sysState.docNo || ((isSale ? 'INV-' : 'PUR-') + Date.now().toString().slice(-5)),
      docNo: sysState.docNo,
      docDate: sysState.docDate || new Date().toISOString().slice(0, 10),
      partyName: sysState.partyName || (isSale ? 'عميل نقدي' : 'مورد نقدي'),
      paymentMethod: sysState.paymentMethod || 'نقد',
      paidAmount: parseFloat(sysState.paidAmount) || totals.grandTotal,
      gross: totals.gross,
      discount: totals.discount,
      tax: totals.tax,
      total: totals.grandTotal,
      pos: !!isPos,
      lines: JSON.parse(JSON.stringify(sysState.lines))
    };

    if (isSale) {
      sysState.sales.unshift(invoice);
      applyStockMovement(invoice.lines, true);
      const debitAcc = invoice.paymentMethod === 'آجل' ? '1103' : (invoice.paymentMethod === 'شيك' ? '1102' : '1101');
      postJournalEntry(invoice.docDate, `${isPos ? 'POS' : 'مبيعات'} ${invoice.docNo} - ${invoice.partyName}`, [
        { accCode: debitAcc, debit: invoice.total, credit: 0 },
        { accCode: '4101', debit: 0, credit: invoice.total }
      ]);
      await syncRecordToSupabase('sales_invoices', {
        doc_no: invoice.docNo,
        org_id: sysState.orgId,
        doc_date: invoice.docDate,
        party_name: invoice.partyName,
        payment_method: invoice.paymentMethod,
        total: invoice.total,
        payload: invoice
      });
    } else {
      sysState.purchases.unshift(invoice);
      applyStockMovement(invoice.lines, false);
      const creditAcc = invoice.paymentMethod === 'آجل' ? '2101' : (invoice.paymentMethod === 'شيك' ? '1102' : '1101');
      postJournalEntry(invoice.docDate, `مشتريات ${invoice.docNo} - ${invoice.partyName}`, [
        { accCode: '1104', debit: invoice.total, credit: 0 },
        { accCode: creditAcc, debit: 0, credit: invoice.total }
      ]);
      await syncRecordToSupabase('purchase_invoices', {
        doc_no: invoice.docNo,
        org_id: sysState.orgId,
        doc_date: invoice.docDate,
        party_name: invoice.partyName,
        payment_method: invoice.paymentMethod,
        total: invoice.total,
        payload: invoice
      });
    }

    const prefix = isPos ? 'POS' : (isSale ? 'INV' : 'PUR');
    sysState.docNo = `${prefix}-2026-${Math.floor(1000 + Math.random() * 8999)}`;
    sysState.paidAmount = 0;
    sysState.discount = 0;

    logEvent(
      t(
        `تم ترحيل الفاتورة ${invoice.docNo} (${invoice.total.toLocaleString()} ${sysState.currency}) وتحديث المخزون والأستاذ العام.`,
        `Posted ${invoice.docNo} (${invoice.total.toLocaleString()} ${sysState.currency}) and updated stock & GL.`
      ),
      'ok'
    );
    renderApp();
  }

  function scanBarcodeIntoLines(codeInput) {
    const code = String(codeInput || '').trim();
    if (!code) return;
    let found = sysState.items.find(
      (it) => String(it.barcode || '').trim() === code || String(it.sku || '').trim().toLowerCase() === code.toLowerCase()
    );
    if (!found) {
      found = {
        sku: 'BC-' + code.slice(-5),
        barcode: code,
        name: `صنف باركود ${code}`,
        unit: 'حبة',
        qty: 10,
        avgCost: 1000,
        price: 1500
      };
      sysState.items.push(found);
    }

    const existingLine = sysState.lines.find(
      (l) => (l.barcode && String(l.barcode) === code) || (l.sku && String(l.sku).toLowerCase() === found.sku.toLowerCase())
    );
    if (existingLine) {
      existingLine.qty = (parseFloat(existingLine.qty) || 0) + 1;
    } else {
      if (sysState.lines.length === 1 && (!sysState.lines[0].sku || !(parseFloat(sysState.lines[0].price) > 0))) {
        sysState.lines = [{ sku: found.sku, barcode: found.barcode || code, name: found.name, unit: found.unit || 'حبة', qty: 1, price: found.price || 1500 }];
      } else {
        sysState.lines.push({ sku: found.sku, barcode: found.barcode || code, name: found.name, unit: found.unit || 'حبة', qty: 1, price: found.price || 1500 });
      }
    }

    saveState();
    logEvent(t(`تم مسح الباركود (${code}) وإضافة/تحديث الصنف (${found.name}).`, `Scanned barcode (${code}) for item ${found.name}.`), 'ok');
    renderApp();
  }

  async function scanInvoiceImageFile(file) {
    if (!file) return;
    let text = '';
    if (window.Tesseract && typeof window.Tesseract.recognize === 'function' && navigator.onLine) {
      try {
        const res = await window.Tesseract.recognize(file, 'ara+eng');
        text = String(res?.data?.text || '').trim();
      } catch (_) {}
    }
    if (!text && window.GC_AI_VISION && typeof window.GC_AI_VISION.scan === 'function') {
      try {
        const vRes = await window.GC_AI_VISION.scan(file);
        text = typeof vRes === 'string' ? vRes : JSON.stringify(vRes);
      } catch (_) {}
    }

    const nums = (text.match(/\d+(?:[.,]\d+)?/g) || [])
      .map((n) => parseFloat(n.replace(/,/g, '')))
      .filter((n) => !Number.isNaN(n) && n > 0);
    const detectedPrice = nums.length ? Math.max(...nums) : 2500;
    const cleanTitle = (text.split(/\r?\n/).find((ln) => ln.trim().length > 2) || file.name || 'صنف مصوّر').trim().slice(0, 40);

    sysState.lines.push({
      sku: 'VIS-' + Date.now().toString().slice(-4),
      barcode: '',
      name: cleanTitle,
      unit: 'فاتورة',
      qty: 1,
      price: detectedPrice
    });
    saveState();
    logEvent(t(`تم قراءة الفاتورة المصوّرة (${file.name}) بقيمة ${detectedPrice.toLocaleString()}.`, `Scanned invoice image ${file.name} (${detectedPrice.toLocaleString()}).`), 'ok');
    renderApp();
  }

  function exportCsvWithFormula(filename, headers, rows) {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      headers.map(esc).join(','),
      ...rows.map((r) => r.map(esc).join(','))
    ];
    if (rows.length > 0 && headers.length >= 2) {
      const lastIdx = headers.length - 1;
      const colLetter = String.fromCharCode(65 + Math.min(25, lastIdx));
      const sumRow = new Array(headers.length).fill('');
      sumRow[0] = 'الإجمالي';
      sumRow[lastIdx] = `=SUM(${colLetter}2:${colLetter}${rows.length + 1})`;
      lines.push(sumRow.map(esc).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    logEvent(t(`تم تصدير ملف Excel/CSV: ${filename}`, `Exported ${filename}`), 'ok');
  }

  async function importItemsFromCsvFile(file) {
    if (!file) return;
    const raw = await file.text();
    const rows = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (rows.length < 2) {
      logEvent(t('ملف CSV/Excel لا يحتوي على بيانات كافية.', 'CSV/Excel file has no data rows.'), 'warn');
      return;
    }
    const sep = rows[0].includes(';') ? ';' : ',';
    const headers = rows[0].split(sep).map((h) => h.replace(/^"|"$/g, '').trim().toLowerCase());
    let added = 0;

    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i].split(sep).map((c) => c.replace(/^"|"$/g, '').trim());
      if (!cols[0] || cols[0] === 'الإجمالي') continue;
      const pick = (names, fb = '') => {
        for (const n of names) {
          const idx = headers.indexOf(n);
          if (idx >= 0 && cols[idx] !== undefined && cols[idx] !== '') return cols[idx];
        }
        return fb;
      };
      const sku = pick(['sku', 'الرمز', 'الكود'], `IMP-${i}`);
      const barcode = pick(['barcode', 'الباركود'], '');
      const name = pick(['name', 'الصنف', 'اسم الصنف'], sku);
      const unit = pick(['unit', 'الوحدة'], 'حبة');
      const qty = Math.max(0, parseFloat(pick(['qty', 'الكمية'], '1')) || 0);
      const avgCost = Math.max(0, parseFloat(pick(['cost', 'wac', 'التكلفة'], '1000')) || 1000);
      const price = Math.max(0, parseFloat(pick(['price', 'السعر'], String(avgCost * 1.25))) || 1250);

      const existing = sysState.items.find((x) => x.sku === sku);
      if (existing) {
        existing.name = name;
        existing.barcode = barcode || existing.barcode;
        existing.unit = unit;
        existing.qty = qty;
        existing.avgCost = avgCost;
        existing.price = price;
      } else {
        sysState.items.push({ sku, barcode, name, unit, qty, avgCost, price });
      }
      added++;
    }

    saveState();
    logEvent(t(`تم استيراد/تحديث (${added}) صنف من ملف Excel/CSV.`, `Imported/updated ${added} item(s) from Excel/CSV.`), 'ok');
    renderApp();
  }

  function printCurrentReport(title, headers, rows) {
    const win = window.open('', '_blank');
    if (!win) {
      window.print();
      return;
    }
    win.document.write(`
      <html lang="${sysState.lang}" dir="${sysState.lang === 'ar' ? 'rtl' : 'ltr'}">
      <head><meta charset="UTF-8"><title>${title}</title>
      <style>body{font-family:Tahoma,Arial,sans-serif;padding:20px;}table{width:100%;border-collapse:collapse;margin-top:12px;}th,td{border:1px solid #333;padding:7px;font-size:12px;text-align:start;}th{background:#0f2342;color:#fff;}</style>
      </head><body>
      <h2>${sysState.orgName} — ${title}</h2>
      <table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c ?? ''}</td>`).join('')}</tr>`).join('')}</tbody></table>
      <script>window.onload=function(){window.print();};<\/script>
      </body></html>
    `);
    win.document.close();
  }

  function stopVoiceListening() {
    isListeningVoice = false;
    if (activeSpeechRec) {
      try { activeSpeechRec.stop(); } catch (_) {}
      activeSpeechRec = null;
    }
  }

  function listenOnceForVoice(onSpokenText) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      logEvent(t('المتصفح لا يدعم التعرف الصوتي؛ اكتب الأمر نصياً.', 'Browser does not support SpeechRecognition; type command.'), 'warn');
      return;
    }
    stopVoiceListening();

    const rec = new SpeechRec();
    rec.lang = sysState.lang === 'en' ? 'en-US' : 'ar-SA';
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    activeSpeechRec = rec;
    isListeningVoice = true;
    renderApp();

    rec.onresult = async (ev) => {
      const transcript = String(ev?.results?.[0]?.[0]?.transcript || '').trim();
      stopVoiceListening();
      if (transcript && typeof onSpokenText === 'function') {
        await onSpokenText(transcript);
      } else {
        renderApp();
      }
    };

    rec.onerror = () => {
      stopVoiceListening();
      renderApp();
    };

    rec.onend = () => {
      stopVoiceListening();
      renderApp();
    };

    try {
      rec.start();
    } catch (_) {
      stopVoiceListening();
      renderApp();
    }
  }

  async function askGeminiOrRunCommand(promptText) {
    const text = String(promptText || '').trim();
    if (!text) return;
    sysState.aiChat.push({ role: 'user', text });

    const lower = text.toLowerCase();
    const cashAcc = sysState.accounts.find((a) => String(a.code) === '1101');
    const stockVal = sysState.items.reduce((s, it) => s + ((parseFloat(it.qty) || 0) * (parseFloat(it.avgCost) || 0)), 0);
    const salesSum = sysState.sales.reduce((s, inv) => s + (parseFloat(inv.total) || 0), 0);

    let reply = '';
    let navigateTo = null;

    if (lower.includes('نقاط البيع') || lower.includes('كاشير') || lower.includes('pos')) navigateTo = 'pos';
    else if (lower.includes('مبيعات') || lower.includes('sales')) navigateTo = 'sales';
    else if (lower.includes('مشتريات') || lower.includes('purchases')) navigateTo = 'purchases';
    else if (lower.includes('مخزون') || lower.includes('excel') || lower.includes('inventory')) navigateTo = 'inventory';
    else if (lower.includes('أستاذ') || lower.includes('ميزان') || lower.includes('gl')) navigateTo = 'gl';
    else if (lower.includes('سند') || lower.includes('vouchers')) navigateTo = 'vouchers';
    else if (lower.includes('إعدادات') || lower.includes('settings')) navigateTo = 'settings';
    else if (lower.includes('سياد') || lower.includes('sovereign')) navigateTo = 'sovereign';

    if (sysState.geminiApiKey && navigator.onLine) {
      try {
        const snapshot = {
          cashBalance: cashAcc?.balance || 0,
          stockValue: stockVal,
          salesCount: sysState.sales.length,
          salesTotal: salesSum,
          purchasesCount: sysState.purchases.length,
          items: sysState.items.map((i) => ({ sku: i.sku, name: i.name, qty: i.qty, price: i.price }))
        };
        const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(sysState.geminiApiKey)}`;
        const resp = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              role: 'user',
              parts: [{
                text: `أنت مساعد تنفيذي لنظام ERP. بيانات النظام الحالية: ${JSON.stringify(snapshot)}. أجب باختصار ووضوح بلغة المستخدم على الطلب التالي: ${text}`
              }]
            }]
          })
        });
        if (resp.ok) {
          const data = await resp.json();
          reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
        }
      } catch (_) {}
    }

    if (!reply) {
      if (lower.includes('رصيد') || lower.includes('صندوق') || lower.includes('cash') || lower.includes('balance')) {
        reply = t(
          `رصيد الصندوق الرئيسي: ${(cashAcc?.balance || 0).toLocaleString()} ${sysState.currency} | قيمة المخزون: ${stockVal.toLocaleString()} ${sysState.currency} | إجمالي المبيعات: ${salesSum.toLocaleString()} ${sysState.currency}.`,
          `Cash: ${(cashAcc?.balance || 0).toLocaleString()} ${sysState.currency} | Stock value: ${stockVal.toLocaleString()} ${sysState.currency} | Sales: ${salesSum.toLocaleString()} ${sysState.currency}.`
        );
      } else if (navigateTo) {
        const foundTab = TABS.find((tb) => tb.id === navigateTo);
        reply = t(`تم فتح شاشة (${foundTab?.ar || navigateTo}).`, `Opened ${foundTab?.en || navigateTo}.`);
      } else {
        reply = t(
          `الأرصدة الحالية: الصندوق ${(cashAcc?.balance || 0).toLocaleString()} ${sysState.currency}، المخزون ${stockVal.toLocaleString()} ${sysState.currency}، الفواتير (${sysState.sales.length} مبيعات / ${sysState.purchases.length} مشتريات).`,
          `Current summary: Cash ${(cashAcc?.balance || 0).toLocaleString()} ${sysState.currency}, Stock ${stockVal.toLocaleString()} ${sysState.currency}, Sales ${sysState.sales.length}, Purchases ${sysState.purchases.length}.`
        );
      }
    }

    sysState.aiChat.push({ role: 'ai', text: reply });
    if (sysState.aiChat.length > 30) sysState.aiChat.splice(0, sysState.aiChat.length - 30);
    if (navigateTo) activeTab = navigateTo;
    saveState();
    renderApp();
  }

  function injectStyles() {
    if (document.getElementById('erp-shell-live-css')) return;
    const style = document.createElement('style');
    style.id = 'erp-shell-live-css';
    style.textContent = `
      #erp-live-shell { position: fixed; inset: 0; z-index: 99999; background: #eef3f9; color: #0f172a; font-family: Tahoma, Arial, sans-serif; display: flex; flex-direction: column; overflow: hidden; }
      .erp-top { background: #0f2342; color: #fff; border-bottom: 2px solid #1d4ed8; }
      .erp-hdr { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 12px; font-size: 12px; background: #09162b; }
      .erp-tabs { display: flex; gap: 4px; overflow-x: auto; padding: 6px 8px; }
      .erp-tab { padding: 6px 11px; border: 1px solid rgba(255,255,255,0.2); border-radius: 6px 6px 0 0; background: #1c3966; color: #e2e8f0; font-size: 12px; font-weight: 700; cursor: pointer; white-space: nowrap; }
      .erp-tab.active { background: #ffffff; color: #0f2342; }
      .erp-body { flex: 1; overflow-y: auto; padding: 12px; max-width: 1260px; width: 100%; margin: 0 auto; box-sizing: border-box; }
      .erp-card { background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; margin-bottom: 12px; overflow: hidden; box-shadow: 0 2px 8px rgba(15,23,42,0.05); }
      .erp-card-title { background: #16325b; color: #fff; padding: 8px 12px; font-size: 13px; font-weight: 700; display: flex; justify-content: space-between; align-items: center; }
      .erp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; padding: 10px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }
      .erp-field label { display: block; font-size: 11px; font-weight: 700; color: #334155; margin-bottom: 4px; }
      .erp-field input, .erp-field select { width: 100%; height: 32px; padding: 2px 8px; border: 1px solid #94a3b8; border-radius: 4px; font-size: 12px; box-sizing: border-box; background: #fff; color: #0f172a; }
      .erp-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; padding: 10px; }
      .erp-kpi { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; }
      .erp-kpi span { display: block; font-size: 11px; color: #475569; }
      .erp-kpi strong { font-size: 15px; color: #0f2342; }
      .erp-actions { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 10px; background: #f1f5f9; border-top: 1px solid #e2e8f0; }
      .erp-btn { padding: 6px 11px; border: 1px solid #1e3a8a; border-radius: 5px; background: #fff; color: #0f2342; font-size: 12px; font-weight: 700; cursor: pointer; }
      .erp-btn.ok { background: #15803d; border-color: #166534; color: #fff; }
      .erp-btn.primary { background: #1d4ed8; border-color: #1e40af; color: #fff; }
      .erp-btn.warn { background: #b45309; border-color: #92400e; color: #fff; }
      .erp-btn.danger { background: #b91c1c; border-color: #991b1b; color: #fff; }
      .erp-btn.sm { padding: 4px 8px; font-size: 11px; }
      .erp-tbl-wrap { width: 100%; overflow-x: auto; padding: 8px; box-sizing: border-box; }
      table.erp-tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
      table.erp-tbl th { background: #1e3a8a; color: #fff; padding: 6px; border: 1px solid #cbd5e1; text-align: start; }
      table.erp-tbl td { padding: 5px; border: 1px solid #cbd5e1; }
      table.erp-tbl input { width: 100%; min-width: 65px; height: 26px; padding: 2px 5px; border: 1px solid #94a3b8; border-radius: 3px; font-size: 12px; box-sizing: border-box; }
      .erp-chat-box { max-height: 180px; overflow-y: auto; background: #0f172a; color: #f8fafc; padding: 8px; border-radius: 6px; margin: 8px 10px; font-size: 12px; }
      .erp-chat-msg { padding: 4px 6px; border-bottom: 1px solid rgba(255,255,255,0.08); }
    `;
    document.head.appendChild(style);
  }

  function collectInvoiceInputs(container) {
    const q = (sel) => container.querySelector(sel);
    if (q('#inv-no')) sysState.docNo = q('#inv-no').value.trim();
    if (q('#inv-dt')) sysState.docDate = q('#inv-dt').value;
    if (q('#inv-party')) sysState.partyName = q('#inv-party').value.trim();
    if (q('#inv-pm')) sysState.paymentMethod = q('#inv-pm').value;
    if (q('#inv-paid')) sysState.paidAmount = parseFloat(q('#inv-paid').value) || 0;
    if (q('#inv-disc')) sysState.discount = parseFloat(q('#inv-disc').value) || 0;

    container.querySelectorAll('tbody tr.line-row').forEach((tr, idx) => {
      if (!sysState.lines[idx]) return;
      sysState.lines[idx].barcode = tr.querySelector('.ln-bc')?.value?.trim() || '';
      sysState.lines[idx].sku = tr.querySelector('.ln-sku')?.value?.trim() || '';
      sysState.lines[idx].name = tr.querySelector('.ln-name')?.value?.trim() || '';
      sysState.lines[idx].unit = tr.querySelector('.ln-unit')?.value?.trim() || 'حبة';
      sysState.lines[idx].qty = parseFloat(tr.querySelector('.ln-qty')?.value) || 0;
      sysState.lines[idx].price = parseFloat(tr.querySelector('.ln-price')?.value) || 0;
    });
  }

  function renderInvoiceView(container, modeType, isPos) {
    sysState.docType = isPos ? 'sale' : modeType;
    const isSale = sysState.docType === 'sale';
    const totals = calcInvoiceTotals(sysState.lines, sysState.discount);
    const change = Math.max(0, (parseFloat(sysState.paidAmount) || 0) - totals.grandTotal);
    const historyList = isSale ? sysState.sales : sysState.purchases;

    container.innerHTML = `
      <div class="erp-card">
        <div class="erp-card-title">
          <span>${isPos ? t('نقاط البيع POS (خصم المخزون + قيد محاسبي + Supabase)', 'POS Cashier (Stock + GL + Supabase)') : (isSale ? t('فاتورة مبيعات حقيقية', 'Sales Invoice') : t('فاتورة مشتريات وتحديث متوسط التكلفة WAC', 'Purchase Invoice & WAC'))}</span>
          <span>${sysState.docNo}</span>
        </div>
        <div class="erp-grid">
          <div class="erp-field"><label>${t('رقم المستند', 'Doc No')}</label><input id="inv-no" value="${sysState.docNo}" /></div>
          <div class="erp-field"><label>${t('التاريخ', 'Date')}</label><input type="date" id="inv-dt" value="${sysState.docDate}" /></div>
          <div class="erp-field"><label>${isSale ? t('العميل', 'Customer') : t('المورد', 'Vendor')}</label><input id="inv-party" value="${sysState.partyName}" /></div>
          <div class="erp-field"><label>${t('طريقة الدفع', 'Payment')}</label>
            <select id="inv-pm">
              <option value="نقد" ${sysState.paymentMethod === 'نقد' ? 'selected' : ''}>${t('نقد', 'Cash')}</option>
              <option value="آجل" ${sysState.paymentMethod === 'آجل' ? 'selected' : ''}>${t('آجل', 'Credit')}</option>
              <option value="شيك" ${sysState.paymentMethod === 'شيك' ? 'selected' : ''}>${t('شيك', 'Cheque')}</option>
            </select>
          </div>
          <div class="erp-field"><label>${t('الخصم', 'Discount')}</label><input type="number" id="inv-disc" value="${sysState.discount}" /></div>
          <div class="erp-field"><label>${t('المدفوع', 'Paid')}</label><input type="number" id="inv-paid" value="${sysState.paidAmount}" /></div>
        </div>

        <div class="erp-actions">
          <input id="bc-scan-input" placeholder="${t('مسح أو إدخال باركود / SKU ثم Enter', 'Scan or enter Barcode/SKU + Enter')}" style="height:30px;padding:2px 8px;border:1px solid #94a3b8;border-radius:4px;min-width:210px;" />
          <button type="button" class="erp-btn primary sm" id="btn-scan-bc">${t('إضافة باركود', 'Add Barcode')}</button>
          <button type="button" class="erp-btn sm" id="btn-add-line">${t('+ سطر صنف', '+ Add Line')}</button>
          <button type="button" class="erp-btn warn sm" id="btn-cam-scan">${t('📷 تصوير فاتورة بالكاميرا', '📷 Scan Invoice Image')}</button>
        </div>

        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead>
              <tr>
                <th>#</th>
                <th>${t('الباركود', 'Barcode')}</th>
                <th>${t('الرمز SKU', 'SKU')}</th>
                <th>${t('الصنف', 'Item')}</th>
                <th>${t('الوحدة', 'Unit')}</th>
                <th>${t('الكمية', 'Qty')}</th>
                <th>${t('السعر', 'Price')}</th>
                <th>${t('الإجمالي', 'Line Total')}</th>
                <th>${t('حذف', 'Del')}</th>
              </tr>
            </thead>
            <tbody>
              ${sysState.lines.map((ln, i) => `
                <tr class="line-row">
                  <td>${i + 1}</td>
                  <td><input class="ln-bc" value="${ln.barcode || ''}" /></td>
                  <td><input class="ln-sku" value="${ln.sku || ''}" /></td>
                  <td><input class="ln-name" value="${ln.name || ''}" /></td>
                  <td><input class="ln-unit" value="${ln.unit || 'حبة'}" /></td>
                  <td><input type="number" step="any" class="ln-qty" value="${ln.qty}" /></td>
                  <td><input type="number" step="any" class="ln-price" value="${ln.price}" /></td>
                  <td><strong>${((parseFloat(ln.qty) || 0) * (parseFloat(ln.price) || 0)).toLocaleString()}</strong></td>
                  <td><button type="button" class="erp-btn danger sm btn-rm-line" data-idx="${i}">X</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div class="erp-kpis">
          <div class="erp-kpi"><span>${t('الإجمالي قبل الخصم', 'Gross')}</span><strong>${totals.gross.toLocaleString()}</strong></div>
          <div class="erp-kpi"><span>${t('الضريبة', 'Tax')} (${sysState.taxRate}%)</span><strong>${totals.tax.toLocaleString()}</strong></div>
          <div class="erp-kpi"><span>${t('الصافي النهائي', 'Grand Total')}</span><strong>${totals.grandTotal.toLocaleString()} ${sysState.currency}</strong></div>
          <div class="erp-kpi"><span>${t('الباقي للعميل', 'Change')}</span><strong>${change.toLocaleString()}</strong></div>
        </div>

        <div class="erp-actions">
          <button type="button" class="erp-btn ok" id="btn-post-inv">${t('💾 حفظ وترحيل فعلي (مخزون + قيود + Supabase)', '💾 Save & Post (Stock + GL + Supabase)')}</button>
          <button type="button" class="erp-btn" id="btn-export-inv">${t('📊 تصدير Excel/CSV', '📊 Export Excel/CSV')}</button>
          <button type="button" class="erp-btn" id="btn-print-inv">${t('🖨️ طباعة / PDF', '🖨️ Print / PDF')}</button>
        </div>
      </div>

      <div class="erp-card">
        <div class="erp-card-title"><span>${t('الفواتير المرحّلة فعلياً', 'Posted Invoices')}</span><span>${historyList.length}</span></div>
        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead><tr><th>${t('الرقم', 'Doc No')}</th><th>${t('التاريخ', 'Date')}</th><th>${t('الطرف', 'Party')}</th><th>${t('الدفع', 'Payment')}</th><th>${t('الإجمالي', 'Total')}</th></tr></thead>
            <tbody>
              ${historyList.length ? historyList.map((h) => `<tr><td>${h.docNo}</td><td>${h.docDate}</td><td>${h.partyName}</td><td>${h.paymentMethod}</td><td><strong>${(h.total || 0).toLocaleString()} ${sysState.currency}</strong></td></tr>`).join('') : `<tr><td colspan="5" style="text-align:center;">${t('لا توجد فواتير مرحّلة بعد', 'No posted invoices yet')}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const syncDraft = () => {
      collectInvoiceInputs(container);
      saveState();
    };

    container.querySelectorAll('input, select').forEach((el) => {
      if (el.id === 'bc-scan-input') return;
      el.addEventListener('change', () => {
        syncDraft();
        renderApp();
      });
    });

    const bcInp = container.querySelector('#bc-scan-input');
    bcInp?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        syncDraft();
        scanBarcodeIntoLines(bcInp.value);
      }
    });
    container.querySelector('#btn-scan-bc')?.addEventListener('click', () => {
      syncDraft();
      scanBarcodeIntoLines(bcInp?.value || '');
    });

    container.querySelector('#btn-add-line')?.addEventListener('click', () => {
      syncDraft();
      sysState.lines.push({ sku: 'ITM-' + (sysState.lines.length + 1), barcode: '', name: 'صنف جديد', unit: 'حبة', qty: 1, price: 1000 });
      saveState();
      renderApp();
    });

    container.querySelectorAll('.btn-rm-line').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDraft();
        const i = parseInt(btn.dataset.idx, 10);
        if (sysState.lines.length > 1) sysState.lines.splice(i, 1);
        else sysState.lines[0] = { sku: '', barcode: '', name: '', unit: 'حبة', qty: 0, price: 0 };
        saveState();
        renderApp();
      });
    });

    container.querySelector('#btn-cam-scan')?.addEventListener('click', () => {
      syncDraft();
      const fileInp = document.getElementById('erp-vision-file-input');
      if (fileInp) { fileInp.value = ''; fileInp.click(); }
    });

    container.querySelector('#btn-post-inv')?.addEventListener('click', async () => {
      syncDraft();
      await saveAndPostInvoice(isSale, isPos);
    });

    container.querySelector('#btn-export-inv')?.addEventListener('click', () => {
      syncDraft();
      exportCsvWithFormula(
        `${sysState.docNo}.csv`,
        ['SKU', 'Barcode', 'Item', 'Unit', 'Qty', 'Price', 'Total'],
        sysState.lines.map((l) => [l.sku, l.barcode, l.name, l.unit, l.qty, l.price, (parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)])
      );
    });

    container.querySelector('#btn-print-inv')?.addEventListener('click', () => {
      syncDraft();
      printCurrentReport(
        `${isSale ? 'فاتورة مبيعات' : 'فاتورة مشتريات'} ${sysState.docNo}`,
        ['SKU', 'الصنف', 'الكمية', 'السعر', 'الإجمالي'],
        sysState.lines.map((l) => [l.sku, l.name, l.qty, l.price, ((parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)).toLocaleString()])
      );
    });
  }

  function renderInventoryAndExcelView(container) {
    container.innerHTML = `
      <div class="erp-card">
        <div class="erp-card-title"><span>${t('المخزون الفعلي واستيراد/تصدير Excel', 'Live Inventory & Excel Import/Export')}</span><span>${sysState.items.length}</span></div>
        <div class="erp-grid">
          <div class="erp-field"><label>${t('الرمز SKU', 'SKU')}</label><input id="new-sku" placeholder="ITM-003" /></div>
          <div class="erp-field"><label>${t('الباركود', 'Barcode')}</label><input id="new-bc" placeholder="628100000003" /></div>
          <div class="erp-field"><label>${t('اسم الصنف', 'Item Name')}</label><input id="new-name" placeholder="سكر" /></div>
          <div class="erp-field"><label>${t('الكمية', 'Qty')}</label><input type="number" id="new-qty" value="10" /></div>
          <div class="erp-field"><label>${t('متوسط التكلفة WAC', 'WAC Cost')}</label><input type="number" id="new-cost" value="2500" /></div>
          <div class="erp-field"><label>${t('سعر البيع', 'Sell Price')}</label><input type="number" id="new-price" value="3200" /></div>
        </div>
        <div class="erp-actions">
          <button type="button" class="erp-btn ok" id="btn-save-item">${t('+ حفظ صنف في المخزون', '+ Save Item')}</button>
          <button type="button" class="erp-btn primary" id="btn-imp-csv">${t('📥 استيراد Excel/CSV', '📥 Import Excel/CSV')}</button>
          <button type="button" class="erp-btn" id="btn-exp-csv">${t('📤 تصدير المخزون Excel/CSV', '📤 Export Stock CSV')}</button>
          <button type="button" class="erp-btn" id="btn-print-csv">${t('🖨️ طباعة الجرد', '🖨️ Print Stock')}</button>
        </div>
        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead><tr><th>SKU</th><th>${t('الباركود', 'Barcode')}</th><th>${t('الصنف', 'Item')}</th><th>${t('الكمية', 'Qty')}</th><th>WAC</th><th>${t('السعر', 'Price')}</th><th>${t('قيمة المخزون', 'Stock Value')}</th></tr></thead>
            <tbody>
              ${sysState.items.map((it) => `<tr><td>${it.sku}</td><td>${it.barcode || '-'}</td><td><strong>${it.name}</strong></td><td>${it.qty}</td><td>${(it.avgCost || 0).toLocaleString()}</td><td>${(it.price || 0).toLocaleString()}</td><td><strong>${((parseFloat(it.qty) || 0) * (parseFloat(it.avgCost) || 0)).toLocaleString()}</strong></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelector('#btn-save-item')?.addEventListener('click', async () => {
      const sku = (container.querySelector('#new-sku')?.value || '').trim() || ('ITM-' + Date.now().toString().slice(-4));
      const barcode = (container.querySelector('#new-bc')?.value || '').trim();
      const name = (container.querySelector('#new-name')?.value || '').trim() || sku;
      const qty = Math.max(0, parseFloat(container.querySelector('#new-qty')?.value) || 0);
      const avgCost = Math.max(0, parseFloat(container.querySelector('#new-cost')?.value) || 0);
      const price = Math.max(0, parseFloat(container.querySelector('#new-price')?.value) || avgCost);

      const existing = sysState.items.find((x) => x.sku === sku);
      if (existing) {
        existing.barcode = barcode;
        existing.name = name;
        existing.qty = qty;
        existing.avgCost = avgCost;
        existing.price = price;
      } else {
        sysState.items.push({ sku, barcode, name, unit: 'حبة', qty, avgCost, price });
      }
      logEvent(t(`تم حفظ الصنف (${name}) في المخزون.`, `Saved item ${name} to inventory.`), 'ok');
      await syncRecordToSupabase('inventory_items', { sku, barcode, org_id: sysState.orgId, name, qty, avg_cost: avgCost, price });
      renderApp();
    });

    container.querySelector('#btn-imp-csv')?.addEventListener('click', () => {
      const inp = document.getElementById('erp-csv-import-input');
      if (inp) { inp.value = ''; inp.click(); }
    });

    container.querySelector('#btn-exp-csv')?.addEventListener('click', () => {
      exportCsvWithFormula(
        'inventory-stock.csv',
        ['SKU', 'Barcode', 'Name', 'Qty', 'WAC', 'Price', 'StockValue'],
        sysState.items.map((i) => [i.sku, i.barcode || '', i.name, i.qty, i.avgCost, i.price, (parseFloat(i.qty) || 0) * (parseFloat(i.avgCost) || 0)])
      );
    });

    container.querySelector('#btn-print-csv')?.addEventListener('click', () => {
      printCurrentReport(
        'تقرير جرد المخزون',
        ['SKU', 'الصنف', 'الكمية', 'WAC', 'السعر', 'القيمة'],
        sysState.items.map((i) => [i.sku, i.name, i.qty, i.avgCost, i.price, ((parseFloat(i.qty) || 0) * (parseFloat(i.avgCost) || 0)).toLocaleString()])
      );
    });
  }

  function renderGlAndTrialBalanceView(container) {
    const totalBalances = sysState.accounts.reduce((s, a) => s + (parseFloat(a.balance) || 0), 0);

    container.innerHTML = `
      <div class="erp-card">
        <div class="erp-card-title"><span>${t('ميزان المراجعة وأرصدة الحسابات', 'Trial Balance & Account Balances')}</span><span>${sysState.accounts.length}</span></div>
        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead><tr><th>${t('رمز الحساب', 'Code')}</th><th>${t('اسم الحساب', 'Account')}</th><th>${t('النوع', 'Type')}</th><th>${t('الرصيد', 'Balance')}</th></tr></thead>
            <tbody>
              ${sysState.accounts.map((a) => `<tr><td>${a.code}</td><td><strong>${a.name}</strong></td><td>${a.type}</td><td><strong>${(parseFloat(a.balance) || 0).toLocaleString()} ${sysState.currency}</strong></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="erp-kpis"><div class="erp-kpi"><span>${t('مجموع أرصدة الحسابات', 'Net Balances Sum')}</span><strong>${totalBalances.toLocaleString()} ${sysState.currency}</strong></div></div>
      </div>

      <div class="erp-card">
        <div class="erp-card-title"><span>${t('قيود اليومية المرحّلة (الأستاذ العام)', 'Posted General Ledger Journals')}</span><span>${sysState.journals.length}</span></div>
        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead><tr><th>${t('رقم القيد', 'Journal No')}</th><th>${t('التاريخ', 'Date')}</th><th>${t('البيان', 'Description')}</th><th>${t('مدين', 'Debit')}</th><th>${t('دائن', 'Credit')}</th></tr></thead>
            <tbody>
              ${sysState.journals.length ? sysState.journals.map((j) => `<tr><td>${j.id}</td><td>${j.date}</td><td>${j.desc}</td><td>${(j.totalDebit || 0).toLocaleString()}</td><td>${(j.totalCredit || 0).toLocaleString()}</td></tr>`).join('') : `<tr><td colspan="5" style="text-align:center;">${t('لا توجد قيود مرحّلة بعد', 'No journals posted yet')}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderVouchersView(container) {
    container.innerHTML = `
      <div class="erp-card">
        <div class="erp-card-title"><span>${t('سندات القبض والصرف وترحيل القيود', 'Receipt & Payment Vouchers')}</span><span>${sysState.vouchers.length}</span></div>
        <div class="erp-grid">
          <div class="erp-field"><label>${t('النوع', 'Type')}</label><select id="vch-type"><option value="قبض">${t('قبض', 'Receipt')}</option><option value="صرف">${t('صرف', 'Payment')}</option></select></div>
          <div class="erp-field"><label>${t('التاريخ', 'Date')}</label><input type="date" id="vch-date" value="${new Date().toISOString().slice(0, 10)}" /></div>
          <div class="erp-field"><label>${t('الطرف', 'Party')}</label><input id="vch-party" value="عميل / مورد" /></div>
          <div class="erp-field"><label>${t('المبلغ', 'Amount')}</label><input type="number" id="vch-amt" value="1000" /></div>
          <div class="erp-field"><label>${t('البيان', 'Note')}</label><input id="vch-note" value="سداد دفعة" /></div>
        </div>
        <div class="erp-actions"><button type="button" class="erp-btn ok" id="btn-post-vch">${t('💾 ترحيل السند وإنشاء القيد', '💾 Post Voucher & Journal')}</button></div>
        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead><tr><th>ID</th><th>${t('النوع', 'Type')}</th><th>${t('التاريخ', 'Date')}</th><th>${t('الطرف', 'Party')}</th><th>${t('المبلغ', 'Amount')}</th><th>${t('البيان', 'Note')}</th></tr></thead>
            <tbody>
              ${sysState.vouchers.length ? sysState.vouchers.map((v) => `<tr><td>${v.id}</td><td>${v.type}</td><td>${v.date}</td><td>${v.party}</td><td><strong>${(v.amount || 0).toLocaleString()}</strong></td><td>${v.note}</td></tr>`).join('') : `<tr><td colspan="6" style="text-align:center;">${t('لا توجد سندات بعد', 'No vouchers yet')}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelector('#btn-post-vch')?.addEventListener('click', async () => {
      const type = container.querySelector('#vch-type')?.value || 'قبض';
      const date = container.querySelector('#vch-date')?.value || new Date().toISOString().slice(0, 10);
      const party = (container.querySelector('#vch-party')?.value || '').trim() || 'طرف';
      const amount = parseFloat(container.querySelector('#vch-amt')?.value) || 0;
      const note = (container.querySelector('#vch-note')?.value || '').trim();
      if (amount <= 0) return;

      const vch = { id: 'VCH-' + Date.now().toString().slice(-6), type, date, party, amount, note };
      sysState.vouchers.unshift(vch);

      if (type === 'قبض') {
        postJournalEntry(date, `سند قبض ${vch.id} - ${party}`, [
          { accCode: '1101', debit: amount, credit: 0 },
          { accCode: '1103', debit: 0, credit: amount }
        ]);
      } else {
        postJournalEntry(date, `سند صرف ${vch.id} - ${party}`, [
          { accCode: '2101', debit: amount, credit: 0 },
          { accCode: '1101', debit: 0, credit: amount }
        ]);
      }

      logEvent(t(`تم ترحيل السند ${vch.id} بقيمة ${amount.toLocaleString()}.`, `Posted voucher ${vch.id} (${amount.toLocaleString()}).`), 'ok');
      await syncRecordToSupabase('vouchers', { voucher_no: vch.id, org_id: sysState.orgId, voucher_type: type, voucher_date: date, party_name: party, amount, notes: note });
      renderApp();
    });
  }

  function renderSettingsView(container) {
    container.innerHTML = `
      <div class="erp-card">
        <div class="erp-card-title"><span>${t('الإعدادات وربط Google Gemini و Supabase', 'Settings, Gemini API & Supabase')}</span><span>${sysState.orgId}</span></div>
        <div class="erp-grid">
          <div class="erp-field"><label>${t('اسم المنشأة', 'Organization')}</label><input id="cfg-org" value="${sysState.orgName}" /></div>
          <div class="erp-field"><label>${t('العملة', 'Currency')}</label><input id="cfg-cur" value="${sysState.currency}" /></div>
          <div class="erp-field"><label>${t('نسبة الضريبة (%)', 'Tax %')}</label><input type="number" id="cfg-tax" value="${sysState.taxRate}" /></div>
          <div class="erp-field"><label>Google Gemini API Key</label><input type="password" id="cfg-gem" value="${sysState.geminiApiKey}" placeholder="AIza..." /></div>
          <div class="erp-field"><label>${t('المزامنة مع Supabase', 'Supabase Auto-Sync')}</label>
            <select id="cfg-sync">
              <option value="true" ${sysState.autoSyncSupabase ? 'selected' : ''}>${t('مفعّل', 'Enabled')}</option>
              <option value="false" ${!sysState.autoSyncSupabase ? 'selected' : ''}>${t('معطّل', 'Disabled')}</option>
            </select>
          </div>
        </div>
        <div class="erp-actions">
          <button type="button" class="erp-btn ok" id="btn-save-cfg">${t('💾 حفظ الإعدادات', '💾 Save Settings')}</button>
          <button type="button" class="erp-btn warn" id="btn-open-sov">${t('👑 فتح بوابة المالك السيادية (PIN: 2026)', '👑 Open Sovereign Gate (PIN: 2026)')}</button>
        </div>
      </div>
    `;

    container.querySelector('#btn-save-cfg')?.addEventListener('click', () => {
      sysState.orgName = (container.querySelector('#cfg-org')?.value || '').trim() || 'الحاسوب العالمي';
      sysState.currency = (container.querySelector('#cfg-cur')?.value || '').trim() || 'YER';
      sysState.taxRate = parseFloat(container.querySelector('#cfg-tax')?.value) || 0;
      sysState.geminiApiKey = (container.querySelector('#cfg-gem')?.value || '').trim();
      sysState.autoSyncSupabase = container.querySelector('#cfg-sync')?.value === 'true';
      saveState();
      logEvent(t('تم حفظ الإعدادات بنجاح.', 'Saved settings.'), 'ok');
      renderApp();
    });

    container.querySelector('#btn-open-sov')?.addEventListener('click', () => {
      activeTab = 'sovereign';
      renderApp();
    });
  }

  function renderSovereignView(container) {
    if (!sovereignUnlocked) {
      container.innerHTML = `
        <div class="erp-card">
          <div class="erp-card-title">
            <span>${t('بوابة المالك السيادية — Master PIN الافتراضي: 2026', 'Sovereign Owner Gate — Default Master PIN: 2026')}</span>
            <span>PIN: 2026</span>
          </div>
          <div class="erp-grid">
            <div class="erp-field">
              <label>${t('أدخل رمز المالك السيادي (الافتراضي: 2026)', 'Enter Sovereign PIN (Default: 2026)')}</label>
              <input type="password" id="sov-pin-input" value="2026" placeholder="2026" />
            </div>
          </div>
          <div class="erp-actions">
            <button type="button" class="erp-btn ok" id="btn-sov-login">${t('🔓 دخول لوحة الإدارة السيادية', '🔓 Unlock Sovereign Panel')}</button>
            <span id="sov-err-msg" style="color:#b91c1c;font-size:12px;font-weight:700;"></span>
          </div>
        </div>
      `;

      container.querySelector('#btn-sov-login')?.addEventListener('click', () => {
        const entered = (container.querySelector('#sov-pin-input')?.value || '').trim();
        if (entered === OWNER_MASTER_PIN) {
          sovereignUnlocked = true;
          logEvent(t('تم فتح بوابة المالك السيادية بنجاح.', 'Sovereign Owner Panel unlocked.'), 'ok');
          renderApp();
        } else {
          const err = container.querySelector('#sov-err-msg');
          if (err) err.textContent = t('الرمز غير صحيح — الرمز الافتراضي هو 2026', 'Invalid PIN — default PIN is 2026');
          logEvent(t('محاولة دخول فاشلة لبوابة المالك السيادية.', 'Failed Sovereign PIN attempt.'), 'warn');
        }
      });
      return;
    }

    container.innerHTML = `
      <div class="erp-card">
        <div class="erp-card-title">
          <span>${t('إدارة الشركات والاشتراكات والتراخيص الحقيقية', 'Tenants, Subscriptions & Licenses Management')}</span>
          <button type="button" class="erp-btn danger sm" id="btn-sov-lock">${t('قفل البوابة', 'Lock')}</button>
        </div>
        <div class="erp-grid">
          <div class="erp-field"><label>${t('اسم الشركة / المشترك', 'Company Name')}</label><input id="ten-name" placeholder="شركة النور التجارية" /></div>
          <div class="erp-field"><label>${t('بريد المالك', 'Owner Email')}</label><input id="ten-email" placeholder="owner@company.com" /></div>
          <div class="erp-field"><label>${t('الباقة', 'Plan')}</label>
            <select id="ten-plan">
              <option value="Starter">Starter</option>
              <option value="Growth Cloud">Growth Cloud</option>
              <option value="Enterprise Pro" selected>Enterprise Pro</option>
            </select>
          </div>
          <div class="erp-field"><label>${t('تاريخ الانتهاء', 'Expiry Date')}</label><input type="date" id="ten-exp" value="2027-12-31" /></div>
        </div>
        <div class="erp-actions">
          <button type="button" class="erp-btn ok" id="btn-add-tenant">${t('+ إضافة اشتراك وترخيص جديد', '+ Add Tenant License')}</button>
        </div>

        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead>
              <tr>
                <th>${t('الترخيص', 'License')}</th>
                <th>${t('الشركة', 'Company')}</th>
                <th>${t('الباقة', 'Plan')}</th>
                <th>${t('الانتهاء', 'Expiry')}</th>
                <th>${t('الحالة', 'Status')}</th>
                <th>${t('إجراءات حقيقية', 'Actions')}</th>
              </tr>
            </thead>
            <tbody>
              ${sysState.tenants.map((tn, idx) => `
                <tr>
                  <td>${tn.id}</td>
                  <td><strong>${tn.companyName}</strong><br><small>${tn.ownerEmail}</small></td>
                  <td>${tn.plan}</td>
                  <td>${tn.expiresAt}</td>
                  <td><strong>${tn.status}</strong></td>
                  <td>
                    <button type="button" class="erp-btn primary sm btn-ten-toggle" data-i="${idx}">${tn.status === 'ACTIVE' ? t('إيقاف', 'Suspend') : t('تفعيل', 'Activate')}</button>
                    <button type="button" class="erp-btn ok sm btn-ten-renew" data-i="${idx}">${t('+1 سنة', '+1 Yr')}</button>
                    <button type="button" class="erp-btn warn sm btn-ten-ghost" data-i="${idx}">${t('محاكاة', 'Impersonate')}</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelector('#btn-sov-lock')?.addEventListener('click', () => {
      sovereignUnlocked = false;
      ghostTenantId = null;
      renderApp();
    });

    container.querySelector('#btn-add-tenant')?.addEventListener('click', async () => {
      const companyName = (container.querySelector('#ten-name')?.value || '').trim();
      const ownerEmail = (container.querySelector('#ten-email')?.value || '').trim();
      const plan = container.querySelector('#ten-plan')?.value || 'Enterprise Pro';
      const expiresAt = container.querySelector('#ten-exp')?.value || '2027-12-31';
      if (!companyName) return;

      const lic = {
        id: 'LIC-' + Date.now().toString().slice(-4),
        companyName,
        ownerEmail: ownerEmail || 'admin@tenant.local',
        plan,
        status: 'ACTIVE',
        maxUsers: plan === 'Enterprise Pro' ? 50 : 15,
        expiresAt
      };
      sysState.tenants.unshift(lic);
      logEvent(t(`تم إنشاء ترخيص واشتراك للشركة: ${companyName}`, `Created license for ${companyName}`), 'ok');
      await syncRecordToSupabase('tenants_licenses', lic);
      renderApp();
    });

    container.querySelectorAll('.btn-ten-toggle').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tn = sysState.tenants[parseInt(btn.dataset.i, 10)];
        if (!tn) return;
        tn.status = tn.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
        logEvent(t(`تحديث حالة اشتراك ${tn.companyName} إلى ${tn.status}`, `Updated ${tn.companyName} status to ${tn.status}`), 'info');
        await syncRecordToSupabase('tenants_licenses', tn);
        renderApp();
      });
    });

    container.querySelectorAll('.btn-ten-renew').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tn = sysState.tenants[parseInt(btn.dataset.i, 10)];
        if (!tn) return;
        tn.expiresAt = '2028-12-31';
        logEvent(t(`تم تمديد اشتراك ${tn.companyName} حتى 2028-12-31`, `Renewed ${tn.companyName} to 2028-12-31`), 'ok');
        await syncRecordToSupabase('tenants_licenses', tn);
        renderApp();
      });
    });

    container.querySelectorAll('.btn-ten-ghost').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tn = sysState.tenants[parseInt(btn.dataset.i, 10)];
        if (!tn) return;
        ghostTenantId = tn.id;
        sysState.orgName = tn.companyName;
        sysState.orgId = tn.id;
        logEvent(t(`بدء محاكاة حساب الشركة: ${tn.companyName}`, `Impersonating tenant ${tn.companyName}`), 'info');
        renderApp();
      });
    });
  }

  function renderControlAndAiView(container) {
    const cashAcc = sysState.accounts.find((a) => String(a.code) === '1101');
    const stockVal = sysState.items.reduce((s, it) => s + ((parseFloat(it.qty) || 0) * (parseFloat(it.avgCost) || 0)), 0);
    const salesSum = sysState.sales.reduce((s, inv) => s + (parseFloat(inv.total) || 0), 0);

    container.innerHTML = `
      <div class="erp-card">
        <div class="erp-card-title">
          <span>${t('العقل الاصطناعي والصوت (جملة واحدة فقط) + غرفة العمليات', 'AI Command + Single-Utterance Voice + Live Ops')}</span>
          <span>${sysState.geminiApiKey ? 'Gemini Connected' : 'Local AI Ready'}</span>
        </div>

        <div class="erp-kpis">
          <div class="erp-kpi"><span>${t('الصندوق الرئيسي', 'Cash')}</span><strong>${(cashAcc?.balance || 0).toLocaleString()} ${sysState.currency}</strong></div>
          <div class="erp-kpi"><span>${t('قيمة المخزون', 'Stock Value')}</span><strong>${stockVal.toLocaleString()} ${sysState.currency}</strong></div>
          <div class="erp-kpi"><span>${t('إجمالي المبيعات', 'Total Sales')}</span><strong>${salesSum.toLocaleString()} ${sysState.currency}</strong></div>
          <div class="erp-kpi"><span>${t('القيود المرحّلة', 'GL Journals')}</span><strong>${sysState.journals.length}</strong></div>
        </div>

        <div class="erp-chat-box">
          ${sysState.aiChat.map((m) => `<div class="erp-chat-msg"><strong>${m.role === 'user' ? '👤' : '🤖'}:</strong> ${m.text}</div>`).join('')}
        </div>

        <div class="erp-actions">
          <input id="ai-prompt-input" placeholder="${t('اكتب أمراً أو سؤالاً (مثال: افتح المخزون / كم رصيد الصندوق؟)', 'Type command or question (e.g. open inventory / cash balance)')}" style="flex:1;min-width:220px;height:32px;padding:2px 8px;border:1px solid #94a3b8;border-radius:4px;" />
          <button type="button" class="erp-btn ok" id="btn-ai-send">${t('إرسال / تنفيذ', 'Send')}</button>
          <button type="button" class="erp-btn primary" id="btn-ai-voice">${isListeningVoice ? t('🎙️ يستمع لجملة واحدة...', '🎙️ Listening once...') : t('🎤 صوت (جملة واحدة)', '🎤 Voice (1 Utterance)')}</button>
        </div>
      </div>

      <div class="erp-card">
        <div class="erp-card-title"><span>${t('سجل العمليات الحقيقي', 'Live Activity Log')}</span><span>${sysState.activityLog.length}</span></div>
        <div class="erp-tbl-wrap">
          <table class="erp-tbl">
            <thead><tr><th>${t('الوقت', 'Time')}</th><th>${t('الحالة', 'Level')}</th><th>${t('البيان', 'Event')}</th></tr></thead>
            <tbody>
              ${sysState.activityLog.length ? sysState.activityLog.slice(0, 20).map((l) => `<tr><td>${l.time}</td><td>${l.level}</td><td>${l.msg}</td></tr>`).join('') : `<tr><td colspan="3" style="text-align:center;">${t('لا توجد أحداث بعد', 'No events yet')}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const aiInp = container.querySelector('#ai-prompt-input');
    container.querySelector('#btn-ai-send')?.addEventListener('click', () => askGeminiOrRunCommand(aiInp?.value || ''));
    aiInp?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        askGeminiOrRunCommand(aiInp.value);
      }
    });

    container.querySelector('#btn-ai-voice')?.addEventListener('click', () => {
      if (isListeningVoice) {
        stopVoiceListening();
        renderApp();
        return;
      }
      listenOnceForVoice(async (spoken) => {
        if (aiInp) aiInp.value = spoken;
        await askGeminiOrRunCommand(spoken);
      });
    });
  }

  function renderApp() {
    let shell = document.getElementById('erp-live-shell');
    if (!shell) {
      shell = document.createElement('div');
      shell.id = 'erp-live-shell';
      document.body.appendChild(shell);
    }
    shell.dir = sysState.lang === 'en' ? 'ltr' : 'rtl';

    shell.innerHTML = `
      <div class="erp-top">
        <div class="erp-hdr">
          <div>
            <strong>⚡ ${sysState.orgName}</strong>
            ${ghostTenantId ? `<span style="background:#b45309;padding:2px 6px;border-radius:4px;margin-inline-start:6px;">${t('محاكاة:', 'Impersonating:')} ${ghostTenantId}</span>` : ''}
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span>${navigator.onLine ? t('متصل', 'Online') : t('بدون نت', 'Offline')}</span>
            <button type="button" class="erp-btn warn sm" id="btn-hdr-sov">${t('👑 السيادة (2026)', '👑 Sovereign (2026)')}</button>
            <button type="button" class="erp-btn sm" id="btn-hdr-lang">${sysState.lang === 'en' ? 'العربية' : 'EN'}</button>
          </div>
        </div>
        <div class="erp-tabs">
          ${TABS.map((tb) => `<button type="button" class="erp-tab ${activeTab === tb.id ? 'active' : ''}" data-tab="${tb.id}">${sysState.lang === 'en' ? tb.en : tb.ar}</button>`).join('')}
        </div>
      </div>
      <div class="erp-body" id="erp-live-body"></div>
    `;

    shell.querySelector('#btn-hdr-sov')?.addEventListener('click', () => {
      activeTab = 'sovereign';
      renderApp();
    });

    shell.querySelector('#btn-hdr-lang')?.addEventListener('click', () => {
      sysState.lang = sysState.lang === 'ar' ? 'en' : 'ar';
      saveState();
      renderApp();
    });

    shell.querySelectorAll('.erp-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        renderApp();
      });
    });

    const body = shell.querySelector('#erp-live-body');
    if (!body) return;

    switch (activeTab) {
      case 'pos': renderInvoiceView(body, 'sale', true); break;
      case 'sales': renderInvoiceView(body, 'sale', false); break;
      case 'purchases': renderInvoiceView(body, 'purchase', false); break;
      case 'inventory': renderInventoryAndExcelView(body); break;
      case 'gl': renderGlAndTrialBalanceView(body); break;
      case 'vouchers': renderVouchersView(body); break;
      case 'settings': renderSettingsView(body); break;
      case 'sovereign': renderSovereignView(body); break;
      case 'control':
      default: renderControlAndAiView(body); break;
    }
  }

  function ensureHiddenFileInputs() {
    if (!document.getElementById('erp-vision-file-input')) {
      const f1 = document.createElement('input');
      f1.type = 'file';
      f1.id = 'erp-vision-file-input';
      f1.accept = 'image/*';
      f1.capture = 'environment';
      f1.style.display = 'none';
      f1.addEventListener('change', async (ev) => {
        const file = ev.target?.files?.[0];
        if (file) await scanInvoiceImageFile(file);
        ev.target.value = '';
      });
      document.body.appendChild(f1);
    }

    if (!document.getElementById('erp-csv-import-input')) {
      const f2 = document.createElement('input');
      f2.type = 'file';
      f2.id = 'erp-csv-import-input';
      f2.accept = '.csv,.tsv,.txt';
      f2.style.display = 'none';
      f2.addEventListener('change', async (ev) => {
        const file = ev.target?.files?.[0];
        if (file) await importItemsFromCsvFile(file);
        ev.target.value = '';
      });
      document.body.appendChild(f2);
    }
  }

  function boot() {
    injectStyles();
    loadState();
    ensureHiddenFileInputs();
    renderApp();
  }

  window.MorslErpLive = {
    boot,
    openTab: (tabId) => { activeTab = tabId; renderApp(); },
    unlockSovereign: (pin) => {
      if (String(pin).trim() === OWNER_MASTER_PIN) {
        sovereignUnlocked = true;
        activeTab = 'sovereign';
        renderApp();
        return true;
      }
      return false;
    },
    getState: () => sysState
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window, document);
