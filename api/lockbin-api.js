// =========================================================================
// Puente (proxy) hacia la API de Operaciones de LockBin
// =========================================================================
// La web NO puede llamar directamente a la API (CORS), y además las
// credenciales de la API no deben estar nunca en el navegador. Esta función
// corre en el servidor de Vercel: guarda la sesión de la API, la renueva sola
// y solo deja pasar una lista cerrada de operaciones.
//
//   GET  ?accion=whoami | equipos | dispositivos      → lectura (solo manager)
//   GET  ?accion=comunicacion&mc=MC123456              → ¿ha comunicado este equipo? (manager y operario)
//   POST {accion: battery|lock|reader|recycle, deviceId, valor} → escritura
//   POST {accion: "desvincular", mc}                   → baja del equipo (DELETE /equipment/{id}).
//        El id del equipo NO lo manda el navegador: el puente lo busca por el
//        MC exacto y solo da de baja si hay exactamente un equipo con ese MC.
//
// Variables de entorno (Vercel → Settings → Environment Variables):
//   LOCKBIN_API_USER          usuario de la API (obligatoria)
//   LOCKBIN_API_PASS          contraseña de la API (obligatoria)
//   LOCKBIN_API_BASE          opcional, por defecto https://api.lockbin.dev
//   Interruptores de escritura. En preproducción (api.lockbin.dev) todo está
//   permitido. En CUALQUIER OTRO host (producción), cada tipo de escritura
//   está apagado hasta que se ponga su variable a "1":
//   LOCKBIN_API_ALLOW_WRITES   cambios de batería, cierre y lector
//   LOCKBIN_API_ALLOW_UNLINK   baja de equipos (desvincular un MC)
//   LOCKBIN_API_ALLOW_RECYCLE  reciclar dispositivos (de momento sin uso)
//
// Quién puede llamarla: solo usuarios de LockBin con rol "manager"
// (se comprueba el token de Supabase en cada petición). Cada escritura
// queda registrada en la tabla api_operaciones_log.
// =========================================================================

const API_BASE = (process.env.LOCKBIN_API_BASE || "https://api.lockbin.dev").replace(/\/$/, "");
const SUPABASE_URL = process.env.SUPABASE_URL || "https://haoveumvgejetfqpmwtj.supabase.co";
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhhb3ZldW12Z2VqZXRmcXBtd3RqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc1NjU1NjcsImV4cCI6MjEwMzE0MTU2N30.P0amDoIYqPZ60VCvGvr1ISUccNgXUzrD2BaJTSD-FIA";
const ROLES_PERMITIDOS = ["manager"];
// Acciones de solo lectura mínima que también puede usar el personal de campo.
const ROLES_COMUNICACION = ["manager", "operario"];
const TIMEOUT_MS = 9000;
const HOST_PREPRODUCCION = "api.lockbin.dev";

// Cookies de la sesión de la API. Se conservan mientras la instancia del
// servidor siga "caliente"; si se pierden, simplemente se vuelve a iniciar sesión.
let jar = {};

function guardarCookies(resp) {
  const lista = typeof resp.headers.getSetCookie === "function" ? resp.headers.getSetCookie() : [];
  for (const c of lista) {
    const par = c.split(";")[0];
    const i = par.indexOf("=");
    if (i < 1) continue;
    const nombre = par.slice(0, i).trim();
    const valor = par.slice(i + 1).trim();
    if (valor === "") delete jar[nombre]; else jar[nombre] = valor;
  }
}

function cabeceraCookie() {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
}

async function fetchConTiempo(url, opciones = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...opciones, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

function fallo(status, mensaje) {
  const e = new Error(mensaje);
  e.status = status;
  return e;
}

async function iniciarSesionApi() {
  const login = process.env.LOCKBIN_API_USER;
  const password = process.env.LOCKBIN_API_PASS;
  if (!login || !password) throw fallo(500, "Faltan LOCKBIN_API_USER / LOCKBIN_API_PASS en Vercel.");
  jar = {};
  const r = await fetchConTiempo(API_BASE + "/api/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login, password })
  });
  if (!r.ok) throw fallo(502, `La API rechazó el inicio de sesión del servidor (HTTP ${r.status}).`);
  guardarCookies(r);
}

