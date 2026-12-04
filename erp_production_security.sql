-- ============================================================================
-- morsl_erp - Production Security, Multi-Tenant RLS, Indexes & Safe RPC
-- يُنفّذ في Supabase SQL Editor بعد erp_complete_core.sql
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. جدول عضوية المستخدمين وصلاحياتهم وعزلهم بالشركة والفرع
CREATE TABLE IF NOT EXISTS public.org_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL,
  branch_id text NOT NULL DEFAULT 'main-branch',
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'staff'
    CHECK (role IN ('owner', 'admin', 'accountant', 'cashier', 'warehouse_keeper', 'staff')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_org_memberships_user_active
  ON public.org_memberships (user_id, is_active);

CREATE INDEX IF NOT EXISTS idx_org_memberships_org_role
  ON public.org_memberships (organization_id, role);

ALTER TABLE public.org_memberships ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_memberships_select_own ON public.org_memberships;
CREATE POLICY org_memberships_select_own
  ON public.org_memberships
  FOR SELECT
  USING (auth.uid() = user_id);

-- دالة مساعدة للتحقق من انتماء المستخدم الحالي للشركة المحددة
CREATE OR REPLACE FUNCTION public.is_org_member(target_org_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_memberships m
    WHERE m.organization_id = target_org_id
      AND m.user_id = auth.uid()
      AND m.is_active = true
  );
$$;

-- 2. جدول تسلسل أرقام المستندات والفواتير لمنع التعارض بين الفروع
CREATE TABLE IF NOT EXISTS public.doc_number_sequences (
  organization_id text NOT NULL,
  branch_id text NOT NULL DEFAULT 'main-branch',
  doc_type text NOT NULL,
  prefix text NOT NULL DEFAULT 'DOC',
  last_number bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, branch_id, doc_type)
);

ALTER TABLE public.doc_number_sequences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS doc_sequences_tenant_isolation ON public.doc_number_sequences;
CREATE POLICY doc_sequences_tenant_isolation
  ON public.doc_number_sequences
  FOR ALL
  USING (public.is_org_member(organization_id))
  WITH CHECK (public.is_org_member(organization_id));

-- دالة آمنة (RPC) لتوليد رقم مستند/فاتورة متسلسل وفريد لكل شركة وفرع ونوع مستند
CREATE OR REPLACE FUNCTION public.next_doc_number_rpc(
  p_organization_id text,
  p_branch_id text DEFAULT 'main-branch',
  p_doc_type text DEFAULT 'invoice',
  p_prefix text DEFAULT 'INV'
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_org text := COALESCE(NULLIF(trim(p_organization_id), ''), '');
  v_clean_branch text := COALESCE(NULLIF(trim(p_branch_id), ''), 'main-branch');
  v_clean_type text := COALESCE(NULLIF(trim(p_doc_type), ''), 'invoice');
  v_clean_prefix text := COALESCE(NULLIF(trim(p_prefix), ''), 'INV');
  v_next_num bigint;
BEGIN
  IF v_clean_org = '' THEN
    RAISE EXCEPTION 'organization_id is required';
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_org_member(v_clean_org) THEN
    RAISE EXCEPTION 'Access denied for organization %', v_clean_org;
  END IF;

  INSERT INTO public.doc_number_sequences (
    organization_id, branch_id, doc_type, prefix, last_number, updated_at
  )
  VALUES (
    v_clean_org, v_clean_branch, v_clean_type, v_clean_prefix, 1, now()
  )
  ON CONFLICT (organization_id, branch_id, doc_type)
  DO UPDATE SET
    last_number = public.doc_number_sequences.last_number + 1,
    prefix = COALESCE(EXCLUDED.prefix, public.doc_number_sequences.prefix),
    updated_at = now()
  RETURNING last_number INTO v_next_num;

  RETURN format(
    '%s-%s-%s-%s',
    v_clean_prefix,
    upper(regexp_replace(v_clean_branch, '[^a-zA-Z0-9_-]+', '', 'g')),
    to_char(now(), 'YYYYMM'),
    lpad(v_next_num::text, 6, '0')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.next_doc_number_rpc(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.next_doc_number_rpc(text, text, text, text) TO authenticated, service_role;

-- 3. تفعيل RLS وسياسات العزل + الفهارس المركّبة تلقائياً على جميع جداول المنظومة
DO $$
DECLARE
  r record;
  v_has_created_at boolean;
  v_has_doc_type boolean;
  v_has_account_code boolean;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema
     AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND t.table_type = 'BASE TABLE'
      AND c.column_name = 'organization_id'
      AND c.table_name <> 'org_memberships'
  LOOP
    -- تفعيل Row Level Security
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.table_name);

    -- سياسة العزل الكامل حسب organization_id و auth.uid()
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON public.%I', r.table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON public.%I
         FOR ALL
         USING (public.is_org_member(organization_id::text))
         WITH CHECK (public.is_org_member(organization_id::text))',
      r.table_name
    );

    -- فهرس أساسي للشركة
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON public.%I (organization_id)',
      'idx_' || r.table_name || '_org',
      r.table_name
    );

    -- فهرس مركّب مع created_at إن وجد
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.table_name AND column_name = 'created_at'
    ) INTO v_has_created_at;

    IF v_has_created_at THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (organization_id, created_at DESC)',
        'idx_' || r.table_name || '_org_created',
        r.table_name
      );
    END IF;

    -- فهرس مركّب مع doc_type إن وجد
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.table_name AND column_name = 'doc_type'
    ) INTO v_has_doc_type;

    IF v_has_doc_type THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (organization_id, doc_type)',
        'idx_' || r.table_name || '_org_doctype',
        r.table_name
      );
    END IF;

    -- فهرس مركّب مع account_code إن وجد
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.table_name AND column_name = 'account_code'
    ) INTO v_has_account_code;

    IF v_has_account_code THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (organization_id, account_code)',
        'idx_' || r.table_name || '_org_account',
        r.table_name
      );
    END IF;
  END LOOP;
END;
$$;
