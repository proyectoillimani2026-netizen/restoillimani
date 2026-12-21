const SESSION_KEY = "restobot_session_v1";
export const SESSION_REVALIDATE_MS = 120_000;

export const SESSION_ROLES = ["admin", "encargado", "delivery", "kitchen", "waiter", "maestro"];
export const DB_USER_ROLES = ["admin", "encargado", "delivery", "kitchen", "waiter"];

export const ROLE_LABELS = {
  admin: "Restaurante (admin)",
  encargado: "Encargado",
  delivery: "Repartidor (delivery)",
  kitchen: "Cocina",
  waiter: "Mozo",
  maestro: "Maestro"
};

async function apiRequest(path, token, body = {}) {
  let response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    });
  } catch {
    return { error: "No se pudo contactar al servidor local del dashboard." };
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) return { error: result.error || "Error de acceso.", status: response.status };
  return result;
}

export function getSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !SESSION_ROLES.includes(parsed.role) || !parsed.token) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveSession(session) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // La sesión sigue activa en memoria aunque localStorage no esté disponible.
  }
}

export async function validateStoredSession(session = getSession()) {
  if (!session) return { ok: false, reason: "missing" };
  const result = await apiRequest("/api/dashboard/session", session.token);
  if (result.error) {
    return result.status === 401
      ? { ok: false, reason: "invalid_session" }
      : { ok: true, session, warning: result.error };
  }
  const nextSession = { ...result.session, token: session.token };
  saveSession(nextSession);
  return { ok: true, session: nextSession };
}

export async function login({ username, password } = {}) {
  const result = await apiRequest("/api/dashboard/auth", null, {
    username: String(username || "").trim(),
    password: String(password || "")
  });
  if (result.error) return { ok: false, error: result.error };
  if (!result.session || !SESSION_ROLES.includes(result.session.role) || !result.session.token) {
    return { ok: false, error: "El servidor devolvió una sesión inválida." };
  }
  saveSession(result.session);
  return { ok: true, session: result.session };
}

export function logout() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // No-op
  }
}
