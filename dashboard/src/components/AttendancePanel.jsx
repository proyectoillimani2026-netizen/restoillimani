import { useCallback, useEffect, useMemo, useState } from "react";
import { getSession } from "../lib/auth";

const DAYS = [
  [1, "Lunes"], [2, "Martes"], [3, "Miércoles"], [4, "Jueves"],
  [5, "Viernes"], [6, "Sábado"], [0, "Domingo"]
];
const ROLES = { delivery: "Delivery", waiter: "Mozo", kitchen: "Cocina" };

async function attendanceApi(path, body = {}) {
  const session = getSession();
  let response;
  try {
    response = await fetch(`/api/dashboard/attendance/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {})
      },
      body: JSON.stringify(body)
    });
  } catch {
    return { error: "No se pudo contactar al servidor del dashboard." };
  }
  const result = await response.json().catch(() => ({}));
  return response.ok ? result : { error: result.error || "No se pudo cargar asistencia." };
}

function localDateTime(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("es-AR", {
    dateStyle: "short", timeStyle: "medium", timeZone: "America/Argentina/Buenos_Aires"
  }).format(new Date(value));
}

export default function AttendancePanel({ restaurantId }) {
  const [users, setUsers] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [events, setEvents] = useState([]);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [workDays, setWorkDays] = useState({});
  const [trackCheckout, setTrackCheckout] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    const result = await attendanceApi("admin/data", { restaurantId });
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setError("");
    setUsers(result.users || []);
    setSchedules(result.schedules || []);
    setEvents(result.events || []);
  }, [restaurantId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const record = schedules.find((item) => item.dashboard_user_id === selectedUserId);
    setWorkDays(record?.work_days || {});
    setTrackCheckout(record?.track_checkout !== false);
  }, [schedules, selectedUserId]);

  const selectedUser = users.find((user) => user.id === selectedUserId);
  const recentEvents = useMemo(() => events.slice(0, 100), [events]);

  async function saveSchedule(event) {
    event.preventDefault();
    if (!selectedUserId) return;
    setSaving(true);
    setError("");
    setMessage("");
    const result = await attendanceApi("admin/schedule", {
      restaurantId, userId: selectedUserId, workDays, trackCheckout
    });
    setSaving(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setMessage("Horario guardado.");
    await load();
  }

  function updateDay(day, patch) {
    setWorkDays((current) => {
      const next = { ...current };
      const old = next[String(day)] || { start: "09:00", end: "17:00" };
      if (patch.enabled === false) delete next[String(day)];
      else next[String(day)] = { start: old.start, end: old.end, ...patch };
      return next;
    });
  }

  function openKiosk() {
    window.open("/asistencia/kiosco", "_blank", "noopener,noreferrer");
  }

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">Control horario</h2>
          <p className="mt-1 text-sm text-slate-400">Entradas y salidas de delivery, mozos y cocina.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={load} className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">Actualizar</button>
          <button type="button" onClick={openKiosk} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400">Abrir pantalla QR</button>
        </div>
      </div>

      {error ? <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div> : null}
      {message ? <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">{message}</div> : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(360px,0.9fr)]">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="mb-3 text-sm font-semibold text-slate-200">Horarios por empleado</h3>
          <label className="mb-4 block text-xs text-slate-400">
            Empleado
            <select value={selectedUserId} onChange={(event) => setSelectedUserId(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100">
              <option value="">Seleccionar empleado</option>
              {users.map((user) => <option key={user.id} value={user.id}>{user.label || user.username} · {ROLES[user.role]}</option>)}
            </select>
          </label>
          {selectedUser ? (
            <form onSubmit={saveSchedule} className="space-y-3">
              {DAYS.map(([day, label]) => {
                const value = workDays[String(day)];
                return (
                  <div key={day} className="grid grid-cols-[1fr_105px_105px] items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                    <label className="flex items-center gap-2 text-sm text-slate-200">
                      <input type="checkbox" checked={Boolean(value)} onChange={(event) => updateDay(day, { enabled: event.target.checked })} />
                      {label}
                    </label>
                    <input aria-label={`${label} entrada`} type="time" disabled={!value} value={value?.start || "09:00"} onChange={(event) => updateDay(day, { start: event.target.value })} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs disabled:opacity-40" />
                    <input aria-label={`${label} salida`} type="time" disabled={!value} value={value?.end || "17:00"} onChange={(event) => updateDay(day, { end: event.target.value })} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs disabled:opacity-40" />
                  </div>
                );
              })}
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input type="checkbox" checked={trackCheckout} onChange={(event) => setTrackCheckout(event.target.checked)} />
                Registrar también la hora de salida
              </label>
              <button type="submit" disabled={saving} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50">{saving ? "Guardando…" : "Guardar horario"}</button>
            </form>
          ) : <p className="text-sm text-slate-500">Elegí un empleado para definir sus días y horarios.</p>}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="mb-3 text-sm font-semibold text-slate-200">Últimas marcas</h3>
          {loading ? <p className="text-sm text-slate-500">Cargando…</p> : recentEvents.length ? (
            <div className="max-h-[560px] space-y-2 overflow-y-auto">
              {recentEvents.map((event) => (
                <article key={event.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                  <div>
                    <p className="text-sm font-medium text-slate-100">{event.username} <span className="text-xs text-slate-500">· {ROLES[event.role]}</span></p>
                    <p className="text-xs text-slate-400">{localDateTime(event.scanned_at)}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${event.action === "check_in" ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-200"}`}>
                    {event.action === "check_in" ? "Entrada" : "Salida"}
                  </span>
                </article>
              ))}
            </div>
          ) : <p className="text-sm text-slate-500">Todavía no hay marcas de asistencia.</p>}
        </div>
      </div>
    </section>
  );
}
