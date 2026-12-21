import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { getSession } from "../lib/auth";

async function api(path, body = {}) {
  const session = getSession();
  const endpoint = path === "restaurant/current"
    ? "/api/dashboard/restaurant/current"
    : `/api/dashboard/attendance/${path}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {})
    },
    body: JSON.stringify(body)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "No se pudo activar el fichaje.");
  return result;
}

export default function AttendanceKiosk() {
  const [restaurantId, setRestaurantId] = useState("");
  const [restaurantName, setRestaurantName] = useState("");
  const [qrImage, setQrImage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [renewedAt, setRenewedAt] = useState(null);

  const renewQr = useCallback(async (rid) => {
    try {
      const result = await api("kiosk/open", { restaurantId: rid });
      const url = `${window.location.origin}/asistencia/escanear?ticket=${encodeURIComponent(result.ticket)}`;
      setQrImage(await QRCode.toDataURL(url, { width: 460, margin: 2, errorCorrectionLevel: "H" }));
      setRenewedAt(new Date());
      setError("");
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api("restaurant/current").then((result) => {
      if (!active) return;
      if (!result.data?.id) throw new Error("No se encontró el restaurante del panel.");
      setRestaurantId(result.data.id);
      setRestaurantName(result.data.name || "");
      return renewQr(result.data.id);
    }).catch((err) => active && setError(err.message)).finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [renewQr]);

  useEffect(() => {
    if (!restaurantId) return undefined;
    const interval = window.setInterval(() => renewQr(restaurantId), 90_000);
    return () => window.clearInterval(interval);
  }, [restaurantId, renewQr]);

  return (
    <main className="dark min-h-screen bg-slate-950 px-4 py-6 text-slate-100 sm:px-8">
      <div className="mx-auto max-w-4xl">
        <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-emerald-300">RestoBot · Fichaje activo</p>
            <h1 className="mt-1 text-2xl font-bold">{restaurantName || "Pantalla de asistencia"}</h1>
          </div>
          <button type="button" onClick={() => window.close()} className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300">Cerrar pantalla</button>
        </header>
        {error ? <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div> : null}
        <section className="mx-auto flex max-w-2xl flex-col items-center rounded-2xl border border-slate-800 bg-slate-900 p-5 text-center sm:p-8">
          <div className="mb-4 rounded-full bg-emerald-500/15 px-4 py-2 text-sm font-semibold text-emerald-300">● Registro habilitado</div>
          <h2 className="text-xl font-semibold">Escaneá este QR para fichar</h2>
          <p className="mt-2 max-w-lg text-sm text-slate-400">Abrí la cámara de tu teléfono, escaneá el código y escribí tu usuario y contraseña de empleado. La marca se registra al confirmar.</p>
          {qrImage ? <img src={qrImage} alt="Código QR compartido para registrar asistencia" className="my-5 aspect-square w-full max-w-[460px] rounded-xl bg-white p-2" /> : <div className="my-5 flex aspect-square w-full max-w-[460px] items-center justify-center rounded-xl bg-slate-950 text-sm text-slate-500">{loading ? "Activando fichaje…" : "QR no disponible"}</div>}
          <p className="text-xs text-slate-500">El código se renueva cada 90 segundos. Dejá esta pestaña abierta durante el turno.</p>
          {renewedAt ? <p className="mt-2 text-xs text-slate-600">Última renovación: {renewedAt.toLocaleTimeString("es-AR")}</p> : null}
        </section>
      </div>
    </main>
  );
}
