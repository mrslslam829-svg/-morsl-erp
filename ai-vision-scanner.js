(function (global) {
  'use strict';

  const CONFIG_PREFIX = 'gc_ai_vision_cfg_v1__';

  function normalizeOrgId(orgId) {
    if (global.GC_INFRA_SCALING?.normalizeTenantContext) {
      return (
        global.GC_INFRA_SCALING.normalizeTenantContext({ organization_id: orgId }).organization_id ||
        'default-org'
      );
    }
    const clean = String(orgId || '').trim();
    return clean || 'default-org';
  }

  function getConfigKey(orgId) {
    return `${CONFIG_PREFIX}${normalizeOrgId(orgId)}`;
  }

  function roundMoney(v) {
    const n = Number(v || 0);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function loadAiConfig(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const defaults = {
      provider: 'gemini', // 'gemini' | 'openai'
      apiKey: '',
      geminiModel: 'gemini-2.5-flash',
      openaiModel: 'gpt-4o-mini',
      language: 'ar-SA'
    };
    try {
      const raw = global.localStorage?.getItem(getConfigKey(cleanOrg));
      if (!raw) return defaults;
      return { ...defaults, ...(JSON.parse(raw) || {}) };
    } catch (_) {
      return defaults;
    }
  }

  function configureAiProvider(orgId = 'default-org', patch = {}) {
    const cleanOrg = normalizeOrgId(orgId);
    const next = {
      ...loadAiConfig(cleanOrg),
      ...(patch || {})
    };
    try {
      global.localStorage?.setItem(getConfigKey(cleanOrg), JSON.stringify(next));
    } catch (_) {
      // تجاهل خطأ التخزين
    }
    return next;
  }

  function attachToMemoryAndCausalChain(orgId, payload = {}) {
    const links = { observed: false, decisionRecorded: false, causalLinked: false };
    try {
      const ref = payload.reference || `AI-${Date.now()}`;
      const summary = payload.summary || 'عملية ذكاء اصطناعي / رؤية بصرية';
      const dm = global.GC_DEEP_MEMORY;

      if (dm && typeof dm.recordObservation === 'function') {
        dm.recordObservation({
          organization_id: orgId,
          category: payload.category || 'ai_vision_copilot',
          title: payload.title || `حدث ذكاء اصطناعي: ${ref}`,
          summary,
          tags: ['ai', 'vision', 'copilot', ...(payload.tags || [])],
          metadata: payload.metadata || {}
        });
        links.observed = true;
      }

      if (payload.recordDecision && dm && typeof dm.recordDecision === 'function') {
        dm.recordDecision({
          organization_id: orgId,
          decisionType: payload.decisionType || 'ai_action',
          title: payload.decisionTitle || `تنفيذ ذكي: ${ref}`,
          rationale: payload.rationale || summary,
          impact: payload.impact || summary,
          reference: ref,
          metadata: payload.metadata || {}
        });
        links.decisionRecorded = true;
      }

      const cc = global.GC_CAUSAL_CHAIN;
      if (cc) {
        if (typeof cc.recordLink === 'function') {
          cc.recordLink({
            organization_id: orgId,
            cause: payload.cause || `ai_input:${ref}`,
            effect: payload.effect || `erp_state:${ref}`,
            reason: summary,
            metadata: payload.metadata || {}
          });
          links.causalLinked = true;
        } else if (typeof cc.recordCausalLink === 'function') {
          cc.recordCausalLink({
            organization_id: orgId,
            cause: payload.cause || ref,
            effect: payload.effect || 'erp_update',
            context: summary
          });
          links.causalLinked = true;
        }
      }
    } catch (_) {
      // عدم إيقاف العملية إذا لم تتوفر طبقة الذاكرة
    }
    return links;
  }

  // ===========================================================================
  // 1. قارئ الباركود السريع بالكاميرا (Camera Barcode Scanner)
  // ===========================================================================
  function createBarcodeScannerController(options = {}) {
    let stream = null;
    let scanTimer = null;

    async function startCamera(videoElement, onDetected, scanOptions = {}) {
      const targetOrg = normalizeOrgId(scanOptions.organization_id || 'default-org');
      const contextMode = scanOptions.context || 'pos'; // 'pos' | 'sale' | 'purchase' | 'stocktake'
      const intervalMs = Number(scanOptions.intervalMs || 450);

      if (!global.navigator?.mediaDevices?.getUserMedia) {
        return {
          ok: false,
          error: 'الكاميرا غير مدعومة في هذا المتصفح؛ يمكنك استخدام submitManualBarcode للمسح اليدوي.'
        };
      }

      try {
        stream = await global.navigator.mediaDevices.getUserMedia({
          video: { facingMode: scanOptions.facingMode || 'environment' },
          audio: false
        });

        if (videoElement) {
          videoElement.srcObject = stream;
          if (typeof videoElement.play === 'function') {
            await videoElement.play();
          }
        }

        const hasDetector = typeof global.BarcodeDetector === 'function';
        const detector = hasDetector
          ? new global.BarcodeDetector({
              formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'qr_code', 'upc_a', 'upc_e']
            })
          : null;

        if (detector && videoElement) {
          scanTimer = global.setInterval(async () => {
            try {
              if (!stream || videoElement.readyState < 2) return;
              const barcodes = await detector.detect(videoElement);
              if (Array.isArray(barcodes) && barcodes.length > 0) {
                const rawValue = String(barcodes[0].rawValue || '').trim();
                if (rawValue) {
                  const actionResult = applyScannedBarcode(rawValue, {
                    ...scanOptions,
                    organization_id: targetOrg,
                    context: contextMode
                  });
                  if (typeof onDetected === 'function') {
                    onDetected(actionResult);
                  }
                }
              }
            } catch (_) {
              // تجاهل أخطاء الإطار الفردي أثناء المسح المستمر
            }
          }, intervalMs);
        }

        return {
          ok: true,
          cameraActive: true,
          nativeBarcodeDetector: hasDetector,
          context: contextMode,
          organization_id: targetOrg
        };
      } catch (err) {
        return {
          ok: false,
          error: `تعذر تشغيل الكاميرا: ${err?.message || String(err)}`
        };
      }
    }

    function stopCamera(videoElement = null) {
      if (scanTimer) {
        global.clearInterval(scanTimer);
        scanTimer = null;
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        stream = null;
      }
      if (videoElement) {
        videoElement.srcObject = null;
      }
      return { ok: true, cameraActive: false };
    }

    function applyScannedBarcode(barcodeValue, scanOptions = {}) {
      const orgId = normalizeOrgId(scanOptions.organization_id || 'default-org');
      const barcode = String(barcodeValue || '').trim();
      if (!barcode) {
        return { ok: false, error: 'قيمة الباركود فارغة.' };
      }

      const context = String(scanOptions.context || 'pos').trim();
      const qty = Number(scanOptions.qty || 1);
      const branchId = String(scanOptions.branch_id || 'main-branch').trim() || 'main-branch';
      const inv = global.GC_INVENTORY_WAC;
      const invState = inv && typeof inv.loadInventoryState === 'function' ? inv.loadInventoryState(orgId) : { items: {} };

      // البحث عن صنف مطابق بالباركود أو الرمز
      const matchedItem =
        Object.values(invState.items || {}).find(
          (it) =>
            String(it.barcode || '').trim() === barcode ||
            String(it.itemCode || '').trim().toLowerCase() === barcode.toLowerCase()
        ) || null;

      const resolvedItemCode = matchedItem ? matchedItem.itemCode : scanOptions.itemCode || barcode;
      let execution = null;

      if (inv) {
        if (context === 'sale' || context === 'pos') {
          if (scanOptions.autoPost && matchedItem) {
            execution = inv.recordSaleIssue(
              {
                organization_id: orgId,
                branch_id: branchId,
                itemCode: matchedItem.itemCode,
                unit: scanOptions.unit || matchedItem.baseUnit,
                qty,
                netAmount: roundMoney(qty * Number(scanOptions.unitPrice || matchedItem.wac || 0)),
                vatAmount: roundMoney(scanOptions.vatAmount || 0),
                isCash: context === 'pos' ? true : Boolean(scanOptions.isCash),
                reference: scanOptions.reference || `POS-BC-${Date.now()}`
              },
              { organization_id: orgId }
            );
          }
        } else if (context === 'purchase') {
          if (scanOptions.autoPost) {
            execution = inv.recordPurchaseReceipt(
              {
                organization_id: orgId,
                branch_id: branchId,
                itemCode: resolvedItemCode,
                name: scanOptions.itemName || matchedItem?.name || resolvedItemCode,
                unit: scanOptions.unit || matchedItem?.baseUnit || 'piece',
                qty,
                netAmount: roundMoney(scanOptions.netAmount || qty * Number(scanOptions.unitCost || matchedItem?.wac || 10)),
                vatAmount: roundMoney(scanOptions.vatAmount || 0),
                reference: scanOptions.reference || `PUR-BC-${Date.now()}`
              },
              { organization_id: orgId }
            );
          }
        } else if (context === 'stocktake' && typeof scanOptions.countedQty === 'number') {
          execution = inv.recordStockAdjustment(
            {
              organization_id: orgId,
              branch_id: branchId,
              itemCode: resolvedItemCode,
              unit: scanOptions.unit || matchedItem?.baseUnit || 'piece',
              countedQty: scanOptions.countedQty,
              reference: scanOptions.reference || `STK-BC-${Date.now()}`
            },
            { organization_id: orgId }
          );
        }
      }

      const memoryLinks = attachToMemoryAndCausalChain(orgId, {
        category: 'barcode_scanner',
        title: `مسح باركود (${context}): ${barcode}`,
        summary: `باركود=${barcode} | الصنف=${resolvedItemCode} | الكمية=${qty} | الفرع=${branchId}`,
        tags: ['barcode', context, `item:${resolvedItemCode}`],
        recordDecision: Boolean(execution?.ok),
        decisionType: `barcode_${context}`,
        cause: `barcode_scan:${barcode}`,
        effect: execution?.ok ? `posted:${context}:${resolvedItemCode}` : `queued:${context}:${resolvedItemCode}`,
        metadata: { barcode, itemCode: resolvedItemCode, context, qty, branchId }
      });

      return {
        ok: true,
        barcode,
        context,
        organization_id: orgId,
        matchedItem: matchedItem
          ? {
              itemCode: matchedItem.itemCode,
              name: matchedItem.name,
              wac: matchedItem.wac,
              baseUnit: matchedItem.baseUnit
            }
          : null,
        itemCode: resolvedItemCode,
        qty,
        branch_id: branchId,
        execution,
        memoryLinks
      };
    }

    return {
      startCamera,
      stopCamera,
      submitManualBarcode: applyScannedBarcode
    };
  }

  // ===========================================================================
  // 2. قراءة الفواتير الورقية بالكاميرا وتوزيعها تلقائياً (AI Invoice OCR)
  // ===========================================================================
  async function callLlmJson(orgId, promptText, imageBase64 = null, mimeType = 'image/jpeg') {
    const cfg = loadAiConfig(orgId);
    if (!cfg.apiKey || typeof global.fetch !== 'function') {
      return { ok: false, offlineOrNoKey: true, data: null };
    }

    try {
      if (cfg.provider === 'openai') {
        const content = [{ type: 'text', text: promptText }];
        if (imageBase64) {
          const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
          content.push({
            type: 'image_url',
            image_url: { url: `data:${mimeType};base64,${cleanBase64}` }
          });
        }
        const res = await global.fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey}`
          },
          body: JSON.stringify({
            model: cfg.openaiModel || 'gpt-4o-mini',
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: 'أنت مساعد محاسبي ومالي دقيق. أعد مخرجات JSON صالحة فقط.' },
              { role: 'user', content }
            ]
          })
        });
        if (!res.ok) return { ok: false, error: `OpenAI HTTP ${res.status}`, data: null };
        const json = await res.json();
        const rawText = json?.choices?.[0]?.message?.content || '{}';
        return { ok: true, data: JSON.parse(rawText) };
      }

      // الافتراضي: Gemini API
      const parts = [{ text: promptText }];
      if (imageBase64) {
        const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
        parts.push({
          inline_data: {
            mime_type: mimeType,
            data: cleanBase64
          }
        });
      }
      const model = cfg.geminiModel || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
      const res = await global.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      });
      if (!res.ok) return { ok: false, error: `Gemini HTTP ${res.status}`, data: null };
      const json = await res.json();
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      return { ok: true, data: JSON.parse(rawText) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err), data: null };
    }
  }

  function buildFallbackInvoiceExtraction(input = {}) {
    if (input.extractedInvoice && typeof input.extractedInvoice === 'object') {
      return input.extractedInvoice;
    }
    const items = Array.isArray(input.items) && input.items.length > 0
      ? input.items.map((it, idx) => ({
          itemCode: String(it.itemCode || `OCR-ITEM-${idx + 1}`).trim(),
          name: String(it.name || it.itemCode || `صنف مفوتر ${idx + 1}`).trim(),
          qty: Number(it.qty || 1),
          unit: String(it.unit || 'piece').trim(),
          unitPrice: roundMoney(it.unitPrice || 0),
          lineTotal: roundMoney(it.lineTotal ?? Number(it.qty || 1) * Number(it.unitPrice || 0))
        }))
      : [];

    const computedSubtotal = roundMoney(
      items.reduce((sum, i) => sum + roundMoney(i.lineTotal || i.qty * i.unitPrice), 0)
    );
    const subtotal = roundMoney(input.subtotal ?? input.netAmount ?? computedSubtotal);
    const vatAmount = roundMoney(input.vatAmount ?? 0);
    const totalAmount = roundMoney(input.totalAmount ?? subtotal + vatAmount);

    return {
      vendorName: String(input.vendorName || 'مورد فاتورة ورقية').trim(),
      date: input.date || new Date().toISOString().slice(0, 10),
      invoiceType: input.invoiceType || (items.length > 0 ? 'purchase' : 'expense'),
      expenseAccountCode: String(input.expenseAccountCode || '5120').trim(),
      items,
      subtotal,
      vatAmount,
      totalAmount
    };
  }

  async function scanAndDistributeInvoice(payload = {}) {
    const orgId = normalizeOrgId(payload.organization_id || 'default-org');
    const branchId = String(payload.branch_id || 'main-branch').trim() || 'main-branch';
    const costCenterId = String(payload.cost_center_id || 'general-cc').trim() || 'general-cc';
    const reference = String(payload.reference || `OCR-INV-${Date.now()}`).trim();

    const prompt =
      'استخرج بيانات هذه الفاتورة بصيغة JSON بالمفاتيح التالية: ' +
      '{ "vendorName": string, "date": string, "invoiceType": "purchase"|"expense", "expenseAccountCode": string, ' +
      '"items": [{"itemCode": string, "name": string, "qty": number, "unit": string, "unitPrice": number, "lineTotal": number}], ' +
      '"subtotal": number, "vatAmount": number, "totalAmount": number }';

    const llmRes = await callLlmJson(
      orgId,
      payload.ocrText ? `${prompt}\nنص الفاتورة:\n${payload.ocrText}` : prompt,
      payload.imageBase64 || null,
      payload.mimeType || 'image/jpeg'
    );

    const invoice = llmRes.ok && llmRes.data ? llmRes.data : buildFallbackInvoiceExtraction(payload);
    const invModule = global.GC_INVENTORY_WAC;
    const glModule = global.GC_GENERAL_LEDGER;

    const itemPostings = [];
    let expensePosting = null;

    const extractedItems = Array.isArray(invoice.items) ? invoice.items : [];
    if (extractedItems.length > 0 && invModule && typeof invModule.recordPurchaseReceipt === 'function') {
      const totalItemsNet = roundMoney(
        extractedItems.reduce((s, it) => s + roundMoney(it.lineTotal ?? it.qty * it.unitPrice), 0)
      );
      const totalVat = roundMoney(invoice.vatAmount || 0);

      for (let i = 0; i < extractedItems.length; i += 1) {
        const it = extractedItems[i];
        const lineNet = roundMoney(it.lineTotal ?? Number(it.qty || 1) * Number(it.unitPrice || 0));
        const proportionalVat =
          totalItemsNet > 0 && totalVat > 0 ? roundMoney((lineNet / totalItemsNet) * totalVat) : 0;

        const res = invModule.recordPurchaseReceipt(
          {
            organization_id: orgId,
            branch_id: branchId,
            cost_center_id: costCenterId,
            itemCode: it.itemCode || `OCR-SKU-${i + 1}`,
            name: it.name || it.itemCode || `صنف ${i + 1}`,
            qty: Number(it.qty || 1),
            unit: it.unit || 'piece',
            netAmount: lineNet,
            vatAmount: proportionalVat,
            isCash: Boolean(payload.isCash),
            reference: `${reference}-L${i + 1}`,
            idempotencyKey: payload.idempotencyKey ? `${payload.idempotencyKey}-L${i + 1}` : ''
          },
          { organization_id: orgId }
        );
        itemPostings.push(res);
      }
    } else if (glModule && typeof glModule.postJournalEntry === 'function') {
      const netExpense = roundMoney(invoice.subtotal || invoice.totalAmount || 0);
      const vat = roundMoney(invoice.vatAmount || 0);
      const expAcc = String(invoice.expenseAccountCode || payload.expenseAccountCode || '5120').trim();
      const creditAcc = payload.isCash ? payload.cashAccount || '1011' : payload.vendorAccount || '2111';

      const lines = [];
      if (netExpense > 0) {
        lines.push({
          accountCode: expAcc,
          debit: netExpense,
          credit: 0,
          memo: `مصروفات فاتورة ${invoice.vendorName || reference}`
        });
      }
      if (vat > 0) {
        lines.push({
          accountCode: '1041',
          debit: vat,
          credit: 0,
          memo: 'ضريبة المدخلات من فاتورة OCR'
        });
      }
      if (netExpense + vat > 0) {
        lines.push({
          accountCode: creditAcc,
          debit: 0,
          credit: roundMoney(netExpense + vat),
          memo: `التزام/سداد للمورد ${invoice.vendorName || ''}`
        });
      }

      if (lines.length >= 2) {
        expensePosting = glModule.postJournalEntry({
          organization_id: orgId,
          branch_id: branchId,
          cost_center_id: costCenterId,
          reference,
          eventType: 'ocr_expense_invoice',
          date: invoice.date,
          memo: `قراءة وتوزيع فاتورة OCR من ${invoice.vendorName || 'مورد'}`,
          idempotencyKey: payload.idempotencyKey || '',
          lines
        });
      }
    }

    const attachmentMeta = payload.imageBase64
      ? {
          hasAttachment: true,
          mimeType: payload.mimeType || 'image/jpeg',
          sizeChars: String(payload.imageBase64).length,
          imageBase64: payload.storeFullImage ? payload.imageBase64 : undefined
        }
      : { hasAttachment: false };

    const memoryLinks = attachToMemoryAndCausalChain(orgId, {
      category: 'invoice_ocr',
      title: `فاتورة OCR: ${reference} (${invoice.vendorName || 'مورد'})`,
      summary: `المورد=${invoice.vendorName} | الصافي=${invoice.subtotal} | الضريبة=${invoice.vatAmount} | الإجمالي=${invoice.totalAmount} | الأصناف=${extractedItems.length}`,
      tags: ['ocr', 'invoice', `vendor:${invoice.vendorName || 'unknown'}`],
      recordDecision: true,
      decisionType: 'invoice_ocr_distribution',
      cause: `ocr_invoice:${reference}`,
      effect: `distributed:${extractedItems.length}_items_and_gl`,
      metadata: {
        reference,
        invoice,
        attachment: attachmentMeta,
        itemPostingsCount: itemPostings.length,
        expensePostingOk: Boolean(expensePosting?.ok)
      }
    });

    return {
      ok: true,
      organization_id: orgId,
      reference,
      aiUsed: Boolean(llmRes.ok && llmRes.data),
      invoice,
      attachment: attachmentMeta,
      itemPostings,
      expensePosting,
      memoryLinks
    };
  }

  // ===========================================================================
  // 3. المساعد المالي الذكي بالذكاء الاصطناعي الحقيقي (Real AI Financial Copilot)
  // ===========================================================================
  function collectLiveFinancialContext(orgId = 'default-org') {
    const cleanOrg = normalizeOrgId(orgId);
    const rep = global.GC_REPORTS_ENGINE;
    const inv = global.GC_INVENTORY_WAC;
    const gl = global.GC_GENERAL_LEDGER;

    const pnl = rep?.getProfitAndLossStatement ? rep.getProfitAndLossStatement(cleanOrg) : null;
    const bs = rep?.getBalanceSheetReport ? rep.getBalanceSheetReport(cleanOrg) : null;
    const invRep =
      rep?.getInventoryValuationAndProfitabilityReport
        ? rep.getInventoryValuationAndProfitabilityReport(cleanOrg)
        : null;
    const cash1011 = gl?.getAccountStatement ? gl.getAccountStatement('1011', cleanOrg).balance : 0;
    const bank1013 = gl?.getAccountStatement ? gl.getAccountStatement('1013', cleanOrg).balance : 0;

    const invState = inv?.loadInventoryState ? inv.loadInventoryState(cleanOrg) : { movements: [] };
    const soldCodes = new Set(
      (invState.movements || []).filter((m) => m.type === 'sale_issue').map((m) => m.itemCode)
    );
    const slowMovingItems = (invRep?.items || []).filter((it) => it.qty > 0 && !soldCodes.has(it.itemCode));

    return {
      organization_id: cleanOrg,
      liquidity: {
        cash_1011: cash1011,
        bank_1013: bank1013,
        totalCashAndBank: roundMoney(cash1011 + bank1013)
      },
      profitability: pnl
        ? {
            totalRevenue: pnl.totalRevenue,
            totalCogs: pnl.totalCogs,
            grossProfit: pnl.grossProfit,
            totalOperatingExpenses: pnl.totalOperatingExpenses,
            netIncome: pnl.netIncome
          }
        : null,
      balanceSheet: bs
        ? {
            totalAssets: bs.totalAssets,
            totalLiabilities: bs.totalLiabilities,
            totalEquity: bs.totalEquity,
            balanced: bs.balanced
          }
        : null,
      inventory: invRep
        ? {
            totalInventoryValue: invRep.totalInventoryValue,
            slowMovingItems
          }
        : null
    };
  }

  function startVoiceCommand(orgId = 'default-org', onTranscript = null) {
    const SpeechRec = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SpeechRec) {
      return {
        ok: false,
        error: 'التعرف الصوتي غير مدعوم في هذا المتصفح.'
      };
    }

    const cfg = loadAiConfig(orgId);
    const recognition = new SpeechRec();
    recognition.lang = cfg.language || 'ar-SA';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event?.results?.[0]?.[0]?.transcript || '';
      if (typeof onTranscript === 'function' && transcript) {
        onTranscript(transcript);
      }
    };

    recognition.start();
    return { ok: true, listening: true, lang: recognition.lang };
  }

  async function askFinancialCopilot(commandText, options = {}) {
    const orgId = normalizeOrgId(options.organization_id || 'default-org');
    const prompt = String(commandText || '').trim();
    if (!prompt) {
      return { ok: false, error: 'يرجى إدخال سؤال أو أمر مالي.' };
    }

    const liveContext = collectLiveFinancialContext(orgId);
    let executedAction = null;

    // تنفيذ إجراء محاسبي/مخزني مباشر إذا طُلب ذلك صراحة عبر actionPayload أو أمر واضح
    const gl = global.GC_GENERAL_LEDGER;
    const inv = global.GC_INVENTORY_WAC;

    if (options.actionPayload && typeof options.actionPayload === 'object') {
      const act = options.actionPayload;
      if (act.kind === 'journal_entry' && gl?.postJournalEntry) {
        executedAction = gl.postJournalEntry({ organization_id: orgId, ...act.payload });
      } else if (act.kind === 'purchase_receipt' && inv?.recordPurchaseReceipt) {
        executedAction = inv.recordPurchaseReceipt({ organization_id: orgId, ...act.payload }, { organization_id: orgId });
      } else if (act.kind === 'sale_issue' && inv?.recordSaleIssue) {
        executedAction = inv.recordSaleIssue({ organization_id: orgId, ...act.payload }, { organization_id: orgId });
      }
    }

    const aiPrompt =
      `أنت المساعد المالي الذكي لنظام ERP (IFRS). حلل البيانات الحية التالية وأجب بوضوح ودقة بالعربية.\n` +
      `البيانات الحية للمنشأة (${orgId}): ${JSON.stringify(liveContext)}\n` +
      `السؤال أو الأمر: ${prompt}\n` +
      `أعد JSON بالشكل: { "answer": string, "highlights": string[] }`;

    const llmRes = await callLlmJson(orgId, aiPrompt);

    let answer = '';
    let highlights = [];

    if (llmRes.ok && llmRes.data && llmRes.data.answer) {
      answer = String(llmRes.data.answer);
      highlights = Array.isArray(llmRes.data.highlights) ? llmRes.data.highlights : [];
    } else {
      // تحليل محلي فوري من البيانات الحية إذا لم يتم ضبط مفتاح API بعد
      const net = liveContext.profitability?.netIncome ?? 0;
      const gross = liveContext.profitability?.grossProfit ?? 0;
      const cash = liveContext.liquidity?.totalCashAndBank ?? 0;
      const slowCount = liveContext.inventory?.slowMovingItems?.length ?? 0;
      answer =
        `ملخص الوضع المالي الحالي للمنشأة (${orgId}): مجمل الربح ${gross}، صافي الربح/الخسارة ${net}، ` +
        `السيولة النقدية والبنكية ${cash}، وعدد الأصناف الراكدة ${slowCount}.`;
      highlights = [
        `مجمل الربح: ${gross}`,
        `صافي الدخل: ${net}`,
        `السيولة المتاحة: ${cash}`,
        `الأصناف الراكدة: ${slowCount}`
      ];
    }

    const memoryLinks = attachToMemoryAndCausalChain(orgId, {
      category: 'ai_copilot',
      title: `مساعد مالي ذكي: ${prompt.slice(0, 50)}`,
      summary: answer,
      tags: ['copilot', 'ai_query', `org:${orgId}`],
      recordDecision: Boolean(executedAction?.ok),
      decisionType: 'copilot_command',
      cause: `copilot_prompt:${prompt}`,
      effect: executedAction?.ok ? 'executed_erp_action' : 'analyzed_financial_state',
      metadata: { prompt, highlights, executedActionOk: Boolean(executedAction?.ok) }
    });

    return {
      ok: true,
      organization_id: orgId,
      prompt,
      aiUsed: Boolean(llmRes.ok && llmRes.data),
      answer,
      highlights,
      liveContext,
      executedAction,
      memoryLinks
    };
  }

  global.GC_AI_VISION_SCANNER = {
    CONFIG_PREFIX,
    normalizeOrgId,
    loadAiConfig,
    configureAiProvider,
    createBarcodeScannerController,
    scanAndDistributeInvoice,
    startVoiceCommand,
    askFinancialCopilot,
    collectLiveFinancialContext
  };
})(window);
