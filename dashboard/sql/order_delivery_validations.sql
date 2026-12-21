-- Circuito de validacion: admin autoriza el pedido y el mozo registra entrega y cobro.
create table if not exists public.order_delivery_validations (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  order_id uuid not null unique references public.orders(id) on delete cascade,
  admin_user_id uuid references public.dashboard_users(id) on delete set null,
  admin_username text not null,
  admin_validated_at timestamptz not null default now(),
  waiter_user_id uuid references public.dashboard_users(id) on delete set null,
  waiter_username text,
  waiter_completed_at timestamptz,
  customer_payment_method text check (customer_payment_method in ('efectivo', 'transferencia')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (waiter_completed_at is null and customer_payment_method is null)
    or (waiter_completed_at is not null and customer_payment_method is not null)
  )
);

create index if not exists order_delivery_validations_restaurant_stage_idx
  on public.order_delivery_validations (restaurant_id, waiter_completed_at, admin_validated_at desc);

alter table public.order_delivery_validations enable row level security;
revoke all on public.order_delivery_validations from anon, authenticated;
grant select, insert, update, delete on public.order_delivery_validations to service_role;