async function renovarSesionApi() {
  const r = await fetchConTiempo(API_BASE + "/api/auth/refreshtoken", {
    method: "POST",
    headers: { Cookie: cabeceraCookie() }
  });
  if (!r.ok) return false;
  guardarCookies(r);
  return true;
}

// Llamada a la API con sesión. Si responde 401 (la petición NO se procesó)
// renueva o vuelve a entrar y reintenta UNA vez. Con cualquier otro estado
// no se reintenta nunca, para no duplicar una escritura.
async function llamarApi(ruta, { method = "GET", body = null } = {}) {
  const pedir = () => fetchConTiempo(API_BASE + ruta, {
    method,
    headers: {
      Cookie: cabeceraCookie(),
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!jar.lockbin) {
    if (jar["lockbin-rt"] && await renovarSesionApi()) { /* sesión renovada */ }
    else await iniciarSesionApi();
  }
  let r = await pedir();
  if (r.status === 401) {
    if (!(await renovarSesionApi())) await iniciarSesionApi();
    r = await pedir();
  }
  return r;
}

async function verificarUsuario(req, rolesPermitidos = ROLES_PERMITIDOS) {
  const cab = req.headers.authorization || "";
  const token = cab.startsWith("Bearer ") ? cab.slice(7) : "";
  if (!token) throw fallo(401, "Falta la sesión de LockBin.");
  const cabSupabase = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, Accept: "application/json" };

  const ru = await fetchConTiempo(`${SUPABASE_URL}/auth/v1/user`, { headers: cabSupabase });
  if (!ru.ok) throw fallo(401, "Sesión de LockBin no válida o vencida.");
  const usuario = await ru.json();

  const rp = await fetchConTiempo(
    `${SUPABASE_URL}/rest/v1/perfiles?id=eq.${encodeURIComponent(usuario.id)}&select=rol`,
    { headers: cabSupabase }
  );
  const perfiles = rp.ok ? await rp.json() : [];
  const rol = perfiles[0]?.rol;
  if (!rolesPermitidos.includes(rol)) throw fallo(403, "Tu rol no tiene acceso a esta función.");
  return { id: usuario.id, email: usuario.email || null, rol, token };
}

// Construye la ruta de un listado (equipos o dispositivos). "filtros" son los
// filtros de texto que admite cada listado: equipos solo serialBoard;
// dispositivos serialBoard, imei e iccid.
function construirRutaListado(q, ruta, filtros) {
  const partes = [];
  const unico = (v) => (Array.isArray(v) ? v[0] : v);

  for (const nombre of filtros) {
    const valor = unico(q[nombre]);
    if (valor) {
      if (!/^[A-Za-z0-9_*\-]{1,40}$/.test(valor)) throw fallo(400, nombre + " no válido.");
      partes.push(nombre + "=" + encodeURIComponent(valor));
    }
  }
  const customerId = unico(q.customerId);
  if (customerId) {
    if (!/^\d{1,10}$/.test(customerId)) throw fallo(400, "customerId no válido.");
    partes.push("customerId=" + customerId);
  }
  const pageNo = unico(q.pageNo) ?? "0";
  if (!/^\d{1,4}$/.test(pageNo) || Number(pageNo) > 1000) throw fallo(400, "pageNo no válido.");
  partes.push("pageNo=" + pageNo);

  const pageSize = unico(q.pageSize) ?? "120";
  if (!/^\d{1,3}$/.test(pageSize) || Number(pageSize) < 1 || Number(pageSize) > 120) throw fallo(400, "pageSize no válido (1–120).");
  partes.push("pageSize=" + pageSize);

  const sort = unico(q.sort);
  if (sort) {
    if (!/^[A-Za-z]{1,30}(,(asc|desc))?$/.test(sort)) throw fallo(400, "sort no válido.");
    partes.push("sort=" + sort);
  }
  return ruta + "?" + partes.join("&");
}

// Desde el 15/10/2026 la API devuelve cada equipo con dos bloques anidados:
// "device" (dispositivo instalado) y "telemetry" (comunicación y batería).
// Aquí los aplanamos para que el resto de la web trabaje con una fila plana:
//   - los campos propios del equipo se quedan igual (serial, customerName...)
//   - device.id pasa a llamarse deviceId; el cliente del dispositivo, a
//     deviceCustomerId / deviceCustomerName (el del equipo sigue en customerId)
//   - el resto de device.* y telemetry.* suben al primer nivel con su nombre.
function aplanarEquipo(e) {
  if (!e || typeof e !== "object") return e;
  const { device, telemetry, ...raiz } = e;
  const d = device || {};
  const { id, customerId, customerName, ...restoDispositivo } = d;
  return {
    ...raiz,
    deviceId: device ? id : null,
    ...restoDispositivo,
    deviceCustomerId: device ? customerId : null,
    deviceCustomerName: device ? customerName : null,
    ...(telemetry || {})
  };
}

// El listado de dispositivos ya viene plano; solo se renombra id → deviceId.
function aplanarDispositivo(d) {
  if (!d || typeof d !== "object") return d;
  const { id, customerId, customerName, ...resto } = d;
  return { deviceId: id, ...resto, deviceCustomerId: customerId ?? null, deviceCustomerName: customerName ?? null };
}

async function listar(res, ruta, aplanar) {
  const r = await llamarApi(ruta);
  if (r.status === 204) return res.status(200).json({ total: 0, totalPaginas: 0, items: [] });
  if (r.status === 403) throw fallo(502, "La cuenta de la API no tiene ROLE_OPERATIONS (HTTP 403).");
  if (!r.ok) throw fallo(502, `La API respondió HTTP ${r.status}.`);
  const items = (await r.json()).map(aplanar);
  return res.status(200).json({
    total: Number(r.headers.get("x-allsnsd-total")) || items.length,
    totalPaginas: Number(r.headers.get("x-allsnsd-totalpages")) || 1,
    items
  });
}

// ---------- Escrituras ----------
const ESCRITURAS = {
  battery: { metodo: "PATCH", sufijo: "battery", campo: "serial" },
  lock:    { metodo: "PATCH", sufijo: "lock",    campo: "serial" },
  reader:  { metodo: "PATCH", sufijo: "reader",  campo: "serial" },
  recycle: { metodo: "POST",  sufijo: "recycle", campo: "newSerialBoard" }
};

function esPreproduccion() {
  let host = "";
  try { host = new URL(API_BASE).host; } catch (e) { /* host vacío */ }
  return host === HOST_PREPRODUCCION;
}

// tipo: "componentes" (battery/lock/reader) | "desvincular" | "recycle"
function escrituraPermitida(tipo = "componentes") {
  if (esPreproduccion()) return true;
  const variable = { componentes: "LOCKBIN_API_ALLOW_WRITES", desvincular: "LOCKBIN_API_ALLOW_UNLINK", recycle: "LOCKBIN_API_ALLOW_RECYCLE" }[tipo];
  return process.env[variable] === "1";
}

function exigirEscritura(tipo) {
  if (escrituraPermitida(tipo)) return;
  const nombre = { componentes: "Los cambios de batería, cierre y lector", desvincular: "La baja de equipos (desvincular)", recycle: "El reciclado de dispositivos" }[tipo];
  throw fallo(403, `${nombre} están desactivados en este servidor de la API (interruptor apagado en Vercel).`);
}

async function registrarOperacion(usuario, fila) {
  try {
    const r = await fetchConTiempo(`${SUPABASE_URL}/rest/v1/api_operaciones_log`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${usuario.token}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal"
      },
      body: JSON.stringify({ usuario_id: usuario.id, usuario_email: usuario.email, ...fila })
    });
    return r.ok;
  } catch (e) {
    return false;
  }
}

