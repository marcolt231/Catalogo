// API de la pagina /retiros/: quien se anota en cada dia.
// Toda llamada lleva la clave del link (k). Sin la clave correcta no devuelve nada.
// GET ?k=...: textos y dias. POST (texto JSON con k): anotar, liberar o marcar viaje.
const ORIGENES = ["https://compralo.ar", "https://www.compralo.ar"];

function cabeceras(req) {
  const o = req.headers.get("Origin");
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": ORIGENES.includes(o) ? o : ORIGENES[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}
const texto = v => String(v ?? "").replace(/\s+/g, " ").trim();

async function lista(db) {
  const { results } = await db.prepare(
    "SELECT fecha, nombre, opcion, actividad, viaja FROM retiros WHERE fecha >= date('now','-7 day') ORDER BY fecha"
  ).all();
  return results.map(r => ({ ...r, viaja: !!r.viaja }));
}

export async function onRequest({ request, env }) {
  const h = cabeceras(request);
  const resp = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: h });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  try {
    const conf = await env.DB.prepare("SELECT clave, datos FROM config WHERE id = 1").first();
    if (!conf) return resp({ ok: false, error: "Falta configurar" }, 503);
    const cfg = JSON.parse(conf.datos);
    const opciones = Array.isArray(cfg.opciones) ? cfg.opciones : [];

    if (request.method === "GET") {
      const k = new URL(request.url).searchParams.get("k") || "";
      if (k !== conf.clave) return resp({ ok: false, error: "Link inválido" }, 403);
      return resp({ ok: true, cfg, dias: await lista(env.DB) });
    }
    if (request.method !== "POST") return resp({ ok: false, error: "Método no permitido" }, 405);

    const p = JSON.parse((await request.text()) || "{}");
    if (String(p.k || "") !== conf.clave) return resp({ ok: false, error: "Link inválido" }, 403);
    const fecha = texto(p.fecha);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return resp({ ok: false, error: "Fecha inválida" });

    if (p.accion === "anotar") {
      const nombre = texto(p.nombre).slice(0, 40);
      const opcion = opciones.includes(p.opcion) ? p.opcion : "";
      const actividad = opcion && opcion === opciones[cfg.conDetalle] ? texto(p.actividad).slice(0, 80) : "";
      if (!nombre) return resp({ ok: false, error: "Falta el nombre" });
      if (!opcion) return resp({ ok: false, error: "Elegí una opción" });
      if ((cfg.sinClases || []).includes(fecha)) return resp({ ok: false, error: cfg.sinClasesTexto || "Ese día no hay clases" });
      const r = await env.DB.prepare(
        `INSERT INTO retiros (fecha, nombre, opcion, actividad) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(fecha) DO UPDATE SET nombre = excluded.nombre, opcion = excluded.opcion,
           actividad = excluded.actividad, actualizado = datetime('now')
         WHERE retiros.nombre = ''`
      ).bind(fecha, nombre, opcion, actividad).run();
      if (!r.meta.changes) {
        const ya = await env.DB.prepare("SELECT nombre FROM retiros WHERE fecha = ?1").bind(fecha).first();
        return resp({ ok: false, error: "ocupado", nombre: ya ? ya.nombre : "", dias: await lista(env.DB) });
      }
    } else if (p.accion === "liberar") {
      await env.DB.prepare(
        "UPDATE retiros SET nombre = '', opcion = '', actividad = '', actualizado = datetime('now') WHERE fecha = ?1"
      ).bind(fecha).run();
    } else if (p.accion === "viaje") {
      await env.DB.prepare(
        `INSERT INTO retiros (fecha, viaja) VALUES (?1, ?2)
         ON CONFLICT(fecha) DO UPDATE SET viaja = excluded.viaja, actualizado = datetime('now')`
      ).bind(fecha, p.valor ? 1 : 0).run();
    } else {
      return resp({ ok: false, error: "Acción desconocida" });
    }
    return resp({ ok: true, dias: await lista(env.DB) });
  } catch (e) {
    return resp({ ok: false, error: "No se pudo guardar" }, 500);
  }
}
