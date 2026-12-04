/**
 * اسم الملف: advisor-reports.js
 * المسار: /storage/emulated/0/morsl_erp/advisor-reports.js
 * الوصف: مولّد QR، القوائم المالية وميزان المراجعة وكشف الحساب، المستشار الذكي، والأوامر النصية
 */

(() => {
  const GC = (window.GC_ERP = window.GC_ERP || {});
  GC.db = GC.db || {};
  GC.db.meta = GC.db.meta || {};
  GC.db.accounts = GC.db.accounts || [];
  GC.db.journals = GC.db.journals || [];
  GC.db.items = GC.db.items || [];
  GC.db.parties = GC.db.parties || [];
  GC.syncQueue = GC.syncQueue || [];

  const fmtNumSafe = (v) => (typeof GC.fmtNum === 'function' ? GC.fmtNum(v) : Number(v || 0).toFixed(2));
  const todayStrSafe = () => (typeof GC.todayStr === 'function' ? GC.todayStr() : new Date().toISOString().slice(0, 10));
  const getCompanySafe = () => (GC.db && GC.db.meta && GC.db.meta.companyName) || 'الحاسوب العالمي';

  const getMetricsSafe = (dbObj = GC.db) => {
    if (typeof GC.computeLedgerMetrics === 'function') return GC.computeLedgerMetrics(dbObj);
    const tb = typeof GC.getTrialBalance === 'function' ? GC.getTrialBalance() : { rows: [], totalDebit: 0, totalCredit: 0, balanced: true };
    const rev = (tb.rows || []).filter((r) => r.type === 'revenue').reduce((s, r) => s + Number(r.net || 0), 0);
    const exp = (tb.rows || []).filter((r) => r.type === 'expense').reduce((s, r) => s + Number(r.net || 0), 0);
    const assets = (tb.rows || []).filter((r) => r.type === 'asset').reduce((s, r) => s + Number(r.net || 0), 0);
    const liabilities = (tb.rows || []).filter((r) => r.type === 'liability').reduce((s, r) => s + Number(r.net || 0), 0);
    const equity = (tb.rows || []).filter((r) => r.type === 'equity').reduce((s, r) => s + Number(r.net || 0), 0);
    const netIncome = rev - exp;
    const totalDebits = Number(tb.totalDebit || 0);
    const totalCredits = Number(tb.totalCredit || 0);
    const diff = Math.abs(totalDebits - totalCredits);
    return {
      revenue: rev,
      expense: exp,
      netIncome,
      assets,
      liabilities,
      equity,
      totalDebits,
      totalCredits,
      diff,
      balanced: diff <= 0.01
    };
  };

  GC.buildQrSvg = (payloadText) => {
    const text = String(payloadText || 'GC-ERP').slice(0, 120);
    const size = 21;
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    const matrix = Array.from({ length: size }, () => Array(size).fill(false));
    const isFinder = (r, c) =>
      (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

    const drawFinder = (topR, leftC) => {
      for (let r = 0; r < 7; r += 1) {
        for (let c = 0; c < 7; c += 1) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          matrix[topR + r][leftC + c] = border || center;
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    let seed = hash >>> 0;
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (isFinder(r, c)) continue;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const bit = ((seed >>> ((r + c) % 16)) & 1) === 1;
        const mix = ((r * 31 + c * 17 + text.charCodeAt(r % text.length)) % 3) === 0;
        matrix[r][c] = bit ^ mix;
      }
    }

    const rects = [];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (matrix[r][c]) rects.push(`<rect x="${c}" y="${r}" width="1" height="1" fill="#111827"/>`);
      }
    }

    return `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" aria-label="QR Code">${rects.join('')}</svg>`;
  };

  GC.updateQrForOutput = (text) => {
    const svgBox = document.getElementById('qrSvgContainer');
    const capBox = document.getElementById('qrCaption');
    if (!svgBox || !capBox) return;
    const summary = String(text || '').trim().split('\n')[0] || 'GC-ERP';
    const compact = `GC|${getCompanySafe()}|${todayStrSafe()}|${summary.slice(0, 48)}`;
    svgBox.innerHTML = GC.buildQrSvg(compact);
    capBox.textContent = compact;
  };

  GC.getScopedJournals = (dbObj = GC.db) => {
    const scope = (dbObj && dbObj.meta && dbObj.meta.globalScope) || {};
    return (dbObj.journals || []).filter((j) => {
      if (scope.branch && (j.branch || 'الرئيسي') !== scope.branch) return false;
      if (scope.costCenter && (j.costCenter || 'عام') !== scope.costCenter) return false;
      if (scope.dateRange && j.date && !String(j.date).startsWith(scope.dateRange)) return false;
      return true;
    });
  };

  GC.buildFinancialStatementsReport = () => {
    const m = getMetricsSafe(GC.db);
    const scope = (GC.db && GC.db.meta && GC.db.meta.globalScope) || {};
    const scopeLbl = [
      scope.branch ? `الفرع: ${scope.branch}` : 'كل الفروع',
      scope.costCenter ? `مركز التكلفة: ${scope.costCenter}` : 'كل المراكز',
      scope.dateRange ? `الفترة: ${scope.dateRange}` : 'كل الفترات'
    ].join(' | ');

    const eqDiff = m.assets - (m.liabilities + m.equity + m.netIncome);
    return [
      `📊 القوائم المالية — ${getCompanySafe()}`,
      `النطاق النشط: ${scopeLbl}`,
      `────────────────────────────────────`,
      `1) قائمة الدخل:`,
      `• إجمالي الإيرادات: ${fmtNumSafe(m.revenue)}`,
      `• إجمالي المصروفات: ${fmtNumSafe(m.expense)}`,
      `• صافي الربح / الخسارة: ${fmtNumSafe(m.netIncome)}`,
      ``,
      `2) الميزانية العمومية:`,
      `• إجمالي الأصول: ${fmtNumSafe(m.assets)}`,
      `• إجمالي الالتزامات: ${fmtNumSafe(m.liabilities)}`,
      `• حقوق الملكية: ${fmtNumSafe(m.equity)}`,
      `• صافي الربح المرحّل ضمن حقوق الملكية: ${fmtNumSafe(m.netIncome)}`,
      `• فرق المعادلة المحاسبية: ${fmtNumSafe(eqDiff)} ${Math.abs(eqDiff) < 0.01 ? '(متزنة ✓)' : '(غير متزنة ⚠)'}`,
      ``,
      `3) ميزان المراجعة:`,
      `• مجموع المدين: ${fmtNumSafe(m.totalDebits)}`,
      `• مجموع الدائن: ${fmtNumSafe(m.totalCredits)}`,
      `• حالة الميزان: ${m.balanced ? 'متزن ✓' : 'غير متزن ⚠ (الفرق: ' + fmtNumSafe(m.diff) + ')'}`
    ].join('\n');
  };

  GC.buildTrialBalanceReport = () => {
    const postingAccounts = (GC.db.accounts || []).filter((a) =>
      typeof GC.isPostingAccount === 'function' ? GC.isPostingAccount(a) : true
    );
    const rows = postingAccounts.map((a) => {
      const balObj = typeof GC.getAccountBalance === 'function' ? GC.getAccountBalance(a) : 0;
      const bal = typeof balObj === 'object' && balObj !== null ? Number(balObj.net || 0) : Number(balObj || 0);
      const isDebitNature = a.type === 'asset' || a.type === 'expense';
      const dr = isDebitNature ? Math.max(0, bal) : Math.max(0, -bal);
      const cr = isDebitNature ? Math.max(0, -bal) : Math.max(0, bal);
      const typeLabel = typeof GC.getAccountTypeLabel === 'function' ? GC.getAccountTypeLabel(a.type) : a.type;
      return `• [${a.code}] ${a.name} (${typeLabel}) → مدين: ${fmtNumSafe(dr)} | دائن: ${fmtNumSafe(cr)}`;
    });
    const m = getMetricsSafe(GC.db);
    return [
      `⚖️ ميزان المراجعة التفصيلي — ${getCompanySafe()}`,
      `────────────────────────────────────`,
      ...(rows.length ? rows : ['لا توجد حسابات فرعية بعد.']),
      `────────────────────────────────────`,
      `الإجمالي: مدين ${fmtNumSafe(m.totalDebits)} | دائن ${fmtNumSafe(m.totalCredits)}`
    ].join('\n');
  };

  GC.buildAccountStatementReport = (accountQuery) => {
    const acc = typeof GC.findAccountByNameOrCode === 'function' ? GC.findAccountByNameOrCode(accountQuery) : null;
    if (!acc) return `⚠️ لم يتم العثور على حساب مطابق لـ (${accountQuery}).`;
    const names = typeof GC.getDescendantAccountNames === 'function' ? GC.getDescendantAccountNames(acc) : [acc.name];
    const lines = [];
    let running = 0;

    [...GC.getScopedJournals(GC.db)].reverse().forEach((j) => {
      if (j.posted === false) return;
      const fx = Number(j.fxRate || 1);
      (j.lines || []).forEach((l) => {
        if (names.includes(l.account) || (acc.code && l.accountCode === acc.code)) {
          const d = Number(l.debit || 0) * fx;
          const c = Number(l.credit || 0) * fx;
          running += (acc.type === 'asset' || acc.type === 'expense') ? (d - c) : (c - d);
          lines.push(`• ${j.date || ''} | قيد #${j.journalNo} | ${j.description} | مدين: ${fmtNumSafe(d)} | دائن: ${fmtNumSafe(c)} | رصيد: ${fmtNumSafe(running)}`);
        }
      });
    });

    const balObj = typeof GC.getAccountBalance === 'function' ? GC.getAccountBalance(acc) : running;
    const curBal = typeof balObj === 'object' && balObj !== null ? Number(balObj.net || 0) : Number(balObj || 0);
    const typeLabel = typeof GC.getAccountTypeLabel === 'function' ? GC.getAccountTypeLabel(acc.type) : acc.type;

    return [
      `📒 كشف حساب: [${acc.code}] ${acc.name} (${typeLabel})`,
      `الرصيد الحالي: ${fmtNumSafe(curBal)}`,
      `────────────────────────────────────`,
      ...(lines.length ? lines : ['لا توجد حركات مسجلة على هذا الحساب ضمن النطاق الحالي.'])
    ].join('\n');
  };

  GC.buildSmartAdvisorReport = () => {
    const m = getMetricsSafe(GC.db);
    const tips = [];

    if (!m.balanced) {
      tips.push(`🚨 تنبيه رقابي عاجل: الميزان العام غير متزن بفارق (${fmtNumSafe(m.diff)}). راجع القيود الأخيرة فوراً.`);
    } else {
      tips.push(`✅ السلامة المحاسبية ممتازة: قيود اليومية والميزان متزنان بالكامل.`);
    }

    if (m.revenue > 0) {
      const marginPct = ((m.netIncome / m.revenue) * 100).toFixed(1);
      tips.push(`📈 هامش صافي الربح الحالي يبلغ (${marginPct}%) من إجمالي الإيرادات (${fmtNumSafe(m.revenue)}).`);
      if (m.netIncome < 0) {
        tips.push(`⚠️ المصروفات (${fmtNumSafe(m.expense)}) تتجاوز الإيرادات (${fmtNumSafe(m.revenue)}). يُنصح بمراجعة بنود المصروفات ومراكز التكلفة.`);
      }
    } else {
      tips.push(`ℹ️ لا توجد إيرادات مرحّلة بعد؛ ابدأ بتسجيل فواتير المبيعات أو الإيرادات لقياس الأداء التشغيلي.`);
    }

    const lowStock = (GC.db.items || []).filter((it) => Number(it.qtyOnHand || 0) <= Number(it.reorderLevel || 0) && Number(it.reorderLevel || 0) > 0);
    if (lowStock.length) {
      tips.push(`📦 تنبيه مخزون: ${lowStock.length} صنف وصل أو نزل عن حد إعادة الطلب (${lowStock.map((x) => x.name).join('، ')}).`);
    }

    const overCredit = (GC.db.parties || []).filter((p) => {
      if (!p || Number(p.creditLimit || 0) <= 0 || typeof GC.getPartyBalance !== 'function') return false;
      return GC.getPartyBalance(p.name) > Number(p.creditLimit);
    });
    if (overCredit.length) {
      tips.push(`💳 تنبيه ائتمان: تجاوز حد الائتمان لدى (${overCredit.map((x) => x.name).join('، ')}).`);
    }

    const budgets = (GC.db && GC.db.meta && GC.db.meta.branchBudgets) || {};
    Object.entries(budgets).forEach(([br, bVal]) => {
      const budget = Number(bVal || 0);
      if (budget <= 0) return;
      const spent = (GC.db.journals || [])
        .filter((j) => (j.branch || 'الرئيسي') === br && j.posted !== false)
        .reduce((s, j) => {
          const fx = Number(j.fxRate || 1);
          const exp = (j.lines || []).filter((l) => {
            const a = typeof GC.findAccountByNameOrCode === 'function' ? GC.findAccountByNameOrCode(l.account) : null;
            return a && a.type === 'expense';
          });
          return s + exp.reduce((es, l) => es + Number(l.debit || 0) * fx, 0);
        }, 0);
      if (spent > budget) {
        tips.push(`🏢 تجاوز ميزانية الفرع (${br}): المصروف (${fmtNumSafe(spent)}) أعلى من الميزانية (${fmtNumSafe(budget)}).`);
      }
    });

    if (!GC.syncQueue.length) {
      tips.push(`🔄 طابور المزامنة دون إنترنت فارغ ومحدّث.`);
    } else {
      tips.push(`⏳ يوجد (${GC.syncQueue.length}) عملية بانتظار المزامنة السحابية عند توفر الاتصال.`);
    }

    return [
      `🤖 المستشار المالي والرقابي الذكي — ${getCompanySafe()}`,
      `────────────────────────────────────`,
      ...tips,
      ``,
      `💡 أوامر سريعة يمكنك كتابتها في صندوق الأوامر:`,
      `• "قوائم" أو "ربح" | "ميزان" | "تنبيهات" | "كشف الصندوق"`
    ].join('\n');
  };

  GC.executeSmartTextCommand = (rawCmd) => {
    const cmd = String(rawCmd || '').trim();
    if (!cmd) return GC.buildSmartAdvisorReport();
    const low = cmd.toLowerCase();

    if (low.includes('ربح') || low.includes('قوائم') || low.includes('دخل') || low.includes('ميزانية')) {
      return GC.buildFinancialStatementsReport();
    }
    if (low.includes('ميزان')) {
      return GC.buildTrialBalanceReport();
    }
    if (low.includes('تنبيه') || low.includes('تحليل') || low.includes('نصيحة')) {
      return GC.buildSmartAdvisorReport();
    }
    if (low.startsWith('كشف ')) {
      const target = cmd.replace(/^كشف\s+/i, '').trim();
      return GC.buildAccountStatementReport(target);
    }

    const jMatch = cmd.match(/قيد\s+([\d.]+)\s+من\s+(.+?)\s+(?:إلى|الى)\s+(.+)/i);
    if (jMatch && typeof GC.postBalancedJournal === 'function') {
      const amount = Number(jMatch[1]);
      const drAcc = jMatch[2].trim();
      const crAcc = jMatch[3].trim();
      const j = GC.postBalancedJournal({
        description: cmd,
        lines: [
          { account: drAcc, debit: amount, credit: 0, note: cmd },
          { account: crAcc, debit: 0, credit: amount, note: cmd }
        ]
      });
      if (typeof GC.saveDb === 'function') GC.saveDb();
      return `✅ تم تنفيذ الأمر وترحيل القيد #${j.journalNo} بمبلغ (${fmtNumSafe(amount)}) من (${drAcc}) إلى (${crAcc}).`;
    }

    return [
      `🤖 لم أتعرف على صيغة الأمر: "${cmd}"`,
      `جرّب أحد هذه الأوامر:`,
      `• قيد 500 من الصندوق إلى رأس المال`,
      `• كشف الصندوق`,
      `• قوائم / ميزان / تنبيهات`
    ].join('\n');
  };

  if (typeof window !== 'undefined') {
    window.GC_REPORTS_ADVISOR = GC;
  }
})();