// Desvincular un MC de la plataforma = dar de baja su equipo (DELETE /equipment/{id}).
// Resultados: "desvinculado" | "ya_dado_de_baja" | "no_esta_en_plataforma" | "error"
async function manejarDesvinculacion(cuerpo, usuario) {
  const mc = String(cuerpo.mc ?? "").trim().toUpperCase();
  if (!/^MC\d{4,12}$/.test(mc)) throw fallo(400, "MC no válido.");

  const rl = await llamarApi("/api/operations/v1/equipment/?serialBoard=" + encodeURIComponent(mc) + "&pageNo=0&pageSize=5");
  let equipo = null;
  if (rl.status !== 204) {
    if (!rl.ok) throw fallo(502, `La API respondió HTTP ${rl.status} al buscar el equipo.`);
    const coincidencias = (await rl.json()).map(aplanarEquipo).filter(x => String(x.serialBoard || "").toUpperCase() === mc);
    if (coincidencias.length > 1) throw fallo(409, `Hay ${coincidencias.length} equipos con el MC ${mc} en la plataforma: no se da de baja ninguno.`);
    equipo = coincidencias[0] || null;
  }

  if (!equipo) {
    const registrado = await registrarOperacion(usuario, { accion: "desvincular", device_id: null, datos: { mc }, estado_api: 404, respuesta: { motivo: "El MC no tiene equipo en la plataforma" } });
    return { estadoApi: 404, resultado: "no_esta_en_plataforma", respuesta: null, registrado };
  }

  // Sin reintentos: una baja no debe repetirse a ciegas.
  const r = await llamarApi(`/api/operations/v1/equipment/${equipo.id}`, { method: "DELETE" });
  const texto = await r.text();
  let respuesta = null;
  try { respuesta = texto ? JSON.parse(texto) : null; } catch (e) { respuesta = { texto: texto.slice(0, 300) }; }

  let resultado = "error";
  if (r.status === 204 || r.status === 200) resultado = "desvinculado";
  else if (r.status === 409 && respuesta && respuesta.code === "012") resultado = "ya_dado_de_baja";
  else if (r.status === 404) resultado = "no_esta_en_plataforma";

  const registrado = await registrarOperacion(usuario, {
    accion: "desvincular",
    device_id: Number.isInteger(equipo.deviceId) ? equipo.deviceId : null,
    datos: { mc, equipmentId: equipo.id, equipmentSerial: equipo.serial || null },
    estado_api: r.status,
    respuesta
  });
  return { estadoApi: r.status, resultado, respuesta, registrado, equipmentId: equipo.id, deviceId: equipo.deviceId ?? null };
}

