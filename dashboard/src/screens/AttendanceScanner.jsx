import { useEffect, useRef, useState } from "react";

function ticketFromValue(raw) {
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/asistencia/escanear")) return "";
    return url.searchParams.get("ticket") || "";
  } catch {
    return "";
  }
}

export default function AttendanceScanner() {
  const [ticket, setTicket] = useState(() => new URLSearchParams(window.location.search).get("ticket") || "");
  const [manualValue, setManualValue] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [sending, setSending] = useState(false);
  const videoRef = useRef(null);

  useEffect(() => {
    if (!scanning) return undefined;
    let stopped = false;
    let stream;
    let frameId;
    let detector;
    const detect = async () => {
      if (stopped) return;
      const video = videoRef.current;
      if (video?.readyState >= 2) {
        try {
          const codes = await detector.detect(video);
          const found = codes.map((code) => ticketFromValue(code.rawValue)).find(Boolean);
          if (found) {
            setTicket(found);
            setScanning(false);
            return;
          }
        } catch { /* Keep scanning while the camera warms up. */ }
      }
      frameId = window.requestAnimationFrame(detect);
    };
    (async () => {
      if (!("BarcodeDetector" in window)) {
        setError("Este navegador no incluye lector QR. Usá la cámara del teléfono para abrir el enlace del código.");
        setScanning(false);
        return;
      }
      try {
        detector = new window.BarcodeDetector({ formats: ["qr_code"] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stopped) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        detect();
      } catch {
        setError("No se pudo iniciar la cámara. Revisá el permiso o usá la cámara normal del teléfono para abrir el QR.");
        setScanning(false);
      }
    })();
    return () => {
      stopped = true;
      if (frameId) window.cancelAnimationFrame(frameId);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [scanning]);

  async function submitAttendance(event) {
    event.preventDefault();
    if (!ticket || !username.trim() || !password) return;
    setSending(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/dashboard/attendance/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket, username: username.trim(), password })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "No se pudo registrar la asistencia.");
      const kind = result.event.action === "check_in" ? "Entrada" : "Salida";
      const time = new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(result.event.scanned_at));
      setMessage(`${kind} registrada para ${result.event.username} a las ${time}.`);
      setPassword("");
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  function submitManual(event) {
    event.preventDefault();
    const value = manualValue.startsWith("http") ? ticketFromValue(manualValue) : manualValue.trim();
    if (value) {
      setTicket(value);
      setError("");
    } else setError("El enlace no contiene un QR de fichaje válido.");
  }

  return (
    <main className="dark min-h-screen bg-slate-950 px-4 py-8 text-slate-100">
      <section className="mx-auto max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
        <div className="text-center">
          <p className="text-xs uppercase tracking-[0.2em] text-emerald-300">RestoBot · Asistencia</p>
          <h1 className="mt-2 text-2xl font-bold">Registrar horario</h1>
          <p className="mt-2 text-sm text-slate-400">Escaneá el QR activo y validá tu usuario para registrar tu entrada o salida.</p>
        </div>

        {!ticket ? (
          <>
            {scanning ? <video ref={videoRef} playsInline muted className="mx-auto mt-5 aspect-square w-full max-w-sm rounded-xl bg-black object-cover" /> : null}
            <button type="button" onClick={() => { setError(""); setScanning(true); }} className="mt-5 h-12 w-full rounded-lg bg-emerald-500 text-sm font-bold text-slate-950">{scanning ? "Buscando QR…" : "Escanear QR"}</button>
            <details className="mt-5 text-sm text-slate-400">
              <summary className="cursor-pointer">Abrir enlace de fichaje manualmente</summary>
              <form onSubmit={submitManual} className="mt-3 flex gap-2">
                <input value={manualValue} onChange={(event) => setManualValue(event.target.value)} placeholder="Enlace del QR" className="h-10 min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm" />
                <button className="rounded-lg border border-slate-700 px-3 text-sm">Abrir</button>
              </form>
            </details>
          </>
        ) : (
          <form onSubmit={submitAttendance} className="mt-5 space-y-3">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">QR válido. Ingresá tus credenciales para confirmar la marca.</div>
            <label className="block text-sm text-slate-300">Usuario
              <input required autoCapitalize="none" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} className="mt-1 h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-base text-white" />
            </label>
            <label className="block text-sm text-slate-300">Contraseña
              <input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1 h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-base text-white" />
            </label>
            <button disabled={sending} className="h-12 w-full rounded-lg bg-emerald-500 font-bold text-slate-950 disabled:opacity-50">{sending ? "Validando…" : "Registrar asistencia"}</button>
          </form>
        )}

        {message ? <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">{message}</div> : null}
        {error ? <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">{error}</div> : null}
      </section>
    </main>
  );
}
