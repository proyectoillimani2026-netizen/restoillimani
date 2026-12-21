-- Fichaje por QR para el panel. El QR es temporal y cada escaneo exige la contraseña del empleado en el kiosco.
create table if not exists public.employee_work_schedules (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  dashboard_user_id uuid not null references public.dashboard_users(id) on delete cascade,
  work_days jsonb not null default '{}'::jsonb,
  track_checkout boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (restaurant_id, dashboard_user_id)
);

create table if not exists public.employee_attendance (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  dashboard_user_id uuid not null references public.dashboard_users(id) on delete cascade,
  username text not null,
  role text not null check (role in ('delivery', 'waiter', 'kitchen')),
  action text not null check (action in ('check_in', 'check_out')),
  scanned_at timestamptz not null default now(),
  qr_nonce text not null,
  created_at timestamptz not null default now(),
  unique (dashboard_user_id, qr_nonce)
);
create index if not exists employee_attendance_restaurant_time_idx
  on public.employee_attendance (restaurant_id, scanned_at desc);
create index if not exists employee_attendance_user_time_idx
  on public.employee_attendance (dashboard_user_id, scanned_at desc);

create table if not exists public.attendance_scan_intents (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  qr_nonce text not null,
  dashboard_user_id uuid not null references public.dashboard_users(id) on delete cascade,
  username text not null,
  role text not null check (role in ('delivery', 'waiter', 'kitchen')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  unique (qr_nonce, dashboard_user_id)
);
create index if not exists attendance_scan_intents_queue_idx
  on public.attendance_scan_intents (restaurant_id, created_at desc)
  where consumed_at is null;

alter table public.employee_work_schedules enable row level security;
alter table public.employee_attendance enable row level security;
alter table public.attendance_scan_intents enable row level security;
revoke all on public.employee_work_schedules, public.employee_attendance, public.attendance_scan_intents from anon, authenticated;
grant select, insert, update, delete on public.employee_work_schedules, public.employee_attendance, public.attendance_scan_intents to service_role;
