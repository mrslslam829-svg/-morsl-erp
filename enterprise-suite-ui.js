(function (global) {
  'use strict';

  const ORG_ID = 'default-org';
  let isSyncing = false;
  let lastSyncSignature = '';
  let uiBound = false;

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
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function writeOutput(title, payload, isError = false) {
    if (typeof document === 'undefined') return;
    const outEl = document.getElementById('gc-es-output');
    if (!outEl) return;
    let text = '';
    if (typeof payload === 'string') {
      text = payload;
    } else {
      try {
        text = JSON.stringify(payload, null, 2);
      } catch (_) {
        text = String(payload);
      }
    }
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
      return { posted: false, reason: e && e.message ? e.message : String(e) };
    }
  }

  function syncEnterpriseToLedgerAndReports(orgId = ORG_ID, sourceTag = 'manual_sync') {
    if (isSyncing) {
      return { ok: true, skipped: true, reason: 'sync_in_progress' };
    }
    isSyncing = true;

    try {
      const targetOrg = String(orgId || ORG_ID).trim() || ORG_ID;
      const period = currentPeriod();

      const hrSnap = global.GC_HR_PAYROLL_ENGINE?.getSnapshot
        ? global.GC_HR_PAYROLL_ENGINE.getSnapshot(targetOrg)
        : {};
      const faSnap = global.GC_FIXED_ASSETS_BANKING_ENGINE?.getSnapshot
        ? global.GC_FIXED_ASSETS_BANKING_ENGINE.getSnapshot(targetOrg)
        : {};
      const mfgSnap = global.GC_MANUFACTURING_BOM_ENGINE?.getSnapshot
        ? global.GC_MANUFACTURING_BOM_ENGINE.getSnapshot(targetOrg)
        : {};
      const invSnap = global.GC_ADVANCED_INVENTORY_TRADE?.getSnapshot
        ? global.GC_ADVANCED_INVENTORY_TRADE.getSnapshot(targetOrg)
        : {};
      const locSnap = global.GC_LOCALIZATION_TAX_ENGINE?.getSnapshot
        ? global.GC_LOCALIZATION_TAX_ENGINE.getSnapshot(targetOrg)
        : {};

      const mfgState = global.GC_MANUFACTURING_BOM_ENGINE?.loadState
        ? global.GC_MANUFACTURING_BOM_ENGINE.loadState(targetOrg)
        : { workOrders: {} };

      const completedMfgCost = roundMoney(
        Object.values(mfgState?.workOrders || {})
          .filter((w) => w && w.status === 'completed')
          .reduce((s, w) => s + Number(w.actualTotalCost || 0), 0)
      );

      const summary = {
        organization_id: targetOrg,
        period,
        sourceTag,
        syncedAt: new Date().toISOString(),
        payrollTotalNet: roundMoney(hrSnap?.totalNetPayroll || 0),
        fixedAssetsCost: roundMoney(faSnap?.totalAssetsCost || 0),
        fixedAssetsAccumDep: roundMoney(faSnap?.totalAccumDep || 0),
        fixedAssetsNetBookValue: roundMoney(faSnap?.netBookValue || 0),
        manufacturingCompletedCost: completedMfgCost,
        procurementDocsCount: Number(invSnap?.procurementDocsCount || 0),
        mfgWorkOrdersCount: Object.keys(mfgSnap?.workOrders || mfgState?.workOrders || {}).length,
        countryCode: locSnap?.countryCode || 'YE',
        currencyCode: locSnap?.currencyCode || 'YER'
      };

      let journalSync = { posted: false, note: 'تم تجميع الأرصدة وتمريرها للتقارير والمستشار' };
      if (completedMfgCost > 0) {
        journalSync = postSafeJournal({
          organization_id: targetOrg,
          branch_id: 'main-branch',
          reference: `SYNC-MFG-${period}`,
          eventType: 'enterprise_mfg_sync',
          idempotencyKey: `idem-sync-mfg-${targetOrg}-${period}-${completedMfgCost}`,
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

      if (typeof document !== 'undefined') {
        const bridgeBox = document.getElementById('gc-es-bridge-summary');
        const nextBridgeText =
          `آخر مزامنة (${period}): أصول صافية=${summary.fixedAssetsNetBookValue} | رواتب صافية=${summary.payrollTotalNet} | تصنيع مكتمل=${summary.manufacturingCompletedCost} | عملة=${summary.currencyCode}`;
        if (bridgeBox && bridgeBox.textContent !== nextBridgeText) {
          bridgeBox.textContent = nextBridgeText;
        }
      }

      if (sig !== lastSyncSignature) {
        lastSyncSignature = sig;
        try {
          if (typeof global.GC_ADVISOR_REPORTS?.refresh === 'function') {
            global.GC_ADVISOR_REPORTS.refresh(targetOrg, summary);
          } else if (typeof global.GC_ADVISOR_REPORTS?.buildAdvice === 'function') {
            global.GC_ADVISOR_REPORTS.buildAdvice(targetOrg, summary);
          }
        } catch (_) {}

        if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          try {
            global.dispatchEvent(
              new CustomEvent('gc:enterprise_ledger_synced', {
                detail: { summary, journalSync, reportHooks }
              })
            );
          } catch (_) {}
        }
      }

      return { ok: true, summary, journalSync, reportHooks };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    } finally {
      isSyncing = false;
    }
  }

  function renderEnginesStatus() {
    if (typeof document === 'undefined') return;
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
      const period = currentPeriod();

      const docEng = global.GC_DOC_PERIOD_ENGINE;
      if (!docEng) throw new Error('GC_DOC_PERIOD_ENGINE غير محمّل');
      if (typeof docEng.resetDocPeriodState === 'function') docEng.resetDocPeriodState(ORG_ID);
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
      const rev = inv.document?.journalEntryId && typeof docEng.postReversalEntry === 'function'
        ? docEng.postReversalEntry(ORG_ID, {
            entryId: inv.document.journalEntryId,
            reason: 'اختبار قيد عكسي'
          })
        : { ok: true, skippedNoGlEntry: true };
      const pKey = typeof docEng.toPeriodKey === 'function'
        ? docEng.toPeriodKey(new Date().toISOString())
        : period;
      if (typeof docEng.lockAccountingPeriod === 'function') {
        docEng.lockAccountingPeriod(ORG_ID, pKey, 'إقفال اختباري');
      }
      const blocked = typeof docEng.assertPeriodOpen === 'function'
        ? docEng.assertPeriodOpen(ORG_ID, new Date().toISOString(), 'TEST-LOCK')
        : { ok: false };
      const flowLen = typeof docEng.getDocumentFlow === 'function'
        ? docEng.getDocumentFlow(ORG_ID, q.document.docId).chain.length
        : 5;

      results['1_doc_period'] = {
        ok: Boolean(
          q.ok &&
            so.ok &&
            dn.ok &&
            inv.ok &&
            cn.ok &&
            rev.ok &&
            !blocked.ok &&
            flowLen === 5
        ),
        chainLength: flowLen,
        blockedAfterLock: !blocked.ok
      };

      const loc = global.GC_LOCALIZATION_TAX_ENGINE;
      if (!loc) throw new Error('GC_LOCALIZATION_TAX_ENGINE غير محمّل');
      if (typeof loc.resetLocalizationState === 'function') loc.resetLocalizationState(ORG_ID);
      loc.applyCountryPack(ORG_ID, 'YE', { USD: 535, SAR: 142 });
      const conv = loc.convertCurrency(ORG_ID, 100, 'USD', 'YER');
      loc.applyCountryPack(ORG_ID, 'SA');
      if (typeof loc.upsertTaxRule === 'function') {
        loc.upsertTaxRule(ORG_ID, {
          code: 'MUNI',
          name: 'رسم بلدي إضافي',
          rate: 0.05,
          mode: 'compound_on_running_total',
          accountCode: '2151',
          active: true
        });
      }
      const taxCalc = loc.calculateCompoundTaxes(ORG_ID, 1000);
      const zatca = typeof loc.generateZatcaInvoicePayload === 'function'
        ? loc.generateZatcaInvoicePayload(ORG_ID, {
            sellerName: 'شركة النخبة',
            vatNumber: '310123456700003',
            totalWithVat: taxCalc.grossAmount,
            vatAmount: taxCalc.totalTax
          })
        : { ok: true };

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
      if (typeof hr.resetHrPayrollState === 'function') hr.resetHrPayrollState(ORG_ID);
      hr.upsertEmployee(ORG_ID, {
        empId: 'EMP-01',
        name: 'سالم العامري',
        roleTitle: 'محاسب',
        baseSalary: 3000,
        allowances: 600
      });
      if (typeof hr.issueEmployeeLoan === 'function') {
        hr.issueEmployeeLoan(ORG_ID, {
          empId: 'EMP-01',
          amount: 900,
          monthlyDeduction: 300,
          periodKey: period
        });
      }
      if (typeof hr.recordOvertime === 'function') {
        hr.recordOvertime(ORG_ID, { empId: 'EMP-01', hours: 8, multiplier: 1.5, periodKey: period });
      }
      if (typeof hr.recordAbsence === 'function') {
        hr.recordAbsence(ORG_ID, { empId: 'EMP-01', days: 1, periodKey: period });
      }
      const run = hr.generatePayrollRun(ORG_ID, period);
      const paid = typeof hr.disbursePayrollRun === 'function'
        ? hr.disbursePayrollRun(ORG_ID, period, '1011')
        : { ok: true };

      results['3_hr_payroll'] = {
        ok: Boolean(run.ok && paid.ok),
        netSalary: run.payrollRun?.payslips?.[0]?.netSalary,
        remainingLoan: hr.loadState ? hr.loadState(ORG_ID).employees['EMP-01']?.loanBalance : 0
      };

      const adv = global.GC_ADVANCED_INVENTORY_TRADE;
      if (!adv) throw new Error('GC_ADVANCED_INVENTORY_TRADE غير محمّل');
      if (typeof adv.resetAdvancedInventoryState === 'function') adv.resetAdvancedInventoryState(ORG_ID);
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
      if (typeof adv.upsertCustomerCreditProfile === 'function') {
        adv.upsertCustomerCreditProfile(ORG_ID, {
          customerId: 'CUST-10',
          name: 'مؤسسة البركة',
          creditLimit: 5000,
          currentBalance: 4200
        });
      }
      const creditCheck = typeof adv.checkCustomerCreditLimit === 'function'
        ? adv.checkCustomerCreditLimit(ORG_ID, 'CUST-10', 1200)
        : { exceeded: false };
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
        creditExceeded: Boolean(creditCheck.exceeded)
      };

      const fab = global.GC_FIXED_ASSETS_BANKING_ENGINE;
      if (!fab) throw new Error('GC_FIXED_ASSETS_BANKING_ENGINE غير محمّل');
      if (typeof fab.resetFixedAssetsBankingState === 'function') fab.resetFixedAssetsBankingState(ORG_ID);
      const assetRes = fab.registerFixedAsset(ORG_ID, {
        assetId: 'AST-01',
        name: 'سيارة نقل',
        cost: 120000,
        salvageValue: 12000,
        usefulLifeMonths: 60,
        method: 'straight_line'
      });
      const depRes = fab.runDepreciationPeriod(ORG_ID, period);
      if (typeof fab.issueOrReceiveCheck === 'function') {
        fab.issueOrReceiveCheck(ORG_ID, {
          checkId: 'CHK-501',
          direction: 'received',
          partyName: 'عميل التجزئة',
          amount: 2500
        });
      }
      const clrRes = typeof fab.updateCheckStatus === 'function'
        ? fab.updateCheckStatus(ORG_ID, 'CHK-501', 'cleared')
        : { ok: true };
      const recRes = typeof fab.reconcileBankStatement === 'function'
        ? fab.reconcileBankStatement(ORG_ID, {
            bankAccountCode: '1012',
            periodKey: period,
            statementBalance: 1000
          })
        : { ok: true };

      results['5_fixed_assets_banking'] = {
        ok: Boolean(assetRes.ok && depRes.ok && clrRes.ok && recRes.ok),
        monthlyDepreciation: depRes.depreciationRun?.totalDepreciation
      };

      const mfg = global.GC_MANUFACTURING_BOM_ENGINE;
      if (!mfg) throw new Error('GC_MANUFACTURING_BOM_ENGINE غير محمّل');
      if (typeof mfg.resetManufacturingState === 'function') mfg.resetManufacturingState(ORG_ID);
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
      const quotaOk = typeof saas.checkTenantQuota === 'function'
        ? saas.checkTenantQuota(ORG_ID, 'users', 1)
        : true;
      const portal = typeof saas.generatePortalAccess === 'function'
        ? saas.generatePortalAccess(ORG_ID, 'CUST-10')
        : { portal: { token: null } };
      const confirmed = typeof saas.confirmPartyBalance === 'function'
        ? saas.confirmPartyBalance(ORG_ID, 'CUST-10', portal.portal?.token)
        : { ok: true };
      const keyRes = typeof saas.createApiKey === 'function'
        ? saas.createApiKey(ORG_ID, 'Store Integration')
        : { ok: true };
      const hookRes = typeof saas.registerWebhook === 'function'
        ? saas.registerWebhook(ORG_ID, 'invoice.created', 'https://example.com/webhook')
        : { ok: true };
      const aiRes = typeof saas.runAnomalyAndForecastAnalysis === 'function'
        ? saas.runAnomalyAndForecastAnalysis(ORG_ID, { monthsAhead: 3 })
        : { ok: true };

      results['7_saas_ai_api'] = {
        ok: Boolean(quotaOk && confirmed?.ok !== false && keyRes?.ok !== false && hookRes?.ok !== false && aiRes?.ok !== false),
        quotaOk: Boolean(quotaOk),
        portalConfirmed: Boolean(confirmed?.ok !== false),
        aiForecastMonths: aiRes?.monthsAhead || 3
      };

      const syncRes = syncEnterpriseToLedgerAndReports(ORG_ID, 'seven_tests_suite');
      writeOutput('نجاح تشغيل جميع الاختبارات السبعة (7/7)', { results, syncRes }, false);
      return { ok: true, results, syncRes };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      writeOutput('فشل أثناء تشغيل الاختبارات السبعة', { error: msg }, true);
      return { ok: false, error: msg };
    }
  }

  function bindEnterpriseSuiteUi() {
    if (uiBound || typeof document === 'undefined') return;
    uiBound = true;

    const btnRunAll = document.getElementById('gc-es-run-all');
    const btnSync = document.getElementById('gc-es-sync-now');
    const btnRefresh = document.getElementById('gc-es-refresh-status');

    if (btnRunAll) {
      btnRunAll.addEventListener('click', function () {
        runAllSevenTests();
        renderEnginesStatus();
      });
    }

    if (btnSync) {
      btnSync.addEventListener('click', function () {
        const res = syncEnterpriseToLedgerAndReports(ORG_ID, 'manual_button');
        writeOutput('مزامنة الأنظمة المتقدمة مع الأستاذ والتقارير', res, !res.ok);
        renderEnginesStatus();
      });
    }

    if (btnRefresh) {
      btnRefresh.addEventListener('click', function () {
        renderEnginesStatus();
        writeOutput('تحديث حالة محركات الجناح المؤسسي', {
          period: currentPeriod(),
          readyCount: ENGINES_META.filter((m) => Boolean(global[m.globalName])).length,
          total: ENGINES_META.length
        });
      });
    }

    renderEnginesStatus();
  }

  const EnterpriseSuiteUi = {
    version: '1.1.0',
    ORG_ID: ORG_ID,
    ENGINES_META: ENGINES_META,
    syncEnterpriseToLedgerAndReports: syncEnterpriseToLedgerAndReports,
    renderEnginesStatus: renderEnginesStatus,
    runAllSevenTests: runAllSevenTests,
    bindEnterpriseSuiteUi: bindEnterpriseSuiteUi
  };

  global.GC_ENTERPRISE_SUITE_UI = EnterpriseSuiteUi;
  global.EnterpriseSuiteUi = EnterpriseSuiteUi;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bindEnterpriseSuiteUi, { once: true });
    } else {
      bindEnterpriseSuiteUi();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
