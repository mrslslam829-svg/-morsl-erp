/**
 * اسم الملف: workflow-inv.js
 * المسار: /storage/emulated/0/morsl_erp/workflow-inv.js
 * الوصف: بنود الفواتير المتعددة، الأطراف، المخزون، المرتجعات، البطاقات المرئية، وجسر الربط
 */

(() => {
  const GC = (window.GC_ERP = window.GC_ERP || {});
  GC.db = GC.db || {};
  GC.db.meta = GC.db.meta || {};
  GC.db.parties = GC.db.parties || [];
  GC.db.items = GC.db.items || [];
  GC.db.invoices = GC.db.invoices || [];
  GC.db.journals = GC.db.journals || [];

  const fmtNumSafe = (v) => (typeof GC.fmtNum === 'function' ? GC.fmtNum(v) : Number(v || 0).toFixed(2));
  const nowIsoSafe = () => (typeof GC.nowIso === 'function' ? GC.nowIso() : new Date().toISOString());
  const todayStrSafe = () => (typeof GC.todayStr === 'function' ? GC.todayStr() : new Date().toISOString().slice(0, 10));
  const getMatrixSafe = () => (typeof GC.getEffectiveCurrencyMatrix === 'function' ? GC.getEffectiveCurrencyMatrix(GC.db) : {});
  const runTxSafe = (label, fn) => (typeof GC.runInTransaction === 'function' ? GC.runInTransaction(label, fn) : fn());
  const addAuditSafe = (action, entity, id, beforeData, afterData) => {
    if (typeof GC.addAuditLog === 'function') GC.addAuditLog(action, entity, id, beforeData, afterData);
  };

  GC.DEFAULT_MULTI_LINES = [
    { item: '', qty: 1, price: 0, discount: 0 },
    { item: '', qty: 1, price: 0, discount: 0 }
  ];

  GC.getMultiLinesFromDom = () => {
    const tbody = document.getElementById('multiLinesBody');
    if (!tbody) return [];
    const rows = [...tbody.querySelectorAll('tr')];
    return rows
      .map((tr) => {
        const item = (tr.querySelector('.ml-item')?.value || '').trim();
        const qty = Number(tr.querySelector('.ml-qty')?.value || 0);
        const price = Number(tr.querySelector('.ml-price')?.value || 0);
        const discount = Number(tr.querySelector('.ml-disc')?.value || 0);
        return { item, qty, price, discount };
      })
      .filter((r) => r.item || (r.qty > 0 && r.price > 0));
  };

  GC.renderMultiLines = (lines = GC.DEFAULT_MULTI_LINES) => {
    const tbody = document.getElementById('multiLinesBody');
    if (!tbody) return;
    const list = Array.isArray(lines) && lines.length ? lines : GC.DEFAULT_MULTI_LINES;
    tbody.innerHTML = list
      .map((l, idx) => {
        const lineNet = Math.max(0, Number(l.qty || 0) * Number(l.price || 0) - Number(l.discount || 0));
        return `
          <tr data-row-idx="${idx}">
            <td><input class="ml-item" list="itemList" placeholder="اسم الصنف" value="${String(l.item || '').replace(/"/g, '&quot;')}" oninput="window.GC_ERP.updateCalcPreview()"></td>
            <td><input class="ml-qty" type="number" step="any" min="0" value="${Number(l.qty ?? 1)}" oninput="window.GC_ERP.updateCalcPreview()"></td>
            <td><input class="ml-price" type="number" step="any" min="0" value="${Number(l.price ?? 0)}" oninput="window.GC_ERP.updateCalcPreview()"></td>
            <td><input class="ml-disc" type="number" step="any" min="0" value="${Number(l.discount ?? 0)}" oninput="window.GC_ERP.updateCalcPreview()"></td>
            <td class="ml-total">${fmtNumSafe(lineNet)}</td>
            <td><button type="button" onclick="window.GC_ERP.removeMultiLineRow(${idx})">✕</button></td>
          </tr>`;
      })
      .join('');
    if (typeof GC.updateCalcPreview === 'function') GC.updateCalcPreview();
  };

  GC.addMultiLineRow = () => {
    const current = GC.getMultiLinesFromDom();
    current.push({ item: '', qty: 1, price: 0, discount: 0 });
    GC.renderMultiLines(current);
  };

  GC.removeMultiLineRow = (idx) => {
    const current = GC.getMultiLinesFromDom();
    if (current.length <= 1) {
      GC.renderMultiLines(GC.DEFAULT_MULTI_LINES);
      return;
    }
    current.splice(idx, 1);
    GC.renderMultiLines(current);
  };

  GC.upsertParty = (name, partyType = 'both', extra = {}) => {
    const clean = String(name || '').trim();
    if (!clean) return null;
    let p = GC.db.parties.find((x) => String(x.name || '').toLowerCase() === clean.toLowerCase());
    if (!p) {
      p = {
        id: 'PRT-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
        name: clean,
        type: partyType,
        phone: extra.phone || '',
        taxNumber: extra.taxNumber || '',
        creditLimit: Number(extra.creditLimit || 0),
        openingBalance: Number(extra.openingBalance || 0),
        createdAt: nowIsoSafe()
      };
      GC.db.parties.push(p);
      addAuditSafe('CREATE_PARTY', 'parties', p.id, null, p);
    } else if (partyType && p.type !== partyType && p.type !== 'both') {
      p.type = 'both';
    }
    return p;
  };

  GC.upsertItem = (name, salePrice = 0, avgCost = 0, unit = 'قطعة', reorderLevel = 0) => {
    const clean = String(name || '').trim();
    if (!clean) return null;
    let it = GC.db.items.find((x) => String(x.name || '').toLowerCase() === clean.toLowerCase());
    if (!it) {
      it = {
        id: 'ITM-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
        sku: 'SKU-' + (GC.db.items.length + 1001),
        name: clean,
        unit: unit || 'قطعة',
        qtyOnHand: 0,
        avgCost: Number(avgCost || 0),
        salePrice: Number(salePrice || 0),
        reorderLevel: Number(reorderLevel || 0),
        warehouse: 'الرئيسي',
        createdAt: nowIsoSafe()
      };
      GC.db.items.push(it);
      addAuditSafe('CREATE_ITEM', 'items', it.id, null, it);
    }
    return it;
  };

  GC.getPartyBalance = (partyName) => {
    const q = String(partyName || '').trim().toLowerCase();
    if (!q) return 0;
    const p = GC.db.parties.find((x) => String(x.name || '').toLowerCase() === q);
    let bal = p ? Number(p.openingBalance || 0) : 0;
    const scopedJournals = typeof GC.getScopedJournals === 'function' ? GC.getScopedJournals(GC.db) : GC.db.journals;
    scopedJournals.forEach((j) => {
      if (j.posted === false) return;
      const fx = Number(j.fxRate || 1);
      (j.lines || []).forEach((l) => {
        if ((l.party || '').toLowerCase() === q || (l.note || '').toLowerCase().includes(q)) {
          bal += (Number(l.debit || 0) - Number(l.credit || 0)) * fx;
        }
      });
    });
    return bal;
  };

  GC.checkCreditLimit = (partyName, addedAmount) => {
    const p = GC.db.parties.find((x) => String(x.name || '').toLowerCase() === String(partyName || '').trim().toLowerCase());
    if (!p || !p.creditLimit || Number(p.creditLimit) <= 0) return { ok: true };
    const currentBal = GC.getPartyBalance(p.name);
    const projected = currentBal + Number(addedAmount || 0);
    if (projected > Number(p.creditLimit)) {
      return { ok: false, currentBal, projected, limit: Number(p.creditLimit) };
    }
    return { ok: true, currentBal, projected, limit: Number(p.creditLimit) };
  };

  GC.postMultiLineInvoice = ({
    docType,
    partyName,
    lines,
    taxRate = 0,
    date = null,
    branch = null,
    costCenter = 'عام',
    currency = null,
    fxRate = null,
    notes = ''
  }) => {
    if (typeof GC.requirePermission === 'function') GC.requirePermission('post_invoice');
    const cleanParty = String(partyName || '').trim();
    if (!cleanParty) throw new Error('يرجى إدخال اسم الطرف (عميل أو مورد).');
    const validLines = (lines || []).filter((l) => l.item && Number(l.qty) > 0 && Number(l.price) >= 0);
    if (!validLines.length) throw new Error('يرجى إدخال سطر واحد على الأقل بصنف وكمية وسعر صحيح.');

    return runTxSafe(`ترحيل مستند ${docType}`, () => {
      const partyType = docType.includes('sale') ? 'customer' : 'supplier';
      const partyObj = GC.upsertParty(cleanParty, partyType);

      let subtotal = 0;
      let totalDiscount = 0;
      let totalCogs = 0;

      const processedLines = validLines.map((l) => {
        const gross = Number(l.qty) * Number(l.price);
        const disc = Math.min(gross, Math.max(0, Number(l.discount || 0)));
        const net = gross - disc;
        subtotal += net;
        totalDiscount += disc;

        const it = GC.upsertItem(
          l.item,
          docType.includes('sale') ? Number(l.price) : 0,
          docType.includes('purchase') ? Number(l.price) : 0
        );

        if (docType === 'sale') {
          const prevQty = Number(it.qtyOnHand || 0);
          const soldQty = Number(l.qty);
          if (prevQty < soldQty) {
            throw new Error(`الكمية المتاحة للصنف (${it.name}) هي (${fmtNumSafe(prevQty)}) ولا تكفي لبيع (${fmtNumSafe(soldQty)}).`);
          }
          it.qtyOnHand = prevQty - soldQty;
          totalCogs += soldQty * Number(it.avgCost || 0);
        } else if (docType === 'purchase') {
          const prevQty = Number(it.qtyOnHand || 0);
          const prevCost = Number(it.avgCost || 0);
          const addQty = Number(l.qty);
          const newQty = prevQty + addQty;
          it.avgCost = newQty > 0 ? (prevQty * prevCost + net) / newQty : Number(l.price);
          it.qtyOnHand = newQty;
          it.salePrice = it.salePrice > 0 ? it.salePrice : Number((it.avgCost * 1.25).toFixed(2));
        } else if (docType === 'sale_return') {
          const prevQty = Number(it.qtyOnHand || 0);
          const retQty = Number(l.qty);
          const newQty = prevQty + retQty;
          it.qtyOnHand = newQty;
          totalCogs += retQty * Number(it.avgCost || 0);
        } else if (docType === 'purchase_return') {
          const prevQty = Number(it.qtyOnHand || 0);
          const retQty = Number(l.qty);
          if (prevQty < retQty) {
            throw new Error(`الكمية المتاحة للصنف (${it.name}) هي (${fmtNumSafe(prevQty)}) ولا تكفي لمرتجع (${fmtNumSafe(retQty)}).`);
          }
          it.qtyOnHand = prevQty - retQty;
          totalCogs += retQty * Number(it.avgCost || 0);
        }

        return {
          item: it.name,
          qty: Number(l.qty),
          price: Number(l.price),
          discount: disc,
          net
        };
      });

      const taxAmount = Number(((subtotal * Number(taxRate || 0)) / 100).toFixed(4));
      const grandTotal = Number((subtotal + taxAmount).toFixed(4));

      if (docType === 'sale') {
        const credCheck = GC.checkCreditLimit(cleanParty, grandTotal);
        if (!credCheck.ok) {
          throw new Error(`تجاوز حد الائتمان للعميل (${cleanParty}): الرصيد المتوقع (${fmtNumSafe(credCheck.projected)}) يتجاوز الحد المسموح (${fmtNumSafe(credCheck.limit)}).`);
        }
      }

      const journalLines = [];
      if (docType === 'sale') {
        journalLines.push({ account: 'العملاء', debit: grandTotal, credit: 0, party: cleanParty, note: `فاتورة مبيعات - ${cleanParty}` });
        journalLines.push({ account: 'المبيعات', debit: 0, credit: subtotal, party: cleanParty, note: `إيراد مبيعات - ${cleanParty}` });
        if (taxAmount > 0) journalLines.push({ account: 'ضريبة القيمة المضافة', debit: 0, credit: taxAmount, party: cleanParty, note: 'ضريبة مبيعات' });
        if (totalCogs > 0) {
          journalLines.push({ account: 'تكلفة البضاعة المباعة', debit: totalCogs, credit: 0, party: cleanParty, note: 'تكلفة مبيعات' });
          journalLines.push({ account: 'المخزون', debit: 0, credit: totalCogs, party: cleanParty, note: 'صرف مخزون مبيعات' });
        }
      } else if (docType === 'purchase') {
        journalLines.push({ account: 'المخزون', debit: subtotal, credit: 0, party: cleanParty, note: `إضافة مخزون مشتريات - ${cleanParty}` });
        if (taxAmount > 0) journalLines.push({ account: 'ضريبة القيمة المضافة', debit: taxAmount, credit: 0, party: cleanParty, note: 'ضريبة مشتريات' });
        journalLines.push({ account: 'الموردون', debit: 0, credit: grandTotal, party: cleanParty, note: `فاتورة مشتريات - ${cleanParty}` });
      } else if (docType === 'sale_return') {
        journalLines.push({ account: 'مرتجعات المبيعات', debit: subtotal, credit: 0, party: cleanParty, note: `مرتجع مبيعات - ${cleanParty}` });
        if (taxAmount > 0) journalLines.push({ account: 'ضريبة القيمة المضافة', debit: taxAmount, credit: 0, party: cleanParty, note: 'عكس ضريبة مرتجع مبيعات' });
        journalLines.push({ account: 'العملاء', debit: 0, credit: grandTotal, party: cleanParty, note: `تخفيض رصيد عميل - ${cleanParty}` });
        if (totalCogs > 0) {
          journalLines.push({ account: 'المخزون', debit: totalCogs, credit: 0, party: cleanParty, note: 'إعادة بضاعة للمخزون' });
          journalLines.push({ account: 'تكلفة البضاعة المباعة', debit: 0, credit: totalCogs, party: cleanParty, note: 'عكس تكلفة مرتجع مبيعات' });
        }
      } else if (docType === 'purchase_return') {
        journalLines.push({ account: 'الموردون', debit: grandTotal, credit: 0, party: cleanParty, note: `مرتجع مشتريات - ${cleanParty}` });
        journalLines.push({ account: 'المخزون', debit: 0, credit: subtotal, party: cleanParty, note: `خصم مخزون مرتجع - ${cleanParty}` });
        if (taxAmount > 0) journalLines.push({ account: 'ضريبة القيمة المضافة', debit: 0, credit: taxAmount, party: cleanParty, note: 'عكس ضريبة مرتجع مشتريات' });
      }

      const journal = GC.postBalancedJournal({
        date: date || todayStrSafe(),
        description: notes || `مستند (${docType}) - الطرف: ${cleanParty} (${processedLines.length} أصناف)`,
        lines: journalLines,
        refType: docType,
        refId: partyObj ? partyObj.id : cleanParty,
        branch: branch || GC.db.meta.activeBranch || 'الرئيسي',
        costCenter,
        currency,
        fxRate
      });

      const inv = {
        id: 'INV-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
        invoiceNo: GC.db.invoices.length + 1,
        docType,
        party: cleanParty,
        date: date || todayStrSafe(),
        branch: branch || GC.db.meta.activeBranch || 'الرئيسي',
        costCenter: costCenter || 'عام',
        currency: currency || GC.db.meta.baseCurrency || 'BASE',
        fxRate: Number(fxRate || 1),
        subtotal,
        discount: totalDiscount,
        taxRate: Number(taxRate || 0),
        taxAmount,
        total: grandTotal,
        cogs: totalCogs,
        journalId: journal.id,
        journalNo: journal.journalNo,
        notes,
        status: 'posted',
        createdAt: nowIsoSafe(),
        lines: processedLines
      };

      GC.db.invoices.unshift(inv);
      addAuditSafe('POST_INVOICE', 'invoices', inv.id, null, { invoiceNo: inv.invoiceNo, docType, party: cleanParty, total: grandTotal, journalNo: journal.journalNo });
      return inv;
    });
  };

  GC.renderVisualCards = () => {
    const box = document.getElementById('branchVisualGrid');
    if (!box) return;
    const branches = Array.isArray(GC.db.meta.branches) && GC.db.meta.branches.length ? GC.db.meta.branches : ['الرئيسي'];
    const budgets = GC.db.meta.branchBudgets || {};
    const matrix = getMatrixSafe();

    box.innerHTML = branches.map((br) => {
      const budget = Number(budgets[br] || 0);
      const spent = GC.db.journals
        .filter((j) => (j.branch || 'الرئيسي') === br && j.posted !== false)
        .reduce((s, j) => {
          const fx = Number(j.fxRate || 1);
          const expLines = (j.lines || []).filter((l) => {
            const acc = typeof GC.findAccountByNameOrCode === 'function' ? GC.findAccountByNameOrCode(l.account) : null;
            return acc && acc.type === 'expense';
          });
          return s + expLines.reduce((es, l) => es + Number(l.debit || 0) * fx, 0);
        }, 0);

      const pct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
      const statusClass = budget <= 0 ? 'ok' : spent > budget ? 'over' : pct >= 80 ? 'warn' : 'ok';
      const pillText = budget <= 0 ? 'بلا سقف' : spent > budget ? 'تجاوز السقف' : pct >= 80 ? 'قريب من الحد' : 'ضمن الميزانية';
      const baseCur = GC.db.meta.baseCurrency || 'BASE';
      const sym = (matrix[baseCur] && matrix[baseCur].symbol) || baseCur;

      return `
        <div class="branch-vis-card">
          <div class="branch-vis-top">
            <span>🏢 ${br}</span>
            <span class="pill-${statusClass}">${pillText}</span>
          </div>
          <div class="bar-track"><div class="bar-fill ${statusClass}" style="width:${pct}%"></div></div>
          <div class="branch-vis-meta">
            <span>مصروفات: ${fmtNumSafe(spent)} ${sym}</span>
            <span>الميزانية: ${budget > 0 ? fmtNumSafe(budget) + ' ' + sym : 'غير محددة'}</span>
          </div>
        </div>`;
    }).join('');
  };

  if (typeof window !== 'undefined') {
    window.GC_PARTIES_VOUCHERS = window.GC_PARTIES_VOUCHERS || GC;
    window.GC_INVENTORY_PURCHASES = window.GC_INVENTORY_PURCHASES || GC;
    window.GC_RETURNS_NOTES = window.GC_RETURNS_NOTES || GC;
  }
})();
