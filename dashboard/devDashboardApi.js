import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { createClient } from "@supabase/supabase-js";

const ROLES = ["admin", "encargado", "delivery", "kitchen", "waiter", "maestro"];
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function json(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") return JSON.parse(req.body || "{}");
    if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString("utf8") || "{}");
    if (typeof req.body === "object") return req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error("Payload demasiado grande.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function makeToken(payload, secret, ttlMs = SESSION_TTL_MS) {
  const encoded = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function readToken(req, secret) {
  const header = String(req.headers.authorization || "");
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const payload = verifySignedToken(token, secret);
  if (!payload || !ROLES.includes(payload.role)) return null;
  return payload;
}

function verifySignedToken(token, secret) {
  const [encoded, supplied] = token.split(".");
  if (!encoded || !supplied) return null;
  const expected = crypto.createHmac("sha256", secret).update(encoded).digest();
  let actual;
  try {
    actual = Buffer.from(supplied, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (Number(payload.exp) <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function sessionFor(payload, secret) {
  return { ...payload, token: makeToken(payload, secret) };
}

function isWaiterPanelOrder(order) {
  const notes = String(order?.notes || "").trim();
  return /^Mozo\s*·\s*Mesa:/i.test(notes) || /^Mozo\s*·\s*Delivery\b/i.test(notes) || /Origen:\s*mozo\b/i.test(notes);
}

export function dashboardApiPlugin(env) {
  const supabaseUrl = String(env.SUPABASE_URL || "").trim();
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const secret = String(env.DASHBOARD_SESSION_SECRET || serviceKey).trim();
  const supabase = supabaseUrl && serviceKey
    ? createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    : null;

  return {
    name: "restobot-local-dashboard-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || "/", "http://localhost");
        if (!url.pathname.startsWith("/api/dashboard/")) return next();
        if (req.method !== "POST") return json(res, 405, { error: "Método no permitido." });
        if (!supabase || !secret) return json(res, 503, { error: "Falta configurar Supabase service role en el .env del servidor." });

        let body;
        try {
          body = await readBody(req);
        } catch (error) {
          return json(res, 400, { error: error?.message || "JSON inválido." });
        }

        const path = url.pathname;
        const auth = path === "/api/dashboard/auth" ? null : readToken(req, secret);
        if (path === "/api/dashboard/auth") {
          const username = String(body.username || "").trim().toLowerCase();
          const password = String(body.password || "");
          let sessionPayload = null;

          if (username) {
            const { data, error } = await supabase.from("dashboard_users")
              .select("id, username, password_hash, role, is_active, delivery_work_weekdays, updated_at")
              .eq("username", username).maybeSingle();
            if (error) return json(res, 500, { error: `Error de acceso: ${error.message}` });
            let passwordOk = false;
            try { passwordOk = Boolean(data?.password_hash) && bcrypt.compareSync(password, data.password_hash); } catch { passwordOk = false; }
            if (!data || !data.is_active || !passwordOk || !ROLES.includes(data.role) || data.role === "maestro") {
              return json(res, 401, { error: "Usuario o contraseña incorrectos." });
            }
            if (data.role === "delivery" && Array.isArray(data.delivery_work_weekdays) && !data.delivery_work_weekdays.includes(new Date().getDay())) {
              return json(res, 401, { error: "Hoy no está habilitado el acceso para esta cuenta de reparto." });
            }
            sessionPayload = {
              role: data.role, username, userId: data.id, userUpdatedAt: String(data.updated_at || ""),
              loginSource: "db", loggedInAt: new Date().toISOString()
            };
          } else {
            const envPasswords = {
              maestro: env.DASHBOARD_MAESTRO_PASSWORD || env.VITE_MAESTRO_PASSWORD,
              admin: env.DASHBOARD_ADMIN_PASSWORD || env.VITE_ADMIN_PASSWORD,
              delivery: env.DASHBOARD_DELIVERY_PASSWORD || env.VITE_DELIVERY_PASSWORD,
              kitchen: env.DASHBOARD_KITCHEN_PASSWORD || env.VITE_KITCHEN_PASSWORD,
              waiter: env.DASHBOARD_WAITER_PASSWORD || env.VITE_WAITER_PASSWORD
            };
            const role = ["maestro", "admin", "delivery", "kitchen", "waiter"]
              .find((candidate) => envPasswords[candidate] && password === String(envPasswords[candidate]).trim());
            if (!role) return json(res, 401, { error: "Contraseña incorrecta." });
            sessionPayload = { role, loginSource: "env", loggedInAt: new Date().toISOString() };
          }
          return json(res, 200, { ok: true, session: sessionFor(sessionPayload, secret) });
        }

        if (!auth && path !== "/api/dashboard/attendance/scan") return json(res, 401, { error: "Sesión inválida o vencida." });

        if (path === "/api/dashboard/session") {
          if (auth.loginSource === "db") {
            const { data, error } = await supabase.from("dashboard_users")
              .select("role, is_active, updated_at").eq("id", auth.userId).maybeSingle();
            if (error) return json(res, 503, { error: "No se pudo validar la sesión." });
            if (!data || !data.is_active || data.role !== auth.role || String(data.updated_at || "") !== String(auth.userUpdatedAt || "")) {
              return json(res, 401, { error: "La sesión dejó de ser válida." });
            }
          }
          return json(res, 200, { ok: true, session: auth });
        }

        if (path === "/api/dashboard/restaurant/current") {
          if (!new Set(["admin", "maestro", "encargado"]).has(auth.role)) return json(res, 403, { error: "Acceso denegado." });
          const columns = "id, name, whatsapp_number, delivery_enabled, local_enabled, mesa_enabled, cash_enabled, mercadopago_enabled, stats_enabled, table_count, metadata";
          let { data, error } = await supabase.from("restaurants").select(columns).order("id", { ascending: true }).limit(200);
          if (error) return json(res, 500, { error: error.message });
          const configuredNumber = String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || "").replace(/\D/g, "");
          const matches = configuredNumber
            ? (data || []).find((row) => String(row.whatsapp_number || "").replace(/\D/g, "") === configuredNumber)
            : null;
          const restaurant = matches || (!configuredNumber ? (data || [])[0] : null);
          return json(res, 200, { data: restaurant || null });
        }

        if (path.startsWith("/api/dashboard/validator/")) {
          const adminRoles = ["admin", "maestro"];
          const waiterRoles = ["waiter"];
          const restaurantId = String(body.restaurantId || "");
          if (!restaurantId) return json(res, 400, { error: "Falta restaurantId." });

          if (path === "/api/dashboard/validator/admin/list") {
            if (!adminRoles.includes(auth.role)) return json(res, 403, { error: "Acceso denegado." });
            const [{ data: orders, error: ordersError }, { data: records, error: recordsError }] = await Promise.all([
              supabase.from("orders").select("*").eq("restaurant_id", restaurantId)
                .neq("status", "cancelled").order("created_at", { ascending: false }).limit(1000),
              supabase.from("order_delivery_validations").select("*").eq("restaurant_id", restaurantId)
            ]);
            if (ordersError) return json(res, 500, { error: ordersError.message });
            if (recordsError) return json(res, 500, { error: recordsError.message });
            const byOrder = new Map((records || []).map((record) => [String(record.order_id), record]));
            return json(res, 200, { data: (orders || []).filter(isWaiterPanelOrder).map((order) => ({
              ...order,
              validation: byOrder.get(String(order.id)) || (order.status === "delivered" ? { waiter_completed_at: order.delivered_at, legacy: true } : null)
            })) });
          }

          if (path === "/api/dashboard/validator/admin/approve") {
            if (!adminRoles.includes(auth.role)) return json(res, 403, { error: "Acceso denegado." });
            const orderId = String(body.orderId || "");
            const { data: order, error: orderError } = await supabase.from("orders").select("id, status, fulfillment_type, notes")
              .eq("id", orderId).eq("restaurant_id", restaurantId).maybeSingle();
            if (orderError) return json(res, 500, { error: orderError.message });
            if (!order || !isWaiterPanelOrder(order) || !["mesa", "delivery_mozo"].includes(order.fulfillment_type) || order.status === "cancelled") {
              return json(res, 400, { error: "El pedido no está disponible para validación." });
            }
            const { data, error } = await supabase.from("order_delivery_validations").insert({
              restaurant_id: restaurantId, order_id: orderId,
              admin_user_id: auth.userId || null, admin_username: auth.username || auth.role,
              admin_validated_at: new Date().toISOString()
            }).select("*").single();
            if (error) return json(res, error.code === "23505" ? 409 : 500, { error: error.code === "23505" ? "Este pedido ya fue validado." : error.message });
            return json(res, 200, { ok: true, data });
          }

          if (path === "/api/dashboard/validator/waiter/list") {
            if (!waiterRoles.includes(auth.role) || auth.loginSource !== "db" || !auth.userId) return json(res, 403, { error: "Ingresá con la cuenta personal del mozo." });
            const { data: records, error } = await supabase.from("order_delivery_validations").select("*")
              .eq("restaurant_id", restaurantId).not("admin_validated_at", "is", null).order("admin_validated_at", { ascending: false });
            if (error) return json(res, 500, { error: error.message });
            const ids = (records || []).map((record) => record.order_id);
            const { data: orders, error: ordersError } = ids.length
              ? await supabase.from("orders").select("*").eq("restaurant_id", restaurantId).in("id", ids)
              : { data: [], error: null };
            if (ordersError) return json(res, 500, { error: ordersError.message });
            const byId = new Map((orders || []).map((order) => [String(order.id), order]));
            return json(res, 200, { data: (records || []).map((record) => ({ ...record, order: byId.get(String(record.order_id)) || null })) });
          }

          if (path === "/api/dashboard/validator/waiter/complete") {
            if (!waiterRoles.includes(auth.role) || auth.loginSource !== "db" || !auth.userId) return json(res, 403, { error: "Ingresá con la cuenta personal del mozo." });
            const recordId = String(body.recordId || "");
            const paymentMethod = String(body.paymentMethod || "");
            if (!["efectivo", "transferencia"].includes(paymentMethod)) return json(res, 400, { error: "Elegí efectivo o transferencia." });
            const { data: record, error: recordError } = await supabase.from("order_delivery_validations").select("id, order_id, waiter_completed_at")
              .eq("id", recordId).eq("restaurant_id", restaurantId).not("admin_validated_at", "is", null).maybeSingle();
            if (recordError) return json(res, 500, { error: recordError.message });
            if (!record) return json(res, 404, { error: "No se encontró la validación del pedido." });
            if (record.waiter_completed_at) return json(res, 409, { error: "Este pedido ya fue completado." });
            const completedAt = new Date().toISOString();
            const { data: updatedOrder, error: orderError } = await supabase.from("orders").update({
              status: "delivered", delivered_at: completedAt,
              payment_method: paymentMethod, payment_status: "paid", payment_paid_at: completedAt
            }).eq("id", record.order_id).eq("restaurant_id", restaurantId).neq("status", "cancelled").neq("status", "delivered").select("id").maybeSingle();
            if (orderError) return json(res, 500, { error: orderError.message });
            if (!updatedOrder) return json(res, 409, { error: "El pedido ya se cerró o fue cancelado." });
            const { data, error } = await supabase.from("order_delivery_validations").update({
              waiter_user_id: auth.userId, waiter_username: auth.username,
              waiter_completed_at: completedAt, customer_payment_method: paymentMethod, updated_at: completedAt
            }).eq("id", recordId).is("waiter_completed_at", null).select("*").maybeSingle();
            if (error) return json(res, 500, { error: error.message });
            if (!data) return json(res, 409, { error: "El pedido ya fue completado por otro mozo." });
            return json(res, 200, { ok: true, data });
          }

          return json(res, 404, { error: "Ruta del validador no encontrada." });
        }

        const ATTENDANCE_ROLES = ["delivery", "waiter", "kitchen"];
        const ADMIN_ROLES = ["admin", "maestro"];
        if (path.startsWith("/api/dashboard/attendance/")) {
          const restaurantId = String(body.restaurantId || "");
          if (["/api/dashboard/attendance/kiosk/open", "/api/dashboard/attendance/admin/data", "/api/dashboard/attendance/admin/schedule", "/api/dashboard/attendance/kiosk/queue", "/api/dashboard/attendance/kiosk/confirm"].includes(path) && !ADMIN_ROLES.includes(auth.role)) {
            return json(res, 403, { error: "Acceso denegado." });
          }
          if (path === "/api/dashboard/attendance/kiosk/open") {
            if (!restaurantId) return json(res, 400, { error: "Falta restaurantId." });
            const nonce = crypto.randomBytes(24).toString("base64url");
            const ticket = makeToken({ kind: "attendance_qr", nonce, restaurantId }, secret, 120_000);
            return json(res, 200, { ticket, expiresAt: Date.now() + 120_000 });
          }

          const ticket = String(body.ticket || "");
          const ticketPath = ["/api/dashboard/attendance/scan", "/api/dashboard/attendance/kiosk/queue", "/api/dashboard/attendance/kiosk/confirm"].includes(path);
          const ticketPayload = ticketPath ? verifySignedToken(ticket, secret) : null;
          if (ticketPath && (!ticketPayload || ticketPayload.kind !== "attendance_qr" || !ticketPayload.nonce || !ticketPayload.restaurantId)) {
            return json(res, 401, { error: "El QR venció. Escaneá el código nuevo que aparece en pantalla." });
          }

          if (path === "/api/dashboard/attendance/scan") {
            const username = String(body.username || "").trim().toLowerCase();
            const password = String(body.password || "");
            if (!username || !password) return json(res, 400, { error: "Ingresá tu usuario y contraseña." });
            const { data: user, error: userError } = await supabase.from("dashboard_users")
              .select("id, username, password_hash, role, is_active").eq("username", username).maybeSingle();
            if (userError) return json(res, 500, { error: userError.message });
            let passwordOk = false;
            try { passwordOk = Boolean(user?.password_hash) && bcrypt.compareSync(password, user.password_hash); } catch { passwordOk = false; }
            if (!user || !user.is_active || !ATTENDANCE_ROLES.includes(user.role) || !passwordOk) {
              return json(res, 401, { error: "Usuario o contraseña incorrectos, o cuenta no habilitada para fichar." });
            }
            const { data: schedule } = await supabase.from("employee_work_schedules")
              .select("track_checkout").eq("restaurant_id", ticketPayload.restaurantId)
              .eq("dashboard_user_id", user.id).maybeSingle();
            const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
            const todayStart = new Date(`${todayKey}T00:00:00-03:00`).toISOString();
            const { data: recent, error: recentError } = await supabase.from("employee_attendance")
              .select("action").eq("restaurant_id", ticketPayload.restaurantId)
              .eq("dashboard_user_id", user.id).gte("scanned_at", todayStart)
              .order("scanned_at", { ascending: false }).limit(1).maybeSingle();
            if (recentError) return json(res, 500, { error: recentError.message });
            const needsCheckout = schedule?.track_checkout !== false;
            if (recent?.action === "check_in" && !needsCheckout) {
              return json(res, 409, { error: "Tu entrada de hoy ya quedó registrada." });
            }
            const action = recent?.action === "check_in" ? "check_out" : "check_in";
            const { data: event, error } = await supabase.from("employee_attendance").insert({
              restaurant_id: ticketPayload.restaurantId, qr_nonce: ticketPayload.nonce,
              dashboard_user_id: user.id, username: user.username, role: user.role, action
            }).select("id, action, scanned_at, username, role").single();
            if (error) {
              if (error.code === "23505") return json(res, 409, { error: "Este QR ya registró una marca para tu usuario. Esperá a que cambie y volvé a escanear si necesitás otra marca." });
              return json(res, 500, { error: error.message });
            }
            return json(res, 200, { ok: true, event });
          }

          if (path === "/api/dashboard/attendance/kiosk/queue") {
            const { data, error } = await supabase.from("attendance_scan_intents")
              .select("id, username, role, created_at, expires_at")
              .eq("restaurant_id", ticketPayload.restaurantId).is("consumed_at", null)
              .gt("expires_at", new Date().toISOString()).order("created_at", { ascending: true }).limit(20);
            if (error) return json(res, 500, { error: error.message });
            return json(res, 200, { data: data || [] });
          }

          if (path === "/api/dashboard/attendance/kiosk/confirm") {
            const intentId = String(body.intentId || "");
            const password = String(body.password || "");
            if (!intentId || !password) return json(res, 400, { error: "Escaneá el QR y escribí tu contraseña." });
            const { data: intent, error: intentError } = await supabase.from("attendance_scan_intents")
              .select("id, restaurant_id, qr_nonce, dashboard_user_id, username, role, expires_at, consumed_at")
              .eq("id", intentId).maybeSingle();
            if (intentError) return json(res, 500, { error: intentError.message });
            if (!intent || intent.consumed_at || new Date(intent.expires_at).getTime() <= Date.now()) {
              return json(res, 410, { error: "El escaneo venció o ya se utilizó. Pedile al empleado que escanee el QR nuevo." });
            }
            const { data: user, error: userError } = await supabase.from("dashboard_users")
              .select("id, username, password_hash, role, is_active")
              .eq("id", intent.dashboard_user_id).maybeSingle();
            let passwordOk = false;
            try { passwordOk = Boolean(user?.password_hash) && bcrypt.compareSync(password, user.password_hash); } catch { passwordOk = false; }
            if (userError) return json(res, 500, { error: userError.message });
            if (!user || !user.is_active || user.username !== intent.username || user.role !== intent.role || !ATTENDANCE_ROLES.includes(user.role) || !passwordOk) {
              return json(res, 401, { error: "Contraseña incorrecta para la cuenta que escaneó." });
            }

            const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
            const todayStart = new Date(`${todayKey}T00:00:00-03:00`).toISOString();
            const { data: schedule } = await supabase.from("employee_work_schedules")
              .select("track_checkout").eq("restaurant_id", intent.restaurant_id)
              .eq("dashboard_user_id", user.id).maybeSingle();
            const { data: recent, error: recentError } = await supabase.from("employee_attendance")
              .select("action, scanned_at").eq("restaurant_id", intent.restaurant_id)
              .eq("dashboard_user_id", user.id).gte("scanned_at", todayStart)
              .order("scanned_at", { ascending: false }).limit(1).maybeSingle();
            if (recentError) return json(res, 500, { error: recentError.message });
            const needsCheckout = schedule?.track_checkout !== false;
            let action = "check_in";
            if (recent?.action === "check_in") {
              if (!needsCheckout) {
                await supabase.from("attendance_scan_intents").update({ consumed_at: new Date().toISOString() }).eq("id", intent.id).is("consumed_at", null);
                return json(res, 200, { ok: true, action: "already_checked_in", username: user.username });
              }
              action = "check_out";
            }
            const { data: event, error: eventError } = await supabase.from("employee_attendance").insert({
              restaurant_id: intent.restaurant_id, dashboard_user_id: user.id,
              username: user.username, role: user.role, action, qr_nonce: intent.qr_nonce
            }).select("id, action, scanned_at, username, role").single();
            if (eventError) {
              if (eventError.code === "23505") return json(res, 409, { error: "Este QR ya registró tu marca." });
              return json(res, 500, { error: eventError.message });
            }
            await supabase.from("attendance_scan_intents").update({ consumed_at: new Date().toISOString() }).eq("id", intent.id).is("consumed_at", null);
            return json(res, 200, { ok: true, event });
          }

          if (path === "/api/dashboard/attendance/admin/data") {
            if (!restaurantId) return json(res, 400, { error: "Falta restaurantId." });
            const { data: users, error: usersError } = await supabase.from("dashboard_users")
              .select("id, username, role, label, is_active").eq("is_active", true)
              .in("role", ATTENDANCE_ROLES).order("username", { ascending: true });
            if (usersError) return json(res, 500, { error: usersError.message });
            const { data: schedules, error: scheduleError } = await supabase.from("employee_work_schedules")
              .select("dashboard_user_id, work_days, track_checkout, updated_at").eq("restaurant_id", restaurantId);
            if (scheduleError) return json(res, 500, { error: scheduleError.message });
            let query = supabase.from("employee_attendance").select("id, dashboard_user_id, username, role, action, scanned_at")
              .eq("restaurant_id", restaurantId).order("scanned_at", { ascending: false }).limit(500);
            if (body.from) query = query.gte("scanned_at", String(body.from));
            if (body.to) query = query.lte("scanned_at", String(body.to));
            const { data: events, error: eventsError } = await query;
            if (eventsError) return json(res, 500, { error: eventsError.message });
            return json(res, 200, { users: users || [], schedules: schedules || [], events: events || [] });
          }

          if (path === "/api/dashboard/attendance/admin/schedule") {
            if (!restaurantId) return json(res, 400, { error: "Falta restaurantId." });
            const userId = String(body.userId || "");
            const workDays = body.workDays && typeof body.workDays === "object" && !Array.isArray(body.workDays) ? body.workDays : {};
            if (!userId) return json(res, 400, { error: "Falta empleado." });
            for (const [day, hours] of Object.entries(workDays)) {
              if (!/^[0-6]$/.test(day) || !hours || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(hours.start || "")) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(hours.end || ""))) {
                return json(res, 400, { error: "Revisá los días y horarios configurados." });
              }
            }
            const { data: user, error: userError } = await supabase.from("dashboard_users")
              .select("id, role, is_active").eq("id", userId).maybeSingle();
            if (userError) return json(res, 500, { error: userError.message });
            if (!user || !user.is_active || !ATTENDANCE_ROLES.includes(user.role)) return json(res, 400, { error: "Empleado inválido." });
            const { error } = await supabase.from("employee_work_schedules").upsert({
              restaurant_id: restaurantId, dashboard_user_id: userId, work_days: workDays,
              track_checkout: body.trackCheckout !== false, updated_at: new Date().toISOString()
            }, { onConflict: "restaurant_id,dashboard_user_id" });
            if (error) return json(res, 500, { error: error.message });
            return json(res, 200, { ok: true });
          }

          return json(res, 404, { error: "Ruta de asistencia no encontrada." });
        }

        if (path === "/api/dashboard/orders/waiter-list") {
          if (auth.role !== "waiter") return json(res, 403, { error: "Solo una cuenta de mozo puede ver estos pedidos." });
          const restaurantId = String(body.restaurantId || "");
          const configuredNumber = String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "").replace(/\D/g, "");
          const { data: restaurants, error: restaurantError } = await supabase.from("restaurants")
            .select("id, whatsapp_number").order("id", { ascending: true }).limit(200);
          if (restaurantError) return json(res, 500, { error: restaurantError.message });
          const tenant = configuredNumber
            ? (restaurants || []).find((row) => String(row.whatsapp_number || "").replace(/\D/g, "") === configuredNumber)
            : (restaurants || [])[0];
          if (!tenant || String(tenant.id) !== restaurantId) return json(res, 403, { error: "El restaurante del panel no coincide." });
          const sinceIso = new Date(Date.now() - 18 * 60 * 60 * 1000).toISOString();
          const { data, error } = await supabase.from("orders").select("*")
            .eq("restaurant_id", restaurantId).gte("created_at", sinceIso)
            .order("created_at", { ascending: false }).limit(200);
          if (error) return json(res, 500, { error: error.message });
          return json(res, 200, { data: data || [] });
        }

        if (path === "/api/dashboard/orders/waiter-payment-confirm") {
          if (auth.role !== "waiter") return json(res, 403, { error: "Solo una cuenta de mozo puede confirmar el pago." });
          const orderId = String(body.orderId || "");
          const restaurantId = String(body.restaurantId || "");
          const configuredNumber = String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "").replace(/\D/g, "");
          const { data: restaurants, error: restaurantError } = await supabase.from("restaurants")
            .select("id, whatsapp_number").order("id", { ascending: true }).limit(200);
          if (restaurantError) return json(res, 500, { error: restaurantError.message });
          const tenant = configuredNumber
            ? (restaurants || []).find((row) => String(row.whatsapp_number || "").replace(/\D/g, "") === configuredNumber)
            : (restaurants || [])[0];
          if (!tenant || String(tenant.id) !== restaurantId) return json(res, 403, { error: "El restaurante del panel no coincide." });
          const { data, error } = await supabase.from("orders").update({
            payment_status: "paid", payment_paid_at: new Date().toISOString()
          }).eq("id", orderId).eq("restaurant_id", restaurantId).eq("fulfillment_type", "mesa")
            .neq("status", "cancelled").select("*").maybeSingle();
          if (error) return json(res, 500, { error: error.message });
          if (!data) return json(res, 409, { error: "El pedido no se encontró, ya se cerró o no corresponde a una mesa." });
          return json(res, 200, { data });
        }

        if (["/api/dashboard/orders/kitchen-list", "/api/dashboard/orders/delivery-list"].includes(path)) {
          const requiredRole = path.endsWith("kitchen-list") ? "kitchen" : "delivery";
          if (auth.role !== requiredRole) return json(res, 403, { error: "Acceso denegado." });
          const restaurantId = String(body.restaurantId || "");
          const configuredNumber = String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "").replace(/\D/g, "");
          const { data: restaurants, error: restaurantError } = await supabase.from("restaurants")
            .select("id, whatsapp_number").order("id", { ascending: true }).limit(200);
          if (restaurantError) return json(res, 500, { error: restaurantError.message });
          const tenant = configuredNumber
            ? (restaurants || []).find((row) => String(row.whatsapp_number || "").replace(/\D/g, "") === configuredNumber)
            : (restaurants || [])[0];
          if (!tenant || String(tenant.id) !== restaurantId) return json(res, 403, { error: "El restaurante del panel no coincide." });
          const sinceIso = new Date(Date.now() - 18 * 60 * 60 * 1000).toISOString();
          const { data, error } = await supabase.from("orders").select("*")
            .eq("restaurant_id", restaurantId).gte("created_at", sinceIso)
            .order("created_at", { ascending: requiredRole === "kitchen" }).limit(300);
          if (error) return json(res, 500, { error: error.message });
          return json(res, 200, { data: data || [] });
        }

        if (path === "/api/dashboard/orders/admin-update") {
          if (!new Set(["admin", "maestro", "encargado"]).has(auth.role)) return json(res, 403, { error: "Acceso denegado." });
          const orderId = String(body.orderId || "");
          const restaurantId = String(body.restaurantId || "");
          const allowed = new Set([
            "status", "cancelled_at", "delivered_at", "payment_status", "payment_paid_at",
            "pickup_ready_notify_requested_at", "delivery_fee", "final_total_amount", "delivery_denial_reason",
            "delivery_issue_acknowledged_at", "delivery_ready_broadcast_at", "delivery_claimed_by_user_id",
            "delivery_claimed_at", "delivery_issue_reported_at", "delivery_issue_reason", "delivery_issue_reported_by_user_id"
          ]);
          const patch = Object.fromEntries(Object.entries(body.patch || {}).filter(([key]) => allowed.has(key)));
          if (!orderId || !restaurantId || !Object.keys(patch).length) return json(res, 400, { error: "La actualización del pedido está vacía o incompleta." });
          const configuredNumber = String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "").replace(/\D/g, "");
          const { data: restaurants, error: restaurantError } = await supabase.from("restaurants").select("id, whatsapp_number").order("id", { ascending: true }).limit(200);
          if (restaurantError) return json(res, 500, { error: restaurantError.message });
          const tenant = configuredNumber ? (restaurants || []).find((row) => String(row.whatsapp_number || "").replace(/\D/g, "") === configuredNumber) : (restaurants || [])[0];
          if (!tenant || String(tenant.id) !== restaurantId) return json(res, 403, { error: "El restaurante del panel no coincide." });
          let query = supabase.from("orders").update(patch).eq("id", orderId).eq("restaurant_id", restaurantId);
          if (body.expectedStatus) query = query.eq("status", String(body.expectedStatus));
          for (const status of Array.isArray(body.notStatuses) ? body.notStatuses : []) query = query.neq("status", String(status));
          const { data, error } = await query.select("*").maybeSingle();
          if (error) return json(res, 500, { error: error.message });
          if (!data) return json(res, 409, { error: "El pedido cambió o ya no está disponible para esta acción." });
          return json(res, 200, { data });
        }

        if (path === "/api/dashboard/orders/delivery-action") {
          if (auth.role !== "delivery") return json(res, 403, { error: "Solo un repartidor puede modificar la entrega." });
          const sessionUserId = auth.loginSource === "db" ? String(auth.userId || "") : "";
          const orderId = String(body.orderId || "");
          const restaurantId = String(body.restaurantId || "");
          const action = String(body.action || "");
          if (!orderId || !restaurantId) return json(res, 400, { error: "Falta pedido o restaurante." });
          const configuredNumber = String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "").replace(/\D/g, "");
          const { data: restaurants, error: restaurantError } = await supabase.from("restaurants").select("id, whatsapp_number").order("id", { ascending: true }).limit(200);
          if (restaurantError) return json(res, 500, { error: restaurantError.message });
          const tenant = configuredNumber ? (restaurants || []).find((row) => String(row.whatsapp_number || "").replace(/\D/g, "") === configuredNumber) : (restaurants || [])[0];
          if (!tenant || String(tenant.id) !== restaurantId) return json(res, 403, { error: "El restaurante del panel no coincide." });
          const { data: order, error: orderError } = await supabase.from("orders").select("*")
            .eq("id", orderId).eq("restaurant_id", restaurantId).maybeSingle();
          if (orderError) return json(res, 500, { error: orderError.message });
          if (!order) return json(res, 404, { error: "No se encontró el pedido." });
          let patch = {};
          let query = null;
          if (action === "claim") {
            if (!sessionUserId) return json(res, 403, { error: "Iniciá sesión con tu usuario personal para tomar pedidos." });
            if (order.delivery_claimed_by_user_id || !order.delivery_ready_broadcast_at) return json(res, 409, { error: "Otro repartidor ya tomó el pedido o todavía no está disponible." });
            patch = { delivery_claimed_by_user_id: sessionUserId, delivery_claimed_at: new Date().toISOString() };
            query = supabase.from("orders").update(patch).eq("id", orderId).eq("restaurant_id", restaurantId).is("delivery_claimed_by_user_id", null).not("delivery_ready_broadcast_at", "is", null);
          } else if (action === "issue") {
            const reason = String(body.reason || "").trim();
            if (!sessionUserId || !reason) return json(res, 400, { error: "Escribí el motivo del problema desde una cuenta personal de repartidor." });
            if (order.delivery_claimed_by_user_id && order.delivery_claimed_by_user_id !== sessionUserId) return json(res, 403, { error: "Este pedido no está asignado a tu usuario." });
            patch = { delivery_issue_reported_at: new Date().toISOString(), delivery_issue_reason: reason.slice(0, 500), delivery_issue_reported_by_user_id: sessionUserId };
            if (order.delivery_claimed_by_user_id) query = query.eq("delivery_claimed_by_user_id", sessionUserId);
          } else if (action === "cancel") {
            if (!sessionUserId || order.delivery_issue_reported_by_user_id !== sessionUserId) return json(res, 403, { error: "Solo podés cancelar una incidencia que reportaste vos." });
            if (["cancelled", "delivered"].includes(order.status)) return json(res, 409, { error: "El pedido ya está cerrado." });
            patch = { status: "cancelled", cancelled_at: new Date().toISOString() };
            query = supabase.from("orders").update(patch).eq("id", orderId).eq("restaurant_id", restaurantId).eq("delivery_issue_reported_by_user_id", sessionUserId).neq("status", "cancelled").neq("status", "delivered");
          } else if (action === "delivered") {
            if (["cancelled", "delivered"].includes(order.status)) return json(res, 409, { error: "El pedido ya está cerrado." });
            if (sessionUserId && order.delivery_ready_broadcast_at && order.delivery_claimed_by_user_id !== sessionUserId) return json(res, 403, { error: "Este pedido no está asignado a tu usuario." });
            const now = new Date().toISOString();
            patch = { status: "delivered", delivered_at: now };
            if (String(body.paymentMethod || "") === "efectivo" && order.payment_status !== "paid") patch = { ...patch, payment_method: "efectivo", payment_status: "paid", payment_paid_at: now };
            query = supabase.from("orders").update(patch).eq("id", orderId).eq("restaurant_id", restaurantId).neq("status", "delivered").neq("status", "cancelled");
            if (sessionUserId && order.delivery_ready_broadcast_at) query = query.eq("delivery_claimed_by_user_id", sessionUserId);
          } else if (action === "revert") {
            if (order.status !== "delivered") return json(res, 409, { error: "El pedido no figura entregado." });
            const deliveredAt = new Date(order.delivered_at || 0).getTime();
            if (!deliveredAt || Date.now() - deliveredAt > 15 * 60 * 1000) return json(res, 403, { error: "La entrega solo puede revertirse durante los primeros 15 minutos." });
            const paidAt = order.payment_paid_at ? new Date(order.payment_paid_at).getTime() : null;
            const codMarked = ["cash", "efectivo"].includes(String(order.payment_method || "").toLowerCase()) && paidAt && Math.abs(paidAt - deliveredAt) < 15_000;
            patch = { status: "confirmed", delivered_at: null, delivery_claimed_by_user_id: null, delivery_claimed_at: null };
            if (codMarked) patch = { ...patch, payment_status: "pending", payment_paid_at: null };
            query = supabase.from("orders").update(patch).eq("id", orderId).eq("restaurant_id", restaurantId).eq("status", "delivered");
          } else return json(res, 400, { error: "Acción de repartidor inválida." });
          if (!query) query = supabase.from("orders").update(patch).eq("id", orderId).eq("restaurant_id", restaurantId);
          const { data, error } = await query.select("*").maybeSingle();
          if (error) return json(res, 500, { error: error.message });
          if (!data) return json(res, 409, { error: "El pedido cambió o ya no está disponible para esta acción." });
          return json(res, 200, { data });
        }

        if (path === "/api/dashboard/orders/create") {
          if (auth.role !== "waiter") return json(res, 403, { error: "Solo una cuenta de mozo puede crear pedidos desde este formulario." });
          if (auth.loginSource === "db") {
            const { data: user, error: userError } = await supabase.from("dashboard_users")
              .select("id, role, is_active").eq("id", auth.userId).maybeSingle();
            if (userError) return json(res, 500, { error: userError.message });
            if (!user || !user.is_active || user.role !== "waiter") return json(res, 401, { error: "La cuenta de mozo ya no está activa." });
          }
          const restaurantId = String(body.restaurantId || "");
          if (!restaurantId) return json(res, 400, { error: "Falta el restaurante del pedido." });
          const configuredNumber = String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "").replace(/\D/g, "");
          const { data: restaurants, error: restaurantError } = await supabase.from("restaurants")
            .select("id, whatsapp_number").order("id", { ascending: true }).limit(200);
          if (restaurantError) return json(res, 500, { error: restaurantError.message });
          const tenant = configuredNumber
            ? (restaurants || []).find((row) => String(row.whatsapp_number || "").replace(/\D/g, "") === configuredNumber)
            : (restaurants || [])[0];
          if (!tenant || String(tenant.id) !== restaurantId) return json(res, 403, { error: "El restaurante del pedido no coincide con el panel." });

          const order = body.order && typeof body.order === "object" ? body.order : {};
          const fulfillmentType = String(order.fulfillment_type || "mesa");
          if (!["mesa", "delivery_mozo"].includes(fulfillmentType)) return json(res, 400, { error: "Modalidad de pedido inválida." });
          const items = Array.isArray(order.items) ? order.items : [];
          if (!items.length || items.length > 100) return json(res, 400, { error: "El pedido debe tener entre 1 y 100 productos." });
          const amount = Number(order.total_amount ?? order.total_price ?? 0);
          if (!Number.isFinite(amount) || amount <= 0) return json(res, 400, { error: "El total del pedido no es válido." });
          const waiterName = String(auth.username || "").trim();
          const notes = fulfillmentType === "delivery_mozo"
            ? `Mozo · Delivery${waiterName ? ` · Mozo: ${waiterName}` : ""}`
            : `Mozo · Mesa: ${Number(order.table_number) || 0}${waiterName ? ` · Mozo: ${waiterName}` : ""}`;
          const createdAt = new Date().toISOString();
          const row = {
            restaurant_id: tenant.id,
            customer_number: String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "0"),
            bot_number: String(env.VITE_BOT_WHATSAPP_NUMBER || env.BOT_WHATSAPP_NUMBER || env.DASHBOARD_BOT_WHATSAPP_NUMBER || env.WWEBJS_BOT_NUMBER || "0"),
            items, notes, status: "confirmed", fulfillment_type: fulfillmentType,
            payment_method: "pendiente",
            payment_status: "pending",
            payment_paid_at: null,
            total_price: amount, total_amount: amount, subtotal_amount: amount, created_at: createdAt
          };
          if (fulfillmentType === "mesa") row.table_number = Math.max(1, Number(order.table_number) || 1);
          else {
            const address = String(order.address || "").trim();
            if (!address) return json(res, 400, { error: "Falta la dirección de entrega." });
            row.address = address;
            if (order.scheduled_delivery_at) row.scheduled_delivery_at = String(order.scheduled_delivery_at);
          }
          if (String(order.observacion || "").trim()) row.observacion = String(order.observacion).trim().slice(0, 400);

          let result = await supabase.from("orders").insert(row).select("*").single();
          for (const optionalColumn of ["table_number", "scheduled_delivery_at", "observacion"]) {
            if (!result.error || !new RegExp(optionalColumn, "i").test(result.error.message || "")) continue;
            const fallback = { ...row };
            delete fallback[optionalColumn];
            result = await supabase.from("orders").insert(fallback).select("*").single();
          }
          if (result.error) return json(res, 500, { error: result.error.message });
          return json(res, 200, { ok: true, data: result.data });
        }

        if (path === "/api/dashboard/orders/list") {
          const paginated = body.page !== undefined;
          const allowedRoles = paginated ? ["admin", "maestro", "encargado"] : ["admin", "maestro"];
          if (!new Set(allowedRoles).has(auth.role)) return json(res, 403, { error: "Acceso denegado." });
          const restaurantId = String(body.restaurantId || "");
          if (!restaurantId) return json(res, 400, { error: "Falta restaurantId." });
          const filters = body.filters || {};
          const makeQuery = (includeObservation = true) => {
            let query = supabase.from("orders").select("*", { count: paginated ? "exact" : undefined })
              .eq("restaurant_id", restaurantId).order("created_at", { ascending: false });
            if (filters.status && filters.status !== "all") query = query.eq("status", String(filters.status));
            if (filters.paymentMethod && filters.paymentMethod !== "all") query = query.eq("payment_method", String(filters.paymentMethod));
            if (filters.fulfillmentType && filters.fulfillmentType !== "all") query = query.eq("fulfillment_type", String(filters.fulfillmentType));
            const from = filters.dateFrom || body.from;
            const to = filters.dateTo || body.to;
            if (from) query = query.gte("created_at", String(from));
            if (to) query = query.lte("created_at", String(to));
            const search = String(filters.search || "").replace(/[%_]/g, "").trim();
            if (search) {
              const parts = ["customer_number", "address", "notes"];
              if (includeObservation) parts.push("observacion");
              query = query.or(parts.map((field) => `${field}.ilike.%${search}%`).join(","));
            }
            if (paginated) {
              const page = Math.max(0, Number.parseInt(body.page, 10) || 0);
              const pageSize = Math.min(100, Math.max(1, Number.parseInt(body.pageSize, 10) || 30));
              query = query.range(page * pageSize, page * pageSize + pageSize - 1);
            } else {
              query = query.limit(2000);
            }
            return query;
          };
          let result = await makeQuery();
          if (result.error && /observacion/i.test(result.error.message || "")) result = await makeQuery(false);
          if (result.error) return json(res, 500, { error: result.error.message });
          return json(res, 200, { data: result.data || [], count: result.count ?? null });
        }

        if (path.startsWith("/api/dashboard/users/")) {
          if (!new Set(["admin", "maestro"]).has(auth.role)) return json(res, 403, { error: "Acceso denegado." });
          if (path === "/api/dashboard/users/list") {
            const { data, error } = await supabase.from("dashboard_users")
              .select("id, username, role, label, is_active, delivery_work_weekdays, created_at, updated_at")
              .order("created_at", { ascending: false });
            if (error) return json(res, 500, { error: error.message });
            return json(res, 200, { data: data || [] });
          }
          if (path === "/api/dashboard/users/create") {
            const username = String(body.username || "").trim().toLowerCase();
            const password = String(body.password || "");
            const role = String(body.role || "");
            if (!/^[a-z0-9._-]{3,40}$/.test(username)) return json(res, 400, { error: "Usuario inválido." });
            if (password.length < 6) return json(res, 400, { error: "La contraseña debe tener al menos 6 caracteres." });
            if (!["admin", "encargado", "delivery", "kitchen", "waiter"].includes(role)) return json(res, 400, { error: "Rol inválido." });
            const { data, error } = await supabase.from("dashboard_users").insert({
              username, password_hash: bcrypt.hashSync(password, 10), role,
              label: String(body.label || "").trim() || null, is_active: true,
              delivery_work_weekdays: role === "delivery" ? body.delivery_work_weekdays : null
            }).select("id, username, role, label, is_active, delivery_work_weekdays, created_at, updated_at").single();
            if (error) return json(res, error.code === "23505" ? 409 : 500, { error: error.message, code: error.code });
            return json(res, 200, { data });
          }
          const id = String(body.id || "");
          if (!id) return json(res, 400, { error: "Falta id." });
          if (path === "/api/dashboard/users/update") {
            const allowed = ["username", "role", "label", "delivery_work_weekdays", "is_active"];
            const patch = Object.fromEntries(allowed
              .filter((key) => Object.hasOwn(body.patch || {}, key))
              .map((key) => [key, body.patch[key]]));
            if (patch.username != null) {
              patch.username = String(patch.username).trim().toLowerCase();
              if (!/^[a-z0-9._-]{3,40}$/.test(patch.username)) return json(res, 400, { error: "Usuario inválido." });
            }
            if (patch.role != null && !["admin", "encargado", "delivery", "kitchen", "waiter"].includes(patch.role)) {
              return json(res, 400, { error: "Rol inválido." });
            }
            if (body.patch?.password != null && String(body.patch.password).length > 0) {
              if (String(body.patch.password).length < 6) return json(res, 400, { error: "La contraseña debe tener al menos 6 caracteres." });
              patch.password_hash = bcrypt.hashSync(String(body.patch.password), 10);
            }
            patch.updated_at = new Date().toISOString();
            const { error } = await supabase.from("dashboard_users").update(patch).eq("id", id);
            if (error) return json(res, error.code === "23505" ? 409 : 500, { error: error.message, code: error.code });
            return json(res, 200, { ok: true });
          }
          if (path === "/api/dashboard/users/delete") {
            const { error } = await supabase.from("dashboard_users").delete().eq("id", id);
            if (error) return json(res, 500, { error: error.message });
            return json(res, 200, { ok: true });
          }
        }

        return json(res, 404, { error: "Ruta no encontrada." });
      });
    }
  };
}
