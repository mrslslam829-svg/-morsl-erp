-- ==========================================================
-- GLOBAL COMPUTER ERP | FINAL PRODUCTION CLOUD SCHEMA
-- ==========================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. جدول الشركات والمستأجرين والاشتراكات
CREATE TABLE IF NOT EXISTS public.tenants (
  id TEXT PRIMARY KEY,
  org_name TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  plan_name TEXT NOT NULL DEFAULT 'Enterprise Cloud',
  monthly_price NUMERIC(14,2) NOT NULL DEFAULT 199,
  max_branches INT NOT NULL DEFAULT 3,
  max_users INT NOT NULL DEFAULT 15,
  status TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | SUSPENDED
  expires_at DATE NOT NULL DEFAULT (CURRENT_DATE + INTERVAL '365 days'),
  feature_flags JSONB NOT NULL DEFAULT '{"aiVisionBatch500":true,"smartExcelSuite":true,"timeMachine4D":true,"remoteKillSwitch":false}'::jsonb,
  security_guards JSONB NOT NULL DEFAULT '{"geoFenceEnabled":false,"timeLockEnabled":false,"deviceLockEnabled":false,"workStart":"07:00","workEnd":"23:59"}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. جدول فواتير المبيعات والفوترة QR
CREATE TABLE IF NOT EXISTS public.sales_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no TEXT UNIQUE NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  doc_date DATE NOT NULL DEFAULT CURRENT_DATE,
  party_name TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT 'نقد',
  currency TEXT NOT NULL DEFAULT 'YER',
  cost_center TEXT NOT NULL DEFAULT 'المركز الرئيسي',
  qr_token TEXT,
  total NUMERIC(16,2) NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. جدول فواتير المشتريات ومتوسط التكلفة WAC
CREATE TABLE IF NOT EXISTS public.purchase_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no TEXT UNIQUE NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  doc_date DATE NOT NULL DEFAULT CURRENT_DATE,
  party_name TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT 'نقد',
  currency TEXT NOT NULL DEFAULT 'YER',
  cost_center TEXT NOT NULL DEFAULT 'المركز الرئيسي',
  total NUMERIC(16,2) NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. جدول القيود المحاسبية اليومية والأستاذ العام
CREATE TABLE IF NOT EXISTS public.journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_no TEXT UNIQUE NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  description TEXT NOT NULL DEFAULT '',
  debit_acc TEXT NOT NULL DEFAULT '',
  credit_acc TEXT NOT NULL DEFAULT '',
  amount NUMERIC(16,2) NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. جدول المخزون والأصناف والدفعات FEFO/WAC
CREATE TABLE IF NOT EXISTS public.inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT UNIQUE NOT NULL,
  barcode TEXT DEFAULT '',
  org_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'حبة',
  qty NUMERIC(16,3) NOT NULL DEFAULT 0,
  avg_cost NUMERIC(16,2) NOT NULL DEFAULT 0,
  price NUMERIC(16,2) NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. جدول سندات القبض والصرف
CREATE TABLE IF NOT EXISTS public.vouchers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_no TEXT UNIQUE NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  voucher_type TEXT NOT NULL DEFAULT 'قبض',
  voucher_date DATE NOT NULL DEFAULT CURRENT_DATE,
  party_name TEXT NOT NULL DEFAULT '',
  amount NUMERIC(16,2) NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. جدول أرشيف صور الفواتير والنسخ السحابية
CREATE TABLE IF NOT EXISTS public.cloud_archives (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  archive_kind TEXT NOT NULL, -- BATCH_VISION | EXCEL_BACKUP | DAILY_DIGEST
  title TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. جدول سجل النزاهة والرقابة المشفر (SHA-256 Chain)
CREATE TABLE IF NOT EXISTS public.audit_chain (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL,
  actor_email TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- تفعيل Realtime على الجداول الحيوية
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE
    public.tenants,
    public.sales_invoices,
    public.purchase_invoices,
    public.journal_entries,
    public.inventory_items,
    public.vouchers;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- تفعيل Row Level Security وسياسات العمل السحابي
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_archives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_chain ENABLE ROW LEVEL SECURITY;

CREATE POLICY "cloud_full_access_tenants" ON public.tenants FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "cloud_full_access_sales" ON public.sales_invoices FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "cloud_full_access_purchases" ON public.purchase_invoices FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "cloud_full_access_journals" ON public.journal_entries FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "cloud_full_access_inventory" ON public.inventory_items FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "cloud_full_access_vouchers" ON public.vouchers FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "cloud_full_access_archives" ON public.cloud_archives FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "cloud_full_access_audit" ON public.audit_chain FOR ALL USING (true) WITH CHECK (true);

-- إدراج شركة افتراضية أولى لضمان عمل النظام فوراً
INSERT INTO public.tenants (id, org_name, owner_email, plan_name, monthly_price, max_branches, max_users, status, expires_at)
VALUES ('default-org', 'الحاسوب العالمي', 'mrslslam829@gmail.com', 'Global Enterprise Ultra', 299, 10, 50, 'ACTIVE', '2027-12-31')
ON CONFLICT (id) DO NOTHING;
