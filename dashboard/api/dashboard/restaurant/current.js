import { dashboardApiPlugin } from "../../../devDashboardApi.js";

let middleware;
dashboardApiPlugin(process.env).configureServer({
  middlewares: {
    use(handler) {
      middleware = handler;
    }
  }
});

export default async function handler(req, res) {
  if (!middleware) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "No se pudo iniciar la API del dashboard." }));
    return;
  }

  try {
    await middleware(req, res, () => {
      if (!res.writableEnded) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Ruta no encontrada." }));
      }
    });
  } catch (error) {
    if (res.writableEnded) return;
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: error?.message || "Error interno de la API." }));
  }
}