// Pone los seriales de batería / cierre / lector de un equipo (buscado por MC EXACTO).
// Solo cambia lo que difiere de lo que ya tiene la plataforma. Si no existe el MC
// en la plataforma (falta el setup) no toca nada.
async function manejarComponentesEquipo(cuerpo, usuario) {
  exigirEscritura("componentes");
  const mc = String(cuerpo.mc ?? "").trim().toUpperCase();
  if (!/^MC\d{4,12}$/.test(mc)) throw fallo(400, "MC no válido.");
  const pedidos = [["battery", "serialBattery"], ["lock", "serialLock"], ["reader", "serialReader"]]
    .filter(([k]) => cuerpo[k] != null && String(cuerpo[k]).trim() !== "");
  if (!pedidos.length) throw fallo(400, "No se indicó ningún componente.");
  pedidos.forEach(([k]) => { if (!/^[A-Za-z0-9_.\-]{1,40}$/.test(String(cuerpo[k]).trim())) throw fallo(400, `Serial de ${k} no válido.`); });

  const rl = await llamarApi("/api/operations/v1/equipment/?serialBoard=" + encodeURIComponent(mc) + "&pageNo=0&pageSize=5");
  let equipo = null;
  if (rl.status !== 204) {
    if (!rl.ok) throw fallo(502, `La API respondió HTTP ${rl.status} al buscar el equipo.`);
    const coincidencias = (await rl.json()).map(aplanarEquipo).filter(x => String(x.serialBoard || "").toUpperCase() === mc);
    if (coincidencias.length > 1) throw fallo(409, `Hay ${coincidencias.length} equipos con el MC ${mc} en la plataforma: no se cambia ninguno.`);
    equipo = coincidencias[0] || null;
  }
  if (!equipo) return { resultado: "no_esta_en_plataforma", mc, componentes: [] };
  if (!Number.isInteger(equipo.deviceId)) throw fallo(409, `El equipo ${mc} no tiene dispositivo asociado en la plataforma.`);

  const componentes = [];
  let fallado = false;
  for (const [k, campoActual] of pedidos) {
    const valor = String(cuerpo[k]).trim();
    if (fallado) { componentes.push({ componente: k, valor, resultado: "no_intentado" }); continue; }
    if (String(equipo[campoActual] || "").trim().toUpperCase() === valor.toUpperCase()) { componentes.push({ componente: k, valor, resultado: "sin_cambio" }); continue; }
    const def = ESCRITURAS[k];
    const datosApi = { [def.campo]: valor };
    const r = await llamarApi(`/api/operations/v1/device/${equipo.deviceId}/${def.sufijo}`, { method: def.metodo, body: datosApi });
    const texto = await r.text();
    let respuesta = null;
    try { respuesta = texto ? JSON.parse(texto) : null; } catch (e) { respuesta = { texto: texto.slice(0, 300) }; }
    await registrarOperacion(usuario, { accion: k, device_id: equipo.deviceId, datos: { ...datosApi, mc, origen: "reposicion" }, estado_api: r.status, respuesta });
    const ok = r.status >= 200 && r.status < 300;
    if (!ok) fallado = true;
    componentes.push({ componente: k, valor, resultado: ok ? "cambiado" : "error", estadoApi: r.status, respuesta: ok ? null : respuesta });
  }
  return { resultado: fallado ? "error" : "ok", mc, deviceId: equipo.deviceId, componentes };
}

