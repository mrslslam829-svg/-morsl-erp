(function (global) {
  'use strict';

  const ORG_ID = 'default-org';
  let isSyncing = false;
  let lastSyncSignature = '';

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
    const nextBorder = isError ? '#dc2626' : '#16a34a';
    const nextText = `[${new Date().toLocaleTimeString('ar-EG')}] ${title}\n${text}`;
    if (outEl.style.borderColor !== nextBorder) {
      outEl.style.borderColor = nextBorder;
    }
    if (outEl.textContent !== nextText) {
      outEl.textContent = nextText;
    }
  }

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

  function syncEnterpriseToLedgerAndReports(orgId = ORG_ID, sourceTag = 'manual_sync') {
    if (isSyncing) {
      return { ok: true, skipped: true, reason: 'sync_in_progress' };
    }
    isSyncing = true;

    try {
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

      const reportHooks = {
        reportsEngine: Boolean(global.GC_REPORTS_ENGINE),
        advisorReports: Boolean(global.GC_ADVISOR_REPORTS),
        reportsPrint: Boolean(global.GC_REPORTS_PRINT),
        appRefresh: typeof global.renderAll === 'function' || typeof global.refreshReports === 'function'
      };

      const sig = JSON.stringify({
        p: summary.period,
        fa: summary.fixedAssetsNetBookValue,
        pr: summary.payrollTotalNet,
        mfg: summary.manufacturingCompletedCost,
        cur: summary.currencyCode
      });

      const bridgeBox = document.getElementById('gc-es-bridge-summary');
      const nextBridgeText =
        `آخر مزامنة (${period}): أصول صافية=${summary.fixedAssetsNetBookValue} | رواتب صافية=${summary.payrollTotalNet} | تصنيع مكتمل=${summary.manufacturingCompletedCost} | عملة=${summary.currencyCode}`;
      if (bridgeBox && bridgeBox.textContent !== nextBridgeText) {
        bridgeBox.textContent = nextBridgeText;
      }

      if (sig !== lastSyncSignature) {
        lastSyncSignature = sig;
        try {
          if (typeof global.GC_ADVISOR_REPORTS?.refresh === 'function') {
            global.GC_ADVISOR_REPORTS.refresh(orgId, summary);
          } else if (typeof global.GC_ADVISOR_REPORTS?.buildAdvice === 'function') {
            global.GC_ADVISOR_REPORTS.buildAdvice(orgId, summary);
          }
        } catch (_) {}

        if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          global.dispatchEvent(
            new CustomEvent('gc:enterprise_ledger_synced', {
              detail: { summary, journalSync, reportHooks }
            })
          );
        }
      }

      return { ok: true, summary, journalSync, reportHooks };
    } finally {
      isSyncing = false;
    }
  }

  function renderEnginesStatus() {
    const grid = document.getElementById('gc-es-status-grid');
    const badge = document.getElementById('gc-es-ready-count');
    if (!grid || !badge) return;

    let readyCount = 0;
    const html = ENGINES_META.map((m) => {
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

    if (grid.innerHTML !== html) {
      grid.innerHTML = html;
    }

    const nextBadgeText = `${readyCount} / ${ENGINES_META.length} جاهز`;
    const nextBadgeBg = readyCount === ENGINES_META.length ? '#15803d' : '#b45309';
    if (badge.textContent !== nextBadgeText) badge.textContent = nextBadgeText;
    if (badge.style.background !== nextBadgeBg) badge.style.background = nextBadgeBg;
  }

  function runAllSevenTests() {
    try {
      const results = {};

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
      results['7_saas_
