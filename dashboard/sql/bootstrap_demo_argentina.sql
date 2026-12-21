-- Esquema inicial de RestoBot y carta de prueba argentina. Idempotente.
-- El cliente anon solo tendrá acceso a restaurantes y menú de prueba.
-- Pedidos, cuentas e interacciones quedan sin políticas anon.
begin;

create table if not exists public.restaurants (
 id uuid primary key default gen_random_uuid(), name text not null, public_name text,
 whatsapp_number text, address text, delivery_zones text,
 delivery_enabled boolean not null default true, local_enabled boolean not null default true,
 mesa_enabled boolean not null default true, cash_enabled boolean not null default true,
 mercadopago_enabled boolean not null default true, stats_enabled boolean not null default true,
 table_count integer not null default 12, opening_hours text, policies jsonb,
 metadata jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.menu_items (
 id uuid primary key default gen_random_uuid(),
 restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 name text not null, description text, category text, price numeric(12,2) not null default 0,
 tags text[] not null default '{}'::text[], available boolean not null default true,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index if not exists restaurants_name_lower_uidx on public.restaurants (lower(name));
create unique index if not exists menu_items_restaurant_name_lower_uidx
 on public.menu_items (restaurant_id, lower(name));
create index if not exists menu_items_restaurant_category_idx on public.menu_items (restaurant_id, category);

create table if not exists public.dashboard_users (
 id uuid primary key default gen_random_uuid(), username text not null, password_hash text not null,
 role text not null check (role in ('admin','encargado','delivery','kitchen','waiter')),
 label text, is_active boolean not null default true, delivery_work_weekdays integer[],
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index if not exists dashboard_users_username_lower_idx on public.dashboard_users (lower(username));

create table if not exists public.orders (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid references public.restaurants(id) on delete set null,
 customer_number text, customer_phone text, customer_chat_id text, bot_number text,
 items jsonb not null default '[]'::jsonb, address text, notes text, observacion text,
 status text not null default 'pending', fulfillment_type text, table_number integer,
 total_price numeric(12,2), total_amount numeric(12,2), subtotal_amount numeric(12,2),
 delivery_fee numeric(12,2), final_total_amount numeric(12,2), payment_method text, payment_status text,
 payment_paid_at timestamptz, payment_link text, mp_payment_id text, raw_request text,
 scheduled_delivery_at timestamptz, customer_notified_at timestamptz,
 pickup_ready_notify_requested_at timestamptz, pickup_ready_customer_notified_at timestamptz,
 kitchen_ready_at timestamptz, delivery_ready_broadcast_at timestamptz,
 delivery_claimed_by_user_id uuid references public.dashboard_users(id) on delete set null,
 delivery_claimed_at timestamptz, delivery_issue_reported_at timestamptz, delivery_issue_reason text,
 delivery_issue_reported_by_user_id uuid references public.dashboard_users(id) on delete set null,
 delivery_issue_acknowledged_at timestamptz, delivery_denial_reason text,
 delivery_en_route_customer_notified_at timestamptz, delivery_total_confirmed_at timestamptz,
 delivered_at timestamptz, cancelled_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists orders_restaurant_created_idx on public.orders (restaurant_id, created_at desc);
create index if not exists orders_status_created_idx on public.orders (status, created_at desc);

create table if not exists public.bot_interactions (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid references public.restaurants(id) on delete set null,
 customer_number text, bot_number text, message_type text not null default 'text',
 user_message text, bot_response text, metadata jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now()
);
create index if not exists bot_interactions_tenant_customer_created_idx
 on public.bot_interactions (restaurant_id, customer_number, created_at desc);
create table if not exists public.stock_items (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 name text not null, current_stock numeric not null default 0 check (current_stock >= 0), unit text not null default 'UNIDAD',
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (restaurant_id, name)
);
create table if not exists public.stock_recipes (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 name text not null, preparation text, created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(), unique (restaurant_id, name)
);
create table if not exists public.stock_recipe_ingredients (
 id uuid primary key default gen_random_uuid(), recipe_id uuid not null references public.stock_recipes(id) on delete cascade,
 ingredient_name text not null, quantity numeric not null default 1 check (quantity > 0),
 unit text not null default 'UNIDAD', created_at timestamptz not null default now(), unique (recipe_id, ingredient_name)
);

grant usage on schema public to anon, authenticated;
grant usage on schema public to service_role;
grant select on public.restaurants to anon;
grant select, insert, update, delete on public.menu_items to anon;
grant select, insert, update, delete on public.restaurants, public.menu_items, public.orders,
 public.dashboard_users, public.stock_items, public.stock_recipes, public.stock_recipe_ingredients to authenticated;
grant select, insert on public.bot_interactions to authenticated;
grant select, insert, update, delete on public.restaurants, public.menu_items, public.orders,
 public.dashboard_users, public.bot_interactions, public.stock_items, public.stock_recipes,
 public.stock_recipe_ingredients to service_role;
revoke all privileges on public.restaurants, public.menu_items, public.orders, public.dashboard_users,
 public.bot_interactions, public.stock_items, public.stock_recipes, public.stock_recipe_ingredients from anon;
grant select on public.restaurants to anon;
grant select, insert, update, delete on public.menu_items to anon;
alter table public.restaurants enable row level security;
alter table public.menu_items enable row level security;
alter table public.orders enable row level security;
alter table public.dashboard_users enable row level security;
alter table public.bot_interactions enable row level security;
alter table public.stock_items enable row level security;
alter table public.stock_recipes enable row level security;
alter table public.stock_recipe_ingredients enable row level security;
drop policy if exists restobot_demo_anon_all on public.restaurants;
drop policy if exists restobot_demo_anon_all on public.menu_items;
drop policy if exists restobot_demo_anon_all on public.orders;
drop policy if exists restobot_demo_anon_all on public.dashboard_users;
drop policy if exists restobot_demo_anon_all on public.bot_interactions;
drop policy if exists restobot_demo_anon_all on public.stock_items;
drop policy if exists restobot_demo_anon_all on public.stock_recipes;
drop policy if exists restobot_demo_anon_all on public.stock_recipe_ingredients;
drop policy if exists restobot_demo_anon_read on public.restaurants;
create policy restobot_demo_anon_read on public.restaurants for select to anon using (true);
drop policy if exists restobot_demo_anon_menu on public.menu_items;
create policy restobot_demo_anon_menu on public.menu_items for all to anon using (true) with check (true);

insert into public.restaurants (name, public_name, address, opening_hours, table_count, metadata)
values ('RestoBot Pruebas Argentina', 'RestoBot Pruebas Argentina', 'Dirección de prueba, Buenos Aires',
 'Todos los días 12:00–23:00', 12, jsonb_build_object('demo', true, 'currency', 'ARS'))
on conflict ( (lower(name)) ) do update set public_name = excluded.public_name,
 address = excluded.address, opening_hours = excluded.opening_hours, table_count = excluded.table_count,
 metadata = coalesce(public.restaurants.metadata, '{}'::jsonb) || excluded.metadata, updated_at = now();

with restaurant as (
 select id from public.restaurants where lower(name) = lower('RestoBot Pruebas Argentina') limit 1
), menu(name, description, category, price) as (values
 ('Empanada de carne', 'Empanada criolla al horno con carne cortada a cuchillo.', 'Entradas', 2200::numeric),
 ('Empanada de jamón y queso', 'Empanada al horno de jamón cocido y queso.', 'Entradas', 2000::numeric),
 ('Provoleta', 'Queso provolone a la parrilla con orégano.', 'Entradas', 7800::numeric),
 ('Milanesa napolitana', 'Milanesa de ternera con salsa, jamón y mozzarella.', 'Platos principales', 14500::numeric),
 ('Milanesa con papas fritas', 'Milanesa de ternera acompañada de papas fritas.', 'Platos principales', 13200::numeric),
 ('Asado de tira', 'Asado de tira a la parrilla con ensalada mixta.', 'Parrilla', 18900::numeric),
 ('Vacío a la parrilla', 'Vacío argentino a la parrilla con papas rústicas.', 'Parrilla', 20500::numeric),
 ('Choripán', 'Chorizo a la parrilla en pan francés con chimichurri.', 'Parrilla', 6900::numeric),
 ('Sándwich de bondiola', 'Bondiola braseada, cebolla y salsa criolla en pan.', 'Sándwiches', 11800::numeric),
 ('Locro criollo', 'Guiso tradicional de maíz, porotos, zapallo y carnes.', 'Platos principales', 12700::numeric),
 ('Flan casero con dulce de leche', 'Flan casero servido con dulce de leche.', 'Postres', 5200::numeric),
 ('Alfajor de maicena', 'Alfajor artesanal de maicena relleno de dulce de leche.', 'Postres', 2800::numeric),
 ('Limonada', 'Limonada casera.', 'Bebidas', 3200::numeric),
 ('Agua mineral', 'Botella de agua mineral sin gas.', 'Bebidas', 2100::numeric)
)
insert into public.menu_items (restaurant_id, name, description, category, price, available)
select restaurant.id, menu.name, menu.description, menu.category, menu.price, true from restaurant cross join menu
on conflict (restaurant_id, (lower(name))) do update set description = excluded.description,
 category = excluded.category, price = excluded.price, available = true, updated_at = now();

do $$ begin
 alter publication supabase_realtime add table public.orders;
exception when duplicate_object then null; when undefined_object then null;
end $$;
notify pgrst, 'reload schema';
commit;

select r.name as restaurante, count(m.id) as articulos_menu
from public.restaurants r left join public.menu_items m on m.restaurant_id = r.id
where lower(r.name) = lower('RestoBot Pruebas Argentina') group by r.name;
