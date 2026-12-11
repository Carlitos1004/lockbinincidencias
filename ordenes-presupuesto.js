// =========================================================================
// ÓRDENES DE PRESUPUESTO (vandalismo) — solo manager. Solo seguimiento.
// Estados: Borrador -> Presupuesto enviado -> Presupuesto aprobado ->
//          Equipos repuestos   (o Presupuesto rechazado)
// =========================================================================

// Piezas cubiertas por una línea de «Equipo completo»: siguen en la base de datos ligadas a esta orden (para que Revisión, Reposición,
// Garantías… las vean como «en presupuesto»), pero no salen como líneas de la tabla. Su aprobación copia la de la línea del equipo.
let cubiertasPorOrden = {};   // orden_id -> [lineas con cubierta_por_equipo = true]
let ordenes = [];          // ordenes_presupuesto
let lineasPorOrden = {};   // orden_id -> [lineas]
let ordenActual = null;
let compInfo = {};         // componente_id -> {repo_estado, repo_serial_nuevo, repo_fecha_entrega}
let notaPorClave = {};     // "N<id>" -> {nota, fecha} (líneas que vienen de una nota de equipo)
let otPorMc = {};          // MC -> última OT en la que va (ticket abierto)
let disponibles = [];      // piezas vandalizadas del cliente de la orden abierta, aún sin orden

function esc(t) {
  const d = document.createElement("div");
  d.textContent = t == null ? "" : String(t);
  return d.innerHTML;
}
const codigo = n => "PRE-" + String(n).padStart(3, "0");
const hoy = () => new Date().toISOString().slice(0, 10);
const fmt = f => f ? new Date(f + "T00:00:00").toLocaleDateString("es-ES") : "—";

const ESTADOS_REPUESTA = ["Listo para entregar", "Entregado", "Reparado recibido"];
// "T…" = ticket de vandalismo, "N…" = nota de equipo con vandalismo: no son piezas de componentes_retirados
const esClaveComp = id => id && !/^[TN]/.test(String(id));
function infoLinea(l) { return esClaveComp(l.componente_id) ? (compInfo[String(l.componente_id)] || null) : null; }
let detectadoPorLinea = {}; // linea.id -> {serial, ot} cambio hecho en ruta DESPUÉS de aprobar el presupuesto
function estaRepuesta(l) {
  const i = infoLinea(l);
  return !!(detectadoPorLinea[l.id] || (i && ESTADOS_REPUESTA.includes(i.repo_estado)));
}
// Filtros y orden de la tabla de piezas de la orden abierta (solo afectan a lo que se ve; el conteo y el Excel son de toda la orden)
const filtroLin = { texto: "", tipo: "", alcance: "", resp: "", repo: "", orden: "mc" };
const estadoResp = l => l.aprobada === true ? "b-acepta" : l.aprobada === false ? "c-rechaza" : "a-pendiente";
const estadoRepo = l => l.aprobada !== true ? "c-sinaprobar" : estaRepuesta(l) ? "b-repuesta" : "a-por";
function lineaPasaFiltro(l) {
  const f = filtroLin;
  if (f.texto) {
    const t = f.texto.toLowerCase(), i = infoLinea(l) || {};
    const campos = [l.m_control, l.serial, l.id_ot, l.tipo_componente, i.repo_serial_nuevo, otPorMc[l.m_control]];
    if (!campos.some(x => String(x || "").toLowerCase().includes(t))) return false;
  }
  if (f.tipo) {
    const completo = l.alcance === "Equipo completo" || l.tipo_componente === "Equipo completo";
    if (f.tipo === "COMPLETO" ? !completo : (siglaDe(l.tipo_componente) !== f.tipo)) return false;
  }
  if (f.alcance && (f.alcance === "completo") !== (l.alcance === "Equipo completo")) return false;
  if (f.resp && estadoResp(l).slice(2) !== f.resp) return false;
  if (f.repo && estadoRepo(l).slice(2) !== f.repo) return false;
  return true;
}

// Conteo de lo que lleva una orden: equipos completos + piezas sueltas, y total por tipo (un equipo completo = MC + BA + LE + CE)
const SIGLAS = { MC: ["módulo de control", "módulos de control"], BA: ["batería", "baterías"], LE: ["lector", "lectores"], CE: ["cierre", "cierres"] };
const siglaDe = t => /m[oó]dulo/i.test(t || "") ? "MC" : /bater/i.test(t || "") ? "BA" : /lector/i.test(t || "") ? "LE" : /cierre/i.test(t || "") ? "CE" : null;
function resumenConteo(ls) {
  const esCompleto = l => l.alcance === "Equipo completo" || l.tipo_componente === "Equipo completo";
  const completos = new Set(ls.filter(esCompleto).map(l => l.m_control));
  const sueltas = { MC: 0, BA: 0, LE: 0, CE: 0 }, otros = {};
  ls.filter(l => !esCompleto(l) && !completos.has(l.m_control)).forEach(l => {
    const k = siglaDe(l.tipo_componente);
    if (k) sueltas[k]++; else { const t = l.tipo_componente || "Sin tipo"; otros[t] = (otros[t] || 0) + 1; }
  });
  const totales = {}; Object.keys(sueltas).forEach(k => { totales[k] = completos.size + sueltas[k]; });
  const partes = [];
  if (completos.size) partes.push(`${completos.size} ${completos.size === 1 ? "equipo completo" : "equipos completos"}`);
  Object.keys(sueltas).forEach(k => { if (sueltas[k]) partes.push(`${sueltas[k]} ${SIGLAS[k][sueltas[k] === 1 ? 0 : 1]}`); });
  Object.entries(otros).forEach(([t, n]) => partes.push(`${n} ${t}`));
  const unir = a => a.length > 1 ? a.slice(0, -1).join(", ") + " y " + a[a.length - 1] : (a[0] || "—");
  const tot = Object.keys(totales).filter(k => totales[k]).map(k => `${totales[k]} ${k}`);
  Object.entries(otros).forEach(([t, n]) => tot.push(`${n} ${t}`));
  return { completos: completos.size, sueltas, otros, totales, detalle: unir(partes), total: tot.join(" · ") || "—" };
}
const canonTipo = t => /bater/i.test(t || "") ? "Batería" : (t || "");

