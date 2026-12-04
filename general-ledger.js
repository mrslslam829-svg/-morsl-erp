(function (global) {
  'use strict';

  const STORAGE_PREFIX = 'gc_general_ledger_v1__';

  function normalizeOrgId(orgId) {
    if (global.GC_INFRA_SCALING?.normalizeTenantContext) {
      return global.GC_INFRA_SCALING.normalizeTenantContext({ organization_id: orgId }).organization_id || 'default-org';
    }
    const clean = String(orgId || '').trim();
    return clean || 'default-org';
  }

  function getStorageKey(orgId) {
    return `${STORAGE_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(value) {
    const num = Number(value || 0);
    return Math.round((num + Number.EPSILON) * 100) / 100;
  }

  function getCoa() {
    return global.GC_CHART_OF_ACCOUNTS || null;
  }

  function lookupAccount(code) {
    const coa = getCoa();
    if (!coa || typeof coa.getAccount !== 'function') {
      return null;
    }
    return coa.getAccount(code);
  }

  function loadLedgerState(orgId) {
    const cleanOrg = normalizeOrgId(orgId);
    const emptyState = {
      organization_id: cleanOrg,
      entries: [],
      idempotencyIndex: {},
      closedFiscalYears: {},
      updatedAt: null
    };

    try {
      const raw = global.localStorage?.getItem(getStorageKey(cleanOrg));
      if (!raw) return emptyState;
      const parsed = JSON.parse(raw);
      return {
        organization_id: cleanOrg,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        idempotencyIndex: parsed.idempotencyIndex && typeof parsed.idempotencyIndex === 'object' ? parsed.idempotencyIndex : {},
        closedFiscalYears: parsed.closedFiscalYears && typeof parsed.closedFiscalYears === 'object' ? parsed.closedFiscalYears : {},
        updatedAt: parsed.updatedAt || null
      };
    } catch (_) {
      return emptyState;
    }
  }

  function saveLedgerState(orgId, state) {
    const cleanOrg = normalizeOrgId(orgId);
    const payload = {
      organization_id: cleanOrg,
      entries: Array.isArray(state.entries) ? state.entries : [],
      idempotencyIndex: state.idempotencyIndex || {},
      closedFiscalYears: state.closedFiscalYears || {},
      updatedAt: new Date().toISOString()
    };
    try {
      global.localStorage?.setItem(getStorageKey(cleanOrg), JSON.stringify(payload));
    } catch (_) {
      // استمرار العمل في الذاكرة حتى لو تعذر التخزين المحلي
    }
    return payload;
  }

  function resetLedger(orgId) {
    const cleanOrg = normalizeOrgId(orgId);
    const fresh = {
      organization_id: cleanOrg,
      entries: [],
      idempotencyIndex: {},
      closedFiscalYears: {},
      updatedAt: new Date().toISOString()
    };
    saveLedgerState(cleanOrg, fresh);
    return fresh;
  }

  function validatePostingPayload(input = {}) {
    const coa = getCoa();
    if (!coa) {
      return { ok: false, error: 'وحدة شجرة الحسابات GC_CHART_OF_ACCOUNTS غير محمّلة.' };
    }

    const lines = Array.isArray(input.lines) ? input.lines : [];
    const baseCheck = coa.validateJournalEntry(lines);
    if (!baseCheck.ok) {
      return baseCheck;
    }

    let sumDebit = 0;
    let sumCredit = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const acc = lookupAccount(line.accountCode);
      if (!acc) {
        return { ok: false, error: `الحساب غير موجود: ${line.accountCode}` };
      }
      if (acc.isGroup) {
        return {
          ok: false,
          error: `يُمنع الترحيل المباشر على الحساب الرئيسي التجميعي: ${acc.code} (${acc.name})`
        };
      }

      const debit = Number(line.debit);
      const credit = Number(line.credit);

      if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0) {
        return { ok: false, error: `قيم غير رقمية أو سالبة في السطر ${i + 1} (${acc.code}).` };
      }
      if (debit === 0 && credit === 0) {
        return { ok: false, error: `يُمنع ترحيل سطر بمبلغ صفر في الحساب ${acc.code}.` };
      }
      if (debit > 0 && credit > 0) {
        return { ok: false, error: `لا يجوز أن يكون نفس السطر مديناً ودائناً معاً في الحساب ${acc.code}.` };
      }

      sumDebit = roundMoney(sumDebit + debit);
      sumCredit = roundMoney(sumCredit + credit);
    }

    if (sumDebit <= 0 || sumCredit <= 0 || Math.abs(sumDebit - sumCredit) > 0.0001) {
      return {
        ok: false,
        error: `القيد غير متوازن أو صفري: المدين (${sumDebit.toFixed(2)}) والدائن (${sumCredit.toFixed(2)}).`
      };
    }

    return {
      ok: true,
      totalDebit: sumDebit,
      totalCredit: sumCredit
    };
  }

  function linkEntryToDeepMemory(orgId, entry) {
    const links = {
      recordedObservation: false,
      recordedDecision: false,
      causalLinked: false
    };

    try {
      const accountsSummary = entry.lines
        .map((l) => `${l.accountCode}(مد:${roundMoney(l.debit)}/د:${roundMoney(l.credit)})`)
        .join(' | ');

      const ref = entry.reference || entry.id;
      const summaryText = `عملية: ${entry.eventType} | الإجمالي: ${entry.totalDebit.toFixed(2)} | الفرع: ${entry.branch_id} | مركز التكلفة: ${entry.cost_center_id} | ${accountsSummary}`;

      const dm = global.GC_DEEP_MEMORY;
      if (dm) {
        if (typeof dm.recordObservation === 'function') {
          dm.recordObservation({
            organization_id: orgId,
            category: 'accounting_journal',
            title: `قيد محاسبي: ${ref}`,
            summary: summaryText,
            tags: [
              'ledger',
              'journal_entry',
              entry.eventType,
              `branch:${entry.branch_id}`,
              `cost_center:${entry.cost_center_id}`,
              ...entry.lines.map((l) => `acc:${l.accountCode}`)
            ],
            metadata: {
              entryId: entry.id,
              reference: ref,
              eventType: entry.eventType,
              branch_id: entry.branch_id,
              cost_center_id: entry.cost_center_id,
              totalDebit: entry.totalDebit,
              totalCredit: entry.totalCredit,
              accountsSummary
            }
          });
          links.recordedObservation = true;
        }

        if (typeof dm.recordDecision === 'function') {
          dm.recordDecision({
            organization_id: orgId,
            decisionType: entry.eventType,
            title: `قرار ترحيل ${entry.eventType}: ${ref}`,
            rationale: `ترحيل قيد متوازن بقيمة ${entry.totalDebit.toFixed(2)} وفق شجرة الحسابات IFRS`,
            impact: accountsSummary,
            reference: ref,
            metadata: {
              entryId: entry.id,
              reference: ref,
              eventType: entry.eventType,
              branch_id: entry.branch_id,
              cost_center_id: entry.cost_center_id,
              totalDebit: entry.totalDebit
            }
          });
          links.recordedDecision = true;
        }
      }

      const cc = global.GC_CAUSAL_CHAIN;
      if (cc) {
        if (typeof cc.recordLink === 'function') {
          cc.recordLink({
            organization_id: orgId,
            cause: `event:${entry.eventType}:${ref}`,
            effect: `journal:${entry.id}`,
            reason: summaryText,
            metadata: { entryId: entry.id, reference: ref, eventType: entry.eventType }
          });
          links.causalLinked = true;
        } else if (typeof cc.recordCausalLink === 'function') {
          cc.recordCausalLink({
            organization_id: orgId,
            cause: entry.eventType,
            effect: `journal:${ref}`,
            context: summaryText
          });
          links.causalLinked = true;
        }
      }

      if (!links.causalLinked && global.GC_MEMORY_AUTOLINK && typeof global.GC_MEMORY_AUTOLINK.autoLinkEntity === 'function') {
        global.GC_MEMORY_AUTOLINK.autoLinkEntity({
          organization_id: orgId,
          entityType: 'journal_entry',
          entityId: entry.id,
          reference: ref,
          relatedCodes: entry.lines.map((l) => l.accountCode)
        });
        links.causalLinked = true;
      }
    } catch (_) {
      // عدم إيقاف الترحيل المحاسبي إذا لم تكن طبقة الذاكرة متاحة
    }

    return links;
  }

  function postJournalEntry(input = {}) {
    const orgId = normalizeOrgId(input.organization_id || input.orgId);
    const branchId = String(input.branch_id || input.branchId || 'main-branch').trim() || 'main-branch';
    const costCenterId = String(input.cost_center_id || input.costCenterId || 'general-cc').trim() || 'general-cc';
    const idempotencyKey = input.idempotencyKey ? String(input.idempotencyKey).trim() : '';

    const state = loadLedgerState(orgId);

    if (idempotencyKey && state.idempotencyIndex[idempotencyKey]) {
      const existingId = state.idempotencyIndex[idempotencyKey];
      const existingEntry = state.entries.find((e) => e.id === existingId) || null;
      return {
        ok: true,
        duplicate: true,
        organization_id: orgId,
        entry: existingEntry,
        error: null
      };
    }

    const validation = validatePostingPayload(input);
    if (!validation.ok) {
      return {
        ok: false,
        duplicate: false,
        organization_id: orgId,
        entry: null,
        error: validation.error
      };
    }

    const entryId = `JE-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const reference = String(input.reference || entryId).trim();
    const eventType = String(input.eventType || 'manual_journal').trim();
    const postingDate = input.date ? String(input.date) : new Date().toISOString();

    const normalizedLines = input.lines.map((line, idx) => {
      const acc = lookupAccount(line.accountCode);
      return {
        lineNo: idx + 1,
        accountCode: acc.code,
        accountName: acc.name,
        accountType: acc.type,
        normalBalance: acc.normalBalance,
        debit: roundMoney(line.debit),
        credit: roundMoney(line.credit),
        branch_id: String(line.branch_id || branchId).trim() || branchId,
        cost_center_id: String(line.cost_center_id || costCenterId).trim() || costCenterId,
        itemCode: line.itemCode ? String(line.itemCode).trim() : null,
        memo: String(line.memo || input.memo || '').trim()
      };
    });

    const entry = {
      id: entryId,
      reference,
      eventType,
      date: postingDate,
      organization_id: orgId,
      branch_id: branchId,
      cost_center_id: costCenterId,
      idempotencyKey: idempotencyKey || null,
      totalDebit: validation.totalDebit,
      totalCredit: validation.totalCredit,
      lines: normalizedLines
    };

    state.entries.push(entry);
    if (idempotencyKey) {
      state.idempotencyIndex[idempotencyKey] = entry.id;
    }
    saveLedgerState(orgId, state);

    const memoryLinks = linkEntryToDeepMemory(orgId, entry);

    return {
      ok: true,
      duplicate: false,
      organization_id: orgId,
      entry,
      memoryLinks,
      error: null
    };
  }

  function postEvent(eventType, payload = {}, meta = {}) {
    const coa = getCoa();
    if (!coa || typeof coa.buildJournalLinesForEvent !== 'function') {
      return { ok: false, error: 'دالة توليد القيود buildJournalLinesForEvent غير متوفرة.' };
    }

    const built = coa.buildJournalLinesForEvent(eventType, payload);
    if (!built.ok) {
      return { ok: false, error: built.error, built };
    }

    const enrichedLines = built.lines.map((l) => ({
      ...l,
      itemCode: payload.itemCode || l.itemCode || null,
      branch_id: payload.branch_id || meta.branch_id || 'main-branch',
      cost_center_id: payload.cost_center_id || meta.cost_center_id || 'general-cc'
    }));

    return postJournalEntry({
      organization_id: meta.organization_id || payload.organization_id || 'default-org',
      branch_id: payload.branch_id || meta.branch_id || 'main-branch',
      cost_center_id: payload.cost_center_id || meta.cost_center_id || 'general-cc',
      reference: payload.reference || meta.reference || `${eventType}-${Date.now()}`,
      eventType,
      date: payload.date || meta.date,
      memo: payload.memo || meta.memo || '',
      idempotencyKey: payload.idempotencyKey || meta.idempotencyKey || '',
      lines: enrichedLines
    });
  }

  /**
   * معالجة فروق أسعار الصرف (FX Gain 4110 / FX Loss 5220)
   * يدعم حالتين:
   * 1) تمرير fxAmount مباشرة (موجب = ربح فروق عملة، سالب = خسارة فروق عملة)
   * 2) حساب الفرق من foreignAmount و bookedRate و currentRate و exposureSide ('asset' أو 'liability')
   */
  function postFxRevaluation(payload = {}, meta = {}) {
    const orgId = normalizeOrgId(meta.organization_id || payload.organization_id || 'default-org');
    const targetAccountCode = String(payload.accountCode || '1013').trim(); // مثلاً 1013 البنك أو 1021 العميل أو 2111 المورد
    const targetAcc = lookupAccount(targetAccountCode);
    if (!targetAcc || targetAcc.isGroup) {
      return { ok: false, error: `الحساب المستهدف لفروق العملة غير صالح: ${targetAccountCode}` };
    }

    let signedFx = 0;

    if (typeof payload.fxAmount === 'number' && Number.isFinite(payload.fxAmount)) {
      signedFx = roundMoney(payload.fxAmount);
    } else {
      const foreignAmount = Number(payload.foreignAmount || 0);
      const bookedRate = Number(payload.bookedRate || 0);
      const currentRate = Number(payload.currentRate || 0);
      if (foreignAmount <= 0 || bookedRate <= 0 || currentRate <= 0) {
        return {
          ok: false,
          error: 'يجب تحديد fxAmount أو قيم صالحة لـ foreignAmount و bookedRate و currentRate.'
        };
      }
      const bookedBase = roundMoney(foreignAmount * bookedRate);
      const currentBase = roundMoney(foreignAmount * currentRate);
      const rawDiff = roundMoney(currentBase - bookedBase);
      const exposureSide = payload.exposureSide || (targetAcc.normalBalance === 'credit' ? 'liability' : 'asset');
      signedFx = exposureSide === 'liability' ? roundMoney(-rawDiff) : rawDiff;
    }

    if (Math.abs(signedFx) < 0.0001) {
      return {
        ok: true,
        noDifference: true,
        fxAmount: 0,
        message: 'لا توجد فروق أسعار عملة للترحيل.'
      };
    }

    const lines = [];
    if (signedFx > 0) {
      // ربح فروق عملة (FX Gain -> 4110 دائن، وزيادة أصل مدين أو تخفيض التزام مدين)
      const gainAmount = roundMoney(signedFx);
      lines.push({
        accountCode: targetAccountCode,
        debit: gainAmount,
        credit: 0,
        memo: `تعديل رصيد لحساب ${targetAccountCode} نتيجة ربح فروق عملة`
      });
      lines.push({
        accountCode: '4110',
        debit: 0,
        credit: gainAmount,
        memo: 'أرباح فروق أسعار الصرف (FX Gain)'
      });
    } else {
      // خسارة فروق عملة (FX Loss -> 5220 مدين، وتخفيض أصل دائن أو زيادة التزام دائن)
      const lossAmount = roundMoney(Math.abs(signedFx));
      lines.push({
        accountCode: '5220',
        debit: lossAmount,
        credit: 0,
        memo: 'خسائر فروق أسعار الصرف (FX Loss)'
      });
      lines.push({
        accountCode: targetAccountCode,
        debit: 0,
        credit: lossAmount,
        memo: `تعديل رصيد لحساب ${targetAccountCode} نتيجة خسارة فروق عملة`
      });
    }

    return postJournalEntry({
      organization_id: orgId,
      branch_id: payload.branch_id || meta.branch_id || 'main-branch',
      cost_center_id: payload.cost_center_id || meta.cost_center_id || 'general-cc',
      reference: payload.reference || meta.reference || `FX-REV-${Date.now()}`,
      eventType: signedFx > 0 ? 'fx_gain_revaluation' : 'fx_loss_revaluation',
      date: payload.date || meta.date,
      memo: payload.memo || `إعادة تقييم فروق عملة (${payload.currency || 'FX'})`,
      idempotencyKey: payload.idempotencyKey || meta.idempotencyKey || '',
      lines
    });
  }

  /**
   * إقفال السنة المالية وتصفير الإيرادات والمصروفات في حساب أرباح/خسائر العام (3150)
   * ثم ترحيل الرصيد الصافي إلى الأرباح المبقاة (3140) إذا طُلب ذلك
   */
  function closeFiscalYear(options = {}) {
    const orgId = normalizeOrgId(options.organization_id || options.orgId || 'default-org');
    const fiscalYear = String(options.fiscalYear || new Date().getFullYear()).trim();
    const transferToRetainedEarnings = options.transferToRetainedEarnings !== false;
    const allowReclose = Boolean(options.allowReclose);

    const state = loadLedgerState(orgId);
    if (!allowReclose && state.closedFiscalYears && state.closedFiscalYears[fiscalYear]) {
      return {
        ok: false,
        error: `السنة المالية ${fiscalYear} مقفلة مسبقاً. استخدم allowReclose: true فقط عند الحاجة لإعادة الإقفال.`
      };
    }

    const tb = getTrialBalance(orgId, {
      branch_id: options.branch_id,
      cost_center_id: options.cost_center_id
    });

    const closingLines = [];
    let totalRevenueClosed = 0;
    let totalExpenseClosed = 0;

    for (const row of tb.rows) {
      if (row.accountType === 'revenue' && Math.abs(row.balance) > 0.0001) {
        // الإيرادات العادية (دائنة) تقفل بجعلها مدينة، والحسابات المقابلة (مدينة) تقفل بجعلها دائنة
        if (row.normalBalance === 'credit') {
          if (row.balance > 0) {
            closingLines.push({
              accountCode: row.accountCode,
              debit: roundMoney(row.balance),
              credit: 0,
              memo: `إقفال إيراد ${row.accountCode} للسنة ${fiscalYear}`
            });
            totalRevenueClosed = roundMoney(totalRevenueClosed + row.balance);
          } else {
            closingLines.push({
              accountCode: row.accountCode,
              debit: 0,
              credit: roundMoney(Math.abs(row.balance)),
              memo: `عكس رصيد مدين في إيراد ${row.accountCode} للسنة ${fiscalYear}`
            });
            totalRevenueClosed = roundMoney(totalRevenueClosed + row.balance);
          }
        } else if (row.balance > 0) {
          closingLines.push({
            accountCode: row.accountCode,
            debit: 0,
            credit: roundMoney(row.balance),
            memo: `إقفال حساب إيراد مقابل ${row.accountCode} للسنة ${fiscalYear}`
          });
          totalRevenueClosed = roundMoney(totalRevenueClosed - row.balance);
        }
      }

      if (row.accountType === 'expense' && Math.abs(row.balance) > 0.0001) {
        // المصروفات العادية (مدينة) تقفل بجعلها دائنة، والحسابات المقابلة الدائنة (مثل 5040) تقفل بجعلها مدينة
        if (row.normalBalance === 'debit') {
          if (row.balance > 0) {
            closingLines.push({
              accountCode: row.accountCode,
              debit: 0,
              credit: roundMoney(row.balance),
              memo: `إقفال مصروف ${row.accountCode} للسنة ${fiscalYear}`
            });
            totalExpenseClosed = roundMoney(totalExpenseClosed + row.balance);
          } else {
            closingLines.push({
              accountCode: row.accountCode,
              debit: roundMoney(Math.abs(row.balance)),
              credit: 0,
              memo: `عكس رصيد دائن في مصروف ${row.accountCode} للسنة ${fiscalYear}`
            });
            totalExpenseClosed = roundMoney(totalExpenseClosed + row.balance);
          }
        } else if (row.balance > 0) {
          closingLines.push({
            accountCode: row.accountCode,
            debit: roundMoney(row.balance),
            credit: 0,
            memo: `إقفال حساب مصروف مقابل ${row.accountCode} للسنة ${fiscalYear}`
          });
          totalExpenseClosed = roundMoney(totalExpenseClosed - row.balance);
        }
      }
    }

    const netIncome = roundMoney(totalRevenueClosed - totalExpenseClosed);

    if (closingLines.length === 0 || Math.abs(netIncome) < 0.0001) {
      return {
        ok: false,
        error: 'لا توجد أرصدة إيرادات أو مصروفات قابلة للإقفال في الفترة الحالية.'
      };
    }

    // موازنة قيد الإقفال عبر حساب 3150 (أرباح أو خسائر العام الحالي)
    if (netIncome > 0) {
      closingLines.push({
        accountCode: '3150',
        debit: 0,
        credit: netIncome,
        memo: `صافي ربح السنة المالية ${fiscalYear} إلى حساب 3150`
      });
    } else {
      closingLines.push({
        accountCode: '3150',
        debit: roundMoney(Math.abs(netIncome)),
        credit: 0,
        memo: `صافي خسارة السنة المالية ${fiscalYear} إلى حساب 3150`
      });
    }

    const closePosting = postJournalEntry({
      organization_id: orgId,
      branch_id: options.branch_id || 'main-branch',
      cost_center_id: options.cost_center_id || 'general-cc',
      reference: options.reference || `FY-CLOSE-${fiscalYear}`,
      eventType: 'year_end_closing',
      date: options.date || new Date().toISOString(),
      memo: `إقفال السنة المالية ${fiscalYear} وتصفير الإيرادات والمصروفات في 3150`,
      idempotencyKey: options.idempotencyKey || `fy-close-${orgId}-${fiscalYear}`,
      lines: closingLines
    });

    if (!closePosting.ok) {
      return closePosting;
    }

    let retainedTransferPosting = null;
    if (transferToRetainedEarnings) {
      const current3150Balance = getAccountStatement('3150', orgId).balance;
      if (Math.abs(current3150Balance) > 0.0001) {
        const transferLines = current3150Balance > 0
          ? [
              {
                accountCode: '3150',
                debit: roundMoney(current3150Balance),
                credit: 0,
                memo: `ترحيل أرباح العام ${fiscalYear} من 3150 إلى الأرباح المبقاة 3140`
              },
              {
                accountCode: '3140',
                debit: 0,
                credit: roundMoney(current3150Balance),
                memo: `إضافة أرباح السنة ${fiscalYear} إلى الأرباح المبقاة 3140`
              }
            ]
          : [
              {
                accountCode: '3140',
                debit: roundMoney(Math.abs(current3150Balance)),
                credit: 0,
                memo: `خصم خسائر السنة ${fiscalYear} من الأرباح المبقاة 3140`
              },
              {
                accountCode: '3150',
                debit: 0,
                credit: roundMoney(Math.abs(current3150Balance)),
                memo: `تصفية خسائر العام ${fiscalYear} من 3150 إلى 3140`
              }
            ];

        retainedTransferPosting = postJournalEntry({
          organization_id: orgId,
          branch_id: options.branch_id || 'main-branch',
          cost_center_id: options.cost_center_id || 'general-cc',
          reference: options.retainedReference || `RE-TRANSFER-${fiscalYear}`,
          eventType: 'retained_earnings_transfer',
          date: options.date || new Date().toISOString(),
          memo: `ترحيل نتيجة السنة ${fiscalYear} إلى الأرباح المبقاة (3140)`,
          idempotencyKey: options.retainedIdempotencyKey || `re-transfer-${orgId}-${fiscalYear}`,
          lines: transferLines
        });
      }
    }

    const updatedState = loadLedgerState(orgId);
    updatedState.closedFiscalYears[fiscalYear] = {
      fiscalYear,
      closedAt: new Date().toISOString(),
      closingEntryId: closePosting.entry.id,
      retainedTransferEntryId: retainedTransferPosting?.entry?.id || null,
      totalRevenueClosed,
      totalExpenseClosed,
      netIncome
    };
    saveLedgerState(orgId, updatedState);

    return {
      ok: true,
      organization_id: orgId,
      fiscalYear,
      totalRevenueClosed,
      totalExpenseClosed,
      netIncome,
      closingEntry: closePosting.entry,
      retainedTransferEntry: retainedTransferPosting?.entry || null,
      postCloseIncomeStatement: getIncomeStatement(orgId),
      postCloseBalanceSheet: getBalanceSheet(orgId)
    };
  }

  /**
   * مزامنة كافة القيود المرحلة في المنشأة مع طبقات الذاكرة العميقة والسلاسل السببية
   * لتحديث العدادات والسجلات في لوحة الذاكرة
   */
  function syncAllLedgerEntriesToMemory(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const state = loadLedgerState(cleanOrg);
    let syncedCount = 0;

    for (const entry of state.entries) {
      linkEntryToDeepMemory(cleanOrg, entry);
      syncedCount += 1;
    }

    try {
      if (global.GC_MEMORY_UI_PANEL && typeof global.GC_MEMORY_UI_PANEL.refresh === 'function') {
        global.GC_MEMORY_UI_PANEL.refresh();
      }
    } catch (_) {
      // تجاهل إذا لم تكن اللوحة قد رُسمت بعد
    }

    return {
      ok: true,
      organization_id: cleanOrg,
      syncedCount
    };
  }

  function computeSignedBalance(normalBalance, totalDebit, totalCredit) {
    const d = roundMoney(totalDebit);
    const c = roundMoney(totalCredit);
    return normalBalance === 'credit' ? roundMoney(c - d) : roundMoney(d - c);
  }

  function filterLines(orgId, options = {}) {
    const state = loadLedgerState(orgId);
    const branchFilter = options.branch_id ? String(options.branch_id).trim() : '';
    const costCenterFilter = options.cost_center_id ? String(options.cost_center_id).trim() : '';
    const itemCodeFilter = options.itemCode ? String(options.itemCode).trim() : '';

    const rows = [];
    for (const entry of state.entries) {
      for (const line of entry.lines) {
        const lineBranch = line.branch_id || entry.branch_id;
        const lineCostCenter = line.cost_center_id || entry.cost_center_id;

        if (branchFilter && lineBranch !== branchFilter) continue;
        if (costCenterFilter && lineCostCenter !== costCenterFilter) continue;
        if (itemCodeFilter && line.itemCode !== itemCodeFilter) continue;

        rows.push({
          entryId: entry.id,
          reference: entry.reference,
          eventType: entry.eventType,
          date: entry.date,
          organization_id: entry.organization_id,
          branch_id: lineBranch,
          cost_center_id: lineCostCenter,
          itemCode: line.itemCode || null,
          accountCode: line.accountCode,
          accountName: line.accountName,
          accountType: line.accountType,
          normalBalance: line.normalBalance,
          debit: line.debit,
          credit: line.credit,
          memo: line.memo
        });
      }
    }
    return rows;
  }

  function getAccountStatement(accountOrItemCode, orgId, options = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const target = String(accountOrItemCode || '').trim();
    const acc = lookupAccount(target);
    const allRows = filterLines(cleanOrg, options);

    const matchingRows = acc
      ? allRows.filter((r) => r.accountCode === acc.code)
      : allRows.filter((r) => r.itemCode === target);

    const normalBalance = acc ? acc.normalBalance : 'debit';
    let runningBalance = 0;
    let totalDebit = 0;
    let totalCredit = 0;

    const movements = matchingRows.map((row) => {
      totalDebit = roundMoney(totalDebit + row.debit);
      totalCredit = roundMoney(totalCredit + row.credit);
      const delta = normalBalance === 'credit' ? roundMoney(row.credit - row.debit) : roundMoney(row.debit - row.credit);
      runningBalance = roundMoney(runningBalance + delta);
      return {
        ...row,
        runningBalance
      };
    });

    return {
      ok: true,
      organization_id: cleanOrg,
      query: target,
      account: acc || null,
      normalBalance,
      totalDebit,
      totalCredit,
      balance: runningBalance,
      movements
    };
  }

  function getTrialBalance(orgId, options = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const coa = getCoa();
    const allRows = filterLines(cleanOrg, options);

    const totalsByCode = new Map();
    for (const row of allRows) {
      const current = totalsByCode.get(row.accountCode) || { debit: 0, credit: 0 };
      current.debit = roundMoney(current.debit + row.debit);
      current.credit = roundMoney(current.credit + row.credit);
      totalsByCode.set(row.accountCode, current);
    }

    const accountsList = coa && Array.isArray(coa.ACCOUNTS)
      ? coa.ACCOUNTS.filter((a) => !a.isGroup)
      : [...totalsByCode.keys()].map((code) => ({
          code,
          name: code,
          type: 'asset',
          normalBalance: 'debit'
        }));

    let sumDebit = 0;
    let sumCredit = 0;

    const rows = accountsList.map((acc) => {
      const t = totalsByCode.get(acc.code) || { debit: 0, credit: 0 };
      const net = computeSignedBalance(acc.normalBalance, t.debit, t.credit);
      sumDebit = roundMoney(sumDebit + t.debit);
      sumCredit = roundMoney(sumCredit + t.credit);
      return {
        accountCode: acc.code,
        accountName: acc.name,
        accountType: acc.type,
        normalBalance: acc.normalBalance,
        debit: t.debit,
        credit: t.credit,
        balance: net
      };
    });

    return {
      ok: true,
      organization_id: cleanOrg,
      balanced: Math.abs(sumDebit - sumCredit) <= 0.0001,
      totalDebit: sumDebit,
      totalCredit: sumCredit,
      rows
    };
  }

  function getIncomeStatement(orgId, options = {}) {
    const tb = getTrialBalance(orgId, options);
    const revenueRows = tb.rows.filter((r) => r.accountType === 'revenue');
    const expenseRows = tb.rows.filter((r) => r.accountType === 'expense');

    const totalRevenue = roundMoney(
      revenueRows.reduce((acc, r) => acc + (r.normalBalance === 'credit' ? r.balance : -r.balance), 0)
    );

    const totalExpenses = roundMoney(
      expenseRows.reduce((acc, r) => acc + (r.normalBalance === 'debit' ? r.balance : -r.balance), 0)
    );

    const netIncome = roundMoney(totalRevenue - totalExpenses);

    return {
      ok: true,
      organization_id: tb.organization_id,
      totalRevenue,
      totalExpenses,
      netIncome,
      status: netIncome >= 0 ? 'net_profit' : 'net_loss',
      revenues: revenueRows,
      expenses: expenseRows
    };
  }

  function getBalanceSheet(orgId, options = {}) {
    const tb = getTrialBalance(orgId, options);
    const income = getIncomeStatement(orgId, options);

    const assetRows = tb.rows.filter((r) => r.accountType === 'asset');
    const liabilityRows = tb.rows.filter((r) => r.accountType === 'liability');
    const equityRows = tb.rows.filter((r) => r.accountType === 'equity');

    const totalAssets = roundMoney(
      assetRows.reduce((acc, r) => acc + (r.normalBalance === 'debit' ? r.balance : -r.balance), 0)
    );

    const totalLiabilities = roundMoney(
      liabilityRows.reduce((acc, r) => acc + (r.normalBalance === 'credit' ? r.balance : -r.balance), 0)
    );

    const baseEquity = roundMoney(
      equityRows.reduce((acc, r) => acc + (r.normalBalance === 'credit' ? r.balance : -r.balance), 0)
    );

    const totalEquity = roundMoney(baseEquity + income.netIncome);
    const liabilitiesAndEquity = roundMoney(totalLiabilities + totalEquity);

    return {
      ok: true,
      organization_id: tb.organization_id,
      totalAssets,
      totalLiabilities,
      baseEquity,
      currentPeriodNetIncome: income.netIncome,
      totalEquity,
      totalLiabilitiesAndEquity: liabilitiesAndEquity,
      balanced: Math.abs(totalAssets - liabilitiesAndEquity) <= 0.0001,
      assets: assetRows,
      liabilities: liabilityRows,
      equity: equityRows
    };
  }

  function runPracticalScenarioTest(orgId = 'default-org', options = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    if (options.resetBefore !== false) {
      resetLedger(cleanOrg);
    }

    const branch_id = options.branch_id || 'branch-01';
    const cost_center_id = options.cost_center_id || 'cc-sales-ops';
    const itemCode = options.itemCode || 'SKU-GOLD-100';

    const steps = [];

    steps.push({
      step: '1_sale_invoice',
      result: postEvent(
        'sale_invoice',
        {
          reference: 'INV-SALE-1001',
          netAmount: 1000,
          vatAmount: 150,
          cogsAmount: 600,
          isCash: false,
          itemCode,
          idempotencyKey: 'idem-sale-1001'
        },
        { organization_id: cleanOrg, branch_id, cost_center_id }
      )
    });

    steps.push({
      step: '2_purchase_invoice',
      result: postEvent(
        'purchase_invoice',
        {
          reference: 'INV-PUR-2001',
          netAmount: 2000,
          vatAmount: 300,
          isCash: false,
          itemCode,
          idempotencyKey: 'idem-pur-2001'
        },
        { organization_id: cleanOrg, branch_id, cost_center_id }
      )
    });

    steps.push({
      step: '3_customer_receipt',
      result: postEvent(
        'customer_receipt',
        {
          reference: 'RCV-3001',
          amount: 500,
          methodAccount: '1011',
          idempotencyKey: 'idem-rcv-3001'
        },
        { organization_id: cleanOrg, branch_id, cost_center_id }
      )
    });

    steps.push({
      step: '4_vendor_payment',
      result: postEvent(
        'vendor_payment',
        {
          reference: 'PAY-4001',
          amount: 800,
          methodAccount: '1011',
          vendorAccount: '2111',
          idempotencyKey: 'idem-pay-4001'
        },
        { organization_id: cleanOrg, branch_id, cost_center_id }
      )
    });

    steps.push({
      step: '5_payroll_disbursement',
      result: postEvent(
        'payroll_disbursement',
        {
          reference: 'SAL-5001',
          amount: 1200,
          creditAccount: '1013',
          idempotencyKey: 'idem-sal-5001'
        },
        { organization_id: cleanOrg, branch_id, cost_center_id }
      )
    });

    // قيد فروق أسعار الصرف (مثال ربح فروق عملة على البنك 1013)
    steps.push({
      step: '6_fx_gain_revaluation',
      result: postFxRevaluation(
        {
          reference: 'FX-6001',
          accountCode: '1013',
          fxAmount: 100,
          currency: 'USD',
          idempotencyKey: 'idem-fx-6001'
        },
        { organization_id: cleanOrg, branch_id, cost_center_id }
      )
    });

    const duplicateCheck = postEvent(
      'sale_invoice',
      {
        reference: 'INV-SALE-1001',
        netAmount: 1000,
        vatAmount: 150,
        cogsAmount: 600,
        isCash: false,
        idempotencyKey: 'idem-sale-1001'
      },
      { organization_id: cleanOrg, branch_id, cost_center_id }
    );

    const trialBalance = getTrialBalance(cleanOrg);
    const incomeStatement = getIncomeStatement(cleanOrg);
    const balanceSheet = getBalanceSheet(cleanOrg);

    const keyBalances = {
      cash_1011: getAccountStatement('1011', cleanOrg).balance,
      bank_1013: getAccountStatement('1013', cleanOrg).balance,
      receivables_1021: getAccountStatement('1021', cleanOrg).balance,
      inventory_1031: getAccountStatement('1031', cleanOrg).balance,
      vatInput_1041: getAccountStatement('1041', cleanOrg).balance,
      payables_2111: getAccountStatement('2111', cleanOrg).balance,
      vatOutput_2151: getAccountStatement('2151', cleanOrg).balance,
      retainedEarnings_3140: getAccountStatement('3140', cleanOrg).balance,
      currentEarnings_3150: getAccountStatement('3150', cleanOrg).balance,
      sales_4011: getAccountStatement('4011', cleanOrg).balance,
      fxGain_4110: getAccountStatement('4110', cleanOrg).balance,
      cogs_5010: getAccountStatement('5010', cleanOrg).balance,
      payroll_5110: getAccountStatement('5110', cleanOrg).balance,
      fxLoss_5220: getAccountStatement('5220', cleanOrg).balance,
      itemStatement: getAccountStatement(itemCode, cleanOrg)
    };

    return {
      ok: steps.every((s) => s.result.ok) && Boolean(duplicateCheck.duplicate),
      organization_id: cleanOrg,
      steps,
      duplicateBlocked: Boolean(duplicateCheck.duplicate),
      keyBalances,
      trialBalanceSummary: {
        balanced: trialBalance.balanced,
        totalDebit: trialBalance.totalDebit,
        totalCredit: trialBalance.totalCredit
      },
      incomeStatement: {
        totalRevenue: incomeStatement.totalRevenue,
        totalExpenses: incomeStatement.totalExpenses,
        netIncome: incomeStatement.netIncome,
        status: incomeStatement.status
      },
      balanceSheet: {
        totalAssets: balanceSheet.totalAssets,
        totalLiabilities: balanceSheet.totalLiabilities,
        totalEquity: balanceSheet.totalEquity,
        totalLiabilitiesAndEquity: balanceSheet.totalLiabilitiesAndEquity,
        balanced: balanceSheet.balanced
      }
    };
  }

  global.GC_GENERAL_LEDGER = {
    STORAGE_PREFIX,
    normalizeOrgId,
    loadLedgerState,
    resetLedger,
    validatePostingPayload,
    postJournalEntry,
    postEvent,
    postFxRevaluation,
    closeFiscalYear,
    syncAllLedgerEntriesToMemory,
    getAccountStatement,
    getTrialBalance,
    getIncomeStatement,
    getBalanceSheet,
    runPracticalScenarioTest
  };
})(window);
