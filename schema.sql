-- مخطط قاعدة بيانات الحاسوب العالمي (PostgreSQL / Supabase) مع RLS وفهارس الأداء

create table if not exists public.organizations (
  id text primary key,
  name text not null,
  country_code text not null default 'SA',
  base_currency text not null default 'SAR',
  default_vat_pct numeric(6,2) not null default 15.00,
  created_at timestamptz not null default now()
);

create table if not exists public.accounts (
  id bigserial primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  code text not null,
  name text not null,
  type text not null check (type in ('asset', 'liability', 'equity', 'revenue', 'expense')),
  unique (organization_id, code)
);

create table if not exists public.items (
  id bigserial primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  sku text not null,
  name text not null,
  price numeric(18,2) not null default 0,
  avg_cost numeric(18,4) not null default 0,
  qty numeric(18,4) not null default 0,
  updated_at timestamptz not null default now(),
  unique (organization_id, sku)
);

create table if not exists public.sales (
  id bigserial primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  branch text not null default 'الفرع الرئيسي',
  idempotency_key text not null unique,
  customer text not null default 'عميل نقدي',
  sku text not null,
  qty numeric(18,4) not null,
  unit_price numeric(18,2) not null,
  currency text not null default 'SAR',
  fx_rate numeric(18,6) not null default 1,
  tax_pct numeric(6,2) not null default 15,
  net_base numeric(18,2) not null,
  tax_base numeric(18,2) not null,
  gross_base numeric(18,2) not null,
  cogs_base numeric(18,2) not null,
  tx_date date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.purchases (
  id bigserial primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  branch text not null default 'الفرع الرئيسي',
  idempotency_key text not null unique,
  supplier text not null default 'مورد عام',
  sku text not null,
  qty numeric(18,4) not null,
  unit_cost numeric(18,2) not null,
  new_wac numeric(18,4) not null,
  currency text not null default 'SAR',
  fx_rate numeric(18,6) not null default 1,
  tax_pct numeric(6,2) not null default 15,
  net_base numeric(18,2) not null,
  tax_base numeric(18,2) not null,
  gross_base numeric(18,2) not null,
  tx_date date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.returns (
  id text primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  branch_id text not null default 'الفرع الرئيسي',
  idempotency_key text not null unique,
  return_type text not null,
  ref text,
  party_name text,
  sku text,
  qty numeric(18,4) not null,
  amount numeric(18,2) not null,
  tx_date date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.journals (
  id bigserial primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  branch text not null default 'الفرع الرئيسي',
  idempotency_key text not null unique,
  tx_date date not null default current_date,
  description text not null,
  debit_acc text not null,
  credit_acc text not null,
  amount numeric(18,2) not null check (amount > 0),
  currency text not null default 'SAR',
  fx_rate numeric(18,6) not null default 1,
  created_at timestamptz not null default now()
);

create table if not exists public.closed_periods (
  id bigserial primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  period text not null,
  closed_by text,
  closed_at timestamptz not null default now(),
  unique (organization_id, period)
);

create table if not exists public.audit_logs (
  id bigserial primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  actor text not null,
  role text not null,
  action text not null,
  details text,
  created_at timestamptz not null default now()
);

create table if not exists public.sync_queue (
  idempotency_key text primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  branch_id text not null default 'الفرع الرئيسي',
  entity_type text not null,
  ref_id text not null,
  summary text,
  status text not null default 'pending',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_journals_org_date on public.journals (organization_id, tx_date);
create index if not exists idx_sales_org_date on public.sales (organization_id, tx_date);
create index if not exists idx_purchases_org_date on public.purchases (organization_id, tx_date);
create index if not exists idx_items_org_sku on public.items (organization_id, sku);
create index if not exists idx_audit_org_created on public.audit_logs (organization_id, created_at desc);

alter table public.organizations enable row level security;
alter table public.accounts enable row level security;
alter table public.items enable row level security;
alter table public.sales enable row level security;
alter table public.purchases enable row level security;
alter table public.returns enable row level security;
alter table public.journals enable row level security;
alter table public.closed_periods enable row level security;
alter table public.audit_logs enable row level security;
alter table public.sync_queue enable row level security;

create or replace function public.gc_current_org_id()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true)::jsonb->>'organization_id', ''),
    nullif(current_setting('app.current_org_id', true), ''),
    'default-org'
  );
$$;

drop policy if exists org_isolation_organizations on public.organizations;
create policy org_isolation_organizations on public.organizations
  for all using (id = public.gc_current_org_id())
  with check (id = public.gc_current_org_id());

drop policy if exists org_isolation_accounts on public.accounts;
create policy org_isolation_accounts on public.accounts
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_items on public.items;
create policy org_isolation_items on public.items
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_sales on public.sales;
create policy org_isolation_sales on public.sales
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_purchases on public.purchases;
create policy org_isolation_purchases on public.purchases
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_returns on public.returns;
create policy org_isolation_returns on public.returns
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_journals on public.journals;
create policy org_isolation_journals on public.journals
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_closed_periods on public.closed_periods;
create policy org_isolation_closed_periods on public.closed_periods
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_audit_logs on public.audit_logs;
create policy org_isolation_audit_logs on public.audit_logs
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());

drop policy if exists org_isolation_sync_queue on public.sync_queue;
create policy org_isolation_sync_queue on public.sync_queue
  for all using (organization_id = public.gc_current_org_id())
  with check (organization_id = public.gc_current_org_id());