async function manejarEscritura(req, usuario) {
  let cuerpo = req.body;
  if (typeof cuerpo === "string") { try { cuerpo = JSON.parse(cuerpo); } catch (e) { cuerpo = null; } }
  if (!cuerpo || typeof cuerpo !== "object") throw fallo(400, "Cuerpo de la petición no válido.");

  if (cuerpo.accion === "desvincular") {
    exigirEscritura("desvincular");
    return await manejarDesvinculacion(cuerpo, usuario);
  }

  if (cuerpo.accion === "componentes_equipo") return await manejarComponentesEquipo(cuerpo, usuario);

  const def = ESCRITURAS[cuerpo.accion];
  if (!def) throw fallo(400, "Acción de escritura no permitida.");
  exigirEscritura(cuerpo.accion === "recycle" ? "recycle" : "componentes");
  const deviceId = String(cuerpo.deviceId ?? "");
  if (!/^\d{1,10}$/.test(deviceId)) throw fallo(400, "deviceId no válido.");
  const valor = String(cuerpo.valor ?? "").trim();
  if (!/^[A-Za-z0-9_.\-]{1,40}$/.test(valor)) throw fallo(400, "El serial indicado no es válido.");

  const datosApi = { [def.campo]: valor };
  const r = await llamarApi(`/api/operations/v1/device/${deviceId}/${def.sufijo}`, { method: def.metodo, body: datosApi });

  const texto = await r.text();
  let respuesta = null;
  try { respuesta = texto ? JSON.parse(texto) : null; } catch (e) { respuesta = { texto: texto.slice(0, 300) }; }

  const registrado = await registrarOperacion(usuario, {
    accion: cuerpo.accion,
    device_id: Number(deviceId),
    datos: datosApi,
    estado_api: r.status,
    respuesta
  });

  return { estadoApi: r.status, respuesta, registrado };
}

