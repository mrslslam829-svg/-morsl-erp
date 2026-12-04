(function (global) {
  'use strict';

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function roundUnitCost(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 1000000) / 1000000;
  }

  function assert(condition, message, details = null) {
    if (!condition) {
      const err = new Error(message);
      err.details = details;
      throw err;
    }
  }

  /**
   * سيناريو مترابط واحد يغطي الدورة الكاملة للمحاسبة والمخزون والذاكرة العميقة
   */
  function runFullAccountingInventoryMemoryTest(options = {}) {
    const orgId = String(options.organization_id || 'erp-full-e2e-org').trim();
    const fiscalYear = String(options.fiscalYear || '2026').trim();
    const itemCode = String(options.itemCode || 'ITEM-PRO-01').trim();
    const mainBranch = 'main-branch';
    const subBranch = 'branch-south';

    const coa = global.GC_CHART_OF_ACCOUNTS;
    const gl = global.GC_GENERAL_LEDGER;
    const inv = global.GC_INVENTORY_WAC;

    assert(coa, 'وحدة GC_CHART_OF_ACCOUNTS غير محمّلة.');
    assert(gl, 'وحدة GC_GENERAL_LEDGER غير محمّلة.');
    assert(inv, 'وحدة GC_INVENTORY_WAC غير محمّلة.');

    // تهيئة بيئة نظيفة للمنشأة الاختبارية
    gl.resetLedger(orgId);
    inv.resetInventory(orgId);

    const results = {
      organization_id: orgId,
      fiscalYear,
      itemCode,
      assertions: [],
      steps: {}
    };

    const passAssertion = (name, info = {}) => {
      results.assertions.push({ name, passed: true, info });
    };

    // =========================================================================
    // 1. المشتريات وتكلفة الهبوط (Landed Costs): دفعتان بأسعار مختلفة + شحن
    // =========================================================================
    // الدفعة 1: 10 وحدات بسعر 100 = 1000 (مع ضريبة 150)
    const p1 = inv.recordPurchaseReceipt(
      {
        organization_id: orgId,
        branch_id: mainBranch,
        itemCode,
        name: 'صنف تجاري احترافي',
        baseUnit: 'piece',
        uoms: { carton: 10 },
        unit: 'piece',
        qty: 10,
        netAmount: 1000,
        vatAmount: 150,
        landedCostAmount: 0,
        batchId: 'B-01',
        expiryDate: '2027-12-31',
        reference: 'PUR-E2E-001',
        idempotencyKey: 'idem-pur-e2e-001'
      },
      { organization_id: orgId }
    );
    assert(p1.ok, 'فشل شراء الدفعة الأولى', p1);
    assert(Math.abs(p1.item.wac - 100) < 0.000001, 'WAC بعد الدفعة الأولى يجب أن يساوي 100', p1.item);
    passAssertion('purchase_batch_1_wac', { wac: p1.item.wac, qty: p1.item.totalQty });

    // الدفعة 2: 1 كرتون (= 10 حبات) بتكلفة 1400 + مصاريف شحن/هبوط 200 (وضريبة 210)
    // إجمالي القيمة بعد الدفعة 2: (10 * 100) + 1400 + 200 = 2600 على 20 حبة => WAC = 130
    const p2 = inv.recordPurchaseReceipt(
      {
        organization_id: orgId,
        branch_id: mainBranch,
        itemCode,
        unit: 'carton',
        qty: 1,
        netAmount: 1400,
        vatAmount: 210,
        landedCostAmount: 200,
        batchId: 'B-02',
        expiryDate: '2028-06-30',
        reference: 'PUR-E2E-002',
        idempotencyKey: 'idem-pur-e2e-002'
      },
      { organization_id: orgId }
    );
    assert(p2.ok, 'فشل شراء الدفعة الثانية مع تكلفة الهبوط', p2);
    const expectedWacAfterP2 = roundUnitCost((1000 + 1400 + 200) / 20);
    assert(
      Math.abs(p2.item.wac - expectedWacAfterP2) < 0.000001,
      `WAC بعد الدفعة الثانية يجب أن يساوي ${expectedWacAfterP2}`,
      p2.item
    );
    passAssertion('purchase_batch_2_landed_cost_wac', {
      wac: p2.item.wac,
      expectedWac: expectedWacAfterP2,
      totalQty: p2.item.totalQty
    });
    results.steps.purchases = { p1, p2 };

    // =========================================================================
    // 2. المبيعات وتكلفة البضاعة المباعة (COGS): 5010 مدين / 1031 دائن
    // =========================================================================
    // بيع 6 حبات بسعر صافي 1200 + ضريبة 180 => التكلفة = 6 * 130 = 780
    const sale1 = inv.recordSaleIssue(
      {
        organization_id: orgId,
        branch_id: mainBranch,
        itemCode,
        unit: 'piece',
        qty: 6,
        netAmount: 1200,
        vatAmount: 180,
        isCash: false,
        reference: 'SALE-E2E-001',
        idempotencyKey: 'idem-sale-e2e-001'
      },
      { organization_id: orgId }
    );
    assert(sale1.ok, 'فشل عملية البيع واحتساب COGS', sale1);
    const expectedCogs1 = roundMoney(6 * expectedWacAfterP2);
    assert(Math.abs(sale1.cogsAmount - expectedCogs1) < 0.01, `COGS يجب أن تساوي ${expectedCogs1}`, sale1);
    assert(sale1.item.totalQty === 14, 'الكمية المتبقية بعد بيع 6 من 20 يجب أن تكون 14', sale1.item);

    const cogsBalAfterSale = gl.getAccountStatement('5010', orgId).balance;
    const invBalAfterSale = gl.getAccountStatement('1031', orgId).balance;
    const vatOutAfterSale = gl.getAccountStatement('2151', orgId).balance;
    assert(Math.abs(cogsBalAfterSale - expectedCogs1) < 0.01, 'رصيد 5010 لا يطابق COGS', { cogsBalAfterSale, expectedCogs1 });
    assert(Math.abs(invBalAfterSale - (2600 - expectedCogs1)) < 0.01, 'رصيد 1031 غير مطابق بعد البيع', { invBalAfterSale });
    assert(Math.abs(vatOutAfterSale - 180) < 0.01, 'ضريبة المخرجات 2151 يجب أن تساوي 180', { vatOutAfterSale });
    passAssertion('sale_and_cogs_posting', {
      cogsAmount: sale1.cogsAmount,
      remainingQty: sale1.item.totalQty,
      invBalAfterSale
    });
    results.steps.sale = sale1;

    // =========================================================================
    // 3. المرتجعات: مرتجع مبيعات وعودة الكمية وعكس الضريبة والتكلفة
    // =========================================================================
    // مرتجع 2 حبة بقيمة صافية 400 + ضريبة 60 => عكس تكلفة 2 * 130 = 260
    const ret1 = inv.recordSalesReturn(
      {
        organization_id: orgId,
        branch_id: mainBranch,
        itemCode,
        unit: 'piece',
        qty: 2,
        netAmount: 400,
        vatAmount: 60,
        isCash: false,
        reference: 'RET-E2E-001',
        idempotencyKey: 'idem-ret-e2e-001'
      },
      { organization_id: orgId }
    );
    assert(ret1.ok, 'فشل مرتجع المبيعات', ret1);
    assert(ret1.item.totalQty === 16, 'الكمية بعد مرتجع 2 حبة يجب أن تعود إلى 16', ret1.item);
    const expectedReversalCogs = roundMoney(2 * expectedWacAfterP2);
    assert(Math.abs(ret1.reversalCogsAmount - expectedReversalCogs) < 0.01, 'قيمة عكس التكلفة غير مطابقة', ret1);
    assert(
      Math.abs(gl.getAccountStatement('5010', orgId).balance - (expectedCogs1 - expectedReversalCogs)) < 0.01,
      'رصيد 5010 بعد عكس المرتجع غير مطابق'
    );
    assert(
      Math.abs(gl.getAccountStatement('2151', orgId).balance - (180 - 60)) < 0.01,
      'رصيد ضريبة المخرجات 2151 بعد عكس المرتجع غير مطابق'
    );
    passAssertion('sales_return_qty_vat_cogs_reversal', {
      qtyAfterReturn: ret1.item.totalQty,
      reversalCogs: ret1.reversalCogsAmount,
      cogsAfterReturn: gl.getAccountStatement('5010', orgId).balance
    });
    results.steps.salesReturn = ret1;

    // =========================================================================
    // 4. التحويل بين الفروع وتسويات الجرد (عجز إلى 5030)
    // =========================================================================
    // تحويل 5 حبات من الفرع الرئيسي إلى الفرع الجنوبي دون تغيير إجمالي المخزون الكلي (16)
    const trf1 = inv.transferBetweenBranches(
      {
        organization_id: orgId,
        itemCode,
        fromBranchId: mainBranch,
        toBranchId: subBranch,
        unit: 'piece',
        qty: 5,
        reference: 'TRF-E2E-001'
      },
      { organization_id: orgId }
    );
    assert(trf1.ok, 'فشل التحويل المخزني بين الفروع', trf1);
    assert(trf1.item.totalQty === 16, 'إجمالي المخزون يجب أن يبقى 16 بعد التحويل بين الفروع', trf1.item);
    assert(trf1.movement.fromBranchQty === 11, 'رصيد الفرع الرئيسي بعد تحويل 5 من 16 يجب أن يكون 11', trf1.movement);
    assert(trf1.movement.toBranchQty === 5, 'رصيد الفرع الجنوبي بعد التحويل يجب أن يكون 5', trf1.movement);

    // تسجيل عجز جردي بمقدار 1 حبة في الفرع الجنوبي => 1 * 130 = 130 على حساب 5030 مدين / 1031 دائن
    const adjShortage = inv.recordStockAdjustment(
      {
        organization_id: orgId,
        branch_id: subBranch,
        itemCode,
        unit: 'piece',
        deltaQty: -1,
        reference: 'ADJ-E2E-001',
        idempotencyKey: 'idem-adj-e2e-001'
      },
      { organization_id: orgId }
    );
    assert(adjShortage.ok, 'فشل تسجيل تسوية العجز الجردي', adjShortage);
    const expectedShortageCost = roundMoney(1 * expectedWacAfterP2);
    assert(
      Math.abs(gl.getAccountStatement('5030', orgId).balance - expectedShortageCost) < 0.01,
      'رصيد حساب تسويات العجز 5030 غير مطابق',
      { expectedShortageCost }
    );
    assert(adjShortage.item.totalQty === 15, 'إجمالي المخزون بعد عجز 1 حبة يجب أن يكون 15', adjShortage.item);
    passAssertion('branch_transfer_and_shortage_5030', {
      totalQtyAfterTransfer: trf1.item.totalQty,
      subBranchQtyAfterShortage: adjShortage.movement.afterBranchQty,
      shortage5030Balance: gl.getAccountStatement('5030', orgId).balance
    });
    results.steps.transferAndAdjustment = { trf1, adjShortage };

    // =========================================================================
    // 5. فروق العملة (FX) والإقفال السنوي (3150 -> 3140) ومنع تكرار الإقفال
    // =========================================================================
    // قيد فروق عملة (مثال: ربح فروق عملة 250 على الحساب 1013 -> 4110 دائن)
    const fxGain = gl.postFxRevaluation(
      {
        organization_id: orgId,
        accountCode: '1013',
        fxAmount: 250,
        currency: 'USD',
        reference: 'FX-E2E-001',
        idempotencyKey: 'idem-fx-e2e-001'
      },
      { organization_id: orgId }
    );
    assert(fxGain.ok, 'فشل ترحيل قيد فروق أسعار الصرف', fxGain);
    assert(Math.abs(gl.getAccountStatement('4110', orgId).balance - 250) < 0.01, 'رصيد 4110 يجب أن يساوي 250');

    const preCloseIncome = gl.getIncomeStatement(orgId);
    assert(preCloseIncome.netIncome !== 0, 'يجب أن يكون هناك صافي دخل/خسارة قبل الإقفال السنوي', preCloseIncome);

    // إقفال السنة المالية وترحيل الرصيد من 3150 إلى 3140
    const closing = gl.closeFiscalYear({
      organization_id: orgId,
      fiscalYear,
      transferToRetainedEarnings: true
    });
    assert(closing.ok, 'فشل إقفال السنة المالية', closing);
    assert(
      Math.abs(gl.getAccountStatement('3140', orgId).balance - preCloseIncome.netIncome) < 0.01,
      'رصيد الأرباح المبقاة 3140 بعد الإقفال يجب أن يساوي صافي الدخل المرحّل',
      { retained: gl.getAccountStatement('3140', orgId).balance, netIncome: preCloseIncome.netIncome }
    );
    assert(Math.abs(gl.getAccountStatement('3150', orgId).balance) < 0.01, 'رصيد 3150 يجب أن يكون صفراً بعد الترحيل إلى 3140');

    // التحقق من تصفير الإيرادات والمصروفات بعد الإقفال
    const postCloseIncome = gl.getIncomeStatement(orgId);
    assert(
      Math.abs(postCloseIncome.totalRevenue) < 0.01 && Math.abs(postCloseIncome.totalExpenses) < 0.01,
      'يجب تصفير الإيرادات والمصروفات بعد إقفال السنة المالية',
      postCloseIncome
    );

    // التحقق من منع تكرار إقفال نفس السنة المالية
    const duplicateClose = gl.closeFiscalYear({
      organization_id: orgId,
      fiscalYear,
      transferToRetainedEarnings: true
    });
    assert(!duplicateClose.ok, 'يجب منع تكرار إقفال نفس السنة المالية دون allowReclose', duplicateClose);

    passAssertion('fx_revaluation_and_year_end_closing_idempotency', {
      fxGain4110: 250,
      netIncomeClosed: closing.netIncome,
      retained3140: gl.getAccountStatement('3140', orgId).balance,
      duplicateCloseBlocked: !duplicateClose.ok
    });
    results.steps.fxAndClosing = { fxGain, closing, duplicateClose };

    // =========================================================================
    // 6. التحقق النهائي من توازن ميزان المراجعة والذاكرة العميقة واللوحة
    // =========================================================================
    const trialBalance = gl.getTrialBalance(orgId);
    const balanceSheet = gl.getBalanceSheet(orgId);
    assert(trialBalance.balanced, 'ميزان المراجعة الكلي غير متوازن (Debit !== Credit)', trialBalance);
    assert(
      Math.abs(trialBalance.totalDebit - trialBalance.totalCredit) < 0.01,
      'إجمالي المدين لا يساوي إجمالي الدائن في ميزان المراجعة',
      trialBalance
    );

    if (typeof gl.syncAllLedgerEntriesToMemory === 'function') {
      gl.syncAllLedgerEntriesToMemory(orgId);
    }

    let memoryCheck = { available: false, refreshed: false };
    if (global.GC_MEMORY_UI_PANEL && typeof global.GC_MEMORY_UI_PANEL.refresh === 'function') {
      global.GC_MEMORY_UI_PANEL.refresh();
      memoryCheck = { available: true, refreshed: true };
    }

    passAssertion('trial_balance_and_deep_memory_integrity', {
      totalDebit: trialBalance.totalDebit,
      totalCredit: trialBalance.totalCredit,
      balanced: trialBalance.balanced,
      balanceSheetBalanced: balanceSheet.balanced,
      memoryCheck
    });

    results.trialBalance = {
      balanced: trialBalance.balanced,
      totalDebit: trialBalance.totalDebit,
      totalCredit: trialBalance.totalCredit
    };
    results.balanceSheet = {
      balanced: balanceSheet.balanced,
      totalAssets: balanceSheet.totalAssets,
      totalLiabilities: balanceSheet.totalLiabilities,
      totalEquity: balanceSheet.totalEquity,
      totalLiabilitiesAndEquity: balanceSheet.totalLiabilitiesAndEquity
    };
    results.ok = true;
    results.passedCount = results.assertions.length;
    results.failedCount = 0;

    return results;
  }

  // تسجيل الاختبار تلقائياً داخل حزمة GC_MEMORY_TESTS إذا كانت متاحة
  if (global.GC_MEMORY_TESTS && typeof global.GC_MEMORY_TESTS.register === 'function') {
    global.GC_MEMORY_TESTS.register('full_accounting_inventory_memory_e2e', runFullAccountingInventoryMemoryTest);
  }

  global.GC_ERP_TESTS = {
    runFullAccountingInventoryMemoryTest
  };
})(window);
