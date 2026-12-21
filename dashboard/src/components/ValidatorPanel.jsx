import { useCallback, useEffect, useMemo, useState } from "react";
import { getSession } from "../lib/auth";

const MONEY = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 });
const DATE = (value) => value ? new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(value)) : "—";

async function validatorApi(path, body) {
  const session = getSession();
  const response = await fetch(`/api/dashboard/validator/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}) },
    body: JSON.stringify(body)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "No se pudo cargar el validador.");
  return result;
}

function stageOf(order) {
  if (order.validation?.waiter_completed_at || order.status === "delivered") return "completed";
  if (order.validation?.admin_validated_at) return "validated";
  return "pending";
}

function total(order) {
  const value = Number(order.final_total_amount ?? order.total_amount ?? order.total_price ?? order.subtotal_amount ?? 0);
  return Number.isFinite(value) ? MONEY.format(value) : "—";
}

function waiterName(order) {
  const match = String(order.notes || "").match(/(?:^|·)\s*Mozo:\s*([^·]+)/i);
  return match?.[1]?.trim() || "Mozo sin identificar";
}

function itemSummary(items) {
  if (!Array.isArray(items) || !items.length) return "Sin detalle de productos";
  const grouped = new Map();
  for (const item of items) {
    const name = typeof item === "string" ? item : String(item?.name || item?.nombre || "Producto");
    const quantity = typeof item === "object" && item ? Number(item.quantity ?? item.qty ?? 1) : 1;
    const safeQuantity = Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
    grouped.set(name, (grouped.get(name) || 0) + safeQuantity);
  }
  return [...grouped.entries()].map(([name, quantity]) => `${quantity} × ${name}`).join(", ");
}

export default function ValidatorPanel({ restaurantId }) {
  const [orders, setOrders] = useState([]);
  const [expanded, setExpanded] = useState({ pending: true, validated: false, completed: false });
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    try {
      const result = await validatorApi("admin/list", { restaurantId });
      setOrders(result.data || []);
      setError("");
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }, [restaurantId]);

  useEffect(() => { load(); }, [load]);
  const counts = useMemo(() => ({
    pending: orders.filter((order) => stageOf(order) === "pending").length,
    validated: orders.filter((order) => stageOf(order) === "validated").length,
    completed: orders.filter((order) => stageOf(order) === "completed").length
  }), [orders]);
  const deliveredBy = useMemo(() => {
    const countsByUser = new Map();
    for (const order of orders) {
      const name = order.validation?.waiter_username;
      if (name) countsByUser.set(name, (countsByUser.get(name) || 0) + 1);
    }
    return [...countsByUser.entries()].sort((a, b) => b[1] - a[1]);
  }, [orders]);

  async function approve(order) {
    setSavingId(String(order.id)); setError("");
    try {
      await validatorApi("admin/approve", { restaurantId, orderId: order.id });
      await load();
      setExpanded((current) => ({ ...current, validated: true }));
    } catch (err) { setError(err.message); }
    finally { setSavingId(""); }
  }

  const tabs = [["pending", "Por validar"], ["validated", "Validados"], ["completed", "Completos"]];
  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
        <div><h2 className="text-lg font-semibold">Validador de pedidos</h2><p className="mt-1 text-sm text-slate-400">Los pedidos del mozo aparecen al crearse. No necesitan confirmación de cocina.</p></div>
        <button onClick={load} className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200">Actualizar</button>
      </header>
      {error ? <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</p> : null}
      {deliveredBy.length ? <div className="rounded-xl border border-slate-800 bg-slate-900 p-3 text-sm"><span className="mr-2 text-slate-400">Entregas completadas por:</span>{deliveredBy.map(([name, count]) => <span key={name} className="mr-2 inline-block rounded-full bg-slate-800 px-2 py-1 text-slate-200">{name}: {count}</span>)}</div> : null}
      <div className="space-y-3">
        {tabs.map(([key, label]) => {
          const sectionOrders = orders.filter((order) => stageOf(order) === key);
          const isOpen = Boolean(expanded[key]);
          const panelId = `validator-${key}-orders`;
          const summary = sectionOrders.slice(0, 2).map((order) => order.fulfillment_type === "mesa" ? `Mesa ${order.table_number || "—"}` : "Delivery").join(" · ");
          return <section key={key} className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
            <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => setExpanded((current) => ({ ...current, [key]: !current[key] }))} className="flex w-full items-center justify-between gap-4 p-4 text-left hover:bg-slate-800/50">
              <span><span className="block font-semibold">{label}</span><span className="mt-1 block text-xs text-slate-400">{isOpen ? (sectionOrders.length ? "Pedidos y detalles" : "Sin pedidos en esta etapa") : (summary || "Sin pedidos")}</span></span>
              <span className="flex items-center gap-3"><strong className="rounded-full bg-slate-800 px-3 py-1 text-sm">{counts[key]}</strong><span aria-hidden="true" className="text-lg text-slate-400">{isOpen ? "−" : "+"}</span></span>
            </button>
            {isOpen ? <div id={panelId} className="space-y-3 border-t border-slate-800 p-3">
              {loading ? <p className="p-4 text-center text-sm text-slate-400">Cargando pedidos…</p> : sectionOrders.length ? sectionOrders.map((order) => {
                const validation = order.validation;
                return <article key={order.id} className="rounded-lg border border-slate-800 bg-slate-950/50 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-mono text-xs text-slate-500">#{String(order.id).slice(0, 8)} · {DATE(order.created_at)}</p><h3 className="mt-1 font-semibold">{order.fulfillment_type === "mesa" ? `Mesa ${order.table_number || "—"}` : order.address || "Delivery mozo"}</h3><p className="mt-1 text-sm text-slate-300"><span className="text-slate-500">Pedido:</span> {itemSummary(order.items)}</p><p className="mt-1 text-sm text-slate-400">Mozo: {validation?.waiter_username || waiterName(order)} · Cliente: {order.customer_number || "—"} · Total: {total(order)}</p><p className="mt-1 text-xs text-slate-500">Pago: {order.payment_method || "pendiente"} · Estado: {order.status || "—"}</p></div><span className="rounded-full bg-slate-800 px-2 py-1 text-xs text-slate-300">{key === "pending" ? "Esperando admin" : key === "validated" ? "Esperando entrega del mozo" : "Pedido completo"}</span></div>
                  {key === "pending" ? <button disabled={savingId === String(order.id)} onClick={() => approve(order)} className="mt-3 rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50">{savingId === String(order.id) ? "Validando…" : "Validar para entrega"}</button> : null}
                  {validation?.admin_validated_at ? <p className="mt-3 text-xs text-slate-400">Validó {validation.admin_username} · {DATE(validation.admin_validated_at)}</p> : null}
                  {validation?.waiter_completed_at ? <p className="mt-1 text-xs text-emerald-300">Entregó {validation.waiter_username || "mozo"} · {DATE(validation.waiter_completed_at)} · cobró {validation.customer_payment_method || order.payment_method}</p> : order.status === "delivered" ? <p className="mt-1 text-xs text-slate-500">Entrega anterior al validador; no hay cuenta de mozo registrada.</p> : null}
                </article>;
              }) : <p className="p-4 text-center text-sm text-slate-400">No hay pedidos en esta etapa.</p>}
            </div> : null}
          </section>;
        })}
      </div>
    </section>
  );
}
