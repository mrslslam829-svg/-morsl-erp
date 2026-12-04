-- =============================================================================
-- morsl_erp - Complete Core Schema for Supabase (PostgreSQL) - v1.0
-- متطابق مع طبقات: GL, Inventory WAC, Security/Audit/Sync, Parties/POS, Reports, AI/Memory
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. جدول المنشآت والفروع
CREATE TABLE IF NOT EXISTS public.organizations (
  organization_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  default_currency TEXT NOT NULL DEFAULT 'SAR',
  vat_number TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.branches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL REFERENCES public.organizations(organization_id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, branch_id)
);

-- 2. دفتر الأستاذ العام (General Ledger) والسنوات المالية المقفلة
CREATE TABLE IF NOT EXISTS public.journal_entries (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main-branch',
  cost_center_id TEXT NOT NULL DEFAULT 'general-cc',
  reference TEXT NOT NULL,
  event_type TEXT NOT NULL DEFAULT 'manual_journal',
  posting_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  idempotency_key TEXT,
  total_debit NUMERIC(18, 2) NOT NULL DEFAULT 0,
  total_credit NUMERIC(18, 2) NOT NULL DEFAULT 0,
  memo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.journal_entry_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id TEXT NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  account_code TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_type TEXT NOT NULL,
  normal_balance TEXT NOT NULL,
  debit NUMERIC(18, 2) NOT NULL DEFAULT 0,
  credit NUMERIC(18, 2) NOT NULL DEFAULT 0,
  branch_id TEXT NOT NULL DEFAULT 'main-branch',
  cost_center_id TEXT NOT NULL DEFAULT 'general-cc',
  item_code TEXT,
  memo TEXT
);

CREATE TABLE IF NOT EXISTS public.closed_fiscal_years (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  fiscal_year TEXT NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closing_entry_id TEXT NOT NULL,
  retained_transfer_entry_id TEXT,
  total_revenue_closed NUMERIC(18, 2) NOT NULL DEFAULT 0,
  total_expense_closed NUMERIC(18, 2) NOT NULL DEFAULT 0,
  net_income NUMERIC(18, 2) NOT NULL DEFAULT 0,
  UNIQUE (organization_id, fiscal_year)
);

-- 3. المخزون ومتوسط التكلفة المرجح (Inventory WAC)
CREATE TABLE IF NOT EXISTS public.inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  item_code TEXT NOT NULL,
  name TEXT NOT NULL,
  barcode TEXT,
  base_unit TEXT NOT NULL DEFAULT 'piece',
  uoms JSONB NOT NULL DEFAULT '{}'::jsonb,
  wac NUMERIC(18, 6) NOT NULL DEFAULT 0,
  balances_by_branch JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, item_code)
);

CREATE TABLE IF NOT EXISTS public.inventory_movements (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main-branch',
  target_branch_id TEXT,
  cost_center_id TEXT NOT NULL DEFAULT 'general-cc',
  reference TEXT NOT NULL,
  movement_type TEXT NOT NULL,
  movement_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  item_code TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'piece',
  entered_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
  factor_to_base NUMERIC(18, 4) NOT NULL DEFAULT 1,
  base_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
  batch_id TEXT,
  expiry_date DATE,
  prev_wac NUMERIC(18, 6) NOT NULL DEFAULT 0,
  new_wac NUMERIC(18, 6) NOT NULL DEFAULT 0,
  total_cost NUMERIC(18, 2) NOT NULL DEFAULT 0,
  after_branch_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
  after_total_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
  journal_entry_id TEXT
);

-- 4. العملاء والموردين والسندات والفواتير (Parties, Vouchers & POS Invoices)
CREATE TABLE IF NOT EXISTS public.parties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  party_id TEXT NOT NULL,
  party_type TEXT NOT NULL CHECK (party_type IN ('customer', 'vendor')),
  name TEXT NOT NULL,
  phone TEXT,
  vat_number TEXT,
  balance NUMERIC(18, 2) NOT NULL DEFAULT 0,
  transactions JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, party_id)
);

CREATE TABLE IF NOT EXISTS public.vouchers (
  voucher_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main-branch',
  voucher_type TEXT NOT NULL CHECK (voucher_type IN ('receipt', 'payment')),
  reference TEXT NOT NULL,
  voucher_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  party_id TEXT,
  amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
  method_account TEXT NOT NULL DEFAULT '1011',
  journal_entry_id TEXT
);

CREATE TABLE IF NOT EXISTS public.pos_invoices (
  invoice_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main-branch',
  reference TEXT NOT NULL,
  invoice_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  party_id TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal NUMERIC(18, 2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(18, 2) NOT NULL DEFAULT 0,
  total_cogs NUMERIC(18, 2) NOT NULL DEFAULT 0,
  qr_tlv JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 5. الأمان وسجل التدقيق وطابور المزامنة (Security, Audit Trail & Sync Queue)
CREATE TABLE IF NOT EXISTS public.audit_trail (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main-branch',
  seq BIGINT NOT NULL,
  event_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor JSONB NOT NULL DEFAULT '{}'::jsonb,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  reference TEXT,
  idempotency_key TEXT,
  status TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sync_queue (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'main-branch',
  operation_type TEXT NOT NULL,
  reference TEXT,
  idempotency_key TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ,
  created_by JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (organization_id, idempotency_key)
);

-- 6. الذاكرة العميقة والسلاسل السببية ولقطات النظام
CREATE TABLE IF NOT EXISTS public.deep_memory_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  record_kind TEXT NOT NULL DEFAULT 'observation',
  category TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  reference TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.system_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  checksum TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- فهارس لتحسين سرعة الاستعلام والعزل حسب المنشأة
CREATE INDEX IF NOT EXISTS idx_je_org_date ON public.journal_entries (organization_id, posting_date DESC);
CREATE INDEX IF NOT EXISTS idx_jel_org_acc ON public.journal_entry_lines (organization_id, account_code);
CREATE INDEX IF NOT EXISTS idx_inv_mov_org_item ON public.inventory_movements (organization_id, item_code, movement_date DESC);
CREATE INDEX IF NOT EXISTS idx_audit_org_seq ON public.audit_trail (organization_id, seq DESC);
CREATE INDEX IF NOT EXISTS idx_sync_org_status ON public.sync_queue (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_mem_org_kind ON public.deep_memory_records (organization_id, record_kind, created_at DESC);

-- تفعيل Row Level Security (RLS) على كافة الجداول
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entry_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.closed_fiscal_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_trail ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deep_memory_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_snapshots ENABLE ROW LEVEL SECURITY;

-- سياسة عزل افتراضية تعتمد على claim أو header للمنشأة (organization_id)
DO $$
DECLARE
  tbl TEXT;
  tables_list TEXT[] := ARRAY[
    'organizations', 'branches', 'journal_entries', 'journal_entry_lines',
    'closed_fiscal_years', 'inventory_items', 'inventory_movements',
    'parties', 'vouchers', 'pos_invoices', 'audit_trail',
    'sync_queue', 'deep_memory_records', 'system_snapshots'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables_list LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON public.%I FOR ALL USING (
        organization_id = COALESCE(
          current_setting(''request.jwt.claims'', true)::jsonb->>''organization_id'',
          current_setting(''request.headers'', true)::jsonb->>''x-organization-id'',
          organization_id
        )
      ) WITH CHECK (
        organization_id = COALESCE(
          current_setting(''request.jwt.claims'', true)::jsonb->>''organization_id'',
          current_setting(''request.headers'', true)::jsonb->>''x-organization-id'',
          organization_id
        )
      );',
      tbl,
      tbl
    );
  END LOOP;
END $$;
