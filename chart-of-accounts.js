(function (global) {
  'use strict';

  const ACCOUNTS = [
    // 1. الأصول المتداولة (1000)
    { code: '1000', name: 'الأصول المتداولة', type: 'asset', normalBalance: 'debit', parent: null, isGroup: true },
    { code: '1010', name: 'النقدية وما في حكمها', type: 'asset', normalBalance: 'debit', parent: '1000', isGroup: true },
    { code: '1011', name: 'الصندوق الرئيسي (الخزينة)', type: 'asset', normalBalance: 'debit', parent: '1010', isGroup: false },
    { code: '1012', name: 'صناديق الفروع ونقاط البيع (POS)', type: 'asset', normalBalance: 'debit', parent: '1010', isGroup: false },
    { code: '1013', name: 'الحسابات الجارية بالبنوك', type: 'asset', normalBalance: 'debit', parent: '1010', isGroup: false },
    { code: '1014', name: 'المحافظ الإلكترونية وبوابات الدفع', type: 'asset', normalBalance: 'debit', parent: '1010', isGroup: false },

    { code: '1020', name: 'العملاء والذمم المدينة', type: 'asset', normalBalance: 'debit', parent: '1000', isGroup: true },
    { code: '1021', name: 'عملاء المبيعات الآجلة', type: 'asset', normalBalance: 'debit', parent: '1020', isGroup: false },
    { code: '1022', name: 'أوراق القبض (شيكات تحت التحصيل)', type: 'asset', normalBalance: 'debit', parent: '1020', isGroup: false },
    { code: '1029', name: 'مخصص الديون المشكوك في تحصيلها', type: 'asset', normalBalance: 'credit', parent: '1020', isGroup: false, contra: true },

    { code: '1030', name: 'المخزون السلعي', type: 'asset', normalBalance: 'debit', parent: '1000', isGroup: true },
    { code: '1031', name: 'مخزون البضاعة الجاهزة (مستودع رئيسي)', type: 'asset', normalBalance: 'debit', parent: '1030', isGroup: false },
    { code: '1032', name: 'مخزون المواد الخام (للتصنيع)', type: 'asset', normalBalance: 'debit', parent: '1030', isGroup: false },
    { code: '1033', name: 'بضاعة تحت التشغيل / التصنيع', type: 'asset', normalBalance: 'debit', parent: '1030', isGroup: false },
    { code: '1034', name: 'بضاعة بالطريق / تحت الاستلام', type: 'asset', normalBalance: 'debit', parent: '1030', isGroup: false },

    { code: '1040', name: 'أرصدة مدينة أخرى', type: 'asset', normalBalance: 'debit', parent: '1000', isGroup: true },
    { code: '1041', name: 'ضريبة القيمة المضافة للمدخلات (ضريبة المشتريات)', type: 'asset', normalBalance: 'debit', parent: '1040', isGroup: false },
    { code: '1042', name: 'سلف وعهد الموظفين', type: 'asset', normalBalance: 'debit', parent: '1040', isGroup: false },
    { code: '1043', name: 'إيجارات وتأمينات مدفوعة مقدمًا', type: 'asset', normalBalance: 'debit', parent: '1040', isGroup: false },
    { code: '1044', name: 'دفعات مقدمة للموردين', type: 'asset', normalBalance: 'debit', parent: '1040', isGroup: false },

    // الأصول غير المتداولة / الثابتة (1100)
    { code: '1100', name: 'الأصول غير المتداولة / الثابتة', type: 'asset', normalBalance: 'debit', parent: null, isGroup: true },
    { code: '1110', name: 'الأراضي والمباني', type: 'asset', normalBalance: 'debit', parent: '1100', isGroup: false },
    { code: '1120', name: 'الآلات والمعدات وخطوط الإنتاج', type: 'asset', normalBalance: 'debit', parent: '1100', isGroup: false },
    { code: '1130', name: 'السيارات ووسائل النقل', type: 'asset', normalBalance: 'debit', parent: '1100', isGroup: false },
    { code: '1140', name: 'الأثاث والتجهيزات المكتبية وأجهزة الحاسوب', type: 'asset', normalBalance: 'debit', parent: '1100', isGroup: false },
    { code: '1150', name: 'البرمجيات والرخص والأصول غير الملموسة', type: 'asset', normalBalance: 'debit', parent: '1100', isGroup: false },
    { code: '1190', name: 'مجمع الإهلاك المتراكم', type: 'asset', normalBalance: 'credit', parent: '1100', isGroup: false, contra: true },

    // 2. الخصوم / الالتزامات (2000)
    { code: '2100', name: 'الخصوم المتداولة', type: 'liability', normalBalance: 'credit', parent: null, isGroup: true },
    { code: '2110', name: 'الموردون والذمم الدائنة', type: 'liability', normalBalance: 'credit', parent: '2100', isGroup: true },
    { code: '2111', name: 'موردون محليون', type: 'liability', normalBalance: 'credit', parent: '2110', isGroup: false },
    { code: '2112', name: 'موردون خارجيون (استيراد)', type: 'liability', normalBalance: 'credit', parent: '2110', isGroup: false },
    { code: '2113', name: 'أوراق الدفع (شيكات صادرة مؤجلة)', type: 'liability', normalBalance: 'credit', parent: '2110', isGroup: false },
    { code: '2114', name: 'دفعات مقدمة من العملاء (عربون)', type: 'liability', normalBalance: 'credit', parent: '2110', isGroup: false },

    { code: '2120', name: 'التزامات الموظفين والمستحقات', type: 'liability', normalBalance: 'credit', parent: '2100', isGroup: true },
    { code: '2121', name: 'رواتب وأجور مستحقة', type: 'liability', normalBalance: 'credit', parent: '2120', isGroup: false },
    { code: '2122', name: 'تأمينات اجتماعية ومستحقات نهاية الخدمة', type: 'liability', normalBalance: 'credit', parent: '2120', isGroup: false },
    { code: '2123', name: 'مصروفات مستحقة غير مدفوعة (كهرباء، إيجار، اتصالات)', type: 'liability', normalBalance: 'credit', parent: '2120', isGroup: false },

    { code: '2150', name: 'الضرائب والزكاة المستحقة', type: 'liability', normalBalance: 'credit', parent: '2100', isGroup: true },
    { code: '2151', name: 'ضريبة القيمة المضافة للمخرجات (ضريبة المبيعات)', type: 'liability', normalBalance: 'credit', parent: '2150', isGroup: false },
    { code: '2152', name: 'ضريبة الدخل والزكاة المستحقة', type: 'liability', normalBalance: 'credit', parent: '2150', isGroup: false },

    { code: '2200', name: 'الخصوم طويلة الأجل', type: 'liability', normalBalance: 'credit', parent: null, isGroup: true },
    { code: '2210', name: 'قروض بنكية طويلة الأجل', type: 'liability', normalBalance: 'credit', parent: '2200', isGroup: false },
    { code: '2220', name: 'التزامات عقود الإيجار التمويلي', type: 'liability', normalBalance: 'credit', parent: '2200', isGroup: false },

    // 3. حقوق الملكية (3000)
    { code: '3100', name: 'رأس المال والاحتياطيات', type: 'equity', normalBalance: 'credit', parent: null, isGroup: true },
    { code: '3110', name: 'رأس المال المدفوع', type: 'equity', normalBalance: 'credit', parent: '3100', isGroup: false },
    { code: '3120', name: 'الاحتياطي النظامي / القانوني', type: 'equity', normalBalance: 'credit', parent: '3100', isGroup: false },
    { code: '3130', name: 'جاري الشركاء / المسحوبات الشخصية', type: 'equity', normalBalance: 'debit', parent: '3100', isGroup: false, flexibleSign: true },
    { code: '3140', name: 'الأرباح المبقاة (المرحّلة من السنوات السابقة)', type: 'equity', normalBalance: 'credit', parent: '3100', isGroup: false },
    { code: '3150', name: 'أرباح أو خسائر العام الحالي', type: 'equity', normalBalance: 'credit', parent: '3100', isGroup: false, autoCloseYearEnd: true },

    // 4. الإيرادات (4000)
    { code: '4000', name: 'الإيرادات التشغيلية', type: 'revenue', normalBalance: 'credit', parent: null, isGroup: true },
    { code: '4010', name: 'إيرادات المبيعات والخدمات', type: 'revenue', normalBalance: 'credit', parent: '4000', isGroup: true },
    { code: '4011', name: 'مبيعات البضائع والسلع', type: 'revenue', normalBalance: 'credit', parent: '4010', isGroup: false },
    { code: '4012', name: 'إيرادات الخدمات والاشتراكات', type: 'revenue', normalBalance: 'credit', parent: '4010', isGroup: false },
    { code: '4020', name: 'مردودات ومسموحات المبيعات', type: 'revenue', normalBalance: 'debit', parent: '4000', isGroup: false, contra: true },
    { code: '4030', name: 'الخصم المسموح به على المبيعات', type: 'revenue', normalBalance: 'debit', parent: '4000', isGroup: false, contra: true },

    { code: '4100', name: 'إيرادات أخرى', type: 'revenue', normalBalance: 'credit', parent: null, isGroup: true },
    { code: '4110', name: 'أرباح فروق أسعار الصرف (FX Gain)', type: 'revenue', normalBalance: 'credit', parent: '4100', isGroup: false },
    { code: '4120', name: 'أرباح بيع أصول ثابتة', type: 'revenue', normalBalance: 'credit', parent: '4100', isGroup: false },
    { code: '4130', name: 'إيرادات متنوعة', type: 'revenue', normalBalance: 'credit', parent: '4100', isGroup: false },

    // 5. المصروفات والتكاليف (5000)
    { code: '5000', name: 'تكلفة المبيعات (COGS)', type: 'expense', normalBalance: 'debit', parent: null, isGroup: true },
    { code: '5010', name: 'تكلفة البضاعة المباعة (وفق متوسط التكلفة المرجح WAC)', type: 'expense', normalBalance: 'debit', parent: '5000', isGroup: false },
    { code: '5020', name: 'مصاريف الشحن والجمارك والتأمين على المشتريات', type: 'expense', normalBalance: 'debit', parent: '5000', isGroup: false },
    { code: '5030', name: 'تسويات عجز وتلف المخزون', type: 'expense', normalBalance: 'debit', parent: '5000', isGroup: false },
    { code: '5040', name: 'الخصم المكتسب على المشتريات (حساب مقابل دائن)', type: 'expense', normalBalance: 'credit', parent: '5000', isGroup: false, contra: true },

    { code: '5100', name: 'المصروفات التشغيلية والإدارية', type: 'expense', normalBalance: 'debit', parent: null, isGroup: true },
    { code: '5110', name: 'الرواتب والأجور والبدلات', type: 'expense', normalBalance: 'debit', parent: '5100', isGroup: false },
    { code: '5120', name: 'الإيجارات والمرافق (كهرباء، ماء، اتصالات وإنترنت)', type: 'expense', normalBalance: 'debit', parent: '5100', isGroup: false },
    { code: '5130', name: 'مصاريف التسويق والإعلان', type: 'expense', normalBalance: 'debit', parent: '5100', isGroup: false },
    { code: '5140', name: 'مصاريف الصيانة والوقود والانتقالات', type: 'expense', normalBalance: 'debit', parent: '5100', isGroup: false },
    { code: '5150', name: 'مصروف الإهلاك للأصول الثابتة', type: 'expense', normalBalance: 'debit', parent: '5100', isGroup: false },
    { code: '5160', name: 'قرطاسية ومستلزمات مكتبية وضيافة', type: 'expense', normalBalance: 'debit', parent: '5100', isGroup: false },
    { code: '5170', name: 'رسوم حكومية وتراخيص واشتراكات برمجية', type: 'expense', normalBalance: 'debit', parent: '5100', isGroup: false },

    { code: '5200', name: 'مصروفات مالية وأخرى', type: 'expense', normalBalance: 'debit', parent: null, isGroup: true },
    { code: '5210', name: 'عمولات بنكية ورسوم بوابات الدفع', type: 'expense', normalBalance: 'debit', parent: '5200', isGroup: false },
    { code: '5220', name: 'خسائر فروق أسعار الصرف (FX Loss)', type: 'expense', normalBalance: 'debit', parent: '5200', isGroup: false },
    { code: '5230', name: 'ديون معدومة', type: 'expense', normalBalance: 'debit', parent: '5200', isGroup: false }
  ];

  const byCode = new Map(ACCOUNTS.map((acc) => [acc.code, acc]));

  function getAccount(code) {
    return byCode.get(String(code || '').trim()) || null;
  }

  function validateJournalEntry(lines = []) {
    if (!Array.isArray(lines) || lines.length < 2) {
      return { ok: false, error: 'القيد المحاسبي يجب أن يحتوي على سطرين على الأقل.' };
    }
    let totalDebit = 0;
    let totalCredit = 0;

    for (const line of lines) {
      const acc = getAccount(line.accountCode);
      if (!acc) {
        return { ok: false, error: `رمز الحساب غير موجود في الشجرة: ${line.accountCode}` };
      }
      if (acc.isGroup) {
        return { ok: false, error: `لا يجوز الترحيل المباشر على حساب رئيسي تجميعي: ${acc.code}` };
      }
      const debit = Number(line.debit || 0);
      const credit = Number(line.credit || 0);
      if (debit < 0 || credit < 0 || (debit === 0 && credit === 0)) {
        return { ok: false, error: `قيمة غير صالحة في الحساب ${acc.code}.` };
      }
      totalDebit += debit;
      totalCredit += credit;
    }

    const diff = Math.abs(totalDebit - totalCredit);
    if (diff > 0.0001) {
      return {
        ok: false,
        error: `القيد غير متوازن: المدين (${totalDebit.toFixed(2)}) لا يساوي الدائن (${totalCredit.toFixed(2)}).`
      };
    }

    return { ok: true, totalDebit, totalCredit };
  }

  function buildJournalLinesForEvent(eventType, payload = {}) {
    const lines = [];
    const n = (v) => Number(v || 0);

    switch (eventType) {
      case 'sale_invoice': {
        const netSales = n(payload.netAmount);
        const vat = n(payload.vatAmount);
        const cogs = n(payload.cogsAmount);
        const isCash = Boolean(payload.isCash);
        const paymentAccount = isCash ? (payload.cashAccount || '1011') : '1021';
        const revenueAccount = payload.revenueAccount || '4011';

        if (netSales + vat > 0) {
          lines.push({ accountCode: paymentAccount, debit: netSales + vat, credit: 0, memo: 'فاتورة مبيعات' });
          if (netSales > 0) {
            lines.push({ accountCode: revenueAccount, debit: 0, credit: netSales, memo: 'إيراد المبيعات' });
          }
          if (vat > 0) {
            lines.push({ accountCode: '2151', debit: 0, credit: vat, memo: 'ضريبة المخرجات' });
          }
        }
        if (cogs > 0) {
          lines.push({ accountCode: '5010', debit: cogs, credit: 0, memo: 'تكلفة البضاعة المباعة (WAC)' });
          lines.push({ accountCode: '1031', debit: 0, credit: cogs, memo: 'خصم المخزون الجاهز' });
        }
        break;
      }
      case 'purchase_invoice': {
        const netPurchase = n(payload.netAmount);
        const vat = n(payload.vatAmount);
        const isCash = Boolean(payload.isCash);
        const inventoryAccount = payload.inventoryAccount || '1031';
        const settlementAccount = isCash ? (payload.cashAccount || '1011') : (payload.vendorAccount || '2111');

        if (netPurchase > 0) {
          lines.push({ accountCode: inventoryAccount, debit: netPurchase, credit: 0, memo: 'فاتورة مشتريات' });
        }
        if (vat > 0) {
          lines.push({ accountCode: '1041', debit: vat, credit: 0, memo: 'ضريبة المدخلات' });
        }
        if (netPurchase + vat > 0) {
          lines.push({ accountCode: settlementAccount, debit: 0, credit: netPurchase + vat, memo: 'التزام/سداد المورد' });
        }
        break;
      }
      case 'customer_receipt': {
        const amount = n(payload.amount);
        const methodAccount = payload.methodAccount || '1011'; // '1011' أو '1013'
        if (amount > 0) {
          lines.push({ accountCode: methodAccount, debit: amount, credit: 0, memo: 'سند قبض من عميل' });
          lines.push({ accountCode: '1021', debit: 0, credit: amount, memo: 'تحصيل ذمم عميل' });
        }
        break;
      }
      case 'vendor_payment': {
        const amount = n(payload.amount);
        const methodAccount = payload.methodAccount || '1011'; // '1011' أو '1013'
        const vendorAccount = payload.vendorAccount || '2111';
        if (amount > 0) {
          lines.push({ accountCode: vendorAccount, debit: amount, credit: 0, memo: 'سند صرف لمورد' });
          lines.push({ accountCode: methodAccount, debit: 0, credit: amount, memo: 'سداد نقدي/بنكي للمورد' });
        }
        break;
      }
      case 'payroll_disbursement': {
        const amount = n(payload.amount);
        const creditAccount = payload.creditAccount || '2121'; // '2121' أو '1013'
        if (amount > 0) {
          lines.push({ accountCode: '5110', debit: amount, credit: 0, memo: 'الرواتب والأجور والبدلات' });
          lines.push({ accountCode: creditAccount, debit: 0, credit: amount, memo: 'استحقاق/صرف الرواتب' });
        }
        break;
      }
      default:
        return { ok: false, error: `نوع العملية غير مدعوم: ${eventType}`, lines: [] };
    }

    const check = validateJournalEntry(lines);
    return { ...check, eventType, lines };
  }

  global.GC_CHART_OF_ACCOUNTS = {
    ACCOUNTS,
    getAccount,
    validateJournalEntry,
    buildJournalLinesForEvent
  };
})(window);
