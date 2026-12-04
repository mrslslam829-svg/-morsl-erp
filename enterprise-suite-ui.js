(function (global) {
  'use strict';

  const ORG_ID = 'default-org';

  const ENGINES_META = [
    { key: 'docPeriod', globalName: 'GC_DOC_PERIOD_ENGINE', label: 'الدورة المستندية والفترات' },
    { key: 'localization', globalName: 'GC_LOCALIZATION_TAX_ENGINE', label: 'التوطين والضرائب' },
    { key: 'hrPayroll', globalName: 'GC_HR_PAYROLL_ENGINE', label: 'الموارد البشرية والرواتب' },
    { key: 'advInventory', globalName: 'GC_ADVANCED_INVENTORY_TRADE', label: 'المخزون المتقدم والمشتريات' },
    { key: 'fixedAssetsBanking', globalName: 'GC_FIXED_ASSETS_BANKING_ENGINE', label: 'الأصول والبنوك والشيكات' },
    { key: 'manufacturingBom', globalName: 'GC_MANUFACTURING_BOM_ENGINE', label: 'التصنيع وBOM' },
    { key: 'saasAiApi', globalName: 'GC_SAAS_AI_API_ENGINE', label: 'SaaS وAPI والذكاء' }
  ];

  function currentPeriod() {
    return new Date().toISOString().slice(0, 7);
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function writeOutput(title, payload, isError = false) {
    const outEl = document.getElementById('gc-es-output');
    if (!outEl) return;
    const text =
      typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    outEl.style.borderColor = isError ? '#dc2626' : '#16a34a';
    outEl.textContent = `[${new Date().toLocaleTimeString('ar-EG')}] ${title}\n${text}`;
  }

  // ===========================================================================
  // جسر الربط المباشر مع دفتر الأستاذ والتقارير والمستشار المالي وSupabase
  // ===========================================================================
  function postSafeJournal(payload) {
    const gl = global.GC_GENERAL_LEDGER;
    if (!gl || typeof gl.postJournalEntry !== 'function') {
      return { posted: false, reason: 'GC_GENERAL_LEDGER غير متاح' };
    }
    try {
      const res = gl.postJournalEntry(payload);
      return { posted: res?.ok !== false, result: res };
    } catch (e) {
      return { posted: false, reason: e.message || String(e) };
    }
  }

  async function pushSummaryToSupabase(summary) {
    const syncFn = global.GC_ERP?.sync?.syncSummary;
    if (typeof syncFn !== 'function') {
      return {
        ok: false,
        error: 'دالة GC_ERP.sync.syncSummary غير متاحة؛ تأكد من تحميل app.js وsupabase-config.js'
      };
    }

    try {
      const saved = await syncFn(summary);
      return {
        ok: true,
        id: saved?.id || null,
        period: saved?.period || summary?.period,
        source_app: saved?.source_app || 'morsl_erp'
      };
    } catch (err) {
      return {
        ok: false,
        error: err?.message || String(err)
      };
    }
  }

  function syncEnterpriseToLedgerAndReports(orgId = ORG_ID, sourceTag = 'manual_sync') {
    const period = currentPeriod();
    const hrSnap = global.GC_HR_PAYROLL_ENGINE?.getSnapshot
      ? global.GC_HR_PAYROLL_ENGINE.getSnapshot(orgId)
      : {};
    const faSnap = global.GC_FIXED_ASSETS_BANKING_ENGINE?.getSnapshot
      ? global.GC_FIXED_ASSETS_BANKING_ENGINE.getSnapshot(orgId)
      : {};
    const mfgSnap = global.GC_MANUFACTURING_BOM_ENGINE?.getSnapshot
      ? global.GC_MANUFACTURING_BOM_ENGINE.getSnapshot(orgId)
      : {};
    const invSnap = global.GC_ADVANCED_INVENTORY_TRADE?.getSnapshot
      ? global.GC_ADVANCED_INVENTORY_TRADE.getSnapshot(orgId)
      : {};
    const locSnap = global.GC_LOCALIZATION_TAX_ENGINE?.getSnapshot
      ? global.GC_LOCALIZATION_TAX_ENGINE.getSnapshot(orgId)
      : {};

    const mfgState = global.GC_MANUFACTURING_BOM_ENGINE?.loadState
      ? global.GC_MANUFACTURING_BOM_ENGINE.loadState(orgId)
      : { workOrders: {} };
    const completedMfgCost = roundMoney(
      Object.values(mfgState.workOrders || {})
        .filter((w) => w.status === 'completed')
        .reduce((s, w) => s + Number(w.actualTotalCost || 0), 0)
    );

    const summary = {
      organization_id: orgId,
      period,
      sourceTag,
      syncedAt: new Date().toISOString(),
      payrollTotalNet: roundMoney(hrSnap.totalNetPayroll || 0),
      fixedAssetsCost: roundMoney(faSnap.totalAssetsCost || 0),
      fixedAssetsAccumDep: roundMoney(faSnap.totalAccumDep || 0),
      fixedAssetsNetBookValue: roundMoney(faSnap.netBookValue || 0),
      manufacturingCompletedCost: completedMfgCost,
      procurementDocsCount: invSnap.procurementDocsCount || 0,
      countryCode: locSnap.countryCode || 'YE',
      currencyCode: locSnap.currencyCode || 'YER'
    };

    // محاولة ترحيل قيد ملخص مزامنة إذا كان دفتر الأستاذ يقبل قيوداً متوازنة
    let journalSync = { posted: false, note: 'تم تجميع الأرصدة وتمريرها للتقارير والمستشار' };
    if (completedMfgCost > 0) {
      journalSync = postSafeJournal({
        organization_id: orgId,
        branch_id: 'main-branch',
        reference: `SYNC-MFG-${period}`,
        eventType: 'enterprise_mfg_sync',
        idempotencyKey: `idem-sync-mfg-${orgId}-${period}-${completedMfgCost}`,
        memo: `انعكاس تكلفة التصنيع التام للفترة ${period}`,
        lines: [
          { accountCode: '1031', debit: completedMfgCost, credit: 0, memo: 'مخزون منتجات تامة' },
          { accountCode: '1032', debit: 0, credit: completedMfgCost, memo: 'مواد خام/تشغيل' }
        ]
      });
    }

    // تحديث التقارير والمستشار المالي إن وُجدت دوال أو حاويات في الصفحة
    const reportHooks = {
      reportsEngine: Boolean(global.GC_REPORTS_ENGINE),
      advisorReports: Boolean(global.GC_ADVISOR_REPORTS),
      reportsPrint: Boolean(global.GC_REPORTS_PRINT),
      appRefresh: typeof global.renderAll === 'function' || typeof global.refreshReports === 'function'
    };

    try {
      if (typeof global.GC_ADVISOR_REPORTS?.refresh === 'function') {
        global.GC_ADVISOR_REPORTS.refresh(orgId, summary);
      } else if (typeof global.GC_ADVISOR_REPORTS?.buildAdvice === 'function') {
        global.GC_ADVISOR_REPORTS.buildAdvice(orgId, summary);
      }
    } catch (_) {}

    try {
      if (typeof global.GC_REPORTS_ENGINE?.refresh === 'function') {
        global.GC_REPORTS_ENGINE.refresh(orgId);
      }
      if (typeof global.refreshReports === 'function') {
        global.refreshReports();
      } else if (typeof global.renderAll === 'function') {
        global.renderAll();
      }
    } catch (_) {}

    const bridgeBox = document.getElementById('gc-es-bridge-summary');
    if (bridgeBox) {
      bridgeBox.textContent =
        `آخر مزامنة (${period}): أصول صافية=${summary.fixedAssetsNetBookValue} | رواتب صافية=${summary.payrollTotalNet} | تصنيع مكتمل=${summary.manufacturingCompletedCost} | عملة=${summary.currencyCode}`;
    }

    if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      global.dispatchEvent(
        new CustomEvent('gc:enterprise_ledger_synced', {
          detail: { summary, journalSync, reportHooks }
        })
      );
    }

    return { ok: true, summary, journalSync, reportHooks };
  }

  function renderEnginesStatus() {
    const grid = document.getElementById('gc-es-status-grid');
    const badge = document.getElementById('gc-es-ready-count');
    if (!grid || !badge) return;

    let readyCount = 0;
    grid.innerHTML = ENGINES_META.map((m) => {
      const alive = Boolean(global[m.globalName]);
      if (alive) readyCount += 1;
      return `
        <div style="background:${alive ? '#f0fdf4' : '#fef2f2'};border:1px solid ${
        alive ? '#86efac' : '#fecaca'
      };border-radius:10px;padding:10px;font-size:13px;">
          <div style="font-weight:700;color:${alive ? '#166534' : '#991b1b'};">${
        alive ? '● جاهز' : '○ غير محمّل'
      } — ${m.label}</div>
          <div style="color:#64748b;font-size:11px;margin-top:4px;direction:ltr;text-align:left;">window.${
            m.globalName
          }</div>
        </div>
      `;
    }).join('');

    badge.textContent = `${readyCount} / ${ENGINES_META.length} جاهز`;
    badge.style.background = readyCount === ENGINES_META.length ? '#15803d' : '#b45309';
  }

  function runAllSevenTests() {
    try {
      const results = {};

      // 1. الدورة المستندية وقفل الفترات
      const docEng = global.GC_DOC_PERIOD_ENGINE;
      if (!docEng) throw new Error('GC_DOC_PERIOD_ENGINE غير محمّل');
      docEng.resetDocPeriodState(ORG_ID);
      const q = docEng.createDocument(ORG_ID, {
        docType: 'quotation',
        customerName: 'شركة الأفق',
        lines: [{ itemCode: 'ITEM-01', name: 'جهاز', qty: 2, unitPrice: 100 }]
      });
      const so = docEng.createDocument(ORG_ID, {
        docType: 'sales_order',
        parentDocId: q.document.docId,
        lines: q.document.lines
      });
      const dn = docEng.createDocument(ORG_ID, {
        docType: 'delivery_note',
        parentDocId: so.document.docId,
        lines: so.document.lines
      });
      const inv = docEng.createDocument(ORG_ID, {
        docType: 'tax_invoice',
        parentDocId: dn.document.docId,
        lines: dn.document.lines
      });
      const cn = docEng.createDocument(ORG_ID, {
        docType: 'credit_note',
        parentDocId: inv.document.docId,
        lines: [{ itemCode: 'ITEM-01', name: 'جهاز', qty: 1, unitPrice: 100 }]
      });
      const rev = inv.document?.journalEntryId
        ? docEng.postReversalEntry(ORG_ID, {
            entryId: inv.document.journalEntryId,
            reason: 'اختبار قيد عكسي'
          })
        : { ok: true, skippedNoGlEntry: true };
      const pKey = docEng.toPeriodKey(new Date().toISOString());
      docEng.lockAccountingPeriod(ORG_ID, pKey, 'إقفال اختباري');
      const blocked = docEng.assertPeriodOpen(ORG_ID, new Date().toISOString(), 'TEST-LOCK');
      results['1_doc_period'] = {
        ok: Boolean(
          q.ok &&
            so.ok &&
            dn.ok &&
            inv.ok &&
            cn.ok &&
            rev.ok &&
            !blocked.ok &&
            docEng.getDocumentFlow(ORG_ID, q.document.docId).chain.length === 5
        ),
        chainLength: docEng.getDocumentFlow(ORG_ID, q.document.docId).chain.length,
        blockedAfterLock: !blocked.ok
      };

      // 2. التوطين والضرائب
      const loc = global.GC_LOCALIZATION_TAX_ENGINE;
      if (!loc) throw new Error('GC_LOCALIZATION_TAX_ENGINE غير محمّل');
      loc.resetLocalizationState(ORG_ID);
      loc.applyCountryPack(ORG_ID, 'YE', { USD: 535, SAR: 142 });
      const conv = loc.convertCurrency(ORG_ID, 100, 'USD', 'YER');
      loc.applyCountryPack(ORG_ID, 'SA');
      loc.upsertTaxRule(ORG_ID, {
        code: 'MUNI',
        name: 'رسم بلدي إضافي',
        rate: 0.05,
        mode: 'compound_on_running_total',
        accountCode: '2151',
        active: true
      });
      const taxCalc = loc.calculateCompoundTaxes(ORG_ID, 1000);
      const zatca = loc.generateZatcaInvoicePayload(ORG_ID, {
        sellerName: 'شركة النخبة',
        vatNumber: '310123456700003',
        totalWithVat: taxCalc.grossAmount,
        vatAmount: taxCalc.totalTax
      });
      results['2_localization_tax'] = {
        ok: Boolean(
          conv.ok &&
            taxCalc.ok &&
            conv.convertedAmount === 53500 &&
            taxCalc.grossAmount === 1200
        ),
        convertedYER: conv.convertedAmount,
        compoundGrossSAR: taxCalc.grossAmount,
        zatcaOk: Boolean(zatca.ok)
      };

      // 3. الموارد البشرية والرواتب
      const hr = global.GC_HR_PAYROLL_ENGINE;
      if (!hr) throw new Error('GC_HR_PAYROLL_ENGINE غير محمّل');
      hr.resetHrPayrollState(ORG_ID);
      const period = currentPeriod();
      hr.upsertEmployee(ORG_ID, {
        empId: 'EMP-01',
        name: 'سالم العامري',
        roleTitle: 'محاسب',
        baseSalary: 3000,
        allowances: 600
      });
      hr.issueEmployeeLoan(ORG_ID, {
        empId: 'EMP-01',
        amount: 900,
        monthlyDeduction: 300,
        periodKey: period
      });
      hr.recordOvertime(ORG_ID, { empId: 'EMP-01', hours: 8, multiplier: 1.5, periodKey: period });
      hr.recordAbsence(ORG_ID, { empId: 'EMP-01', days: 1, periodKey: period });
      const run = hr.generatePayrollRun(ORG_ID, period);
      const paid = hr.disbursePayrollRun(ORG_ID, period, '1011');
      results['3_hr_payroll'] = {
        ok: Boolean(run.ok && paid.ok),
        netSalary: run.payrollRun?.payslips?.[0]?.netSalary,
        remainingLoan: hr.loadState(ORG_ID).employees['EMP-01']?.loanBalance
      };

      // 4. المخزون المتقدم والمشتريات
      const adv = global.GC_ADVANCED_INVENTORY_TRADE;
      if (!adv) throw new Error('GC_ADVANCED_INVENTORY_TRADE غير محمّل');
      adv.resetAdvancedInventoryState(ORG_ID);
      adv.upsertCatalogItem(ORG_ID, {
        itemCode: 'MILK-01',
        name: 'حليب طازج',
        baseUom: 'piece',
        uomFactors: { piece: 1, dozen: 12, carton: 24 },
        priceLists: {
          retail: { currency: 'SAR', unitPrice: 5 },
          wholesale: { currency: 'SAR', unitPrice: 4 }
        }
      });
      const uomConv = adv.convertUomQuantity(ORG_ID, 'MILK-01', 2, 'carton', 'dozen');
      adv.upsertCustomerCreditProfile(ORG_ID, {
        customerId: 'CUST-10',
        name: 'مؤسسة البركة',
        creditLimit: 5000,
        currentBalance: 4200
      });
      const creditCheck = adv.checkCustomerCreditLimit(ORG_ID, 'CUST-10', 1200);
      const req = adv.createProcurementDocument(ORG_ID, {
        docType: 'purchase_requisition',
        supplierName: 'شركة الألبان',
        lines: [{ itemCode: 'MILK-01', uom: 'carton', qty: 10, unitPrice: 80 }]
      });
      const po = adv.createProcurementDocument(ORG_ID, {
        docType: 'purchase_order',
        parentDocId: req.document.docId,
        lines: req.document.lines
      });
      const gr = adv.createProcurementDocument(ORG_ID, {
        docType: 'goods_receipt',
        parentDocId: po.document.docId,
        lines: [
          {
            itemCode: 'MILK-01',
            uom: 'carton',
            qty: 10,
            unitPrice: 80,
            batchNo: 'B-2026-12',
            expiryDate: '2027-06-01',
            serials: ['SN-1001', 'SN-1002']
          }
        ]
      });
      const invProc = adv.createProcurementDocument(ORG_ID, {
        docType: 'supplier_invoice',
        parentDocId: gr.document.docId,
        lines: gr.document.lines
      });
      const retProc = adv.createProcurementDocument(ORG_ID, {
        docType: 'purchase_return',
        parentDocId: invProc.document.docId,
        lines: [{ itemCode: 'MILK-01', uom: 'carton', qty: 2, unitPrice: 80, batchNo: 'B-2026-12' }]
      });
      results['4_advanced_inventory'] = {
        ok: Boolean(
          uomConv.ok &&
            creditCheck.exceeded &&
            req.ok &&
            po.ok &&
            gr.ok &&
            invProc.ok &&
            retProc.ok
        ),
        cartonsToDozens: uomConv.convertedQty,
        creditExceeded: creditCheck.exceeded
      };

      // 5. الأصول الثابتة والبنوك والشيكات
      const fab = global.GC_FIXED_ASSETS_BANKING_ENGINE;
      if (!fab) throw new Error('GC_FIXED_ASSETS_BANKING_ENGINE غير محمّل');
      fab.resetFixedAssetsBankingState(ORG_ID);
      const assetRes = fab.registerFixedAsset(ORG_ID, {
        assetId: 'AST-01',
        name: 'سيارة نقل',
        cost: 120000,
        salvageValue: 12000,
        usefulLifeMonths: 60,
        method: 'straight_line'
      });
      const depRes = fab.runDepreciationPeriod(ORG_ID, period);
      fab.issueOrReceiveCheck(ORG_ID, {
        checkId: 'CHK-501',
        direction: 'received',
        partyName: 'عميل التجزئة',
        amount: 2500
      });
      const clrRes = fab.updateCheckStatus(ORG_ID, 'CHK-501', 'cleared');
      const recRes = fab.reconcileBankStatement(ORG_ID, {
        bankAccountCode: '1012',
        periodKey: period,
        statementBalance: 1000
      });
      results['5_fixed_assets_banking'] = {
        ok: Boolean(assetRes.ok && depRes.ok && clrRes.ok && recRes.ok),
        monthlyDepreciation: depRes.depreciationRun?.totalDepreciation
      };

      // 6. التصنيع وقوائم المواد BOM وأوامر الإنتاج
      const mfg = global.GC_MANUFACTURING_BOM_ENGINE;
      if (!mfg) throw new Error('GC_MANUFACTURING_BOM_ENGINE غير محمّل');
      mfg.resetManufacturingState(ORG_ID);
      mfg.upsertBom(ORG_ID, {
        bomId: 'BOM-CHAIR-01',
        finishedGoodCode: 'CHAIR-01',
        finishedGoodName: 'كرسي مكتبي',
        laborAndOverheadPerUnit: 25,
        components: [
          { itemCode: 'WOOD-01', name: 'لوح خشب', qtyPerUnit: 2, estimatedUnitCost: 40 },
          { itemCode: 'SCREW-01', name: 'مسامير تثبيت', qtyPerUnit: 10, estimatedUnitCost: 1.5 }
        ]
      });
      const wo = mfg.createWorkOrder(ORG_ID, { bomId: 'BOM-CHAIR-01', plannedQty: 5 });
      const started = mfg.startWorkOrder(ORG_ID, wo.workOrder.workOrderId);
      const done = mfg.completeWorkOrder(ORG_ID, wo.workOrder.workOrderId, { completedQty: 5 });
      results['6_manufacturing_bom'] = {
        ok: Boolean(wo.ok && started.ok && done.ok),
        actualTotalCost: done.workOrder?.actualTotalCost,
        variance: done.workOrder?.costVariance
      };

      // 7. إدارة SaaS والـ API والذكاء التنبؤي
      const saas = global.GC_SAAS_AI_API_ENGINE;
      if (!saas) throw new Error('GC_SAAS_AI_API_ENGINE غير محمّل');
      saas.provisionOrUpdateTenant({
        organization_id: ORG_ID,
        name: 'شركة المرسل التجارية',
        planId: 'growth',
        usersCount: 2,
        branchesCount: 1
      });
      const quotaOk = saas.checkTenantQuota(ORG_ID, 'users', 1);
      const portal = saas.generatePortalAccess(ORG_ID, 'CUST-10');
      const confirmed = saas.confirmPartyBalance(ORG_ID, 'CUST-10', portal.portal.token);
      const keyRes = saas.createApiKey(ORG_ID, 'Store Integration');
      const hookRes = saas.registerWebhook(ORG_ID, 'invoice.created', 'https://example.com/webhook');
      const aiRes = saas.runAnomalyAndForecastAnalysis(ORG_ID, { monthsAhead: 3 });
      results['7_saas_ai_api'] = {
        ok: Boolean(
          quotaOk.ok && portal.ok && confirmed.ok && keyRes.ok && hookRes.ok && aiRes.ok
        ),
        forecastMonths: aiRes.forecast?.length
      };

      const syncRes = syncEnterpriseToLedgerAndReports(ORG_ID, 'all_seven_tests');
      const passed = Object.values(results).filter((r) => r.ok).length;
      writeOutput(
        `اختبار جميع المحركات الموسّعة (${passed} / 7 ناجح)`,
        { passed: `${passed}/7`, ledgerAndReportsSync: syncRes.summary, details: results },
        passed !== 7
      );
    } catch (err) {
      writeOutput('فشل أثناء تشغيل الاختبار الشامل', { error: err.message || String(err) }, true);
    }
  }

  function wireQuickActions() {
    // زر المزامنة الفورية مع دفتر الأستاذ والتقارير والمستشار المالي + Supabase
    document.getElementById('gc-es-btn-sync-ledger')?.addEventListener('click', async () => {
      const res = syncEnterpriseToLedgerAndReports(ORG_ID, 'manual_button');
      writeOutput('جاري إرسال ملخص المزامنة إلى Supabase...', { ...res, supabaseSync: 'pending' }, false);

      const supabaseSync = await pushSummaryToSupabase(res.summary);
      const finalPayload = { ...res, supabaseSync };
      writeOutput(
        'مزامنة المحركات مع دفتر الأستاذ والتقارير والمستشار المالي وSupabase',
        finalPayload,
        !res.ok || !supabaseSync.ok
      );
    });

    // 1. الدورة المستندية وقفل الفترات
    document.getElementById('gc-es-btn-doc-flow')?.addEventListener('click', () => {
      const docEng = global.GC_DOC_PERIOD_ENGINE;
      if (!docEng) return writeOutput('خطأ', 'محرك الدورة المستندية غير محمّل', true);
      const q = docEng.createDocument(ORG_ID, {
        docType: 'quotation',
        customerName: 'عميل سريع',
        lines: [{ itemCode: 'ITEM-01', name: 'صنف', qty: 1, unitPrice: 250 }]
      });
      const so = q.ok
        ? docEng.createDocument(ORG_ID, {
            docType: 'sales_order',
            parentDocId: q.document.docId,
            lines: q.document.lines
          })
        : q;
      const inv = so.ok
        ? docEng.createDocument(ORG_ID, {
            docType: 'tax_invoice',
            parentDocId: so.document.docId,
            lines: so.document.lines
          })
        : so;
      syncEnterpriseToLedgerAndReports(ORG_ID, 'doc_flow');
      writeOutput('الدورة المستندية (عرض سعر -> أمر بيع -> فاتورة)', { q, so, inv }, !inv.ok);
    });

    document.getElementById('gc-es-btn-lock-period')?.addEventListener('click', () => {
      const docEng = global.GC_DOC_PERIOD_ENGINE;
      if (!docEng) return writeOutput('خطأ', 'محرك الفترات غير محمّل', true);
      const p = document.getElementById('gc-es-period-input')?.value?.trim() || currentPeriod();
      const res = docEng.lockAccountingPeriod(ORG_ID, p, 'قفل من واجهة المنظومة الموسّعة');
      writeOutput(`قفل الفترة ${p}`, res, !res.ok);
    });

    // 2. التوطين والضرائب
    document.getElementById('gc-es-btn-apply-pack')?.addEventListener('click', () => {
      const loc = global.GC_LOCALIZATION_TAX_ENGINE;
      if (!loc) return writeOutput('خطأ', 'محرك التوطين والضرائب غير محمّل', true);
      const country = document.getElementById('gc-es-country-select')?.value || 'YE';
      const res = loc.applyCountryPack(ORG_ID, country);
      const calc = loc.calculateCompoundTaxes(ORG_ID, 1000);
      syncEnterpriseToLedgerAndReports(ORG_ID, 'localization_pack');
      writeOutput(`تطبيق حزمة ${country} وحساب الضرائب`, { res, taxPreviewOn1000: calc }, !res.ok);
    });

    // 3. نموذج إدخال الموارد البشرية والرواتب
    document.getElementById('gc-es-btn-save-emp-payroll')?.addEventListener('click', () => {
      const hr = global.GC_HR_PAYROLL_ENGINE;
      if (!hr) return writeOutput('خطأ', 'محرك الرواتب غير محمّل', true);
      const empId = document.getElementById('gc-es-emp-id')?.value?.trim() || 'EMP-01';
      const name = document.getElementById('gc-es-emp-name')?.value?.trim() || 'موظف';
      const baseSalary = Number(document.getElementById('gc-es-emp-salary')?.value || 3000);
      const allowances = Number(document.getElementById('gc-es-emp-allow')?.value || 500);
      const p = currentPeriod();

      const empRes = hr.upsertEmployee(ORG_ID, {
        empId,
        name,
        roleTitle: 'موظف',
        baseSalary,
        allowances
      });
      const runRes = hr.generatePayrollRun(ORG_ID, p);
      const payRes = runRes.ok ? hr.disbursePayrollRun(ORG_ID, p, '1011') : runRes;
      const syncRes = syncEnterpriseToLedgerAndReports(ORG_ID, 'payroll_run');
      writeOutput(`مسير وصرف رواتب ${p}`, { empRes, runRes, payRes, syncRes }, !runRes.ok);
    });

    // 4. نموذج إدخال المخزون المتقدم وفاتورة المشتريات (وحدات قياس + صلاحية)
    document.getElementById('gc-es-btn-create-pur-inv')?.addEventListener('click', () => {
      const adv = global.GC_ADVANCED_INVENTORY_TRADE;
      if (!adv) return writeOutput('خطأ', 'محرك المخزون المتقدم غير محمّل', true);
      const itemCode = document.getElementById('gc-es-pur-item')?.value?.trim() || 'ITM-PUR-01';
      const uom = document.getElementById('gc-es-pur-uom')?.value || 'carton';
      const qty = Number(document.getElementById('gc-es-pur-qty')?.value || 5);
      const unitPrice = Number(document.getElementById('gc-es-pur-price')?.value || 100);
      const batchNo = document.getElementById('gc-es-pur-batch')?.value?.trim() || 'B-2026-12';
      const expiryDate = document.getElementById('gc-es-pur-expiry')?.value?.trim() || '2027-08-01';

      adv.upsertCatalogItem(ORG_ID, {
        itemCode,
        name: itemCode,
        baseUom: 'piece',
        uomFactors: { piece: 1, dozen: 12, carton: 24 },
        priceLists: { retail: { currency: 'YER', unitPrice } }
      });

      const docRes = adv.createProcurementDocument(ORG_ID, {
        docType: 'supplier_invoice',
        supplierName: 'مورد معتمد',
        lines: [{ itemCode, uom, qty, unitPrice, batchNo, expiryDate }]
      });
      const alerts = adv.getExpiryAlerts(ORG_ID, 60);
      const syncRes = syncEnterpriseToLedgerAndReports(ORG_ID, 'purchase_invoice');
      writeOutput('فاتورة مشتريات (وحدة قياس + دفعة + صلاحية)', { docRes, alerts, syncRes }, !docRes.ok);
    });

    // 5. نموذج إدخال الأصول الثابتة وتشغيل الإهلاك
    document.getElementById('gc-es-btn-save-asset-dep')?.addEventListener('click', () => {
      const fab = global.GC_FIXED_ASSETS_BANKING_ENGINE;
      if (!fab) return writeOutput('خطأ', 'محرك الأصول والبنوك غير محمّل', true);
      const assetId = document.getElementById('gc-es-ast-id')?.value?.trim() || 'AST-01';
      const name = document.getElementById('gc-es-ast-name')?.value?.trim() || 'معدة تشغيل';
      const cost = Number(document.getElementById('gc-es-ast-cost')?.value || 60000);
      const usefulLifeMonths = Number(document.getElementById('gc-es-ast-life')?.value || 36);
      const method = document.getElementById('gc-es-ast-method')?.value || 'straight_line';
      const p = currentPeriod();

      const regRes = fab.registerFixedAsset(ORG_ID, {
        assetId,
        name,
        cost,
        salvageValue: 0,
        usefulLifeMonths,
        method
      });
      const depRes = fab.runDepreciationPeriod(ORG_ID, p);
      const syncRes = syncEnterpriseToLedgerAndReports(ORG_ID, 'fixed_asset_dep');
      writeOutput(`تسجيل أصل وإهلاك ${p}`, { regRes, depRes, syncRes }, !regRes.ok);
    });

    // 6. نموذج إدخال أمر إنتاج BOM
    document.getElementById('gc-es-btn-run-wo-form')?.addEventListener('click', () => {
      const mfg = global.GC_MANUFACTURING_BOM_ENGINE;
      if (!mfg) return writeOutput('خطأ', 'محرك التصنيع غير محمّل', true);
      const finishedGoodCode =
        document.getElementById('gc-es-mfg-fg')?.value?.trim() || 'PROD-01';
      const rawCode = document.getElementById('gc-es-mfg-raw')?.value?.trim() || 'RAW-01';
      const plannedQty = Number(document.getElementById('gc-es-mfg-qty')?.value || 4);
      const rawCost = Number(document.getElementById('gc-es-mfg-rawcost')?.value || 50);
      const overhead = Number(document.getElementById('gc-es-mfg-ovh')?.value || 20);
      const bomId = `BOM-${finishedGoodCode}`;

      mfg.upsertBom(ORG_ID, {
        bomId,
        finishedGoodCode,
        finishedGoodName: finishedGoodCode,
        laborAndOverheadPerUnit: overhead,
        components: [{ itemCode: rawCode, name: rawCode, qtyPerUnit: 1, estimatedUnitCost: rawCost }]
      });
      const woRes = mfg.createWorkOrder(ORG_ID, { bomId, plannedQty });
      const stRes = woRes.ok ? mfg.startWorkOrder(ORG_ID, woRes.workOrder.workOrderId) : woRes;
      const doneRes = stRes.ok
        ? mfg.completeWorkOrder(ORG_ID, woRes.workOrder.workOrderId, { completedQty: plannedQty })
        : stRes;
      const syncRes = syncEnterpriseToLedgerAndReports(ORG_ID, 'work_order');
      writeOutput('تنفيذ أمر إنتاج BOM وتكاليفه', { woRes, stRes, doneRes, syncRes }, !doneRes.ok);
    });

    // 7. إدارة SaaS والـ API والذكاء التنبؤي
    document.getElementById('gc-es-btn-ai-forecast')?.addEventListener('click', () => {
      const saas = global.GC_SAAS_AI_API_ENGINE;
      if (!saas) return writeOutput('خطأ', 'محرك SaaS والـ API غير محمّل', true);
      const res = saas.runAnomalyAndForecastAnalysis(ORG_ID, { monthsAhead: 3 });
      writeOutput('تحليل الشذوذ والتنبؤ بالتدفق النقدي', res, !res.ok);
    });

    // زر الاختبار الموحد 7/7
    document.getElementById('gc-es-btn-test-all')?.addEventListener('click', runAllSevenTests);
  }

  function mountEnterpriseSuitePanel() {
    if (document.getElementById('gc-enterprise-suite-root')) return;

    const root = document.createElement('section');
    root.id = 'gc-enterprise-suite-root';
    root.dir = 'rtl';
    root.style.cssText =
      'max-width:1100px;margin:16px auto;padding:16px;background:#ffffff;border:1px solid #cbd5e1;border-radius:14px;box-shadow:0 4px 16px rgba(15,23,42,0.06);font-family:inherit;color:#0f172a;';

    const inputStyle =
      'padding:6px 8px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px;width:100%;box-sizing:border-box;';

    root.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid #e2e8f0;padding-bottom:12px;">
        <div>
          <h2 style="margin:0;font-size:18px;font-weight:800;">المنظومة الموسّعة — Enterprise Suite</h2>
          <p style="margin:4px 0 0;font-size:12px;color:#475569;">تشغيل مباشر للمحركات السبعة، ربط دفتر الأستاذ والتقارير والمستشار المالي، ونماذج الإدخال التفاعلية</p>
        </div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <span id="gc-es-ready-count" style="background:#15803d;color:#fff;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:700;">0 / 7 جاهز</span>
          <button id="gc-es-btn-sync-ledger" type="button" style="background:#0f766e;color:#fff;border:none;padding:8px 12px;border-radius:10px;font-size:12px;font-weight:700;cursor:pointer;">مزامنة مع الأستاذ والتقارير</button>
          <button id="gc-es-btn-test-all" type="button" style="background:#1d4ed8;color:#fff;border:none;padding:9px 14px;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">اختبار جميع المحركات الموسّعة 7/7</button>
        </div>
      </div>

      <div id="gc-es-bridge-summary" style="margin-top:10px;padding:8px 12px;background:#f1f5f9;border-radius:8px;font-size:12px;color:#1e293b;font-weight:600;">
        جسر التقارير والمستشار المالي جاهز — اضغط "مزامنة مع الأستاذ والتقارير" أو نفّذ أي عملية لتحديث الأرصدة.
      </div>

      <div id="gc-es-status-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-top:14px;"></div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-top:16px;">
        <!-- 1. الدورة المستندية وقفل الفترات -->
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc;">
          <div style="font-weight:700;margin-bottom:8px;">1. الدورة المستندية وقفل الفترات</div>
          <div style="display:flex;gap:6px;margin-bottom:8px;">
            <input id="gc-es-period-input" type="text" value="${currentPeriod()}" placeholder="YYYY-MM" style="${inputStyle}" />
            <button id="gc-es-btn-lock-period" type="button" style="background:#334155;color:#fff;border:none;padding:6px 10px;border-radius:8px;font-size:12px;cursor:pointer;white-space:nowrap;">قفل الفترة</button>
          </div>
          <button id="gc-es-btn-doc-flow" type="button" style="width:100%;background:#0f766e;color:#fff;border:none;padding:7px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">إنشاء سلسلة مستندية سريعة</button>
        </div>

        <!-- 2. التوطين والضرائب -->
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc;">
          <div style="font-weight:700;margin-bottom:8px;">2. التوطين والضرائب</div>
          <div style="display:flex;gap:6px;">
            <select id="gc-es-country-select" style="${inputStyle}">
              <option value="YE">اليمن (YE - YER)</option>
              <option value="SA">السعودية (SA - SAR / ZATCA)</option>
              <option value="AE">الإمارات (AE - AED)</option>
              <option value="EG">مصر (EG - EGP)</option>
            </select>
            <button id="gc-es-btn-apply-pack" type="button" style="background:#0369a1;color:#fff;border:none;padding:6px 12px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;">تطبيق</button>
          </div>
        </div>

        <!-- 3. نموذج الموارد البشرية والرواتب -->
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc;">
          <div style="font-weight:700;margin-bottom:8px;">3. مسير الرواتب الشهري وصرفه</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
            <input id="gc-es-emp-id" type="text" value="EMP-01" placeholder="رمز الموظف" style="${inputStyle}" />
            <input id="gc-es-emp-name" type="text" value="سالم العامري" placeholder="اسم الموظف" style="${inputStyle}" />
            <input id="gc-es-emp-salary" type="number" value="3000" placeholder="الراتب الأساسي" style="${inputStyle}" />
            <input id="gc-es-emp-allow" type="number" value="600" placeholder="البدلات" style="${inputStyle}" />
          </div>
          <button id="gc-es-btn-save-emp-payroll" type="button" style="width:100%;background:#4338ca;color:#fff;border:none;padding:8px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">توليد وصرف مسير الرواتب</button>
        </div>

        <!-- 4. نموذج فاتورة مشتريات (وحدات قياس + صلاحية) -->
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc;">
          <div style="font-weight:700;margin-bottom:8px;">4. فاتورة مشتريات (وحدة + صلاحية)</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
            <input id="gc-es-pur-item" type="text" value="MILK-01" placeholder="رمز الصنف" style="${inputStyle}" />
            <select id="gc-es-pur-uom" style="${inputStyle}">
              <option value="carton">كرتون (carton)</option>
              <option value="dozen">درزن (dozen)</option>
              <option value="piece">حبة (piece)</option>
            </select>
            <input id="gc-es-pur-qty" type="number" value="5" placeholder="الكمية" style="${inputStyle}" />
            <input id="gc-es-pur-price" type="number" value="80" placeholder="سعر الوحدة" style="${inputStyle}" />
            <input id="gc-es-pur-batch" type="text" value="B-2026-12" placeholder="رقم الدفعة" style="${inputStyle}" />
            <input id="gc-es-pur-expiry" type="text" value="2027-06-01" placeholder="تاريخ الصلاحية" style="${inputStyle}" />
          </div>
          <button id="gc-es-btn-create-pur-inv" type="button" style="width:100%;background:#b45309;color:#fff;border:none;padding:8px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">إصدار فاتورة مشتريات</button>
        </div>

        <!-- 5. نموذج الأصول الثابتة وتشغيل الإهلاك -->
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc;">
          <div style="font-weight:700;margin-bottom:8px;">5. تسجيل أصل ثابت وتشغيل الإهلاك</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
            <input id="gc-es-ast-id" type="text" value="AST-01" placeholder="رمز الأصل" style="${inputStyle}" />
            <input id="gc-es-ast-name" type="text" value="سيارة نقل" placeholder="اسم الأصل" style="${inputStyle}" />
            <input id="gc-es-ast-cost" type="number" value="120000" placeholder="التكلفة" style="${inputStyle}" />
            <input id="gc-es-ast-life" type="number" value="60" placeholder="العمر (بالأشهر)" style="${inputStyle}" />
          </div>
          <select id="gc-es-ast-method" style="${inputStyle};margin-bottom:6px;">
            <option value="straight_line">القسط الثابت (straight_line)</option>
            <option value="declining_balance">الرصيد المتناقص (declining_balance)</option>
          </select>
          <button id="gc-es-btn-save-asset-dep" type="button" style="width:100%;background:#1e3a8a;color:#fff;border:none;padding:8px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">تسجيل الأصل وترحيل الإهلاك</button>
        </div>

        <!-- 6. نموذج أمر إنتاج BOM -->
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc;">
          <div style="font-weight:700;margin-bottom:8px;">6. أمر إنتاج BOM وتكلفة التصنيع</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
            <input id="gc-es-mfg-fg" type="text" value="CHAIR-01" placeholder="المنتج التام" style="${inputStyle}" />
            <input id="gc-es-mfg-raw" type="text" value="WOOD-01" placeholder="المادة الخام" style="${inputStyle}" />
            <input id="gc-es-mfg-qty" type="number" value="5" placeholder="الكمية المطلوبة" style="${inputStyle}" />
            <input id="gc-es-mfg-rawcost" type="number" value="80" placeholder="تكلفة المادة" style="${inputStyle}" />
            <input id="gc-es-mfg-ovh" type="number" value="25" placeholder="تشغيل/عمالة" style="${inputStyle}" />
          </div>
          <button id="gc-es-btn-run-wo-form" type="button" style="width:100%;background:#047857;color:#fff;border:none;padding:8px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">إنشاء وإتمام أمر الإنتاج</button>
        </div>

        <!-- 7. إدارة SaaS والـ API والذكاء -->
        <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#f8fafc;">
          <div style="font-weight:700;margin-bottom:8px;">7. إدارة SaaS والـ API والذكاء</div>
          <button id="gc-es-btn-ai-forecast" type="button" style="width:100%;background:#6d28d9;color:#fff;border:none;padding:8px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">تشغيل كشف الشذوذ والتنبؤ</button>
        </div>
      </div>

      <pre id="gc-es-output" style="margin-top:14px;padding:12px;background:#0f172a;color:#e2e8f0;border:2px solid #334155;border-radius:10px;font-size:12px;line-height:1.5;max-height:280px;overflow:auto;direction:ltr;text-align:left;">جاهز لتشغيل النماذج والأوامر أو الضغط على "اختبار جميع المحركات الموسّعة 7/7"...</pre>
    `;

    if (document.body.firstChild) {
      document.body.insertBefore(root, document.body.firstChild);
    } else {
      document.body.appendChild(root);
    }

    renderEnginesStatus();
    wireQuickActions();
    syncEnterpriseToLedgerAndReports(ORG_ID, 'initial_mount');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountEnterpriseSuitePanel);
  } else {
    mountEnterpriseSuitePanel();
  }

  global.GC_ENTERPRISE_SUITE_UI = {
    mount: mountEnterpriseSuitePanel,
    refreshStatus: renderEnginesStatus,
    syncToLedgerAndReports: syncEnterpriseToLedgerAndReports,
    runAllSevenTests
  };
})(window);