// Lee el estado de reposición de las piezas ligadas y la OT en la que va cada equipo aprobado
async function cargarInfoReposicion() {
  compInfo = {}; otPorMc = {}; notaPorClave = {};
  const todas = Object.values(lineasPorOrden).flat().concat(Object.values(cubiertasPorOrden).flat());
  const ids = [...new Set(todas.filter(l => esClaveComp(l.componente_id)).map(l => String(l.componente_id)))];
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await supabaseClient.from("componentes_retirados")
      .select("id, repo_estado, repo_serial_nuevo, repo_fecha_entrega").in("id", ids.slice(i, i + 100));
    (data || []).forEach(c => { compInfo[String(c.id)] = c; });
  }
  const idsNota = [...new Set(todas.filter(l => /^N/.test(String(l.componente_id || ""))).map(l => String(l.componente_id).slice(1)))];
  for (let i = 0; i < idsNota.length; i += 100) {
    const { data } = await supabaseClient.from("notas_equipo").select("id, nota, fecha").in("id", idsNota.slice(i, i + 100));
    (data || []).forEach(n => { notaPorClave["N" + n.id] = n; });
  }
  const mcs = [...new Set(todas.filter(l => l.aprobada === true).map(l => l.m_control))];

  // Cambios hechos en Ruta: el reporte de ruta crea una pieza con serial nuevo en la OT de la visita.
  // Cuenta como reposición si es del mismo MC y componente y de una OT posterior a la aprobación.
  detectadoPorLinea = {};
  const cambios = [];
  for (let i = 0; i < mcs.length; i += 100) {
    const { data } = await supabaseClient.from("componentes_retirados")
      .select("id, m_control, tipo_componente, serial_nuevo, id_ot").in("m_control", mcs.slice(i, i + 100)).not("serial_nuevo", "is", null);
    (data || []).forEach(c => cambios.push(c));
  }
  const otsCamb = [...new Set(cambios.map(c => c.id_ot).filter(Boolean))];
  const fechaOt = {};
  for (let i = 0; i < otsCamb.length; i += 100) {
    const { data } = await supabaseClient.from("ordenes_trabajo").select("id_ot, fecha").in("id_ot", otsCamb.slice(i, i + 100));
    (data || []).forEach(o => { fechaOt[o.id_ot] = (o.fecha || "").slice(0, 10); });
  }
  todas.filter(l => l.aprobada === true).forEach(l => {
    const ord = ordenes.find(o => o.id === l.orden_id);
    const desde = ord && ord.fecha_aprobado;
    if (!desde) return;
    const coincide = cambios.filter(c => c.m_control === l.m_control && String(c.id) !== String(l.componente_id) &&
      fechaOt[c.id_ot] && fechaOt[c.id_ot] >= desde &&
      (l.tipo_componente === "Equipo completo" || l.alcance === "Equipo completo" || canonTipo(c.tipo_componente) === canonTipo(l.tipo_componente)));
    if (coincide.length) detectadoPorLinea[l.id] = { serial: coincide.map(c => c.serial_nuevo).join(", "), ot: coincide[0].id_ot };
  });

  for (let i = 0; i < mcs.length; i += 100) {
    const { data } = await supabaseClient.from("historial_fallas")
      .select("m_control, id_ot, estado").in("m_control", mcs.slice(i, i + 100)).eq("estado", "🚨 ABIERTO");
    (data || []).forEach(t => { if (!otPorMc[t.m_control] || t.id_ot > otPorMc[t.m_control]) otPorMc[t.m_control] = t.id_ot; });
  }
}

// Deja la Orden de reposición coherente: piezas aprobadas -> "Presupuesto aprobado"; rechazadas -> "Presupuesto rechazado"
// (solo si la pieza aún no tiene un estado manual, para no pisar nada)
async function sincronizarReposicion(orden) {
  if (!orden || orden.estado !== "Presupuesto aprobado") return;
  const ls = (lineasPorOrden[orden.id] || []);
  const lsPiezas = ls.concat(cubiertasPorOrden[orden.id] || []);   // las cubiertas por un equipo completo también cambian de estado
  const poner = (valor, filtro) => {
    const ids = lsPiezas.filter(l => filtro(l) && esClaveComp(l.componente_id) && !(compInfo[String(l.componente_id)] || {}).repo_estado)
      .map(l => String(l.componente_id));
    return ids.length ? supabaseClient.from("componentes_retirados").update({ repo_estado: valor }).in("id", ids).then(r => {
      if (!r.error) ids.forEach(id => { compInfo[id] = Object.assign(compInfo[id] || {}, { repo_estado: valor }); });
    }) : null;
  };
  // Líneas con alcance "Equipo completo": se anota en la Orden de reposición de su OT (sin pisar lo que ya haya)
  const completos = ls.filter(l => l.aprobada === true && l.alcance === "Equipo completo" && l.id_ot);
  if (completos.length) {
    const cod = "PRE-" + String(orden.numero).padStart(3, "0");
    const filas = [...new Map(completos.map(l => [l.id_ot + "|" + l.m_control, { id_ot: l.id_ot, m_control: l.m_control, cambio_completo: true, nota: "Presupuesto " + cod + (orden.numero_oferta ? " (" + orden.numero_oferta + ")" : "") }])).values()];
    await supabaseClient.from("reposicion_equipos").upsert(filas, { onConflict: "id_ot,m_control", ignoreDuplicates: true });
  }
  await Promise.all([poner("Presupuesto aprobado", l => l.aprobada === true), poner("Presupuesto rechazado", l => l.aprobada === false)].filter(Boolean));
}

function claseEstado(e) {
  return { "Borrador": "orep-gris", "Presupuesto enviado": "orep-proc", "Presupuesto aprobado": "orep-ok",
           "Presupuesto rechazado": "orep-falta", "Equipos repuestos": "orep-info" }[e] || "orep-gris";
}

// Solo lo que está marcado como vandalismo (casilla de la pieza en Revisión de Taller / columna Vandalismo del ticket)
const esVandPieza = c => c.vandalismo === true;
// Tickets: la columna Vandalismo de la OT, o la casilla "Vandalismo/robo" del reporte de Ruta
// (esa casilla deja escrito "Vandalismo/robo" en la acción del ticket). Si en la OT se puso "No", se descarta.
const FILTRO_TICKET_VAND = "vandalismo.eq.true,and(vandalismo.is.null,accion_calle.ilike.*Vandalismo/robo*)";

// Supabase devuelve como máximo 1000 filas por consulta
async function traerTodo(construir) {
  const todas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await construir().range(desde, desde + 999);
    if (error) return { data: null, error };
    todas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return { data: todas, error: null };
}

(async () => {
  await cargarNombresUsuarios();
  await cargar();
  await cargarClientes();
  const p = new URLSearchParams(location.search).get("pre");
  if (p) { const o = ordenes.find(x => String(x.numero) === String(parseInt(p, 10))); if (o) abrir(o.id); }
})();

async function cargar() {
  const tbody = document.getElementById("tbody-pre");
  const { data: ords, error } = await supabaseClient.from("ordenes_presupuesto").select("*").order("numero", { ascending: false });
  if (error) { tbody.innerHTML = `<tr><td colspan="10">Error: ${esc(error.message)} (¿Corriste el SQL 84?)</td></tr>`; return; }
  ordenes = ords || [];
  const { data: lins, error: e2 } = await traerTodo(() => supabaseClient.from("presupuesto_lineas").select("*").order("id"));
  if (e2) { tbody.innerHTML = `<tr><td colspan="10">Error: ${esc(e2.message)}</td></tr>`; return; }
  lineasPorOrden = {}; cubiertasPorOrden = {};
  (lins || []).forEach(l => {
    const dest = l.cubierta_por_equipo ? cubiertasPorOrden : lineasPorOrden;
    (dest[l.orden_id] = dest[l.orden_id] || []).push(l);
  });
  await cargarInfoReposicion();
  renderLista();
}

function renderLista() {
  const tbody = document.getElementById("tbody-pre");
  const fe = document.getElementById("filtro-estado-pre").value;
  const ft = document.getElementById("filtro-texto-pre").value.trim().toLowerCase();
  const vis = ordenes.filter(o => {
    const ls = lineasPorOrden[o.id] || [];
    if (fe && o.estado !== fe) return false;
    if (!ft) return true;
    return codigo(o.numero).toLowerCase().includes(ft) || (o.numero_oferta || "").toLowerCase().includes(ft) ||
      (o.cliente || "").toLowerCase().includes(ft) || ls.some(l => l.m_control.toLowerCase().includes(ft));
  });
  if (!vis.length) { tbody.innerHTML = `<tr><td colspan="10">${ordenes.length ? "Ninguna orden coincide." : "Aún no hay órdenes de presupuesto."}</td></tr>`; return; }
  tbody.innerHTML = vis.map(o => {
    const ls = lineasPorOrden[o.id] || [];
    const mcs = new Set(ls.map(l => l.m_control)).size;
    return `<tr class="orep-fila ${ordenActual === o.id ? "orep-activa" : ""}" data-id="${o.id}">
      <td><strong>${codigo(o.numero)}</strong></td><td>${esc(o.numero_oferta || "—")}</td><td>${esc(o.cliente)}</td>
      <td><span class="orep-badge ${claseEstado(o.estado)}">${esc(o.estado)}</span></td>
      <td>${ls.length}</td><td>${ls.filter(l => l.aprobada === true).length}${ls.some(estaRepuesta) ? ` (${ls.filter(l => l.aprobada === true && estaRepuesta(l)).length} repuestas)` : ""}</td><td>${mcs}</td>
      <td>${fmt(o.fecha_enviado)}</td><td>${fmt(o.fecha_aprobado)}</td><td>${fmt(o.fecha_repuesto)}</td></tr>`;
  }).join("");
  tbody.querySelectorAll("tr.orep-fila").forEach(tr => tr.addEventListener("click", () => abrir(tr.dataset.id)));
}
document.getElementById("filtro-estado-pre").addEventListener("change", renderLista);
document.getElementById("filtro-texto-pre").addEventListener("input", renderLista);