// =========================================================================
// VIGILANCIA DE BATERÍAS — lectura de las baterías de los clientes vigilados
// Lee los equipos de la plataforma, guarda las últimas 7 lecturas de batería de cada equipo de los clientes
// de la tabla bateria_vigilancia (sin duplicar) y recalcula su estado (ok / vigilar / alarma…).
// La llama Vercel cada día (cron) y el botón «Leer ahora» de la web (manager).
// Variables de entorno en Vercel: SUPABASE_SERVICE_ROLE_KEY y CRON_SECRET.
// =========================================================================
const vigCore = require("../vigilancia-core.js");
const normCliente = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

async function sbServicio(ruta, { method = "GET", body = null, prefer = null } = {}) {
  const clave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!clave) throw fallo(500, "Falta la variable SUPABASE_SERVICE_ROLE_KEY en Vercel.");
  const r = await fetchConTiempo(`${SUPABASE_URL}/rest/v1/${ruta}`, {
    method,
    headers: { apikey: clave, ...(clave.startsWith("sb_") ? {} : { Authorization: `Bearer ${clave}` }), Accept: "application/json", "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!r.ok) throw fallo(502, `Supabase (${method} ${ruta.split("?")[0]}) respondió HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r;
}

async function paginaEquipos(n) {
  const r = await llamarApi(`/api/operations/v1/equipment/?pageNo=${n}&pageSize=120`);
  if (r.status === 204) return { items: [], paginas: 0 };
  if (!r.ok) {
    if (n > 0 && r.status >= 400 && r.status < 500) return { items: [], paginas: 0 };   // página pasada del final
    throw fallo(502, `La API respondió HTTP ${r.status} al leer equipos (página ${n}).`);
  }
  return { items: (await r.json()).map(aplanarEquipo), paginas: Number(r.headers.get("x-allsnsd-totalpages")) || 1 };
}

async function capturarLecturas() {
  const vig = await (await sbServicio("bateria_vigilancia?activo=eq.true&select=cliente")).json();
  const vigilados = new Set(vig.map(v => normCliente(v.cliente)));
  if (!vigilados.size) return { aviso: "No hay clientes en vigilancia.", equipos: 0, lecturas: 0 };

  // 1) Todos los equipos de la plataforma (en tandas de páginas en paralelo); nos quedamos con los de los clientes vigilados
  // No nos fiamos de la cabecera de nº de páginas: se piden páginas en tandas de 5 hasta que una venga incompleta o vacía
  let todos = [], paginasLeidas = 0, fin = false;
  for (let p = 0; p < 200 && !fin; p += 5) {
    const tanda = await Promise.all(Array.from({ length: 5 }, (_, i) => paginaEquipos(p + i)));
    tanda.forEach(t => { todos = todos.concat(t.items); paginasLeidas++; if (t.items.length < 120) fin = true; });
  }
  const nombreCli = e => e.customerName || e.deviceCustomerName || "";
  // Coincide si el nombre de la plataforma es igual al vigilado o lo contiene (p. ej. «AYTO. DE URDULIZ» contiene «URDULIZ»)
  const vigLista = [...vigilados];
  const clienteVigilado = e => { const n = normCliente(nombreCli(e)); return vigLista.find(v => n === v || n.includes(v)) || null; };
  const mios = todos.filter(e => e.serialBoard && clienteVigilado(e));
  const encontrados = new Set(mios.map(clienteVigilado));
  const clientesSinEquipos = vigLista.filter(c => !encontrados.has(c));
  // Ayuda para corregir nombres: los clientes de la plataforma que se parecen a los que no han coincidido
  const nombresPlataforma = [...new Set(todos.map(nombreCli).filter(Boolean))].sort();
  const parecidos = clientesSinEquipos.length ? nombresPlataforma.filter(n => clientesSinEquipos.some(c => normCliente(n).slice(0, 4) === c.slice(0, 4))).slice(0, 30) : [];

  // 2) Lecturas (sin duplicar dentro del envío)
  const filas = new Map();
  mios.forEach(e => {
    for (let n = 1; n <= 7; n++) {
      const valor = Number(e["batteryReading" + n]), fecha = e["batteryReading" + n + "At"];
      if (!fecha || !Number.isFinite(valor) || valor <= 0) continue;
      const mc = String(e.serialBoard).trim(), clave = mc + "|" + new Date(fecha).toISOString();
      filas.set(clave, { mc, fecha_lectura: new Date(fecha).toISOString(), valor, cliente: nombreCli(e), serial_bateria: e.serialBattery || null, modelo_bateria: e.batteryModelCode || null });
    }
  });
  const lista = [...filas.values()];
  for (let i = 0; i < lista.length; i += 500) {
    await sbServicio("bateria_lecturas?on_conflict=mc,fecha_lectura", { method: "POST", body: lista.slice(i, i + 500), prefer: "resolution=merge-duplicates,return=minimal" });
  }

  // 3) Histórico reciente de esos equipos (150 días) y nuevo estado de cada uno
  const desde = new Date(Date.now() - 150 * 86400000).toISOString();
  const historico = {};
  const clientesLista = [...new Set(mios.map(e => nombreCli(e)))];
  for (const cli of clientesLista) {
    for (let off = 0; ; off += 1000) {
      const r = await (await sbServicio(`bateria_lecturas?select=mc,fecha_lectura,valor&cliente=eq.${encodeURIComponent(cli)}&fecha_lectura=gte.${encodeURIComponent(desde)}&order=mc.asc,fecha_lectura.asc&limit=1000&offset=${off}`)).json();
      r.forEach(l => { (historico[l.mc] = historico[l.mc] || []).push({ fecha: l.fecha_lectura, valor: Number(l.valor) }); });
      if (r.length < 1000) break;
    }
  }
  const ahora = new Date();
  const estados = mios.map(e => {
    const mc = String(e.serialBoard).trim();
    const ev = vigCore.vigEvaluar(historico[mc] || [], ahora);
    let { estado, motivo } = ev;
    // La plataforma también avisa: se respeta si nuestras reglas aún no ven nada
    if (e.alertNoBattery && estado !== "alarma") { estado = "alarma"; motivo = "La plataforma indica «sin batería»" + (motivo ? ". " + motivo : ""); }
    else if (e.recomendationChangeBattery && (estado === "ok" || estado === "sin_datos")) { estado = "vigilar"; motivo = "La plataforma recomienda cambiar la batería" + (motivo ? ". " + motivo : ""); }
    return { mc, cliente: nombreCli(e), serial_bateria: e.serialBattery || null, modelo_bateria: e.batteryModelCode || null, estado, motivo,
      base: ev.base, ultimo_valor: ev.ultimo, caida: ev.caida, ultima_lectura: ev.ultimaLectura,
      plataforma_cambiar: !!e.recomendationChangeBattery, plataforma_sin_bateria: !!e.alertNoBattery, actualizado_en: ahora.toISOString() };
  });
  for (let i = 0; i < estados.length; i += 500) {
    await sbServicio("bateria_estado?on_conflict=mc", { method: "POST", body: estados.slice(i, i + 500), prefer: "resolution=merge-duplicates,return=minimal" });
  }
  const cuenta = k => estados.filter(x => x.estado === k).length;
  return { equipos: mios.length, lecturas: lista.length, alarma: cuenta("alarma"), vigilar: cuenta("vigilar"), sin_lectura: cuenta("sin_lectura"), sin_datos: cuenta("sin_datos"), ok: cuenta("ok"), clientesSinEquipos, nombresParecidos: parecidos, totalEquiposPlataforma: todos.length, paginasLeidas, totalClientesPlataforma: nombresPlataforma.length, ejecutadoEn: ahora.toISOString() };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Método no permitido." });

  try {
    const accion = req.method === "GET" ? (Array.isArray(req.query.accion) ? req.query.accion[0] : req.query.accion) : null;

    // Lectura automática diaria: la lanza el cron de Vercel con "Authorization: Bearer <CRON_SECRET>"
    if (accion === "capturar_lecturas" && process.env.CRON_SECRET && req.headers.authorization === `Bearer ${process.env.CRON_SECRET}`) {
      return res.status(200).json(await capturarLecturas());
    }

    const usuario = await verificarUsuario(req, accion === "comunicacion" ? ROLES_COMUNICACION : ROLES_PERMITIDOS);

    if (req.method === "POST") {
      return res.status(200).json(await manejarEscritura(req, usuario));
    }

    // Comprobación puntual desde Ruta: devuelve SOLO lo necesario para saber
    // si un equipo ha comunicado. El MC debe ser exacto (sin comodines).
    if (accion === "comunicacion") {
      const mcQ = Array.isArray(req.query.mc) ? req.query.mc[0] : req.query.mc;
      const mc = String(mcQ || "").trim().toUpperCase();
      if (!/^[A-Z0-9\-]{3,30}$/.test(mc)) throw fallo(400, "MC no válido.");
      const r = await llamarApi("/api/operations/v1/equipment/?serialBoard=" + encodeURIComponent(mc) + "&pageNo=0&pageSize=5");
      const consultadoEn = new Date().toISOString();
      if (r.status === 204) return res.status(200).json({ mc, encontrado: false, consultadoEn });
      if (!r.ok) throw fallo(502, `La API respondió HTTP ${r.status}.`);
      const e = (await r.json()).map(aplanarEquipo).find(x => String(x.serialBoard || "").toUpperCase() === mc);
      if (!e) return res.status(200).json({ mc, encontrado: false, consultadoEn });
      return res.status(200).json({
        mc, encontrado: true, consultadoEn,
        lastReceptionAt: e.lastReceptionAt || null,
        lastCommunicationAt: e.lastCommunicationAt || null,
        alertCommunications: !!e.alertCommunications,
        // lecturas de batería (la más reciente por fecha se elige en el navegador)
        lecturasBateria: [1, 2, 3, 4, 5, 6, 7].map(n => ({ valor: e["batteryReading" + n] ?? null, fecha: e["batteryReading" + n + "At"] ?? null })).filter(l => l.valor !== null && l.valor !== ""),
        modeloBateria: e.batteryModelCode ?? null
      });
    }

    if (accion === "capturar_lecturas") {   // botón «Leer ahora» (manager)
      return res.status(200).json(await capturarLecturas());
    }

    if (accion === "whoami") {
      const r = await llamarApi("/api/auth/whoami");
      if (!r.ok) throw fallo(502, `La API respondió HTTP ${r.status} en whoami.`);
      const u = await r.json();
      return res.status(200).json({ ...u, escrituraPermitida: escrituraPermitida("componentes"), desvincularPermitido: escrituraPermitida("desvincular"), reciclarPermitido: escrituraPermitida("recycle"), preproduccion: esPreproduccion(), host: API_BASE.replace(/^https?:\/\//, "") });
    }

    if (accion === "equipos") {
      return await listar(res, construirRutaListado(req.query, "/api/operations/v1/equipment/", ["serialBoard"]), aplanarEquipo);
    }

    if (accion === "dispositivos") {
      return await listar(res, construirRutaListado(req.query, "/api/operations/v1/device/", ["serialBoard", "imei", "iccid"]), aplanarDispositivo);
    }

    throw fallo(400, "Acción no permitida.");
  } catch (err) {
    const status = err.status || (err.name === "AbortError" ? 504 : 500);
    const mensaje = err.name === "AbortError" ? "La API tardó demasiado en responder." : (err.status ? err.message : "Error interno del puente.");
    return res.status(status).json({ error: mensaje });
  }
};