// ---------- Crear ----------
async function cargarClientes() {
  const sel = document.getElementById("nueva-cliente");
  const { data, error } = await traerTodo(() => supabaseClient.from("componentes_retirados").select("id, cliente").eq("vandalismo", true).order("id"));
  if (error) { sel.innerHTML = `<option value="">Error: ${esc(error.message)}</option>`; return; }
  const { data: tk } = await traerTodo(() => supabaseClient.from("historial_fallas").select("id_registro, cliente").or(FILTRO_TICKET_VAND).order("id_registro"));
  const { data: nt } = await traerTodo(() => supabaseClient.from("notas_equipo").select("id, cliente").eq("activa", true).eq("vandalismo", true).order("id"));
  const clientes = [...new Set([...(data || []), ...(tk || []), ...(nt || [])]
    .flatMap(c => String(c.cliente || "").split(" / ")).map(x => x.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  sel.innerHTML = '<option value="">Elige cliente...</option>' + clientes.map(c => `<option>${esc(c)}</option>`).join("");
}

document.getElementById("nueva-crear").addEventListener("click", async () => {
  const cliente = document.getElementById("nueva-cliente").value;
  const oferta = document.getElementById("nueva-oferta").value.trim();
  if (!cliente) { alert("Elige el cliente."); return; }
  const { data: { user } } = await supabaseClient.auth.getUser();
  const { data, error } = await supabaseClient.from("ordenes_presupuesto")
    .insert({ cliente, numero_oferta: oferta || null, creada_por: user ? user.email : null }).select().single();
  if (error) { alert("No se pudo crear: " + error.message); return; }
  document.getElementById("nueva-oferta").value = "";
  await cargar();
  abrir(data.id);
});

// ---------- Detalle ----------
async function abrir(id) {
  ordenActual = id;
  const o = ordenes.find(x => x.id === id);
  if (!o) return;
  await cargarInfoReposicion();
  await sincronizarReposicion(o);
  document.getElementById("detalle").hidden = false;
  renderLista();
  pintarDetalle();
  await cargarDisponibles();
  document.getElementById("detalle").scrollIntoView({ behavior: "smooth" });
}

function pintarDetalle() {
  const o = ordenes.find(x => x.id === ordenActual);
  if (!o) return;
  const ls = lineasPorOrden[o.id] || [];
  document.getElementById("detalle-titulo").textContent =
    `${codigo(o.numero)} — ${o.cliente}${o.numero_oferta ? " — oferta " + o.numero_oferta : ""}`;
  const n = f => ls.filter(f).length;
  document.getElementById("detalle-resumen").innerHTML = `
    <div class="tarjeta-resumen"><strong>${new Set(ls.map(l => l.m_control)).size}</strong><span>Equipos</span></div>
    <div class="tarjeta-resumen"><strong>${ls.length}</strong><span>Piezas</span></div>
    <div class="tarjeta-resumen"><strong>${n(l => l.aprobada === true)}</strong><span>Aprobadas</span></div>
    <div class="tarjeta-resumen"><strong>${n(l => l.aprobada === null)}</strong><span>Pendientes</span></div>
    <div class="tarjeta-resumen"><strong>${n(l => l.aprobada === false)}</strong><span>Rechazadas</span></div>
    <div class="tarjeta-resumen"><strong>${n(l => l.aprobada === true && estaRepuesta(l))}</strong><span>Repuestas</span></div>`;

  // Piezas a preparar: aprobadas que aún no se han repuesto, por tipo
  const porTipo = {};
  ls.filter(l => l.aprobada === true && !estaRepuesta(l)).forEach(l => { const t = l.tipo_componente || "Sin tipo"; porTipo[t] = (porTipo[t] || 0) + 1; });
  const prep = Object.entries(porTipo).sort();
  document.getElementById("det-preparar").innerHTML = prep.length
    ? "<strong>Piezas nuevas a preparar (aprobadas, sin reponer):</strong> " + prep.map(([t, n]) => `${esc(t)}: <strong>${n}</strong>`).join(" · ")
    : "Sin piezas pendientes de preparar.";

  const rc = resumenConteo(ls);
  const cont = document.getElementById("det-conteo");
  if (cont) cont.innerHTML = ls.length ? `<strong>Contenido de la orden:</strong> ${esc(rc.detalle)}<br><strong>Total a suministrar:</strong> ${esc(rc.total)} <small>(MC = módulo de control · BA = batería · LE = lector · CE = cierre)</small>` : "";

  // Si todo lo aprobado ya está repuesto, ofrecer cerrar la orden
  const aprobadas = ls.filter(l => l.aprobada === true);
  const todasRepuestas = aprobadas.length > 0 && aprobadas.every(estaRepuesta);
  document.getElementById("det-cerrar-aviso").hidden = !(todasRepuestas && o.estado === "Presupuesto aprobado");
  document.getElementById("det-oferta").value = o.numero_oferta || "";
  document.getElementById("det-estado").value = o.estado;
  document.getElementById("det-notas").value = o.notas || "";
  document.getElementById("det-fechas").textContent =
    `Creada el ${new Date(o.creada_en).toLocaleDateString("es-ES")} por ${nombreUsuario(o.creada_por)} · Enviado: ${fmt(o.fecha_enviado)} · Aprobado: ${fmt(o.fecha_aprobado)} · Repuesto: ${fmt(o.fecha_repuesto)}`;

  const porMc = (a, b) => a.m_control.localeCompare(b.m_control) || (a.tipo_componente || "").localeCompare(b.tipo_componente || "");
  const clave = {
    mc: porMc,
    tipo: (a, b) => (siglaDe(a.tipo_componente) || a.tipo_componente || "").localeCompare(siglaDe(b.tipo_componente) || b.tipo_componente || "") || porMc(a, b),
    alcance: (a, b) => (a.alcance === "Equipo completo" ? 0 : 1) - (b.alcance === "Equipo completo" ? 0 : 1) || porMc(a, b),
    resp: (a, b) => estadoResp(a).localeCompare(estadoResp(b)) || porMc(a, b),
    repo: (a, b) => estadoRepo(a).localeCompare(estadoRepo(b)) || porMc(a, b),
    ot: (a, b) => String(a.id_ot || "~").localeCompare(String(b.id_ot || "~")) || porMc(a, b)
  };
  const sorted = ls.filter(lineaPasaFiltro).sort(clave[filtroLin.orden] || porMc);
  const infoF = document.getElementById("lf-contador");
  if (infoF) infoF.textContent = sorted.length === ls.length ? `${ls.length} líneas` : `Mostrando ${sorted.length} de ${ls.length} líneas`;
  document.getElementById("tbody-lineas").innerHTML = sorted.length ? sorted.map(l => `
    <tr data-id="${l.id}">
      <td>${esc(l.m_control)}</td><td>${esc(l.tipo_componente || "—")}${l.alcance === "Equipo completo" ? '<br><small>🔄 cubre todo el equipo</small>' : ""}</td>
      <td><select class="sel-alcance">
        <option value="Pieza" ${l.alcance !== "Equipo completo" ? "selected" : ""}>Solo la pieza</option>
        <option value="Equipo completo" ${l.alcance === "Equipo completo" ? "selected" : ""}>🔄 Equipo completo</option>
      </select></td><td>${esc(l.serial || "—")}</td>
      <td>${celdaOrigen(l)}</td>
      <td><select class="sel-aprob">
        <option value="" ${l.aprobada === null ? "selected" : ""}>Pendiente de respuesta</option>
        <option value="si" ${l.aprobada === true ? "selected" : ""}>✅ Acepta pagar</option>
        <option value="no" ${l.aprobada === false ? "selected" : ""}>❌ Rechaza</option>
      </select></td>
      <td>${celdaReposicion(l)}</td>
      <td><button type="button" class="btn-quitar-lin" title="Quitar de la orden">✕</button></td>
    </tr>`).join("") : `<tr><td colspan="8">${ls.length ? "Ninguna línea coincide con los filtros." : "La orden está vacía. Añade piezas abajo."}</td></tr>`;

  document.querySelectorAll(".sel-aprob").forEach(sel => sel.addEventListener("change", async () => {
    const v = sel.value === "si" ? true : sel.value === "no" ? false : null;
    const id = sel.closest("tr").dataset.id;
    const { error } = await supabaseClient.from("presupuesto_lineas").update({ aprobada: v }).eq("id", id);
    if (error) { alert("No se pudo guardar: " + error.message); return; }
    const l = (lineasPorOrden[ordenActual] || []).find(x => x.id === id); if (l) l.aprobada = v;
    if (l && l.alcance === "Equipo completo") await copiarAprobacionACubiertas([l], v);
    await cargarInfoReposicion();
    await sincronizarReposicion(ordenes.find(x => x.id === ordenActual));
    pintarDetalle(); renderLista();
  }));
  document.querySelectorAll(".sel-alcance").forEach(sel => sel.addEventListener("change", async () => {
    const id = sel.closest("tr").dataset.id;
    const l = (lineasPorOrden[ordenActual] || []).find(x => x.id === id);
    // Al pasar a «Equipo completo», esa línea ya cubre todo el equipo: las demás líneas del mismo MC dejan de salir en la tabla,
    // pero se quedan guardadas (marcadas como «cubiertas») para que sus piezas sigan figurando como incluidas en este presupuesto.
    if (sel.value === "Equipo completo" && l) {
      const hermanas = (lineasPorOrden[ordenActual] || []).filter(x => x.m_control === l.m_control && x.id !== id);
      if (hermanas.length) {
        const tipos = hermanas.map(x => x.tipo_componente || "pieza").join(", ");
        if (!confirm(`El equipo ${l.m_control} se cambia completo, así que las otras ${hermanas.length} línea(s) de este equipo (${tipos}) ya no saldrán por separado en la orden.\n\nSus piezas seguirán marcadas como incluidas en este presupuesto.\n\n¿Continuar?`)) { sel.value = l.alcance === "Equipo completo" ? "Equipo completo" : "Pieza"; return; }
        const { error: errCub } = await supabaseClient.from("presupuesto_lineas").update({ cubierta_por_equipo: true, aprobada: l.aprobada }).in("id", hermanas.map(x => x.id));
        if (errCub) { alert("No se pudo guardar: " + errCub.message + "\n(¿Corriste el SQL 119?)"); sel.value = "Pieza"; return; }
        const ids = new Set(hermanas.map(x => x.id));
        hermanas.forEach(x => { x.cubierta_por_equipo = true; x.aprobada = l.aprobada; });
        lineasPorOrden[ordenActual] = (lineasPorOrden[ordenActual] || []).filter(x => !ids.has(x.id));
        cubiertasPorOrden[ordenActual] = (cubiertasPorOrden[ordenActual] || []).concat(hermanas);
      }
    }
    // Si vuelve a «Solo la pieza», las piezas cubiertas de ese equipo recuperan su línea
    if (sel.value === "Pieza" && l && l.alcance === "Equipo completo") {
      const liberar = (cubiertasPorOrden[ordenActual] || []).filter(x => x.m_control === l.m_control);
      if (liberar.length) {
        const { error: errLib } = await supabaseClient.from("presupuesto_lineas").update({ cubierta_por_equipo: false }).in("id", liberar.map(x => x.id));
        if (errLib) { alert("No se pudo guardar: " + errLib.message); sel.value = "Equipo completo"; return; }
        const ids = new Set(liberar.map(x => x.id));
        liberar.forEach(x => { x.cubierta_por_equipo = false; });
        cubiertasPorOrden[ordenActual] = (cubiertasPorOrden[ordenActual] || []).filter(x => !ids.has(x.id));
        lineasPorOrden[ordenActual] = (lineasPorOrden[ordenActual] || []).concat(liberar);
      }
    }
    const { error } = await supabaseClient.from("presupuesto_lineas").update({ alcance: sel.value }).eq("id", id);
    if (error) { alert("No se pudo guardar: " + error.message + "\n(¿Corriste el SQL 86?)"); return; }
    if (l) l.alcance = sel.value;
    await cargarInfoReposicion();
    await sincronizarReposicion(ordenes.find(x => x.id === ordenActual));
    pintarDetalle(); renderLista(); cargarDisponibles();
  }));
  document.querySelectorAll(".btn-quitar-lin").forEach(b => b.addEventListener("click", async () => {
    const id = b.closest("tr").dataset.id;
    const lin = (lineasPorOrden[ordenActual] || []).find(x => x.id === id);
    const cub = lin && lin.alcance === "Equipo completo" ? (cubiertasPorOrden[ordenActual] || []).filter(x => x.m_control === lin.m_control) : [];
    const { error } = await supabaseClient.from("presupuesto_lineas").delete().in("id", [id, ...cub.map(x => x.id)]);
    if (error) { alert("No se pudo quitar: " + error.message); return; }
    lineasPorOrden[ordenActual] = (lineasPorOrden[ordenActual] || []).filter(x => x.id !== id);
    if (cub.length) { const ids = new Set(cub.map(x => x.id)); cubiertasPorOrden[ordenActual] = (cubiertasPorOrden[ordenActual] || []).filter(x => !ids.has(x.id)); }
    pintarDetalle(); renderLista(); cargarDisponibles();
  }));
}

// Las piezas cubiertas por una línea de equipo completo siguen la respuesta del cliente de esa línea
async function copiarAprobacionACubiertas(lineas, v) {
  for (const l of lineas) {
    const mias = (cubiertasPorOrden[l.orden_id] || []).filter(x => x.m_control === l.m_control);
    if (!mias.length) continue;
    const { error } = await supabaseClient.from("presupuesto_lineas").update({ aprobada: v }).in("id", mias.map(x => x.id));
    if (error) { console.error(error); continue; }
    mias.forEach(x => { x.aprobada = v; });
  }
}

function celdaOrigen(l) {
  if (l.id_ot) return `<a class="pre-ot-link" href="ot-detalle.html?ot=${encodeURIComponent(l.id_ot)}">${esc(l.id_ot)}</a>`;
  const n = notaPorClave[String(l.componente_id || "")];
  if (n) return `<span title="${esc(n.nota)}">📝 Nota de equipo${n.fecha ? "<br><small>" + fmt(String(n.fecha).slice(0, 10)) + "</small>" : ""}</span>`;
  return "—";
}

function celdaReposicion(l) {
  if (l.aprobada !== true) return '<span style="color:#888;">—</span>';
  const i = infoLinea(l) || {};
  if (estaRepuesta(l)) {
    const d = detectadoPorLinea[l.id];
    const f = i.repo_fecha_entrega ? " el " + fmt(i.repo_fecha_entrega) : "";
    const serial = i.repo_serial_nuevo || (d && d.serial);
    return `<span class="orep-badge orep-ok">Repuesta${f}</span>${serial ? `<br><small>Serial nuevo: ${esc(serial)}${d ? " (" + esc(d.ot) + ")" : ""}</small>` : ""}`;
  }
  const ot = otPorMc[l.m_control];
  return `<span class="orep-badge orep-proc">Por reponer</span>${ot ? `<br><small>En ${esc(ot)}</small>` : ""}`;
}

async function guardarOrden(cambios) {
  const { error } = await supabaseClient.from("ordenes_presupuesto").update(cambios).eq("id", ordenActual);
  if (error) { alert("No se pudo guardar: " + error.message); return false; }
  Object.assign(ordenes.find(x => x.id === ordenActual), cambios);
  return true;
}

document.getElementById("det-oferta").addEventListener("change", async e => {
  if (await guardarOrden({ numero_oferta: e.target.value.trim() || null })) { pintarDetalle(); renderLista(); }
});
document.getElementById("det-notas").addEventListener("change", async e => {
  await guardarOrden({ notas: e.target.value.trim() || null });
});

document.getElementById("det-estado").addEventListener("change", async e => {
  const o = ordenes.find(x => x.id === ordenActual);
  const nuevo = e.target.value;
  const ls = lineasPorOrden[o.id] || [];
  const cambios = { estado: nuevo };
  if (nuevo === "Presupuesto enviado") cambios.fecha_enviado = o.fecha_enviado || hoy();
  if (nuevo === "Presupuesto aprobado") {
    cambios.fecha_aprobado = o.fecha_aprobado || hoy();
    const pend = ls.filter(l => l.aprobada === null);
    if (pend.length && confirm(`Hay ${pend.length} pieza(s) sin respuesta. ¿Marcarlas todas como "Acepta pagar"?\n(Aceptar = sí, Cancelar = las dejo como están y las marcas una a una)`)) {
      const { error } = await supabaseClient.from("presupuesto_lineas").update({ aprobada: true }).in("id", pend.map(l => l.id));
      if (error) { alert("No se pudieron marcar: " + error.message); e.target.value = o.estado; return; }
      pend.forEach(l => { l.aprobada = true; });
      await copiarAprobacionACubiertas(pend.filter(l => l.alcance === "Equipo completo"), true);
    }
  }
  if (nuevo === "Equipos repuestos") {
    const aprob = ls.filter(l => l.aprobada === true);
    if (!aprob.length) { alert("No hay piezas aprobadas en esta orden."); e.target.value = o.estado; return; }
    const conComp = aprob.concat((cubiertasPorOrden[o.id] || []).filter(l => l.aprobada === true)).filter(l => esClaveComp(l.componente_id) && !estaRepuesta(l));
    if (!confirm(`Se marcará la orden como repuesta (${aprob.length} pieza(s) aprobadas).\n` +
      (conComp.length ? `Además, ${conComp.length} pieza(s) pasarán a "Repuesto desde stock" en la Orden de reposición. ¿Continuar?` : "¿Continuar?"))) { e.target.value = o.estado; return; }
    cambios.fecha_repuesto = hoy();
    if (conComp.length) {
      const { error } = await supabaseClient.from("componentes_retirados")
        .update({ repo_estado: "Repuesto desde stock" }).in("id", conComp.map(l => l.componente_id));
      if (error) { alert("No se pudo actualizar la reposición: " + error.message); e.target.value = o.estado; return; }
    }
  }
  if (await guardarOrden(cambios)) {
    await cargarInfoReposicion();
    await sincronizarReposicion(o);
    pintarDetalle(); renderLista();
  } else e.target.value = o.estado;
});

document.getElementById("det-eliminar").addEventListener("click", async () => {
  const o = ordenes.find(x => x.id === ordenActual);
  if (!confirm(`¿Eliminar ${codigo(o.numero)} con todas sus piezas? Las piezas vuelven a estar disponibles para otra orden.`)) return;
  const { error } = await supabaseClient.from("ordenes_presupuesto").delete().eq("id", o.id);
  if (error) { alert("No se pudo eliminar: " + error.message); return; }
  ordenActual = null; document.getElementById("detalle").hidden = true;
  await cargar();
});

// ---------- Añadir piezas ----------
async function cargarDisponibles() {
  const tb = document.getElementById("tbody-disp");
  tb.innerHTML = '<tr><td colspan="8">Cargando...</td></tr>';
  // Se traen TODAS las piezas/tickets con vandalismo (de cualquier cliente) y luego se filtra en pantalla,
  // para poder ver qué queda fuera y por qué.
  const { data, error } = await traerTodo(() => supabaseClient.from("componentes_retirados")
    .select("id, m_control, tipo_componente, serial_retirado, id_ot, cliente, cliente_original, destino, vandalismo").eq("vandalismo", true).order("id"));
  if (error) { tb.innerHTML = `<tr><td colspan="8">Error: ${esc(error.message)}</td></tr>`; return; }
  const { data: tks } = await traerTodo(() => supabaseClient.from("historial_fallas")
    .select("id_registro, m_control, id_ot, falla, cliente").or(FILTRO_TICKET_VAND).order("id_registro"));
  const { data: usadas } = await traerTodo(() => supabaseClient.from("presupuesto_lineas")
    .select("id, componente_id, m_control, alcance, orden_id, ordenes_presupuesto(numero)").not("componente_id", "is", null).order("id"));
  const usadaEn = {};
  const completoEn = {}; // MC -> orden donde ya va como equipo completo (con o sin enlace a pieza)
  (usadas || []).forEach(l => {
    const cod = l.ordenes_presupuesto ? codigo(l.ordenes_presupuesto.numero) : "otra orden";
    usadaEn[String(l.componente_id)] = cod;
  });
  ordenes.forEach(o => (lineasPorOrden[o.id] || []).forEach(l => {
    if (l.alcance === "Equipo completo" || l.tipo_componente === "Equipo completo") completoEn[l.m_control] = completoEn[l.m_control] || codigo(o.numero);
  }));
  const piezasVand = (data || []).filter(esVandPieza).filter(c => c.m_control);
  const mcConPieza = new Set(piezasVand.map(c => c.m_control));
  const lista = piezasVand.map(c => ({ ...c, cliente_ef: c.cliente || c.cliente_original || "", clave: String(c.id) }));
  (tks || []).forEach(t => {
    if (!t.m_control || mcConPieza.has(t.m_control)) return;
    lista.push({ id: "T" + t.id_registro, clave: "T" + t.id_registro, m_control: t.m_control, tipo_componente: "Equipo completo",
      serial_retirado: null, id_ot: t.id_ot, cliente_ef: t.cliente || "", cliente_original: null, destino: "Ticket vandalismo: " + (t.falla || "") });
  });
  // Equipos en calle con vandalismo anotado en Notas de Equipo (no están en ninguna OT)
  const mcEnLista = new Set(lista.map(c => c.m_control));
  const { data: notas } = await traerTodo(() => supabaseClient.from("notas_equipo")
    .select("id, mc, nota, cliente, fecha").eq("activa", true).eq("vandalismo", true).order("fecha", { ascending: false }));
  const notasVand = (notas || []).filter(n => n.mc && !mcEnLista.has(n.mc));
  const clienteDeMc = {};
  const sinCliente = [...new Set(notasVand.filter(n => !n.cliente).map(n => n.mc))];
  for (let i = 0; i < sinCliente.length; i += 100) {
    const { data: eqs } = await supabaseClient.from("equipos").select("m_control, cliente").in("m_control", sinCliente.slice(i, i + 100));
    (eqs || []).forEach(e => { clienteDeMc[e.m_control] = e.cliente; });
  }
  const yaNota = new Set();
  notasVand.forEach(n => {
    if (yaNota.has(n.mc)) return; // una sola fila por equipo (la nota más reciente)
    yaNota.add(n.mc);
    const resumen = String(n.nota || "").replace(/\s+/g, " ").slice(0, 110);
    lista.push({ id: "N" + n.id, clave: "N" + n.id, m_control: n.mc, tipo_componente: "Equipo completo", serial_retirado: null, id_ot: null,
      cliente_ef: n.cliente || clienteDeMc[n.mc] || "", cliente_original: null, destino: "📝 Nota de equipo: " + resumen });
  });
  // Si el equipo ya va completo en alguna orden, ninguna de sus piezas se puede volver a añadir
  lista.forEach(c => { c.usadaEn = usadaEn[c.clave] || completoEn[c.m_control] || null; });
  disponibles = lista.sort((a, b) => a.m_control.localeCompare(b.m_control));
  renderDisponibles();
}

function renderDisponibles() {
  const o = ordenes.find(x => x.id === ordenActual);
  const f = document.getElementById("disp-filtro").value.trim().toLowerCase();
  const todos = document.getElementById("disp-todos-clientes").checked;
  const delCliente = c => !o || [c.cliente_ef, c.cliente_original].filter(Boolean).some(x => x === o.cliente || (o.cliente || "").split(" / ").includes(x));
  const base = disponibles.filter(c => todos || delCliente(c));
  const vis = base.filter(c => !f || c.m_control.toLowerCase().includes(f));
  const libres = base.filter(c => !c.usadaEn).length;
  document.getElementById("disp-contador").textContent =
    `${libres} libres de ${base.length} con vandalismo${todos ? " (todos los clientes)" : ` de ${o ? o.cliente : "este cliente"}`} · ${disponibles.length} en total en la base`;
  document.getElementById("tbody-disp").innerHTML = vis.length ? vis.map(c => `
    <tr ${c.usadaEn ? 'style="opacity:.55;"' : ""}><td><input type="checkbox" class="chk-disp" data-id="${c.id}" ${c.usadaEn ? "disabled" : ""}></td><td>${esc(c.m_control)}</td>
    <td>${esc(c.tipo_componente || "—")}</td><td>${esc(c.serial_retirado || "—")}</td><td>${esc(c.id_ot || "—")}</td>
    <td>${esc(c.cliente_ef || "—")}</td>
    <td>${esc((c.destino || "—").replace(/^[✓❌🚨]\s*/u, ""))}</td>
    <td>${c.usadaEn ? `<strong>Ya en ${esc(c.usadaEn)}</strong>` : ""}</td></tr>`).join("")
    : '<tr><td colspan="8">No hay piezas con vandalismo que coincidan.</td></tr>';
}
document.getElementById("disp-filtro").addEventListener("input", renderDisponibles);
document.getElementById("disp-todos-clientes").addEventListener("change", renderDisponibles);
document.getElementById("disp-todas").addEventListener("click", () =>
  document.querySelectorAll(".chk-disp").forEach(c => { c.checked = true; }));

async function insertarLineas(filas) {
  const { data, error } = await supabaseClient.from("presupuesto_lineas").insert(filas).select();
  if (error) { alert("No se pudo añadir: " + error.message); return false; }
  lineasPorOrden[ordenActual] = (lineasPorOrden[ordenActual] || []).concat(data || []);
  pintarDetalle(); renderLista(); return true;
}

document.getElementById("disp-anadir").addEventListener("click", async () => {
  const ids = [...document.querySelectorAll(".chk-disp:checked")].map(c => c.dataset.id);
  if (!ids.length) { alert("Marca al menos una pieza."); return; }
  const filas = disponibles.filter(c => ids.includes(String(c.id)) && !c.usadaEn).map(c => ({
    orden_id: ordenActual, m_control: c.m_control, tipo_componente: c.tipo_componente,
    serial: c.serial_retirado, id_ot: c.id_ot, componente_id: String(c.id), aprobada: null,
    alcance: c.tipo_componente === "Equipo completo" ? "Equipo completo" : "Pieza" }));
  if (await insertarLineas(filas)) cargarDisponibles();
});

document.getElementById("man-anadir").addEventListener("click", async () => {
  const mcs = [...new Set(document.getElementById("man-mc").value.toUpperCase().match(/MC\d+/g) || [])];
  if (!mcs.length) { alert("Escribe o pega al menos un MC válido, por ejemplo MC2500123."); return; }
  const tipo = document.getElementById("man-tipo").value;
  const ya = new Set((lineasPorOrden[ordenActual] || []).map(l => l.m_control + "|" + l.tipo_componente));
  const nuevos = mcs.filter(mc => !ya.has(mc + "|" + tipo));
  if (!nuevos.length) { alert("Todos esos MC ya están en la orden con ese componente."); return; }
  if (await insertarLineas(nuevos.map(mc => ({ orden_id: ordenActual, m_control: mc, tipo_componente: tipo, aprobada: null, alcance: tipo === "Equipo completo" ? "Equipo completo" : "Pieza" }))))
    document.getElementById("man-mc").value = "";
});

// Barra de filtros de la tabla de piezas
(function () {
  const mapa = { "lf-texto": "texto", "lf-tipo": "tipo", "lf-alcance": "alcance", "lf-resp": "resp", "lf-repo": "repo", "lf-orden": "orden" };
  Object.entries(mapa).forEach(([id, k]) => {
    const el = document.getElementById(id); if (!el) return;
    el.addEventListener(el.tagName === "INPUT" ? "input" : "change", () => { filtroLin[k] = el.value; if (ordenActual) pintarDetalle(); });
  });
  const limpiar = document.getElementById("lf-limpiar");
  if (limpiar) limpiar.addEventListener("click", () => {
    Object.entries(mapa).forEach(([id, k]) => { const el = document.getElementById(id); if (el) { el.value = k === "orden" ? "mc" : ""; filtroLin[k] = el.value; } });
    if (ordenActual) pintarDetalle();
  });
})();

// =========================================================================
// EQUIPOS A PRESUPUESTAR POR REGLA (todas las OT manuales del cliente de la orden)
//  1) un componente con vandalismo = todo el equipo es vandalismo
//  2) equipo que llegó sin alguno de sus componentes = pierde la garantía
// Cada equipo se añade como UNA línea «Equipo completo»; sus demás piezas quedan ligadas al presupuesto como «cubiertas».
// =========================================================================
(function () {
  const btn = document.getElementById("reglas-abrir");
  if (!btn) return;
  const TIPOS4 = ["Módulo de Control", "Lector Electrónico", "Cierre Electrónico", "Batería"];
  const UNICOS = ["Batería", "Lector Electrónico", "Cierre Electrónico"];
  const canon = t => /bater/i.test(t || "") ? "Batería" : (t || "");
  const sig = t => ({ "Módulo de Control": "MC", "Lector Electrónico": "LE", "Cierre Electrónico": "CE", "Batería": "BA" }[canon(t)] || t);

  async function candidatos(o) {
    const clientes = (o.cliente || "").split(" / ").map(x => x.trim()).filter(Boolean);
    const { data: ots } = await supabaseClient.from("ordenes_trabajo").select("id_ot, cliente").eq("origen", "libre").in("cliente", clientes);
    const ids = (ots || []).map(x => x.id_ot);
    if (!ids.length) return [];
    const { data: comps, error } = await traerTodo(() => supabaseClient.from("componentes_retirados")
      .select("id, m_control, tipo_componente, serial_retirado, id_ot, vandalismo, destino, repo_estado, repo_serial_nuevo, devuelto").in("id_ot", ids).order("id"));
    if (error) throw error;
    const { data: falt } = await supabaseClient.from("reposicion_faltantes").select("id_ot, m_control, tipo_componente, decision").in("id_ot", ids);
    const { data: eqs } = await supabaseClient.from("reposicion_equipos").select("id_ot, m_control, tipo_reposicion").in("id_ot", ids);
    // piezas que ya figuran en algún presupuesto (visibles o cubiertas)
    const usadaEn = {};
    ordenes.forEach(or => [...(lineasPorOrden[or.id] || []), ...(cubiertasPorOrden[or.id] || [])].forEach(l => { if (l.componente_id) usadaEn[String(l.componente_id)] = codigo(or.numero); }));
    const grupos = {};
    (comps || []).filter(c => /^MC\d+$/i.test(c.m_control || "")).forEach(c => { (grupos[c.id_ot + "|" + c.m_control] = grupos[c.id_ot + "|" + c.m_control] || []).push(c); });
    const out = [];
    Object.entries(grupos).forEach(([k, piezas]) => {
      const [ot, mc] = k.split("|");
      let motivo = "";
      if (piezas.some(c => c.vandalismo)) motivo = "vandalismo";
      else {
        const t = ((eqs || []).find(e => e.id_ot === ot && e.m_control === mc) || {}).tipo_reposicion;
        const llegaron = [...new Set(piezas.map(c => canon(c.tipo_componente)))];
        const exigidos = UNICOS.includes(t) ? [t] : t === "Piezas" ? TIPOS4 : (llegaron.length === 1 && UNICOS.includes(llegaron[0])) ? llegaron : TIPOS4;
        const faltan = exigidos.filter(x => !llegaron.includes(x) && !(falt || []).some(f => f.id_ot === ot && f.m_control === mc && canon(f.tipo_componente) === x && f.decision));
        if (faltan.length) motivo = "equipo incompleto (faltan " + faltan.map(sig).join(", ") + ")";
      }
      if (!motivo) return;
      const entregadas = piezas.filter(c => c.repo_estado === "Entregado" || c.repo_serial_nuevo || ((c.destino || "").includes("Devolver al cliente") && c.devuelto)).length;
      const enPre = [...new Set(piezas.map(c => usadaEn[String(c.id)]).filter(Boolean))];
      const libres = piezas.filter(c => !usadaEn[String(c.id)]);
      const enEstaOrden = (lineasPorOrden[o.id] || []).concat(cubiertasPorOrden[o.id] || []).some(l => l.m_control === mc && (!l.id_ot || l.id_ot === ot));
      const completoAqui = (lineasPorOrden[o.id] || []).some(l => l.m_control === mc && l.alcance === "Equipo completo");
      out.push({ ot, mc, motivo, piezas, entregadas, enPre, libres, enEstaOrden, completoAqui, bloqueado: completoAqui || (enPre.length > 0 && !enEstaOrden) });
    });
    // ---- Histórica (REP-001): equipos de cajas viejas y de la OT-005 ----
    try {
      const { data: ords } = await supabaseClient.from("ordenes_reposicion").select("id, id_ot");
      const hist = (ords || []).find(x => !x.id_ot);
      if (hist) {
        const { data: eh } = await supabaseClient.from("equipos_reposicion").select("id, mc, cliente, caja, tipo_registro, motivo, estado").eq("orden_id", hist.id);
        const idsRep = (eh || []).map(e => e.id);
        let rc = [];
        for (let i = 0; i < idsRep.length; i += 150) {
          const { data: t } = await supabaseClient.from("reposicion_componentes").select("reposicion_id, serial_nuevo").in("reposicion_id", idsRep.slice(i, i + 150));
          rc = rc.concat(t || []);
        }
        const entregadasRep = id => rc.filter(r => r.reposicion_id === id && r.serial_nuevo).length;
        const cl = clientes.map(x => x.toLowerCase());
        const delCliente = e => !e.cliente || cl.some(x => (e.cliente || "").toLowerCase().includes(x) || x.includes((e.cliente || "").toLowerCase()));
        (eh || []).filter(e => /^MC\d+$/i.test(e.mc || "") && delCliente(e)).forEach(e => {
          const entreg = entregadasRep(e.id) + (e.estado === "Repuesto" && !entregadasRep(e.id) ? 1 : 0);
          const ya = out.find(g => g.mc === e.mc);
          if (ya) { ya.entregadas = Math.max(ya.entregadas, entreg); ya.enRep = true; return; }
          if (e.tipo_registro !== "NO REPONER") return;
          const usadas = [...(lineasPorOrden[o.id] || []), ...(cubiertasPorOrden[o.id] || [])].filter(l => l.m_control === e.mc);
          const enPre = []; ordenes.forEach(or => [...(lineasPorOrden[or.id] || []), ...(cubiertasPorOrden[or.id] || [])].forEach(l => { if (l.m_control === e.mc) enPre.push(codigo(or.numero)); }));
          const completoAqui = usadas.some(l => l.alcance === "Equipo completo");
          out.push({ ot: "REP-001", mc: e.mc, motivo: "histórica · " + (e.motivo || "no se repone"), piezas: [], historico: true, caja: e.caja, entregadas: entreg,
            enPre: [...new Set(enPre)], libres: [], enEstaOrden: usadas.length > 0, completoAqui, bloqueado: completoAqui || (enPre.length > 0 && !usadas.length) });
        });
      }
    } catch (e) { console.warn("Histórica no disponible:", e); }
    return out.sort((a, b) => a.mc.localeCompare(b.mc));
  }

  async function anadirHistorica(o, g) {
    const lineas = (lineasPorOrden[o.id] || []).filter(l => l.m_control === g.mc);
    if (lineas.length) {
      const { error } = await supabaseClient.from("presupuesto_lineas").update({ alcance: "Equipo completo" }).eq("id", lineas[0].id);
      if (error) throw error;
      const otras = lineas.slice(1);
      if (otras.length) { const { error: e2 } = await supabaseClient.from("presupuesto_lineas").update({ cubierta_por_equipo: true, aprobada: lineas[0].aprobada }).in("id", otras.map(l => l.id)); if (e2) throw e2; }
      return;
    }
    const { error } = await supabaseClient.from("presupuesto_lineas").insert({ orden_id: o.id, m_control: g.mc, tipo_componente: "Módulo de Control", serial: g.mc,
      id_ot: null, componente_id: null, aprobada: null, alcance: "Equipo completo", notas: "Histórica REP-001" + (g.caja ? " · caja " + g.caja : "") + " · " + g.motivo.replace(/^histórica · /, "") });
    if (error) throw error;
  }

  async function anadir(o, g) {
    if (g.historico) return anadirHistorica(o, g);
    const lineas = (lineasPorOrden[o.id] || []).filter(l => l.m_control === g.mc && (!l.id_ot || l.id_ot === g.ot));
    const repr = g.piezas.find(c => c.vandalismo) || g.piezas.find(c => canon(c.tipo_componente) === "Módulo de Control") || g.piezas[0];
    let padre = lineas[0];
    if (padre) {
      const { error } = await supabaseClient.from("presupuesto_lineas").update({ alcance: "Equipo completo" }).eq("id", padre.id);
      if (error) throw error;
      const otras = lineas.slice(1);
      if (otras.length) {
        const { error: e2 } = await supabaseClient.from("presupuesto_lineas").update({ cubierta_por_equipo: true, aprobada: padre.aprobada }).in("id", otras.map(l => l.id));
        if (e2) throw e2;
      }
    } else {
      const { data, error } = await supabaseClient.from("presupuesto_lineas").insert({ orden_id: o.id, m_control: g.mc, tipo_componente: repr.tipo_componente, serial: repr.serial_retirado,
        id_ot: g.ot, componente_id: String(repr.id), aprobada: null, alcance: "Equipo completo" }).select().single();
      if (error) throw error;
      padre = data;
    }
    // el resto de piezas del equipo, ligadas al presupuesto como cubiertas
    const yaLigadas = new Set(lineas.map(l => String(l.componente_id)).concat([String(padre.componente_id)]));
    const nuevas = g.libres.filter(c => !yaLigadas.has(String(c.id))).map(c => ({ orden_id: o.id, m_control: g.mc, tipo_componente: c.tipo_componente, serial: c.serial_retirado,
      id_ot: g.ot, componente_id: String(c.id), aprobada: padre.aprobada === undefined ? null : padre.aprobada, alcance: "Pieza", cubierta_por_equipo: true }));
    if (nuevas.length) {
      const { error } = await supabaseClient.from("presupuesto_lineas").insert(nuevas);
      if (error) throw error;
    }
  }

  btn.addEventListener("click", async () => {
    const o = ordenes.find(x => x.id === ordenActual);
    if (!o) return;
    btn.disabled = true; const txt = btn.textContent; btn.textContent = "Buscando equipos…";
    let lista;
    try { lista = await candidatos(o); } catch (e) { alert("No se pudo cargar: " + (e.message || e)); btn.disabled = false; btn.textContent = txt; return; }
    btn.disabled = false; btn.textContent = txt;

    const fondo = document.createElement("div");
    fondo.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:14px;";
    fondo.innerHTML = `<div style="background:#fff;border-radius:12px;width:min(1100px,96vw);max-height:92vh;display:flex;flex-direction:column;">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 20px;border-bottom:1px solid #e3e9e4;gap:10px;"><h3 style="margin:0">📋 Equipos a presupuestar por regla — ${esc(o.cliente || "")}</h3>
        <button type="button" id="rg-cerrar" class="btn-secundario">✕ Cerrar</button></div>
      <div style="padding:10px 20px;overflow:auto;flex:1;">
        <p class="ot-meta" style="margin-top:0">Equipos de las OT manuales de este cliente (y de la histórica REP-001) con vandalismo en algún componente o que llegaron incompletos. Cada uno se añade como <b>equipo completo</b>; sus otras piezas quedan ligadas al presupuesto. Los que ya tienen piezas entregadas salen sin marcar: revísalos antes.</p>
        <div class="materiales-controles" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <input type="text" id="rg-texto" placeholder="Filtrar por MC u OT…">
          <select id="rg-motivo"><option value="">Todos los motivos</option><option value="vandalismo">Vandalismo</option><option value="incompleto">Equipo incompleto</option></select>
          <button type="button" id="rg-libres" class="btn-secundario">Marcar los visibles disponibles</button>
          <button type="button" id="rg-ninguno" class="btn-secundario">Quitar marcas</button>
          <span id="rg-contador" class="ot-meta"></span></div>
        <table class="pre-tabla"><thead><tr><th></th><th>MC</th><th>OT</th><th>Motivo</th><th>Piezas</th><th>Entregadas</th><th>En presupuesto</th></tr></thead><tbody id="rg-cuerpo"></tbody></table>
      </div>
      <div style="padding:10px 20px;border-top:1px solid #e3e9e4;display:flex;gap:10px;justify-content:flex-end;align-items:center;">
        <span id="rg-estado" class="ot-meta"></span><button type="button" id="rg-anadir" class="btn-primario">Añadir como equipo completo</button></div></div>`;
    document.body.appendChild(fondo);
    const q = s => fondo.querySelector(s);
    const cerrar = () => fondo.remove();
    q("#rg-cerrar").addEventListener("click", cerrar);
    fondo.addEventListener("click", e => { if (e.target === fondo) cerrar(); });
    const marcados = new Set(lista.filter(g => !g.bloqueado && g.entregadas === 0).map(g => g.ot + "|" + g.mc));
    const visibles = () => {
      const t = q("#rg-texto").value.trim().toLowerCase(), m = q("#rg-motivo").value;
      return lista.filter(g => (!t || g.mc.toLowerCase().includes(t) || g.ot.toLowerCase().includes(t)) && (!m || g.motivo.startsWith(m)));
    };
    const pintar = () => {
      const v = visibles();
      q("#rg-cuerpo").innerHTML = v.map(g => {
        const k = g.ot + "|" + g.mc;
        const estado = g.completoAqui ? "✅ Ya como equipo completo aquí" : g.enPre.length ? (g.enEstaOrden ? "En esta orden (parcial)" : "Ya en " + g.enPre.join(", ")) : "—";
        return `<tr ${g.bloqueado ? 'style="opacity:.55"' : ""}><td><input type="checkbox" class="rg-chk" data-k="${esc(k)}" ${marcados.has(k) ? "checked" : ""} ${g.bloqueado ? "disabled" : ""}></td>
          <td><strong>${esc(g.mc)}</strong></td><td>${esc(g.ot)}</td><td>${esc(g.motivo)}</td><td>${esc(g.historico ? "equipo (histórica)" : g.piezas.map(c => sig(c.tipo_componente)).join(" · "))}</td>
          <td>${g.entregadas ? "⚠️ " + g.entregadas : "0"}${g.enRep ? " (REP-001)" : ""}</td><td>${esc(estado)}</td></tr>`;
      }).join("") || '<tr><td colspan="7">Ningún equipo coincide.</td></tr>';
      q("#rg-contador").textContent = `${marcados.size} marcados · ${v.length} visibles de ${lista.length}`;
    };
    fondo.addEventListener("change", e => { if (e.target.classList.contains("rg-chk")) { e.target.checked ? marcados.add(e.target.dataset.k) : marcados.delete(e.target.dataset.k); pintar(); } });
    q("#rg-texto").addEventListener("input", pintar); q("#rg-motivo").addEventListener("change", pintar);
    q("#rg-libres").addEventListener("click", () => { visibles().filter(g => !g.bloqueado).forEach(g => marcados.add(g.ot + "|" + g.mc)); pintar(); });
    q("#rg-ninguno").addEventListener("click", () => { marcados.clear(); pintar(); });
    q("#rg-anadir").addEventListener("click", async () => {
      const elegidos = lista.filter(g => marcados.has(g.ot + "|" + g.mc) && !g.bloqueado);
      if (!elegidos.length) { alert("Marca al menos un equipo."); return; }
      if (!confirm(`¿Añadir ${elegidos.length} equipo(s) completos a ${codigo(o.numero)}?`)) return;
      q("#rg-anadir").disabled = true;
      try {
        for (let i = 0; i < elegidos.length; i++) { q("#rg-estado").textContent = `Añadiendo ${i + 1}/${elegidos.length}…`; await anadir(o, elegidos[i]); }
      } catch (e) { alert("No se pudo añadir: " + (e.message || e) + "\n(¿Corriste el SQL 119?)"); q("#rg-anadir").disabled = false; await cargar(); pintarDetalle(); return; }
      cerrar();
      await cargar(); pintarDetalle(); cargarDisponibles();
    });
    pintar();
  });
})();
