// =========================================================================
// ÓRDENES DE REPOSICIÓN (por OT manual) — solo manager
// La orden de una OT = sus componentes agrupados por MC (4 casillas).
// El estado de cada casilla se deduce de Revisión de Taller y se puede
// ajustar a mano (columna repo_estado).
// =========================================================================

const TIPOS = ["Módulo de Control", "Lector Electrónico", "Cierre Electrónico", "Batería"];
const DESTINO_AMMI = "❌ Equipo dañado - Enviar a AMMI";

const ESTADOS_MANUALES = [
  "Repuesto desde stock",
  "Listo para entregar",
  "Presupuesto aprobado",
  "Presupuesto rechazado",
  "Reparado recibido",
  "Entregado"
];
// "Repuesto desde stock" se guarda así en la base de datos, pero se muestra como "Reponer desde Stock"
const nombreEstado = e => e === "Repuesto desde stock" ? "Reponer desde Stock" : e;
// Piezas que el operario sí debe tocar: las que hay que reponer, o que ya llevan serial nuevo
const ESTADOS_A_CAMBIAR = new Set(["Repuesto desde stock", "Por reponer de stock", "Presupuesto aprobado"]);
const necesitaCambio = (c, est) => ESTADOS_A_CAMBIAR.has(est) || !!c.repo_serial_nuevo;
// Para una pieza "Módulo de Control" con serial nuevo: ¿el MC nuevo es de la misma fracción que el equipo?
const normFr = f => String(f || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
function avisoFraccion(c) {
  if (!/m[oó]dulo/i.test(c.tipo_componente || "") || !c.repo_serial_nuevo || !c.m_control) return "";
  const nuevo = String(c.repo_serial_nuevo).trim().toUpperCase();
  if (!(nuevo in fraccionesEq)) return `<br><small class="orep-fr-dato" title="El MC nuevo no está en Equipos">⚠️ No se pudo comprobar la fracción</small>`;
  const fa = fraccionesEq[c.m_control], fn = fraccionesEq[nuevo];
  if (!fa || !fn) return `<br><small class="orep-fr-dato">⚠️ Fracción sin dato (equipo: «${esc(fa || "—")}» · nuevo: «${esc(fn || "—")}»)</small>`;
  return normFr(fa) === normFr(fn)
    ? `<br><small class="orep-fr-ok">✅ Misma fracción: ${esc(fa)}</small>`
    : `<br><small class="orep-fr-mal">❌ Fracción distinta: equipo «${esc(fa)}» · MC nuevo «${esc(fn)}»</small>`;
}

// Casillas que ya no bloquean la entrega del equipo
const RESUELTOS = new Set(["Listo para entregar", "Listo (sin cambios)", "Reparado recibido", "Sin reposición (acordado)", "Entregado"]);

let otsManuales = [];
let filaHistoricaHtml = "";
let compsManuales = [];
let faltantes = [];      // decisiones sobre piezas que no llegaron (tabla reposicion_faltantes)
let ordenesPorOt = {};   // id_ot -> fila de ordenes_reposicion
let otActual = null;
let compsOtActual = [];   // componentes de la orden abierta
let clienteOtActual = "";
let subTab = "Piezas";     // pestaña activa: "Piezas" (equipos) o "Batería"
let fraccionesEq = {};     // mc -> fracción configurada (para comprobar que el MC nuevo es de la misma fracción)
let fechasFactura = {};    // mc -> fecha de factura / inicio de contrato (la que suele traer el Excel de Porto)
let fechasEntrega = {};    // mc -> fecha de entrega del equipo al cliente (para ordenar)
let listaSel = "";         // lista seleccionada en pantalla ("" = todas, "__sin" = sin lista)
let equiposCompletos = {}; // mc -> fila de reposicion_equipos (cambio de equipo completo + nota)
let simsPorMc = {};            // mc -> [registros de sims_custodia] (SIMs del cliente retiradas en el taller)
let seleccion = new Set();      // piezas marcadas: "mc:MC123" o "id:<componente>"
let elegiblesVista = [];       // [{clave, modo}] visibles ahora ("entregar" | "albaran")
let ordenBateriasVista = [];   // baterías de la pestaña Baterías, en el orden en que salen
let planPegarBat = [];         // asignación calculada en la vista previa de "pegar seriales"
let presPorComp = {};      // componente_id -> {numero, oferta, estado, aprobada}

function esc(t) {
  const d = document.createElement("div");
  d.textContent = t == null ? "" : String(t);
  return d.innerHTML;
}

function codigoOrden(numero) { return "REP-" + String(numero).padStart(3, "0"); }

const CAMPOS = "id, m_control, tipo_componente, serial_retirado, id_ot, cliente, estado, destino, " +
  "vandalismo, garantia_cliente, devuelto, devuelto_en, repo_estado, repo_serial_nuevo, " +
  "repo_fecha_entrega, orden_reposicion_ot, repo_nota, cliente_original, repo_lista, repo_categoria, repo_albaran, repo_bateria_tipo";

// Un "MC" que no tiene forma de MC (p. ej. "NO ENCONTRADO", "desconocido") significa que la pieza no tiene equipo identificado
const esMcValido = v => /^MC\d+$/i.test(String(v || "").trim());
function normalizarMc(lista) {
  (lista || []).forEach(c => {
    if (c.m_control && !esMcValido(c.m_control)) { c.m_control_original = c.m_control; c.m_control = null; }
  });
  return lista;
}

// Supabase devuelve como máximo 1000 filas por consulta: pedimos por páginas
async function traerComps(filtroOr) {
  const todas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabaseClient.from("componentes_retirados").select(CAMPOS)
      .or(filtroOr).order("id").range(desde, desde + 999);
    if (error) return { data: null, error };
    todas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  normalizarMc(todas);
  return { data: todas, error: null };
}

// Estado de una casilla cuya pieza no llegó, según lo acordado con el cliente
function estadoFalt(f) {
  if (!f || !f.decision) return null;
  if (f.entregado) return "Entregado";
  if (f.decision === "Se repone desde stock") return f.serial_nuevo ? "Listo para entregar" : "Repuesto desde stock";
  return "Sin reposición (acordado)";
}

// ---------- Reglas de presupuesto de un equipo (acordadas en dic. 2026, órdenes manuales) ----------
//  1) Si un componente tiene vandalismo, TODO el equipo se toma como vandalismo.
//  2) Si el equipo llega sin alguno de sus componentes, pierde la garantía y se presupuesta.
// Lo que ya está entregado, serializado o ajustado a mano no se toca. Una decisión ya tomada sobre una pieza que no llegó se respeta.
// Devuelve "vandalismo", "equipo incompleto" o "".
function reglaEquipo(delEq, mc, ot) {
  if (!mc || !delEq.length) return "";
  if (delEq.some(x => x.vandalismo)) return "vandalismo";
  const t = (equiposCompletos[mc] || {}).tipo_reposicion;
  const llegaron = [...new Set(delEq.map(x => tipoCanonico(x.tipo_componente)))];
  const exigidos = TIPOS_UNICOS.includes(t) ? [t]
    : t === "Piezas" ? TIPOS
    : (llegaron.length === 1 && TIPOS_UNICOS.includes(llegaron[0])) ? llegaron : TIPOS;   // si llegó solo un componente, es una reposición de ese componente
  const sinResolver = exigidos.some(tp => !llegaron.includes(tp) && !faltantes.some(f => f.id_ot === ot && f.m_control === mc && f.tipo_componente === tp && f.decision));
  return sinResolver ? "equipo incompleto" : "";
}
function reglaPresupuesto(c) {
  if (!c.m_control) return "";
  const ot = c.orden_reposicion_ot || c.id_ot;
  const pool = compsOtActual.indexOf(c) >= 0 ? compsOtActual : compsManuales;
  return reglaEquipo(pool.filter(x => x.m_control === c.m_control && (x.orden_reposicion_ot || x.id_ot) === ot), c.m_control, ot);
}
// Estado de una casilla, con o sin pieza
const estadoX = x => x.comp ? estadoCasilla(x.comp) : (estadoFalt(x.falt) || (x.reglaPres ? "Presupuesto pendiente" : null));

// ---------- Estado de una casilla ----------
function estadoCasilla(c) {
  if (c.repo_estado) return c.repo_estado;
  // Por defecto todo se repone desde stock, salvo lo que está bien o ya entregado
  const auto = estadoAutomatico(c);
  if (auto !== "Entregado" && !c.repo_serial_nuevo && !c.devuelto && reglaPresupuesto(c)) return "Presupuesto pendiente";
  // Batería en buen estado de un equipo en lista "solo batería" (o cuya batería OK se reutiliza en otro): igualmente se entrega una nueva
  if (auto === "Listo (sin cambios)" && c.m_control && tipoCanonico(c.tipo_componente) === "Batería") {
    const eq = equiposCompletos[c.m_control];
    if (tipoRep(c.m_control) === "Batería" || (eq && eq.bateria_ok)) return "Repuesto desde stock";
  }
  // Lector / cierre que llegó solo (sin el resto del equipo): igualmente se entrega uno nuevo
  if (auto === "Listo (sin cambios)" && c.m_control && tipoCanonico(c.tipo_componente) !== "Batería" && tipoRep(c.m_control) === tipoCanonico(c.tipo_componente)) {
    return "Repuesto desde stock";
  }
  return (auto === "Listo (sin cambios)" || auto === "Entregado") ? auto : "Repuesto desde stock";
}
function estadoAutomatico(c) {
  const d = c.destino || "";
  if (!d || c.estado === "Pendiente revisión" || d.includes("Sigue en revisión")) return "En revisión";
  if (d.includes("Devolver al cliente")) return c.devuelto ? "Entregado" : "Listo (sin cambios)";
  if (d === DESTINO_AMMI) {
    return (c.vandalismo || c.garantia_cliente === "NO") ? "Presupuesto pendiente" : "En AMMI (garantía)";
  }
  if (d.includes("Stock") || d.includes("Desechar")) return "Por reponer de stock";
  return "Revisar destino";
}

// "Repuesto desde stock" + categoría: p. ej. "Repuesto desde stock · 2ª cat."
const etiquetaEstado = (c, est) => {
  if (est === "Presupuesto pendiente") { const r = reglaPresupuesto(c); return "Presupuesto pendiente" + (r ? " · " + r : ""); }
  if (est === "Repuesto desde stock" && c && c.repo_serial_nuevo) est = "Serializado · pendiente de OK";
  else if (est === "Repuesto desde stock" || est === "Por reponer de stock") est = "Reponer desde Stock";
  return est + (c && c.repo_categoria ? " · " + c.repo_categoria + "ª cat." : "");
};
const selCategoria = (c, dis = "") => `<select class="sel-cat" ${dis} title="Categoría de la pieza que se entrega">
    <option value="">Categoría…</option>
    <option value="1" ${c.repo_categoria === 1 ? "selected" : ""}>1ª categoría</option>
    <option value="2" ${c.repo_categoria === 2 ? "selected" : ""}>2ª categoría</option></select>`;

function claseEstado(e) {
  if (e === "Presupuesto pendiente") return "orep-falta";
  if (e === "Entregado") return "orep-info";
  if (RESUELTOS.has(e)) return "orep-ok";
  if (e === "Repuesto desde stock" || e === "Por reponer de stock") return "orep-reponer";
  if (e === "Presupuesto rechazado" || e === "Revisar destino") return "orep-falta";
  return "orep-proc";
}

function categoriaCasilla(c) {
  const d = c.destino || "";
  if (presPorComp[String(c.id)]) return "Presupuesto";
  if (d.includes("Devolver al cliente")) return "Equipo OK";
  if (reglaPresupuesto(c) === "vandalismo") return "Vandalismo sin presupuesto";
  if (d === DESTINO_AMMI) return (c.vandalismo || c.garantia_cliente === "NO") ? "Vandalismo sin presupuesto" : "Garantía (AMMI)";
  if (d.includes("Stock") || d.includes("Desechar")) return "Por reponer de stock";
  return "Sin clasificar";
}

function notaCasilla(c) {
  const partes = [];
  const pre = presPorComp[String(c.id)];
  if (pre) partes.push("💰 PRE-" + String(pre.numero).padStart(3, "0") + (pre.oferta ? " (" + pre.oferta + ")" : "") + ": " +
    (pre.aprobada === true ? "aprobada" : pre.aprobada === false ? "rechazada" : "pendiente") + " · " + pre.estado);
  if (c.vandalismo) partes.push("🔨 vandalismo");
  if (c.destino === DESTINO_AMMI) partes.push(c.garantia_cliente === "NO" ? "sin garantía" : (c.garantia_cliente === "SI" ? "con garantía" : ""));
  return partes.filter(Boolean).join(" · ");
}

// "Batería Recargable", "Batería No Recargable", etc. cuentan como la casilla "Batería"
function tipoCanonico(t) {
  const l = (t || "").toLowerCase();
  return l.includes("bater") ? "Batería" : t;
}

// ---------- Tipo de reposición: piezas/equipo vs solo batería ----------
// Si no se eligió a mano (tipo_reposicion vacío), se deduce de lo que llegó a revisión:
// si de ese MC solo llegó la batería → reposición de solo batería; si llegó otra cosa → equipo / piezas.
// Lo elegido a mano ("Batería" o "Piezas") siempre manda.
// Valores: "Piezas" (equipo / piezas) | "Batería" | "Lector Electrónico" | "Cierre Electrónico" (llegó solo ese componente).
// Cuenta lo que LLEGÓ, no lo que sirve: si llegó el equipo completo (aunque solo falle una pieza) va a Equipos.
const TIPOS_UNICOS = ["Batería", "Lector Electrónico", "Cierre Electrónico"];
const tipoRep = mc => {
  const e = equiposCompletos[mc], t = e && e.tipo_reposicion;
  if (t === "Piezas" || TIPOS_UNICOS.includes(t)) return t;
  const llegaron = [...new Set(compsOtActual.filter(c => c.m_control === mc).map(c => tipoCanonico(c.tipo_componente)))];
  return (llegaron.length === 1 && TIPOS_UNICOS.includes(llegaron[0])) ? llegaron[0] : "Piezas";
};

// En una reposición de solo batería, el equipo solo cuenta con la casilla de la batería
function aplicarTipoBateria(m) {
  const tipoU = tipoRep(m.mc);
  if (tipoU === "Piezas") return;
  m.casillas = m.casillas.filter(x => x.tipo === tipoU);
  const x = m.casillas[0];
  const est = x ? estadoX(x) : null;
  m.faltan = (!est) ? [tipoU] : [];
  if (m.faltan.length) m.estadoMc = "Incompleto";
  else if (est === "Entregado") m.estadoMc = "Entregado";
  else if (RESUELTOS.has(est)) m.estadoMc = "Listo para entregar";
  else m.estadoMc = "En proceso";
}

// ---------- Agrupar por MC ----------
function agruparPorMc(comps, idOt) {
  const grupos = {};
  comps.forEach(c => {
    if (!c.m_control) return;
    (grupos[c.m_control] = grupos[c.m_control] || []).push(c);
  });
  return Object.entries(grupos).map(([mc, lista]) => {
    const regla = reglaEquipo(lista, mc, idOt);
    const casillas = TIPOS.map(t => {
      const delTipo = lista.filter(c => tipoCanonico(c.tipo_componente) === t);
      // si hay dos del mismo tipo (ej. una batería desechada y otra nueva), preferimos la que no se desechó
      delTipo.sort((a, b) => ((a.destino || "").includes("Desechar") ? 0 : 1) - ((b.destino || "").includes("Desechar") ? 0 : 1));
      const comp = delTipo.length ? delTipo[delTipo.length - 1] : null;
      const falt = comp ? null : (faltantes.find(f => f.id_ot === idOt && f.m_control === mc && f.tipo_componente === t) || null);
      return { tipo: t, comp, falt, reglaPres: !comp && !estadoFalt(falt) ? regla : "" };
    });
    const faltan = casillas.filter(x => !x.comp && !estadoFalt(x.falt) && !x.reglaPres).map(x => x.tipo);
    const estados = casillas.map(estadoX).filter(Boolean);
    let estadoMc;
    if (faltan.length) estadoMc = "Incompleto";
    else if (estados.every(e => e === "Entregado")) estadoMc = "Entregado";
    else if (estados.every(e => RESUELTOS.has(e))) estadoMc = "Listo para entregar";
    else estadoMc = "En proceso";
    return { mc, casillas, faltan, estadoMc, cliente: lista[0].cliente, regla };
  }).sort((a, b) => a.mc.localeCompare(b.mc));
}

// ---------- Lista de OTs ----------
let esManager = false;

async function detectarRol() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (session) {
    const { data: perfil } = await supabaseClient.from("perfiles").select("rol").eq("id", session.user.id).single();
    esManager = perfil?.rol === "manager";
  }
  // El operario ve las órdenes y marca entregas; no crea órdenes ni decide excepciones
  document.getElementById("bloque-buscar").hidden = !esManager;
  document.getElementById("bloque-extra").hidden = !esManager;
  document.getElementById("bloque-lote").hidden = !esManager;
  document.getElementById("bloque-listas").hidden = !esManager;
  document.getElementById("orep-tabs").hidden = !esManager;
  document.querySelectorAll(".solo-manager").forEach(el => { el.hidden = !esManager; });
  if (!esManager) {
    const volver = document.querySelector(".btn-volver");
    if (volver) { volver.href = "ruta.html"; volver.innerHTML = '<span class="btn-volver-flecha">←</span> Volver a Ruta'; }
  }
}

(async () => {
  await detectarRol();
  await cargarOts();
  const ot = new URLSearchParams(location.search).get("ot");
  if (ot) abrirOt(ot);
})();

async function cargarOts() {
  const tbody = document.getElementById("tbody-ots");
  const { data: ots, error } = await supabaseClient
    .from("ordenes_trabajo").select("id_ot, cliente, origen, fecha")
    .eq("origen", "libre").order("fecha", { ascending: false });
  if (error) { tbody.innerHTML = `<tr><td colspan="8">Error: ${esc(error.message)}</td></tr>`; return; }
  otsManuales = ots || [];

  const { data: ordenes, error: errOrd } = await supabaseClient.from("ordenes_reposicion").select("*");
  if (errOrd) { tbody.innerHTML = `<tr><td colspan="8">Error: ${esc(errOrd.message)} (¿Corriste los SQL 76 y 77?)</td></tr>`; return; }
  ordenesPorOt = {};
  (ordenes || []).forEach(o => { if (o.id_ot) ordenesPorOt[o.id_ot] = o; });
  const historica = (ordenes || []).find(o => !o.id_ot);

  let filaHistorica = "";
  if (historica) {
    const { data: reps } = await supabaseClient.from("equipos_reposicion").select("tipo_registro, estado").eq("orden_id", historica.id);
    const aReponer = (reps || []).filter(r => r.tipo_registro === "REPONER");
    filaHistorica = `<tr class="orep-fila" data-historica="1">
      <td><strong>${codigoOrden(historica.numero)}</strong></td><td>Histórica (sin OT)</td><td>${esc(historica.cliente || "Varios")}</td>
      <td>${(reps || []).length}</td><td>—</td><td>${aReponer.filter(r => r.estado === "Pendiente").length} pendientes</td>
      <td>—</td><td>${aReponer.filter(r => r.estado === "Repuesto").length}</td></tr>`;
  }
  filaHistoricaHtml = filaHistorica;
  if (!otsManuales.length) { compsManuales = []; renderLista(); return; }

  // Solo cargamos piezas de las OTs que ya tienen orden (las demás no muestran contadores)
  const ids = otsManuales.filter(o => ordenesPorOt[o.id_ot]).map(o => o.id_ot);
  const comps = [];
  for (let i = 0; i < ids.length; i += 20) {
    const trozo = ids.slice(i, i + 20);
    const { data } = await traerComps(`id_ot.in.(${trozo.join(",")}),orden_reposicion_ot.in.(${trozo.join(",")})`);
    (data || []).forEach(c => comps.push(c));
  }

  faltantes = [];
  for (let i = 0; i < ids.length; i += 20) {
    const { data: fl } = await supabaseClient.from("reposicion_faltantes").select("*").in("id_ot", ids.slice(i, i + 20));
    (fl || []).forEach(f => faltantes.push(f));
  }
  compsManuales = comps;
  renderLista();
}

// Fila de una OT con sus contadores
function filaOt(o) {
  const delOt = compsManuales.filter(c => (c.orden_reposicion_ot || c.id_ot) === o.id_ot);
  const mcs = agruparPorMc(delOt, o.id_ot);
  const n = e => mcs.filter(m => m.estadoMc === e).length;
  const orden = ordenesPorOt[o.id_ot];
  const num = v => orden ? v : "—";
  return `<tr class="orep-fila" data-ot="${esc(o.id_ot)}">
    <td>${orden ? `<strong>${codigoOrden(orden.numero)}</strong>` : '<em>Sin crear</em>'}</td><td>${esc(o.id_ot)}</td><td>${esc(o.cliente || "—")}</td>
    <td>${num(mcs.length)}</td><td>${num(n("Incompleto"))}</td><td>${num(n("En proceso"))}</td>
    <td>${num(n("Listo para entregar"))}</td><td>${num(n("Entregado"))}</td></tr>`;
}

// La lista principal solo muestra REP-001 y las OTs que YA tienen orden.
// Las demás OTs manuales (incluidas las HIST-) se encuentran con el buscador.
function renderLista() {
  const tbody = document.getElementById("tbody-ots");
  const conOrden = otsManuales.filter(o => ordenesPorOt[o.id_ot] && (esManager || ordenesPorOt[o.id_ot].lista_activa));
  conOrden.sort((a, b) => ordenesPorOt[a.id_ot].numero - ordenesPorOt[b.id_ot].numero);
  tbody.innerHTML = filaHistoricaHtml + (conOrden.length || esManager ? conOrden.map(filaOt).join("") : '<tr><td colspan="8">No hay ninguna lista de reposición activa por ahora.</td></tr>');
  enlazarFilas(tbody);
  renderBusqueda();
}

function renderBusqueda() {
  const q = document.getElementById("buscar-ot").value.trim().toLowerCase();
  const cont = document.getElementById("buscar-ot-resultado");
  if (q.length < 2) { cont.innerHTML = ""; return; }
  const coincid = otsManuales.filter(o => !ordenesPorOt[o.id_ot] &&
    (o.id_ot.toLowerCase().includes(q) || (o.cliente || "").toLowerCase().includes(q))).slice(0, 30);
  if (!coincid.length) { cont.innerHTML = "<p>Ninguna OT manual sin orden coincide.</p>"; return; }
  cont.innerHTML = `<table class="tabla-revision orep-lista"><thead><tr><th>Orden</th><th>OT</th><th>Cliente</th><th>Equipos</th><th>Incompletos</th><th>En proceso</th><th>Listos para entregar</th><th>Entregados</th></tr></thead><tbody>` +
    coincid.map(filaOt).join("") + "</tbody></table>";
  enlazarFilas(cont);
}

function enlazarFilas(tbody) {
  tbody.querySelectorAll("tr.orep-fila").forEach(tr =>
    tr.addEventListener("click", () => {
      if (tr.dataset.historica) { location.href = "reposiciones.html"; return; }
      abrirOt(tr.dataset.ot);
    }));
}

// ---------- Detalle de una OT ----------
async function abrirOt(idOt) {
  seleccion = new Set();
  if (!ordenesPorOt[idOt]) {
    if (!esManager) { alert("Esta OT todavía no tiene orden de reposición. Pídele al manager que la cree."); return; }
    if (!confirm(`La OT ${idOt} todavía no tiene orden de reposición. ¿Crearla ahora? Se le asignará el siguiente número.`)) return;
    const { data: { user } } = await supabaseClient.auth.getUser();
    const ot = otsManuales.find(o => o.id_ot === idOt) || {};
    const { data: nueva, error } = await supabaseClient.from("ordenes_reposicion")
      .insert({ id_ot: idOt, cliente: ot.cliente || null, creada_por: user ? user.email : null }).select().single();
    if (error) { alert("No se pudo crear la orden: " + error.message); return; }
    ordenesPorOt[idOt] = nueva;
    cargarOts();
  }
  otActual = idOt;
  listaSel = (ordenesPorOt[idOt] && ordenesPorOt[idOt].lista_activa) || "";
  if (typeof mostrarPestana === "function") mostrarPestana("equipos");
  document.querySelectorAll("tr.orep-fila").forEach(tr =>
    tr.classList.toggle("orep-activa", tr.dataset.ot === idOt));
  document.getElementById("detalle").hidden = false;
  document.getElementById("detalle-titulo").textContent = `Orden ${codigoOrden(ordenesPorOt[idOt].numero)} — ${idOt}`;
  document.getElementById("lista-mc").innerHTML = "<p>Cargando...</p>";
  await recargarOt();
  document.getElementById("detalle").scrollIntoView({ behavior: "smooth" });
}

async function recargarOt() {
  const { data, error } = await traerComps(`id_ot.eq.${otActual},orden_reposicion_ot.eq.${otActual}`);
  if (error) { document.getElementById("lista-mc").innerHTML = `<p>Error: ${esc(error.message)}</p>`; return; }
  const { data: fl } = await supabaseClient.from("reposicion_faltantes").select("*").eq("id_ot", otActual);
  faltantes = faltantes.filter(f => f.id_ot !== otActual).concat(fl || []);
  // Fuera: piezas de esta OT que se cuentan en la orden de otra OT
  compsOtActual = (data || []).filter(c => (c.orden_reposicion_ot || c.id_ot) === otActual);
  clienteOtActual = (otsManuales.find(o => o.id_ot === otActual) || {}).cliente || "";
  equiposCompletos = {};
  try {
    const { data: eqs } = await supabaseClient.from("reposicion_equipos").select("*").eq("id_ot", otActual);
    (eqs || []).forEach(e => { equiposCompletos[e.m_control] = e; });
  } catch (err) { console.error(err); }
  fechasEntrega = {};
  fechasFactura = {};
  try {
    const mcsOt = [...new Set(compsOtActual.map(c => c.m_control).filter(Boolean))];
    for (let i = 0; i < mcsOt.length; i += 100) {
      const { data: fe } = await supabaseClient.from("fechas_entrega").select("identificador, fecha_entrega, fecha_factura").in("identificador", mcsOt.slice(i, i + 100));
      (fe || []).forEach(f => { if (f.fecha_entrega) fechasEntrega[f.identificador] = f.fecha_entrega; if (f.fecha_factura) fechasFactura[f.identificador] = f.fecha_factura; });
    }
    const sinFecha = mcsOt.filter(m => !fechasEntrega[m]);
    for (let i = 0; i < sinFecha.length; i += 100) {
      const { data: eq } = await supabaseClient.from("equipos").select("m_control, fecha_instalacion").in("m_control", sinFecha.slice(i, i + 100));
      (eq || []).forEach(e => { if (e.fecha_instalacion) fechasEntrega[e.m_control] = e.fecha_instalacion; });
    }
  } catch (err) { console.error("No se pudieron cargar las fechas de entrega:", err); }
  fraccionesEq = {};
  try {
    const mcsNuevos = compsOtActual.filter(c => /m[oó]dulo/i.test(c.tipo_componente || "") && c.repo_serial_nuevo).map(c => String(c.repo_serial_nuevo).trim().toUpperCase());
    const todosMc = [...new Set([...compsOtActual.map(c => c.m_control).filter(Boolean), ...mcsNuevos])];
    for (let i = 0; i < todosMc.length; i += 100) {
      const { data: fr } = await supabaseClient.from("equipos").select("m_control, fraccion").in("m_control", todosMc.slice(i, i + 100));
      (fr || []).forEach(f => { fraccionesEq[f.m_control] = f.fraccion || ""; });
    }
  } catch (err) { console.error("No se pudieron cargar las fracciones:", err); }
  simsPorMc = {};
  try {
    const mcsSim = [...new Set(compsOtActual.map(c => c.m_control).filter(Boolean))];
    for (let i = 0; i < mcsSim.length; i += 100) {
      const { data: sm } = await supabaseClient.from("sims_custodia").select("*").in("mc_origen", mcsSim.slice(i, i + 100));
      (sm || []).forEach(s => { (simsPorMc[s.mc_origen] = simsPorMc[s.mc_origen] || []).push(s); });
    }
  } catch (err) { console.error("SIMs no disponibles:", err); }
  try { await cargarSerialesBok(); } catch (err) { console.error(err); }
  presPorComp = {};
  try {
    const ids = [...new Set(compsOtActual.map(c => String(c.id)))];
    for (let i = 0; i < ids.length; i += 100) {
      const { data: pl } = await supabaseClient.from("presupuesto_lineas")
        .select("componente_id, aprobada, ordenes_presupuesto(numero, numero_oferta, estado)").in("componente_id", ids.slice(i, i + 100));
      (pl || []).forEach(l => { if (l.ordenes_presupuesto) presPorComp[String(l.componente_id)] = { numero: l.ordenes_presupuesto.numero, oferta: l.ordenes_presupuesto.numero_oferta, estado: l.ordenes_presupuesto.estado, aprobada: l.aprobada }; });
    }
  } catch (err) { console.error(err); }
  renderDetalle();
}

function renderDetalle() {
  const mcs = agruparPorMc(compsOtActual, otActual);
  mcs.forEach(aplicarTipoBateria);
  const activa = (ordenesPorOt[otActual] || {}).lista_activa || "";
  // El operario solo ve la lista activa: no puede cambiarla ni ver el resto de la orden
  if (!esManager) listaSel = activa;
  const sinListaActiva = !esManager && !activa;
  const fMc = document.getElementById("filtro-mc").value.trim().toLowerCase();
  const fEst = document.getElementById("filtro-estado-mc").value;
  // Selector de listas (con contador) y orden
  const nombresListas = {};
  Object.values(equiposCompletos).forEach(e => { if (e.lista) nombresListas[e.lista] = (nombresListas[e.lista] || 0) + 1; });
  const selLista = document.getElementById("filtro-lista");
  selLista.innerHTML = '<option value="">Todos los equipos de la orden</option><option value="__sin">Sin lista</option>' +
    Object.keys(nombresListas).sort().map(n => `<option value="${esc(n)}">📋 ${esc(n)} (${nombresListas[n]})${n === activa ? " ★ activa" : ""}</option>`).join("");
  if (listaSel && listaSel !== "__sin" && !nombresListas[listaSel]) listaSel = "";
  selLista.value = listaSel;
  const fCat = document.getElementById("filtro-categoria").value;
  const cumpleCat = m => {
    if (!fCat) return true;
    if (fCat === "Con piezas faltantes") return m.faltan.length > 0 || m.casillas.some(x => !x.comp && x.falt);
    if (fCat === "Cambio de equipo completo") return !!(equiposCompletos[m.mc] && equiposCompletos[m.mc].cambio_completo);
    if (fCat === "Pendiente de presupuesto") return m.casillas.some(x => estadoX(x) === "Presupuesto pendiente" ||
      (x.comp && presPorComp[String(x.comp.id)] && presPorComp[String(x.comp.id)].aprobada === null && presPorComp[String(x.comp.id)].estado !== "Equipos repuestos"));
    if (fCat === "Presupuesto aprobado") return m.casillas.some(x => x.comp && presPorComp[String(x.comp.id)] && presPorComp[String(x.comp.id)].aprobada === true);
    return m.casillas.some(x => x.comp && categoriaCasilla(x.comp) === fCat);
  };
  const grupoSub = m => { const t = tipoRep(m.mc); return t === "Piezas" ? "Piezas" : t === "Batería" ? "Batería" : "Componente"; };
  const cumpleTipo = m => grupoSub(m) === subTab;
  const cumpleLista = m => !listaSel || (listaSel === "__sin" ? !(equiposCompletos[m.mc] && equiposCompletos[m.mc].lista) : (equiposCompletos[m.mc] && equiposCompletos[m.mc].lista) === listaSel);
  // Tarjetas: cuentan solo los equipos de la lista mostrada
  const mcsLista = sinListaActiva ? [] : mcs.filter(cumpleLista);
  // Baterías sin MC que están en la lista mostrada
  const sinMcBat = sinListaActiva ? [] : compsOtActual.filter(c => !c.m_control && tipoCanonico(c.tipo_componente) === "Batería" && c.repo_lista &&
    (!listaSel || (listaSel !== "__sin" && c.repo_lista === listaSel)));
  const estSinMc = c => { const e = estadoCasilla(c); return e === "Entregado" ? "Entregado" : RESUELTOS.has(e) ? "Listo para entregar" : "En proceso"; };
  const delSub = mcsLista.filter(cumpleTipo);
  const nPiezas = mcsLista.filter(m => grupoSub(m) === "Piezas").length;
  const nBat = mcsLista.filter(m => grupoSub(m) === "Batería").length + sinMcBat.length;
  const nComp = mcsLista.filter(m => grupoSub(m) === "Componente").length;
  document.getElementById("sub-piezas").textContent = `📦 Equipos (${nPiezas})`;
  document.getElementById("sub-bat").textContent = `🔋 Baterías (${nBat})`;
  document.getElementById("sub-comp").textContent = `🔧 Lector / Cierre (${nComp})`;
  document.getElementById("sub-comp").classList.toggle("orep-tab-activa", subTab === "Componente");
  document.getElementById("sub-piezas").classList.toggle("orep-tab-activa", subTab === "Piezas");
  document.getElementById("sub-bat").classList.toggle("orep-tab-activa", subTab === "Batería");
  const n = e => delSub.filter(m => m.estadoMc === e).length + (subTab === "Batería" ? sinMcBat.filter(c => estSinMc(c) === e).length : 0);
  const totalSub = delSub.length + (subTab === "Batería" ? sinMcBat.length : 0);
  document.getElementById("detalle-resumen").innerHTML = `
    <div class="tarjeta-resumen"><strong>${totalSub}</strong><span>${subTab === "Batería" ? "Baterías" : subTab === "Componente" ? "Lector / Cierre" : "Equipos"}</span></div>
    <div class="tarjeta-resumen"><strong>${n("Incompleto")}</strong><span>Incompletos</span></div>
    <div class="tarjeta-resumen"><strong>${n("En proceso")}</strong><span>En proceso</span></div>
    <div class="tarjeta-resumen"><strong>${n("Listo para entregar")}</strong><span>Listos para entregar</span></div>
    <div class="tarjeta-resumen"><strong>${n("Entregado")}</strong><span>Entregados</span></div>`;
  const nombreMostrado = listaSel === "__sin" ? "Equipos sin lista" : listaSel ? "📋 " + listaSel + (listaSel === activa ? " ★ activa" : "") : "Todos los equipos de la orden";
  document.getElementById("lista-banner").innerHTML = sinListaActiva
    ? "Esta orden todavía no tiene una lista de reposición activa."
    : `Mostrando: <strong>${esc(nombreMostrado)}</strong> · ${nPiezas} equipos y ${nBat} baterías` + (esManager && activa && listaSel !== activa ? ` · <em>la lista activa para el operario es "${esc(activa)}"</em>` : "");
  const visibles = sinListaActiva ? [] : mcs.filter(m => (!fMc || m.mc.toLowerCase().includes(fMc) || albaranesDe(m).some(a => a.toLowerCase().includes(fMc))) && (!fEst || m.estadoMc === fEst) && cumpleCat(m) && cumpleLista(m) && cumpleTipo(m));
  // Orden: por fecha de entrega al cliente, de la más antigua a la más reciente (sin fecha, al final)
  const modoOrden = document.getElementById("orden-mc").value;
  if (modoOrden === "factura") {
    visibles.sort((a, b) => {
      const fa = fechasFactura[a.mc] || "9999", fb = fechasFactura[b.mc] || "9999";
      return fa.localeCompare(fb) || a.mc.localeCompare(b.mc);
    });
  } else if (modoOrden === "fecha") {
    visibles.sort((a, b) => {
      const fa = fechasEntrega[a.mc] || "9999", fb = fechasEntrega[b.mc] || "9999";
      return fa.localeCompare(fb) || a.mc.localeCompare(b.mc);
    });
  }

  const visSinMc = sinMcBat.filter(c => (!fMc || (c.serial_retirado || "").toLowerCase().includes(fMc) || (c.repo_albaran || "").toLowerCase().includes(fMc)) && (!fEst || estSinMc(c) === fEst || (fEst === "Incompleto" && false)));
  const htmlLista = subTab === "Batería" ? visibles.map(htmlMc).join("") + visSinMc.map(htmlBateriaSinMc).join("") : visibles.map(htmlMc).join("");
  document.getElementById("lista-mc").innerHTML = (visibles.length || (subTab === "Batería" && visSinMc.length))
    ? htmlLista
    : `<p>${sinListaActiva ? "No hay nada que reponer por ahora." : "Ningún elemento coincide."}</p>`;

  ctxResumen = { nombre: sinListaActiva ? "" : nombreMostrado, equipos: sinListaActiva ? [] : mcsLista, sinMc: sinMcBat };
  const btnRes = document.getElementById("btn-resumen-comp");
  if (btnRes) btnRes.onclick = abrirResumenComponentes;

  elegiblesVista = [...visibles.map(m => ({ clave: "mc:" + m.mc, modo: modoSel(m) })),
    ...(subTab === "Batería" ? visSinMc.map(c => ({ clave: "id:" + c.id, modo: modoSelComp(c) })) : [])].filter(x => x.modo);
  ordenBateriasVista = subTab === "Batería"
    ? [...visibles.map(m => (m.casillas.find(x => x.tipo === "Batería") || {}).comp).filter(Boolean), ...visSinMc] : [];
  const panelPegar = document.getElementById("panel-bat-pegar");
  if (panelPegar) panelPegar.hidden = !(esManager && subTab === "Batería");
  actualizarBarra();
  enlazarEventos();
  if (esManager) { renderListas(); renderBok(); renderPickerNl(); }
}

// ---------- Resumen de componentes (ventana de informe) ----------
let ctxResumen = { nombre: "", equipos: [], sinMc: [] };

// Una pieza cuenta como "a reponer / repuesta" salvo que esté bien, rechazada o reparada
function cuentaComoReposicion(c, est) {
  if (["Listo (sin cambios)", "Sin reposición (acordado)", "Presupuesto rechazado", "Reparado recibido", "Presupuesto pendiente"].includes(est)) return false;
  if (est === "Entregado") {
    // Entregado cuenta como material solo si se cambió la pieza: lleva serial nuevo, o su destino implicaba cambio.
    // Una pieza OK que se devuelve tal cual también acaba "Entregado" (se marcan las 4 piezas), pero no es material usado.
    if (c.repo_serial_nuevo) return true;
    const auto = estadoAutomatico(c);
    if (auto === "Listo (sin cambios)" || auto === "Entregado") {
      // Excepción: batería de un equipo de lista "solo batería" o con batería OK reutilizada: se entrega una nueva igualmente
      const eq = c.m_control && equiposCompletos[c.m_control];
      return !!(c.m_control && ((tipoCanonico(c.tipo_componente) === "Batería" && (tipoRep(c.m_control) === "Batería" || (eq && eq.bateria_ok))) ||
        (tipoCanonico(c.tipo_componente) !== "Batería" && tipoRep(c.m_control) === tipoCanonico(c.tipo_componente))));
    }
    return true;
  }
  return true;
}

function calcularResumenComponentes() {
  const filas = {};
  const fila = tipo => (filas[tipo] = filas[tipo] || { total: 0, pend: 0, serial: 0, listo: 0, entregado: 0, c1: 0, c2: 0, sinCat: 0 });
  const sumar = (tipo, est, serial, cat) => {
    const f = fila(tipo);
    f.total++;
    if (est === "Entregado") f.entregado++;
    else if (est === "Listo para entregar") f.listo++;
    else if (serial) f.serial++;
    else f.pend++;
    if (cat === 1) f.c1++; else if (cat === 2) f.c2++; else f.sinCat++;
  };
  let equiposCompletos_n = 0;
  ctxResumen.equipos.forEach(m => {
    if (equiposCompletos[m.mc] && equiposCompletos[m.mc].cambio_completo) equiposCompletos_n++;
    m.casillas.forEach(x => {
      if (x.comp) {
        const est = estadoCasilla(x.comp);
        if (cuentaComoReposicion(x.comp, est)) sumar(tipoCanonico(x.comp.tipo_componente || x.tipo), est, x.comp.repo_serial_nuevo, x.comp.repo_categoria);
      } else if (x.falt && x.falt.decision === "Se repone desde stock") {
        sumar(x.tipo, estadoFalt(x.falt), x.falt.serial_nuevo, null);
      }
    });
  });
  ctxResumen.sinMc.forEach(c => {
    const est = estadoCasilla(c);
    if (cuentaComoReposicion(c, est)) sumar("Batería", est, c.repo_serial_nuevo, c.repo_categoria);
  });
  const orden = [...TIPOS, ...Object.keys(filas).filter(t => !TIPOS.includes(t))];
  return { filas, orden: orden.filter(t => filas[t]), equiposCompletos_n };
}

function abrirResumenComponentes() {
  const r = calcularResumenComponentes();
  const tot = { total: 0, pend: 0, serial: 0, listo: 0, entregado: 0, c1: 0, c2: 0, sinCat: 0 };
  r.orden.forEach(t => Object.keys(tot).forEach(k => { tot[k] += r.filas[t][k]; }));
  const cab = ["Componente", "A reponer", "Pendientes", "Serializados (pend. OK)", "Listos", "Entregados", "1ª cat.", "2ª cat.", "Sin categoría"];
  const lin = (t, f) => [t, f.total, f.pend, f.serial, f.listo, f.entregado, f.c1, f.c2, f.sinCat];
  const datos = r.orden.map(t => lin(t, r.filas[t])).concat([lin("TOTAL", tot)]);
  const cuerpo = datos.map((d, i) => `<tr class="${i === datos.length - 1 ? "res-total" : ""}">` +
    d.map((v, j) => `<td ${j ? "" : ""}>${j ? v : esc(v)}</td>`).join("") + "</tr>").join("");
  const textoPlano = [cab, ...datos].map(f => f.join("\t")).join("\n");
  document.getElementById("modal-resumen")?.remove();
  const m = document.createElement("div");
  m.id = "modal-resumen";
  m.className = "modal-resumen";
  m.innerHTML = `<div class="modal-resumen-caja">
    <div class="modal-resumen-cab"><h3>📊 Resumen de componentes</h3><button type="button" class="modal-x" aria-label="Cerrar">✕</button></div>
    <p class="modal-sub">${esc(ctxResumen.nombre || "—")} · ${ctxResumen.equipos.length} equipos${ctxResumen.sinMc.length ? " y " + ctxResumen.sinMc.length + " baterías sin MC" : ""}${r.equiposCompletos_n ? " · " + r.equiposCompletos_n + " con cambio de equipo completo" : ""}</p>
    ${r.orden.length ? `<div class="scroll-x-tabla" style="max-height:none;"><table class="tabla-resumen-comp"><thead><tr>${cab.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${cuerpo}</tbody></table></div>` : "<p>No hay componentes por reponer en esta lista.</p>"}
    <p class="modal-nota">«A reponer» incluye lo pendiente, lo serializado a la espera de OK, lo listo y lo ya entregado. No cuenta lo que está «Listo (sin cambios)», rechazado o reparado. La categoría es la que se elige en «Serial a entregar».</p>
    <div class="modal-acciones"><button type="button" class="modal-copiar">📋 Copiar tabla</button><button type="button" class="modal-cerrar">Cerrar</button></div>
  </div>`;
  document.body.appendChild(m);
  const cerrar = () => m.remove();
  m.addEventListener("click", e => { if (e.target === m || e.target.closest(".modal-x, .modal-cerrar")) cerrar(); });
  m.querySelector(".modal-copiar").addEventListener("click", async e => {
    try { await navigator.clipboard.writeText(textoPlano); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
  });
}

function claseMc(e) {
  return { "Entregado": "orep-info", "Listo para entregar": "orep-ok", "En proceso": "orep-proc", "Incompleto": "orep-falta" }[e];
}

const tipoCanon2 = t => /bater/i.test(t || "") ? "Batería" : (t || "");
function bateriaDe(mc) { return compsOtActual.find(c => c.m_control === mc && tipoCanon2(c.tipo_componente) === "Batería") || null; }

// Batería sin MC (caso "desconocido"): fila propia con los mismos campos que las demás
function htmlBateriaSinMc(c) {
  const est = estadoCasilla(c);
  const opciones = ['<option value="">Automático</option>']
    .concat(ESTADOS_MANUALES.map(e => `<option value="${e}" ${(c.repo_estado || (est === "Repuesto desde stock" ? "Repuesto desde stock" : "")) === e ? "selected" : ""}>${nombreEstado(e)}</option>`)).join("");
  const boton = est !== "Entregado" ? `<button type="button" class="btn-bat-entregada-id" data-id="${c.id}">🔋 Marcar batería entregada</button>` : "";
  return `<div class="orep-mc">
    <div class="orep-mc-cab">${chkSel("id:" + c.id, modoSelComp(c))}<strong>Sin MC</strong>
      <span class="orep-badge orep-info">🔋 Solo batería</span>
      <span class="orep-badge ${claseEstado(est)}">${esc(est)}</span>
      ${badgeAlbaran(c.repo_albaran ? [c.repo_albaran] : [])}
      <span>${esc(c.cliente || "")} · batería retirada ${esc(c.serial_retirado || "—")}${c.repo_lista ? " · 📋 " + esc(c.repo_lista) : ""}</span></div>
    <div class="scroll-x-tabla" style="max-height:none;"><table>
      <thead><tr><th>Componente</th><th>Serial retirado</th><th>Destino</th><th>Estado</th><th>Ajuste manual</th><th>Serial a entregar</th><th>Nota</th></tr></thead>
      <tbody><tr data-id="${c.id}">
        <td data-label="Componente">${esc(c.tipo_componente || "Batería")}<br><small>desde ${esc(c.id_ot || "—")}</small></td>
        <td data-label="Serial retirado">${esc(c.serial_retirado || "—")}</td>
        <td data-label="Destino">${esc((c.destino || "Sin destino").replace(/^[✓❌🚨]\s*/u, ""))}</td>
        <td data-label="Estado"><span class="orep-badge ${claseEstado(est)}">${esc(etiquetaEstado(c, est))}</span></td>
        <td data-label="Ajuste manual"><select class="sel-estado-manual" ${esManager ? "" : "disabled"}>${opciones}</select></td>
        <td data-label="Serial a entregar"><input type="text" class="inp-serial-nuevo" placeholder="Serial entregado" value="${esc(c.repo_serial_nuevo || "")}"><br>${selCategoria(c)}</td>
        <td data-label="Nota"><input type="text" class="inp-nota" placeholder="Nota" value="${esc(c.repo_nota || "")}"></td>
      </tr></tbody></table></div>
    <div class="orep-acciones">${boton}</div>
  </div>`;
}

// Fracción del equipo (informativa, para configurar bien el equipo nuevo)
function fraccionMc(mc) {
  const f = fraccionesEq[mc];
  return `<span class="orep-badge orep-info" title="Fracción configurada en este equipo: el equipo nuevo debe configurarse igual">♻️ Fracción: ${f ? esc(f) : "sin dato"}</span>`;
}

function htmlMc(m) {
  const filas = m.casillas.map(x => {
    if (!x.comp) {
      const f = x.falt;
      const estF = estadoFalt(f) || (x.reglaPres ? "Presupuesto pendiente" : null);
      const dec = f && f.decision;
      return `<tr class="fila-falt" data-mc="${esc(m.mc)}" data-tipo="${esc(x.tipo)}">
        <td data-label="Componente">${esc(x.tipo)}</td><td data-label="Serial retirado">—</td><td data-label="Destino"><small>No llegó</small></td>
        <td data-label="Estado">${estF ? `<span class="orep-badge ${claseEstado(estF)}">${esc(estF)}</span>` : '<span class="orep-badge orep-falta">Falta — aclarar con el cliente</span>'}</td>
        <td data-label="Decisión"><select class="sel-falt" ${esManager ? "" : "disabled"}>
          <option value="">Pendiente de aclarar</option>
          <option value="Se repone desde stock" ${dec === "Se repone desde stock" ? "selected" : ""}>Se repone desde stock</option>
          <option value="Sin reposición" ${dec === "Sin reposición" ? "selected" : ""}>Sin reposición (el cliente lo acepta)</option>
        </select></td>
        <td data-label="Serial a entregar"><input type="text" class="inp-falt-serial" placeholder="Serial entregado" ${esManager ? "" : "disabled"} value="${esc((f && f.serial_nuevo) || "")}"></td></tr>`;
    }
    const c = x.comp;
    const est = estadoCasilla(c);
    const opciones = ['<option value="">Automático</option>']
      .concat(ESTADOS_MANUALES.map(e => `<option value="${e}" ${(c.repo_estado || (est === "Repuesto desde stock" ? "Repuesto desde stock" : "")) === e ? "selected" : ""}>${nombreEstado(e)}</option>`)).join("");
    const extra = c.orden_reposicion_ot
      ? ` <button type="button" class="btn-quitar-extra" data-id="${c.id}" title="Quitar de esta orden">✕ de esta orden</button>` : "";
    const bloq = est === "Listo (sin cambios)" && !esManager; // el operario no toca lo que no se cambia
    const dis = bloq ? "disabled" : "";
    return `<tr data-id="${c.id}" class="${bloq ? "fila-bloq" : ""}">
      <td data-label="Componente">${esc(c.tipo_componente || x.tipo)}${c.orden_reposicion_ot ? `<br><small>desde ${esc(c.id_ot)}</small>` : ""}</td>
      <td data-label="Serial retirado">${esc(c.serial_retirado || "—")}</td>
      <td data-label="Destino">${esc((c.destino || "Sin destino").replace(/^[✓❌🚨]\s*/u, ""))}<br><small>${esc(notaCasilla(c))}</small></td>
      <td data-label="Estado"><span class="orep-badge ${claseEstado(est)}">${esc(etiquetaEstado(c, est))}</span></td>
      <td data-label="Ajuste manual"><select class="sel-estado-manual" ${esManager ? "" : "disabled"}>${opciones}</select></td>
      <td data-label="Serial a entregar"><input type="text" class="inp-serial-nuevo" placeholder="Serial entregado" ${dis} value="${esc(c.repo_serial_nuevo || "")}">${avisoFraccion(c)}<br>${selCategoria(c, dis)}${esManager && c.repo_serial_nuevo && est === "Repuesto desde stock" ? ` <button type="button" class="btn-ok-pieza" data-id="${c.id}">✅ Dar OK</button>` : ""}${esManager ? extra : ""}</td>
    </tr>`;
  }).join("");

  const fechaEnt = m.casillas.map(x => x.comp && x.comp.repo_fecha_entrega).filter(Boolean)[0];
  const tipoU = tipoRep(m.mc), esBat = tipoU !== "Piezas";   // esBat: reposición de un solo componente
  const nombreU = { "Batería": "🔋 Marcar batería entregada", "Lector Electrónico": "🔧 Marcar lector entregado", "Cierre Electrónico": "🔧 Marcar cierre entregado" }[tipoU];
  const botonEntrega = esBat
    ? (m.estadoMc !== "Entregado" ? `<button type="button" class="btn-bat-entregada" data-mc="${esc(m.mc)}">${nombreU}</button>` : "")
    : (m.estadoMc === "Listo para entregar"
      ? `<button type="button" class="btn-entregar" data-mc="${esc(m.mc)}">📦 Marcar equipo entregado</button>` : "")
  const cambiaMc = esManager && !!planPlataforma(m.mc).nuevoMc;
  const botonPlataforma = esManager ? (cambiaMc
    ? `<button type="button" class="btn-plataforma" data-mc="${esc(m.mc)}" title="Comprueba que el MC nuevo tiene en la plataforma los componentes de esta reposición, y que el viejo está desvinculado (solo lectura)">🔎 Comprobar en la plataforma</button>`
    : `<button type="button" class="btn-plataforma" data-mc="${esc(m.mc)}" title="Pone en la plataforma los seriales nuevos de batería, cierre o lector de este equipo">🌐 Aplicar en la plataforma</button>`) : "";
  const detalleFaltan = m.faltan.length ? ` · faltan: ${esc(m.faltan.join(", "))}` : "";

  const eqc = equiposCompletos[m.mc] || {};
  // Batería OK de otro equipo que se instala en este
  const recibeDe = Object.values(equiposCompletos).filter(e => e.bateria_ok && e.bateria_ok_destino === m.mc);
  const bloqueRecibe = recibeDe.map(e => {
    const serial = serialBok(e.m_control);
    return `<span class="orep-badge orep-info">🔁 Recibe la batería OK ${esc(serial)} de ${esc(e.m_control)}</span>` +
      (serial && !esBat ? ` <button type="button" class="btn-usar-bok" data-mc="${esc(m.mc)}" data-serial="${esc(serial)}">Usar como serial a entregar</button>` : "");
  }).join(" ");
  const nPorOk = esManager ? m.casillas.filter(x => x.comp && x.comp.repo_serial_nuevo && estadoCasilla(x.comp) === "Repuesto desde stock").length : 0;
  const botonOkTodo = nPorOk > 1 ? `<button type="button" class="btn-ok-equipo" data-mc="${esc(m.mc)}">✅ Dar OK a las ${nPorOk} piezas serializadas</button>` : "";
  const aCambiar = m.casillas.map(x => {
    if (x.comp) return necesitaCambio(x.comp, estadoCasilla(x.comp)) ? (x.comp.tipo_componente || x.tipo) : null;
    return x.falt && x.falt.decision === "Se repone desde stock" ? x.tipo : null;
  }).filter(Boolean);
  const chipCambiar = aCambiar.length
    ? `<span class="orep-chip-cambiar">🔧 Cambiar: ${esc(aCambiar.join(", "))}</span>`
    : '<span class="orep-chip-nada">Nada que cambiar</span>';
  const otsOrigen = [...new Set(m.casillas.map(x => x.comp && x.comp.id_ot).filter(Boolean))].sort();
  const fFac = fechasFactura[m.mc] ? new Date(fechasFactura[m.mc] + "T00:00:00").toLocaleDateString("es-ES") : "";
  const fEnt = fechasEntrega[m.mc];
  const fEntTxt = fEnt ? new Date(fEnt + "T00:00:00").toLocaleDateString("es-ES") : "sin fecha de entrega";
  return `<div class="orep-mc">
    <div class="orep-mc-cab">
      ${chkSel("mc:" + m.mc, modoSel(m))}<strong>${esc(m.mc)}</strong>
      ${otsOrigen.length ? `<span class="orep-badge orep-gris" title="OT de la que vienen las piezas">📍 ${esc(otsOrigen.join(" · "))}</span>` : ""}
      <span class="orep-badge ${claseMc(m.estadoMc)}">${esc(m.estadoMc)}</span>
      ${m.regla && !esBat ? `<span class="orep-badge orep-falta" title="Regla acordada: vandalismo en un componente = todo el equipo es vandalismo; equipo incompleto = pierde la garantía. Va a presupuesto.">💰 A presupuestar · ${esc(m.regla)}</span>` : ""}
      ${badgeAlbaran(albaranesDe(m))}
      ${esBat ? '<span class="orep-badge orep-info">🔋 Solo batería</span>' : ""}
      ${eqc.bateria_ok ? `<span class="orep-badge orep-ok">🔁 Batería OK: se usa en ${esc(eqc.bateria_ok_destino || "otro equipo")} · este equipo recibe una nueva</span>` : ""}
      ${bloqueRecibe}
      ${eqc.cambio_completo && !esBat ? '<span class="orep-badge orep-info">🔄 Equipo completo</span>' : ""}
      ${esBat ? chipCambiar : ""}
      ${eqc.lista ? `<span class="orep-badge orep-gris">📋 ${esc(eqc.lista)}</span>` : ""}
      <span>${esc(m.cliente || "")}</span>${fraccionMc(m.mc)}<span>${detalleFaltan.replace(/^ · /, "")}${fechaEnt ? ` · entregado el ${esc(fechaEnt)}` : ""}</span>
      <span class="orep-fecha-ent" title="Fecha real de entrega del equipo al cliente">📅 Entrega: ${esc(fEntTxt)}${fFac ? ` · <span title="Fecha de factura / inicio de contrato (la del Excel de Porto)">🧾 Factura: ${esc(fFac)}</span>` : ""}</span></div>
    ${esBat ? (esManager ? `<div class="orep-mc-sub">
      <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" class="chk-bok" data-mc="${esc(m.mc)}" ${eqc.bateria_ok ? "checked" : ""}> 🔁 Batería OK: reutilizar en otro equipo</label>
      <input type="text" class="inp-bok-dest" data-mc="${esc(m.mc)}" placeholder="MC al que va" value="${esc(eqc.bateria_ok_destino || "")}" style="width:160px;">
    </div>` : "") : `<div class="orep-mc-sub">
      <label style="display:flex;align-items:center;gap:6px;">
        <input type="checkbox" class="chk-eqc" data-mc="${esc(m.mc)}" ${eqc.cambio_completo ? "checked" : ""} ${esManager ? "" : "disabled"}> 🔄 Se cambia el equipo completo</label>
      <input type="text" class="inp-eqc-nota" data-mc="${esc(m.mc)}" placeholder="Nota general del equipo (faltantes, observaciones…)" value="${esc(eqc.nota || "")}">
      ${chipCambiar}${botonOkTodo}
    </div>`}
    <div class="scroll-x-tabla" style="max-height:none;"><table>
      <thead><tr><th>Componente</th><th>Serial retirado</th><th>Destino</th><th>Estado</th><th>Ajuste manual</th><th>Serial a entregar</th></tr></thead>
      <tbody>${filas}</tbody></table></div>
    <div class="orep-acciones">${htmlSimsMc(m.mc)}${botonPlataforma}${botonEntrega}${selTipoMc(m.mc)}</div>
  </div>`;
}

// ---------- Guardar cambios ----------
function enlazarEventos() {
  document.querySelectorAll(".sel-estado-manual").forEach(sel =>
    sel.addEventListener("change", async () => {
      const id = sel.closest("tr").dataset.id;
      const valor = sel.value || null;
      const cambios = { repo_estado: valor };
      if (valor === "Entregado") cambios.repo_fecha_entrega = hoy();
      if (!valor) cambios.repo_fecha_entrega = null;
      await guardarComp(id, cambios);
    }));

  document.querySelectorAll(".inp-serial-nuevo").forEach(inp =>
    inp.addEventListener("change", async () => {
      const id = inp.closest("tr").dataset.id;
      const val = inp.value.trim() || null;
      const c = compsOtActual.find(x => String(x.id) === String(id)) || {};
      const cambios = { repo_serial_nuevo: val };
      // Con el serial puesto, la pieza queda lista para entregar; si se borra, vuelve a su estado automático
      // El serial no cambia el estado: la pieza queda "pendiente de OK" hasta que el manager la marque lista
      if (!val && c.repo_estado === "Listo para entregar") cambios.repo_estado = null;
      await guardarComp(id, cambios, true);
    }));

  const guardarFalt = async (tr) => {
    const mc = tr.dataset.mc, tipo = tr.dataset.tipo;
    const decision = tr.querySelector(".sel-falt").value || null;
    const serial = tr.querySelector(".inp-falt-serial").value.trim() || null;
    const notaEl = tr.querySelector(".inp-falt-nota");
    const nota = notaEl ? (notaEl.value.trim() || null) : undefined; // sin campo: se conserva la nota existente
    const { error } = await supabaseClient.from("reposicion_faltantes").upsert({
      id_ot: otActual, m_control: mc, tipo_componente: tipo, decision,
      serial_nuevo: decision === "Se repone desde stock" ? serial : null, nota,
      actualizado_en: new Date().toISOString()
    }, { onConflict: "id_ot,m_control,tipo_componente" });
    if (error) { alert("No se pudo guardar: " + error.message + "\n(¿Corriste el SQL 78?)"); return; }
    await recargarOt(); cargarOts();
  };
  document.querySelectorAll(".fila-falt .sel-falt").forEach(sel =>
    sel.addEventListener("change", () => guardarFalt(sel.closest("tr"))));
  document.querySelectorAll(".fila-falt .inp-falt-nota").forEach(inp =>
    inp.addEventListener("change", () => guardarFalt(inp.closest("tr"))));
  document.querySelectorAll(".fila-falt .inp-falt-serial").forEach(inp =>
    inp.addEventListener("change", () => guardarFalt(inp.closest("tr"))));

  document.querySelectorAll(".sel-cat").forEach(sel =>
    sel.addEventListener("change", async () => {
      const id = sel.closest("tr").dataset.id;
      const c = compsOtActual.find(x => String(x.id) === String(id)) || {};
      const cambios = { repo_categoria: sel.value ? parseInt(sel.value, 10) : null };
      // Elegir categoría = se repone desde stock (si aún no tenía un estado manual)
      if (sel.value && (!c.repo_estado || c.repo_estado === "Presupuesto aprobado")) {
        cambios.repo_estado = "Repuesto desde stock";
      }
      if (await guardarComp(id, cambios, true)) cargarOts();
    }));

  document.querySelectorAll(".inp-nota").forEach(inp =>
    inp.addEventListener("change", async () => {
      await guardarComp(inp.closest("tr").dataset.id, { repo_nota: inp.value.trim() || null }, false);
    }));

  const guardarEqc = async (mc) => {
    const chk = document.querySelector(`.chk-eqc[data-mc="${mc}"]`);
    const nota = document.querySelector(`.inp-eqc-nota[data-mc="${mc}"]`).value.trim() || null;
    const { error } = await supabaseClient.from("reposicion_equipos").upsert({
      id_ot: otActual, m_control: mc, cambio_completo: chk.checked, nota, actualizado_en: new Date().toISOString()
    }, { onConflict: "id_ot,m_control" });
    if (error) { alert("No se pudo guardar: " + error.message + "\n(¿Corriste el SQL 86?)"); return; }
    equiposCompletos[mc] = Object.assign({}, equiposCompletos[mc], { id_ot: otActual, m_control: mc, cambio_completo: chk.checked, nota });
    renderDetalle();
  };
  document.querySelectorAll(".chk-eqc").forEach(c => c.addEventListener("change", () => guardarEqc(c.dataset.mc)));
  document.querySelectorAll(".inp-eqc-nota").forEach(i => i.addEventListener("change", () => guardarEqc(i.dataset.mc)));

  document.querySelectorAll(".btn-ok-pieza").forEach(btn =>
    btn.addEventListener("click", async () => {
      const mcPieza = (compsOtActual.find(x => String(x.id) === String(btn.dataset.id)) || {}).m_control;
      if (await guardarComp(btn.dataset.id, { repo_estado: "Listo para entregar" }, true)) {
        if (mcPieza) await vinculacionSiCorresponde(mcPieza);
        cargarOts();
      }
    }));
  document.querySelectorAll(".btn-ok-equipo").forEach(btn =>
    btn.addEventListener("click", async () => {
      const grupo = agruparPorMc(compsOtActual, otActual).find(m => m.mc === btn.dataset.mc);
      const ids = (grupo ? grupo.casillas : []).filter(x => x.comp && x.comp.repo_serial_nuevo && estadoCasilla(x.comp) === "Repuesto desde stock").map(x => x.comp.id);
      for (const id of ids) { if (!(await guardarComp(id, { repo_estado: "Listo para entregar" }, false))) return; }
      await recargarOt();
      await vinculacionSiCorresponde(btn.dataset.mc);
      cargarOts();
    }));

  document.querySelectorAll(".btn-plataforma").forEach(btn =>
    btn.addEventListener("click", () => aplicarEnPlataforma(btn.dataset.mc, btn)));

  document.querySelectorAll(".btn-entregar").forEach(btn =>
    btn.addEventListener("click", () => entregarEquipo(btn.dataset.mc)));

  document.querySelectorAll(".btn-quitar-extra").forEach(btn =>
    btn.addEventListener("click", async () => {
      await guardarComp(btn.dataset.id, { orden_reposicion_ot: null });
    }));
}

function hoy() { return new Date().toISOString().slice(0, 10); }

async function guardarComp(id, cambios, recargar = true) {
  const { error } = await supabaseClient.from("componentes_retirados").update(cambios).eq("id", id);
  if (error) {
    alert("No se pudo guardar: " + error.message + "\n(¿Corriste el SQL 76?)");
    return false;
  }
  const c = compsOtActual.find(x => x.id === id);
  if (c) Object.assign(c, cambios);
  if (recargar) { await recargarOt(); cargarOts(); }
  return true;
}

// ---------- Aplicar la reposición en la plataforma LockBin ----------
const CLAVE_API = { "Batería": "battery", "Lector Electrónico": "reader", "Cierre Electrónico": "lock" };
const SIGLA_API = { battery: "BA", lock: "CE", reader: "LE" };
const SIN_CAMBIOS = new Set(["Listo (sin cambios)", "Reparado recibido", "Entregado"]);

// Qué hay que hacer en la plataforma para este equipo de la orden:
//  - Si cambia el MC: el setup (con sus componentes) se hace a mano en la plataforma; aquí solo se COMPRUEBA que el MC nuevo
//    tiene BA/CE/LE esperados (los OK conservan su serial, los repuestos llevan el nuevo) y que el viejo ya está desvinculado.
//  - Si no: poner solo los seriales nuevos en el mismo MC (cambio sencillo por API).
function planPlataforma(mc) {
  const g = agruparPorMc(compsOtActual, otActual).find(m => m.mc === mc);
  if (!g) return { error: "No encuentro ese equipo en la orden." };
  aplicarTipoBateria(g);
  const porTipo = Object.fromEntries(g.casillas.map(x => [x.tipo, x]));
  const compMc = porTipo["Módulo de Control"] && porTipo["Módulo de Control"].comp;
  let nuevoMc = compMc && compMc.repo_serial_nuevo ? String(compMc.repo_serial_nuevo).trim().toUpperCase() : "";
  if (nuevoMc && (nuevoMc === mc.toUpperCase())) nuevoMc = "";
  if (nuevoMc && !/^MC\d{4,12}$/.test(nuevoMc)) return { error: `El serial a entregar del Módulo de Control («${nuevoMc}») no parece un MC válido.` };

  const comps = {}, anteriores = {}, faltan = [], sinReposicion = [];
  g.casillas.forEach(x => {
    if (x.tipo === "Módulo de Control") {
      if (x.comp && !nuevoMc && necesitaCambio(x.comp, estadoCasilla(x.comp))) faltan.push("Módulo de Control (sin serial a entregar)");
      return;
    }
    const clave = CLAVE_API[x.tipo];
    if (!clave) return;
    let serial = "", nuevo = false;
    if (x.comp) {
      const c = x.comp, est = estadoCasilla(c);
      if (c.repo_serial_nuevo) { serial = String(c.repo_serial_nuevo).trim(); nuevo = true; }
      else if (necesitaCambio(c, est)) { faltan.push(`${x.tipo} (sin serial a entregar)`); return; }
      else if (SIN_CAMBIOS.has(est) && c.serial_retirado) serial = String(c.serial_retirado).trim();
      else if (nuevoMc) { faltan.push(`${x.tipo} (${est})`); return; }
    } else if (x.falt && x.falt.decision === "Se repone desde stock") {
      if (x.falt.serial_nuevo) { serial = String(x.falt.serial_nuevo).trim(); nuevo = true; }
      else { faltan.push(`${x.tipo} (sin serial a entregar)`); return; }
    } else if (x.falt && x.falt.decision) { sinReposicion.push(x.tipo); return; }
    else if (nuevoMc) { faltan.push(`${x.tipo} (sin aclarar)`); return; }
    if (!serial) return;
    if (!/^[A-Za-z0-9_.\-]{1,40}$/.test(serial)) { faltan.push(`${x.tipo} (serial «${serial}» no válido)`); return; }
    if (nuevoMc || nuevo) { comps[clave] = serial; anteriores[clave] = (x.comp && x.comp.serial_retirado) || ""; }
  });
  return { mc, nuevoMc, comps, anteriores, faltan, sinReposicion };
}

// ---------- Historial de vida (historial_equipo) por reposición con cambio de MC ----------
async function imeiDe(mc) {
  const { data: eq } = await supabaseClient.from("equipos").select("imei, cliente").eq("m_control", mc).maybeSingle();
  let imei = eq && eq.imei || null;
  if (!imei) {
    const { data: prev } = await supabaseClient.from("historial_equipo").select("imei").eq("mc", mc).not("imei", "is", null).order("fecha", { ascending: false }).limit(1).maybeSingle();
    imei = prev && prev.imei || null;
  }
  return { imei, cliente: eq && eq.cliente || null };
}

// Al dar el OK a la pieza "Módulo de Control" con un MC nuevo: el MC nuevo se anota en Vida como una Vinculación.
// Un solo evento por (MC nuevo + OT): si ya existe, se actualiza en vez de duplicar.
async function vinculacionSiCorresponde(mc) {
  try {
    const g = agruparPorMc(compsOtActual, otActual).find(m => m.mc === mc);
    const c = g && (g.casillas.find(x => x.tipo === "Módulo de Control") || {}).comp;
    if (!c || !c.repo_serial_nuevo || estadoCasilla(c) !== "Listo para entregar") return;
    const nuevo = String(c.repo_serial_nuevo).trim().toUpperCase();
    if (!/^MC\d{4,12}$/.test(nuevo) || nuevo === mc.toUpperCase()) return;
    const plan = planPlataforma(mc);
    const { imei, cliente } = await imeiDe(nuevo);
    const datos = {
      imei, mc: nuevo, tipo_evento: "Vinculación", cliente: cliente || g.cliente || clienteOtActual || null,
      serie_lector: (plan.comps && plan.comps.reader) || null, serie_cierre: (plan.comps && plan.comps.lock) || null, serie_bateria: (plan.comps && plan.comps.battery) || null,
      mc_anterior: mc, id_ot: otActual, notas: `Reposición: sustituye al ${mc}`
    };
    const { data: ya } = await supabaseClient.from("historial_equipo").select("id").eq("mc", nuevo).eq("id_ot", otActual).eq("tipo_evento", "Vinculación").maybeSingle();
    const { error } = ya ? await supabaseClient.from("historial_equipo").update(datos).eq("id", ya.id) : await supabaseClient.from("historial_equipo").insert(datos);
    if (error) { console.warn("Vida (Vinculación):", error.message); return; }
    if (imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: imei });
  } catch (e) { console.warn("Vida (Vinculación):", e.message); }
}

// Tras un cambio de componente aplicado en la plataforma (sin cambio de MC): un evento "Cambio de componente" por pieza cambiada.
async function cambioComponenteHistorial(mc, plan, resultados) {
  try {
    const NOMBRE = { battery: "Batería", lock: "Cierre", reader: "Lector" };
    const COL = { battery: "serie_bateria", lock: "serie_cierre", reader: "serie_lector" };
    const { imei, cliente } = await imeiDe(mc);
    let alguno = false;
    for (const c of resultados.filter(x => x.resultado === "cambiado")) {
      const anterior = (plan.anteriores && plan.anteriores[c.componente]) || "";
      const notas = `${NOMBRE[c.componente]}: ${anterior || "—"} → ${c.valor} (reposición)`;
      const { data: ya } = await supabaseClient.from("historial_equipo").select("id").eq("mc", mc).eq("id_ot", otActual).eq("tipo_evento", "Cambio de componente").eq("notas", notas).limit(1);
      if (ya && ya.length) continue;
      const { error } = await supabaseClient.from("historial_equipo").insert({ imei, mc, tipo_evento: "Cambio de componente", cliente: cliente || clienteOtActual || null, id_ot: otActual, [COL[c.componente]]: c.valor, notas });
      if (error) { console.warn("Vida (Cambio de componente):", error.message); return; }
      alguno = true;
    }
    if (alguno && imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: imei });
  } catch (e) { console.warn("Vida (Cambio de componente):", e.message); }
}

// Al desvincular el MC viejo desde el botón de comprobar: se anota la Desvinculación (si no consta ya para esa OT).
async function desvinculacionHistorial(mc) {
  try {
    const { data: ya } = await supabaseClient.from("historial_equipo").select("id").eq("mc", mc).eq("id_ot", otActual).in("tipo_evento", ["Desvinculación", "Enviado a AMMI"]).limit(1);
    if (ya && ya.length) return;
    const { imei, cliente } = await imeiDe(mc);
    const { error } = await supabaseClient.from("historial_equipo").insert({ imei, mc, tipo_evento: "Desvinculación", cliente: cliente || clienteOtActual || null, id_ot: otActual, notas: "Desvinculado desde la orden de reposición" });
    if (error) { console.warn("Vida (Desvinculación):", error.message); return; }
    if (imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: imei });
  } catch (e) { console.warn("Vida (Desvinculación):", e.message); }
}

// Consulta (solo lectura) el equipo activo con ese MC en la plataforma. null si no está.
async function equipoEnPlataforma(mc) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) throw new Error("Sesión de LockBin vencida. Vuelve a entrar.");
  const r = await fetch(`/api/lockbin-api?accion=equipos&serialBoard=${encodeURIComponent(mc)}&pageNo=0&pageSize=5`, { headers: { Authorization: `Bearer ${session.access_token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error HTTP ${r.status}`);
  const coinc = (j.items || []).filter(x => String(x.serialBoard || "").toUpperCase() === mc.toUpperCase());
  if (coinc.length > 1) throw new Error(`Hay ${coinc.length} equipos con el MC ${mc} en la plataforma.`);
  return coinc[0] || null;
}

const CAMPO_PLAT = { battery: "serialBattery", lock: "serialLock", reader: "serialReader" };

async function aplicarEnPlataforma(mc, btn) {
  const plan = planPlataforma(mc);
  if (plan.error) { alert(plan.error); return; }
  const textoBtn = btn.textContent;

  // ---- Cambia el MC: el setup (con sus componentes) ya se hizo a mano en la plataforma. Solo se COMPRUEBA. ----
  if (plan.nuevoMc) {
    btn.disabled = true; btn.textContent = "Comprobando…";
    try {
      const nuevo = await equipoEnPlataforma(plan.nuevoMc);
      if (!nuevo) { alert(`El MC ${plan.nuevoMc} no está en la plataforma. Hazle primero el setup (con sus componentes) y vuelve a comprobar.`); return; }
      const norm = v => String(v || "").trim().toUpperCase();
      const lineas = Object.entries(plan.comps).map(([k, esperado]) => {
        const real = nuevo[CAMPO_PLAT[k]];
        return norm(real) === norm(esperado)
          ? `✅ ${SIGLA_API[k]}: ${esperado}`
          : `❌ ${SIGLA_API[k]}: en la reposición ${esperado} · en la plataforma ${real || "(vacío)"}`;
      });
      const hayError = lineas.some(l => l.startsWith("❌"));
      if (hayError) {
        // Componentes que no coinciden: se puede corregir aquí mismo, en la plataforma o en la reposición
        const dif = Object.entries(plan.comps).filter(([k, esperado]) => norm(nuevo[CAMPO_PLAT[k]]) !== norm(esperado)).map(([k, esperado]) => ({ k, esperado, real: nuevo[CAMPO_PLAT[k]] || "" }));
        const detalleDif = dif.map(d => `${SIGLA_API[d.k]}: reposición ${d.esperado} · plataforma ${d.real || "(vacío)"}`).join("\n");
        if (confirm(`En ${plan.nuevoMc} no coinciden:\n${detalleDif}\n\nAceptar = PONER en la plataforma lo de la reposición.\nCancelar = ver otras opciones.`)) {
          const compsCorr = Object.fromEntries(dif.map(d => [d.k, d.esperado]));
          const r = await componentesEnPlataforma(supabaseClient, plan.nuevoMc, compsCorr);
          const ETIQ = { cambiado: "✅ cambiado", sin_cambio: "ya estaba", error: "❌ error", no_intentado: "— no intentado" };
          const COLS = { battery: "serie_bateria", lock: "serie_cierre", reader: "serie_lector" };
          if (r.resultado !== "no_esta_en_plataforma") {
            await cambioComponenteHistorial(plan.nuevoMc, { anteriores: Object.fromEntries(dif.map(d => [d.k, d.real])) }, r.componentes);
            const upd = { actualizado_en: new Date().toISOString() };
            r.componentes.filter(c => c.resultado === "cambiado" || c.resultado === "sin_cambio").forEach(c => { upd[COLS[c.componente]] = c.valor; });
            await supabaseClient.from("equipos").update(upd).eq("m_control", plan.nuevoMc);
          }
          alert((r.ok ? "🌐 Corregido en la plataforma:\n" : "⚠️ No se pudo completar" + (r.mensaje ? " (" + r.mensaje + ")" : "") + ":\n") + r.componentes.map(c => `${SIGLA_API[c.componente]}: ${c.valor} → ${ETIQ[c.resultado] || c.resultado}`).join("\n") + "\n\nVuelve a pulsar «Comprobar» para ver el resultado.");
          return;
        }
        const conReal = dif.filter(d => d.real);
        if (conReal.length && confirm(`¿Prefieres actualizar la REPOSICIÓN con lo que hay en la plataforma?\n${conReal.map(d => `${SIGLA_API[d.k]}: ${d.esperado} → ${d.real}`).join("\n")}\n\n(Aceptar = cambiar el serial a entregar en la orden · Cancelar = dejarlo como está)`)) {
          const g = agruparPorMc(compsOtActual, otActual).find(m => m.mc === mc);
          const TIPO_DE = { battery: "Batería", lock: "Cierre Electrónico", reader: "Lector Electrónico" };
          for (const d of conReal) {
            const x = g && g.casillas.find(c => c.tipo === TIPO_DE[d.k]);
            if (!x) continue;
            if (x.comp) await guardarComp(x.comp.id, { repo_serial_nuevo: d.real }, false);
            else if (x.falt) await supabaseClient.from("reposicion_faltantes").update({ serial_nuevo: d.real }).eq("id", x.falt.id);
          }
          await recargarOt(); cargarOts();
          alert("✅ Orden actualizada con los seriales de la plataforma. Vuelve a pulsar «Comprobar» para verificar.");
          return;
        }
      }
      const viejo = await equipoEnPlataforma(mc);
      const lineaViejo = viejo
        ? `⚠️ ${mc} sigue VINCULADO en la plataforma (debería estar ya desvinculado desde Revisión).`
        : `✅ ${mc} ya está desvinculado.`;
      const pendientes = plan.faltan.length ? `\n\nAún sin resolver en la orden:\n- ${plan.faltan.join("\n- ")}` : "";
      const informe = `Comprobación de ${plan.nuevoMc} en la plataforma\n\n${lineas.join("\n") || "(sin componentes que comparar)"}\n\n${lineaViejo}${hayError ? "\n\n❌ Hay componentes que no coinciden: corrígelos en la plataforma o en la orden." : ""}${pendientes}`;
      // Solo se desvincula si el equipo se fue a AMMI o se desecha; si sigue en revisión (o sin destino) se queda vinculado
      const destinosViejo = compsOtActual.filter(c => c.m_control === mc).map(c => c.destino || "");
      const sigueRev = !destinosViejo.length || destinosViejo.some(d => !d || d.includes("Sigue en revisión"));
      const sale = destinosViejo.some(d => d === DESTINO_AMMI || d.includes("Desechar"));
      if (!viejo) { alert(informe); }
      else if (!sale || sigueRev) {
        alert(`${informe}\n\nℹ️ No se ofrece desvincular ${mc}: ${sigueRev ? "todavía sigue en revisión / sin destino" : "no se fue a AMMI ni se desecha"}. Solo se desvincula cuando va a AMMI o se desecha.`);
      }
      else if (confirm(`${informe}\n\n¿Quieres desvincular ${mc} de la plataforma ahora?\n(Aceptar = desvincular · Cancelar = dejarlo como está)`)) {
        const d = await desvincularEnPlataforma(supabaseClient, mc);
        if (d.ok) await desvinculacionHistorial(mc);
        alert(d.resultado === "desvinculado" ? `🔓 ${mc} desvinculado en la plataforma.`
          : d.ok ? `${mc} ya estaba desvinculado.`
          : `⚠️ No se pudo desvincular ${mc} (${d.mensaje || d.resultado}).`);
      }
    } catch (e) {
      alert("No se pudo comprobar: " + e.message);
    } finally {
      btn.disabled = false; btn.textContent = textoBtn;
    }
    return;
  }

  // ---- No cambia el MC: cambio sencillo de componentes por la API ----
  if (plan.faltan.length) { alert(`Todavía no se puede aplicar en ${mc}. Falta resolver:\n- ${plan.faltan.join("\n- ")}`); return; }
  if (!Object.keys(plan.comps).length) { alert(`En ${mc} no hay seriales nuevos que aplicar.`); return; }
  const lista = Object.entries(plan.comps).map(([k, v]) => `${SIGLA_API[k]}=${v}`).join(", ");
  if (!confirm(`En la plataforma, en ${mc}, se pondrá: ${lista}\n\n¿Aplicar?`)) return;

  btn.disabled = true; btn.textContent = "Aplicando…";
  try {
    const r = await componentesEnPlataforma(supabaseClient, mc, plan.comps);
    if (r.resultado === "no_esta_en_plataforma") { alert(`El MC ${mc} no está activo en la plataforma. No se ha cambiado nada.`); return; }
    const resumen = r.componentes.map(c => `${SIGLA_API[c.componente]}: ${{ cambiado: "✅ cambiado", sin_cambio: "ya estaba", error: "❌ error", no_intentado: "— no intentado" }[c.resultado] || c.resultado}`).join("\n");
    await cambioComponenteHistorial(mc, plan, r.componentes);
    alert(r.ok ? `✅ Listo en ${mc}\n\n${resumen}` : `❌ No se pudo completar en ${mc}${r.mensaje ? ": " + r.mensaje : ""}\n\n${resumen}\n\nPuedes volver a pulsar: lo ya aplicado no se repite.`);
  } finally {
    btn.disabled = false; btn.textContent = textoBtn;
  }
}

async function entregarEquipo(mc) {
  const grupo = agruparPorMc(compsOtActual, otActual).find(m => m.mc === mc);
  if (grupo) aplicarTipoBateria(grupo);
  if (!grupo || grupo.estadoMc !== "Listo para entregar") return;
  const simsPend = simsPendientes(mc);
  const avisoSim = simsPend.length ? `\n\n⚠️ Tiene ${simsPend.length} SIM del cliente guardada sin colocar (${simsPend.map(s => (s.operador || "SIM") + " " + simCorta(s.iccid)).join(", ")}). ¿Entregar igualmente?` : "";
  if (!confirm(`¿Marcar ${mc} como entregado al cliente? Se marcarán sus 4 componentes.${avisoSim}`)) return;
  const fecha = hoy();
  for (const x of grupo.casillas) {
    if (!x.comp) {
      if (x.falt && estadoFalt(x.falt)) {
        const { error } = await supabaseClient.from("reposicion_faltantes")
          .update({ entregado: true, fecha_entrega: fecha }).eq("id", x.falt.id);
        if (error) { alert("No se pudo guardar: " + error.message); break; }
      }
      continue;
    }
    const cambios = { repo_estado: "Entregado", repo_fecha_entrega: fecha };
    // Mantener sincronizado el seguimiento "devuelto" que ya existe
    if ((x.comp.destino || "").includes("Devolver al cliente")) {
      cambios.devuelto = true;
      cambios.devuelto_en = new Date().toISOString();
    }
    const ok = await guardarComp(x.comp.id, cambios, false);
    if (!ok) break;
  }
  await recargarOt();
  cargarOts();
}

// ---------- Excepción: añadir pieza de otra OT ----------
document.getElementById("filtro-mc").addEventListener("input", () => otActual && renderDetalle());
document.getElementById("filtro-estado-mc").addEventListener("change", () => otActual && renderDetalle());
document.getElementById("filtro-categoria").addEventListener("change", () => otActual && renderDetalle());
document.getElementById("sub-piezas").addEventListener("click", () => { subTab = "Piezas"; if (otActual) renderDetalle(); });
document.getElementById("sub-bat").addEventListener("click", () => { subTab = "Batería"; if (otActual) renderDetalle(); });
document.getElementById("sub-comp").addEventListener("click", () => { subTab = "Componente"; if (otActual) renderDetalle(); });
document.getElementById("orden-mc").addEventListener("change", () => otActual && renderDetalle());
document.getElementById("filtro-lista").addEventListener("change", e => { listaSel = e.target.value; if (otActual) renderDetalle(); });

document.getElementById("extra-buscar").addEventListener("click", async () => {
  const mc = document.getElementById("extra-mc").value.trim().toUpperCase();
  const cont = document.getElementById("extra-resultado");
  if (!mc) return;
  const { data, error } = await supabaseClient.from("componentes_retirados").select(CAMPOS)
    .eq("m_control", mc);
  if (error) { cont.innerHTML = `<p>Error: ${esc(error.message)}</p>`; return; }
  const otras = (data || []).filter(c => (c.orden_reposicion_ot || c.id_ot) !== otActual);
  if (!otras.length) { cont.innerHTML = "<p>No hay piezas de ese MC fuera de esta orden.</p>"; return; }
  cont.innerHTML = `<table class="tabla-revision"><thead><tr><th>Componente</th><th>Serial</th><th>OT</th><th>Destino</th><th></th></tr></thead><tbody>` +
    otras.map(c => `<tr><td>${esc(c.tipo_componente)}</td><td>${esc(c.serial_retirado || "—")}</td>
      <td>${esc(c.orden_reposicion_ot || c.id_ot || "—")}</td><td>${esc(c.destino || "Sin destino")}</td>
      <td><button type="button" class="btn-add-extra" data-id="${c.id}">Añadir a ${esc(otActual)}</button></td></tr>`).join("") +
    `</tbody></table>`;
  cont.querySelectorAll(".btn-add-extra").forEach(b => b.addEventListener("click", async () => {
    if (await guardarComp(b.dataset.id, { orden_reposicion_ot: otActual }, false)) {
      cont.innerHTML = "<p>✅ Pieza añadida a esta orden.</p>";
      await recargarOt(); cargarOts();
    }
  }));
});

document.getElementById("buscar-ot").addEventListener("input", renderBusqueda);

// ---------- Añadir por lotes piezas de otras OT del mismo cliente ----------
let loteCandidatas = [];

document.getElementById("lote-cargar").addEventListener("click", async () => {
  const cont = document.getElementById("lote-resultado");
  const cli = clienteOtActual;
  if (!cli) { cont.innerHTML = "<p>Esta OT no tiene cliente asignado. Corre el SQL 85 o usa la búsqueda por MC.</p>"; return; }
  cont.innerHTML = "<p>Cargando piezas de " + esc(cli) + "...</p>";
  const { data, error } = await traerComps(`cliente.eq."${cli}",cliente_original.eq."${cli}"`);
  if (error) { cont.innerHTML = `<p>Error: ${esc(error.message)}</p>`; return; }
  const entregada = c => c.repo_estado === "Entregado" || ((c.destino || "").includes("Devolver al cliente") && !!c.devuelto);
  loteCandidatas = (data || []).filter(c => c.m_control && (c.orden_reposicion_ot || c.id_ot) !== otActual && !entregada(c));
  const ots = [...new Set(loteCandidatas.map(c => c.orden_reposicion_ot || c.id_ot || "—"))].sort();
  document.getElementById("lote-filtro-ot").innerHTML = '<option value="">Todas las OT</option>' + ots.map(o => `<option>${esc(o)}</option>`).join("");
  document.getElementById("lote-filtros").hidden = false;
  renderLote();
});

function renderLote() {
  const cont = document.getElementById("lote-resultado");
  const fOt = document.getElementById("lote-filtro-ot").value;
  const fCat = document.getElementById("lote-filtro-cat").value;
  const fMc = document.getElementById("lote-filtro-mc").value.trim().toLowerCase();
  const vis = loteCandidatas.filter(c => (!fOt || (c.orden_reposicion_ot || c.id_ot || "—") === fOt) &&
    (!fCat || categoriaCasilla(c) === fCat) && (!fMc || c.m_control.toLowerCase().includes(fMc)))
    .sort((a, b) => a.m_control.localeCompare(b.m_control));
  document.getElementById("lote-contador").textContent = `${vis.length} piezas pendientes de ${clienteOtActual} en otras OT (${loteCandidatas.length} en total)`;
  if (!vis.length) { cont.innerHTML = "<p>Ninguna pieza coincide.</p>"; return; }
  cont.innerHTML = `<div style="max-height:360px;overflow:auto;border:1px solid #e8eee9;border-radius:8px;"><table class="tabla-revision"><thead><tr><th></th><th>MC</th><th>Componente</th><th>Serial</th><th>OT</th><th>Categoría</th><th>Destino</th></tr></thead><tbody>` +
    vis.map(c => `<tr><td><input type="checkbox" class="chk-lote" data-id="${c.id}"></td><td>${esc(c.m_control)}</td><td>${esc(c.tipo_componente || "—")}</td>
      <td>${esc(c.serial_retirado || "—")}</td><td>${esc(c.orden_reposicion_ot || c.id_ot || "—")}</td>
      <td>${esc(categoriaCasilla(c))}</td><td>${esc((c.destino || "Sin destino").replace(/^[✓❌🚨]\s*/u, ""))}</td></tr>`).join("") + "</tbody></table></div>";
}
["lote-filtro-ot", "lote-filtro-cat"].forEach(id => document.getElementById(id).addEventListener("change", renderLote));
document.getElementById("lote-filtro-mc").addEventListener("input", renderLote);
document.getElementById("lote-marcar").addEventListener("click", () =>
  document.querySelectorAll(".chk-lote").forEach(c => { c.checked = true; }));
document.getElementById("lote-anadir").addEventListener("click", async () => {
  const ids = [...document.querySelectorAll(".chk-lote:checked")].map(c => c.dataset.id);
  if (!ids.length) { alert("Marca al menos una pieza."); return; }
  if (!confirm(`¿Añadir ${ids.length} pieza(s) a la orden de ${otActual}? Se quedan en su OT original y se cuentan aquí.`)) return;
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await supabaseClient.from("componentes_retirados").update({ orden_reposicion_ot: otActual }).in("id", ids.slice(i, i + 100));
    if (error) { alert("No se pudo añadir: " + error.message); return; }
  }
  document.getElementById("lote-resultado").innerHTML = `<p>✅ ${ids.length} pieza(s) añadidas a esta orden.</p>`;
  loteCandidatas = loteCandidatas.filter(c => !ids.includes(String(c.id)));
  await recargarOt(); cargarOts();
});

// ---------- Listas de reposición (lo que se repone ahora) ----------
const entregadaC = c => c.repo_estado === "Entregado" || ((c.destino || "").includes("Devolver al cliente") && !!c.devuelto);

async function guardarListaEquipos(mcs, lista, tipo) {
  const filas = mcs.map(mc => {
    const f = { id_ot: otActual, m_control: mc, lista, actualizado_en: new Date().toISOString() };
    if (tipo) f.tipo_reposicion = tipo;
    return f;
  });
  for (let i = 0; i < filas.length; i += 200) {
    const { error } = await supabaseClient.from("reposicion_equipos").upsert(filas.slice(i, i + 200), { onConflict: "id_ot,m_control" });
    if (error) { alert("No se pudo guardar la lista: " + error.message + "\n(¿Corriste los SQL 87 y 88?)"); return false; }
  }
  return true;
}

async function ponerListaActiva(nombre) {
  const { error } = await supabaseClient.from("ordenes_reposicion").update({ lista_activa: nombre || null }).eq("id_ot", otActual);
  if (error) { alert("No se pudo guardar la lista activa: " + error.message + "\n(¿Corriste el SQL 87?)"); return false; }
  ordenesPorOt[otActual].lista_activa = nombre || null;
  return true;
}

// ---------- Pestañas (solo manager): Equipos / Listas / Añadir piezas ----------
function mostrarPestana(id) {
  ["equipos", "listas", "anadir"].forEach(n => { document.getElementById("tab-" + n).hidden = n !== (esManager ? id : "equipos"); });
  document.querySelectorAll("#orep-tabs button").forEach(b => b.classList.toggle("orep-tab-activa", b.dataset.tab === id));
}
document.querySelectorAll("#orep-tabs button").forEach(b => b.addEventListener("click", () => mostrarPestana(b.dataset.tab)));

// Selector del tipo de reposición en cada equipo (solo manager): Automático / Equipo / Batería / Lector / Cierre
function selTipoMc(mc) {
  if (!esManager) return "";
  const actual = (equiposCompletos[mc] || {}).tipo_reposicion || "";
  const op = (v, t) => `<option value="${v}" ${actual === v ? "selected" : ""}>${t}</option>`;
  return `<label class="orep-tipo-rep" style="display:flex;align-items:center;gap:6px;font-size:.9rem;">Tipo de reposición:
    <select class="sel-tipo-mc" data-mc="${esc(mc)}">${op("", "Automático (según lo que llegó) → " + ({ "Piezas": "equipo", "Batería": "batería", "Lector Electrónico": "lector", "Cierre Electrónico": "cierre" })[(() => { const g = equiposCompletos[mc]; if (g) { const bak = g.tipo_reposicion; g.tipo_reposicion = null; const r = tipoRep(mc); g.tipo_reposicion = bak; return r; } return tipoRep(mc); })()])}${op("Piezas", "Equipo / piezas")}${op("Batería", "Solo batería")}${op("Lector Electrónico", "Solo lector")}${op("Cierre Electrónico", "Solo cierre")}</select></label>`;
}
document.addEventListener("change", async (e) => {
  const sel = e.target.closest(".sel-tipo-mc"); if (!sel) return;
  const mc = sel.dataset.mc, valor = sel.value || null;
  const { error } = await supabaseClient.from("reposicion_equipos").upsert([{ id_ot: otActual, m_control: mc, tipo_reposicion: valor, actualizado_en: new Date().toISOString() }], { onConflict: "id_ot,m_control" });
  if (error) { alert("No se pudo guardar: " + error.message + "\n(¿SQL 88?)"); return; }
  await recargarOt(); cargarOts();
});

// Entrega directa de una reposición de solo batería
document.addEventListener("click", async (e) => {
  const btn = e.target.closest(".btn-bat-entregada");
  if (!btn) return;
  const mc = btn.dataset.mc;
  const grupo = agruparPorMc(compsOtActual, otActual).find(m => m.mc === mc);
  const tipoU = tipoRep(mc);
  const comp = grupo && (grupo.casillas.find(x => x.tipo === tipoU) || {}).comp;
  if (!comp) { alert("Este equipo no tiene esa pieza registrada en la orden. Usa la decisión de la pieza que no llegó."); return; }
  const cambios = { repo_estado: "Entregado", repo_fecha_entrega: hoy() };
  if ((comp.destino || "").includes("Devolver al cliente")) { cambios.devuelto = true; cambios.devuelto_en = new Date().toISOString(); }
  if (await guardarComp(comp.id, cambios, false)) { await recargarOt(); cargarOts(); }
});

// ---------- Batería OK reutilizable ----------
async function guardarBok(mc, cont) {
  const chk = cont.querySelector(".chk-bok");
  const dest = ((cont.querySelector(".inp-bok-dest") || {}).value || "").toUpperCase().match(/MC\d+/);
  const destino = chk.checked && dest ? dest[0] : null;
  const { error } = await supabaseClient.from("reposicion_equipos").upsert({
    id_ot: otActual, m_control: mc, bateria_ok: chk.checked, bateria_ok_destino: destino, actualizado_en: new Date().toISOString()
  }, { onConflict: "id_ot,m_control" });
  if (error) { alert("No se pudo guardar: " + error.message + "\n(¿Corriste el SQL 89?)"); return; }
  equiposCompletos[mc] = Object.assign({}, equiposCompletos[mc], { id_ot: otActual, m_control: mc, bateria_ok: chk.checked, bateria_ok_destino: destino });
  await cargarSerialesBok();
  renderDetalle();
}
document.addEventListener("change", e => {
  const el = e.target.closest && e.target.closest(".chk-bok, .inp-bok-dest");
  if (!el) return;
  const cont = el.closest("tr, .orep-mc-sub");
  if (cont) guardarBok(el.dataset.mc, cont);
});

// Serial de la batería OK de cada equipo marcado (puede estar en otra OT: solo se lee, no se mueve)
let bokSerial = {};
async function cargarSerialesBok() {
  bokSerial = {};
  const mcs = Object.values(equiposCompletos).filter(e => e.bateria_ok).map(e => e.m_control);
  for (let i = 0; i < mcs.length; i += 100) {
    const { data } = await supabaseClient.from("componentes_retirados")
      .select("m_control, tipo_componente, serial_retirado, repo_estado, destino, devuelto").in("m_control", mcs.slice(i, i + 100));
    (data || []).filter(c => /bater/i.test(c.tipo_componente || "") && c.serial_retirado).forEach(c => {
      if (!bokSerial[c.m_control] || c.repo_estado !== "Entregado") bokSerial[c.m_control] = c.serial_retirado;
    });
  }
}
const serialBok = mc => { const b = bateriaDe(mc); return (b && b.serial_retirado) || bokSerial[mc] || ""; };

// Tabla de baterías OK reutilizables (pestaña Listas)
function renderBok() {
  const tb = document.getElementById("tbody-bok");
  if (!tb) return;
  const owners = Object.values(equiposCompletos).filter(e => e.bateria_ok).sort((a, b) => a.m_control.localeCompare(b.m_control));
  // Posibles destinos: equipos de la orden que llevan batería por reponer
  const posibles = agruparPorMc(compsOtActual, otActual).filter(m => tipoRep(m.mc) === "Piezas").map(m => m.mc).sort();
  document.getElementById("bok-destinos").innerHTML = posibles.map(m => `<option value="${esc(m)}">`).join("");
  tb.innerHTML = owners.length ? owners.map(e => `<tr data-mc="${esc(e.m_control)}">
      <td><input type="checkbox" class="chk-bok" data-mc="${esc(e.m_control)}" checked title="Quitar la marca"></td>
      <td>${esc(e.m_control)}</td>
      <td>${esc(serialBok(e.m_control) || "—")}</td>
      <td><input type="text" class="inp-bok-dest" data-mc="${esc(e.m_control)}" list="bok-destinos" placeholder="MC al que va" value="${esc(e.bateria_ok_destino || "")}" style="width:150px;"></td>
      <td>${e.bateria_ok_destino ? "✅ asignada" : '<span class="orep-badge orep-proc">Sin destino</span>'}</td></tr>`).join("")
    : '<tr><td colspan="5">Aún no hay baterías OK marcadas. Pega abajo los MC de los equipos cuya batería está OK.</td></tr>';
}

// Usar la batería OK de otro equipo como serial a entregar de este
document.addEventListener("click", async (e) => {
  const btn = e.target.closest(".btn-usar-bok");
  if (!btn) return;
  const grupo = agruparPorMc(compsOtActual, otActual).find(m => m.mc === btn.dataset.mc);
  const comp = grupo && (grupo.casillas.find(x => x.tipo === "Batería") || {}).comp;
  if (!comp) { alert("Este equipo no tiene la batería registrada en la orden."); return; }
  const cambios = { repo_serial_nuevo: btn.dataset.serial, repo_categoria: 2 };
  if (await guardarComp(comp.id, cambios, true)) cargarOts();
});

// Entrega directa de una batería sin MC
document.addEventListener("click", async (e) => {
  const btn = e.target.closest(".btn-bat-entregada-id");
  if (!btn) return;
  const comp = compsOtActual.find(c => String(c.id) === String(btn.dataset.id));
  if (!comp) return;
  const cambios = { repo_estado: "Entregado", repo_fecha_entrega: hoy() };
  if ((comp.destino || "").includes("Devolver al cliente")) { cambios.devuelto = true; cambios.devuelto_en = new Date().toISOString(); }
  if (await guardarComp(comp.id, cambios, true)) cargarOts();
});

// Marcar varios equipos como "batería OK reutilizable" pegando MC
document.getElementById("lista-bok-aplicar").addEventListener("click", async () => {
  const msg = document.getElementById("lista-msg");
  const mcs = [...new Set(document.getElementById("lista-bok").value.toUpperCase().match(/MC\d+/g) || [])];
  if (!mcs.length) { msg.textContent = "⚠️ Pega los MC cuya batería está OK."; return; }
  const filas = mcs.map(mc => ({ id_ot: otActual, m_control: mc, bateria_ok: true, actualizado_en: new Date().toISOString() }));
  const { error } = await supabaseClient.from("reposicion_equipos").upsert(filas, { onConflict: "id_ot,m_control" });
  if (error) { msg.textContent = "❌ " + error.message + " (¿SQL 89?)"; return; }
  msg.textContent = `✅ ${mcs.length} equipos marcados con batería OK reutilizable. Indica abajo, en la tabla, el MC al que va cada una.`;
  document.getElementById("lista-bok").value = "";
  await recargarOt();
});

// =========================================================================
// PESTAÑA "LISTAS": cada lista es una fila; al pulsarla se despliega su contenido
// =========================================================================
let listaAbierta = null;

function nombresDeListas() {
  const n = new Set();
  Object.values(equiposCompletos).forEach(e => { if (e.lista) n.add(e.lista); });
  compsOtActual.forEach(c => { if (!c.m_control && c.repo_lista) n.add(c.repo_lista); });
  return [...n].sort();
}

function renderListas() {
  const tb = document.getElementById("tbody-listas");
  if (!tb) return;
  const grupos = agruparPorMc(compsOtActual, otActual);
  grupos.forEach(aplicarTipoBateria);
  const activa = (ordenesPorOt[otActual] || {}).lista_activa || "";
  const nombres = nombresDeListas();
  if (!nombres.length) { tb.innerHTML = '<tr><td colspan="7">Aún no hay listas en esta orden. Crea la primera con "➕ Nueva lista".</td></tr>'; return; }
  const estS = c => { const e = estadoCasilla(c); return e === "Entregado" ? "Entregado" : RESUELTOS.has(e) ? "Listo para entregar" : "En proceso"; };
  tb.innerHTML = nombres.map(nombre => {
    const eq = grupos.filter(m => (equiposCompletos[m.mc] || {}).lista === nombre);
    const sinMc = compsOtActual.filter(c => !c.m_control && c.repo_lista === nombre);
    const nEq = eq.filter(m => tipoRep(m.mc) !== "Batería").length;   // incluye los de solo lector / cierre
    const nBat = eq.filter(m => tipoRep(m.mc) === "Batería").length + sinMc.length;
    const listos = eq.filter(m => m.estadoMc === "Listo para entregar").length + sinMc.filter(c => estS(c) === "Listo para entregar").length;
    const entregados = eq.filter(m => m.estadoMc === "Entregado").length + sinMc.filter(c => estS(c) === "Entregado").length;
    const total = eq.length + sinMc.length;
    const fila = `<tr class="orep-fila ${listaAbierta === nombre ? "orep-activa" : ""}" data-lista="${esc(nombre)}">
      <td><strong>📋 ${esc(nombre)}</strong>${nombre === activa ? ' <span class="orep-badge orep-ok">★ activa</span>' : ""}</td>
      <td>${nEq}</td><td>${nBat}</td><td>${listos}</td><td>${entregados}</td>
      <td>${total ? Math.round(entregados * 100 / total) : 0}% entregado</td><td>${listaAbierta === nombre ? "▲" : "▼"}</td></tr>`;
    if (listaAbierta !== nombre) return fila;

    const items = eq.sort((a, b) => (fechasEntrega[a.mc] || "9999").localeCompare(fechasEntrega[b.mc] || "9999") || a.mc.localeCompare(b.mc)).map(m => {
      const e = equiposCompletos[m.mc] || {};
      const f = fechasEntrega[m.mc];
      return `<tr><td><input type="checkbox" class="chk-item" data-mc="${esc(m.mc)}"></td><td>${esc(m.mc)}</td>
        <td>${({ "Batería": "🔋 Batería", "Lector Electrónico": "🔧 Solo lector", "Cierre Electrónico": "🔧 Solo cierre" })[tipoRep(m.mc)] || "📦 Equipo"}${e.bateria_ok ? " · 🔁 batería OK" : ""}</td>
        <td><span class="orep-badge ${claseMc(m.estadoMc)}">${esc(m.estadoMc)}</span></td>
        <td>${f ? new Date(f + "T00:00:00").toLocaleDateString("es-ES") : "—"}</td></tr>`;
    }).join("") + sinMc.map(c => `<tr><td><input type="checkbox" class="chk-item" data-id="${c.id}"></td><td>Sin MC · ${esc(c.serial_retirado || "—")}</td>
        <td>🔋 Batería</td><td><span class="orep-badge ${claseEstado(estadoCasilla(c))}">${esc(estadoCasilla(c))}</span></td><td>—</td></tr>`).join("");

    return fila + `<tr class="orep-detalle-fila" data-detalle="${esc(nombre)}"><td colspan="7">
      <div class="materiales-controles">
        ${nombre === activa
          ? '<button type="button" data-act="desactivar">Quitar como lista activa</button>'
          : '<button type="button" data-act="activa" class="btn-primario">★ Dejar como lista activa (la que ve el operario)</button>'}
        <button type="button" data-act="eliminar" style="color:#a3261c;">🗑 Eliminar la lista</button>
      </div>
      <div style="max-height:320px;overflow:auto;border:1px solid #e8eee9;border-radius:8px;margin:8px 0;">
        <table class="tabla-revision"><thead><tr><th></th><th>Equipo</th><th>Tipo</th><th>Estado</th><th>Entrega</th></tr></thead>
        <tbody>${items || '<tr><td colspan="5">La lista está vacía.</td></tr>'}</tbody></table></div>
      <div class="materiales-controles">
        <span>Con los marcados:</span>
        <button type="button" data-act="quitar">Quitar de la lista</button>
        <select class="sel-pasar-tipo"><option value="Piezas">Pasar a: equipos / piezas</option><option value="Batería">Pasar a: solo batería</option><option value="Lector Electrónico">Pasar a: solo lector</option><option value="Cierre Electrónico">Pasar a: solo cierre</option></select>
        <button type="button" data-act="tipo">Aplicar</button>
      </div>
      <p class="ot-meta" style="margin-top:10px;">Añadir a esta lista (pega MC y/o seriales de batería BA…):</p>
      <textarea class="txt-anadir" rows="3" style="width:100%;max-width:520px;" placeholder="MC2500123&#10;BA2500123"></textarea>
      <div class="materiales-controles">
        <select class="sel-anadir-tipo"><option value="Piezas">Son equipos / piezas</option><option value="Batería">Son solo batería</option></select>
        <button type="button" data-act="anadir" class="btn-primario">Añadir a la lista</button>
      </div></td></tr>`;
  }).join("");
}

// Pegar MC y/o seriales BA: los pone en una lista (y trae a la orden las piezas pendientes de otras OT)
async function procesarPegado(nombre, texto, tipo, activar, msg) {
  const tokens = [...new Set(texto.toUpperCase().match(/(MC|BA)\d+/g) || [])];
  const mcs = tokens.filter(t => t.startsWith("MC"));
  const mcsDeBateria = [];   // equipos que entran por el serial de su batería: solo se les cambia la batería
  const serialesBA = tokens.filter(t => t.startsWith("BA"));
  if (!nombre) { msg.textContent = "⚠️ Ponle un nombre a la lista."; return false; }
  if (!tokens.length) { msg.textContent = "⚠️ Pega al menos un MC (MC2500123…) o un serial de batería (BA2500123…)."; return false; }
  msg.textContent = "Procesando...";
  const batSinMc = [], batNoEncontradas = [];
  if (serialesBA.length) {
    const piezasBA = [];
    for (let i = 0; i < serialesBA.length; i += 100) {
      const { data } = await supabaseClient.from("componentes_retirados").select(CAMPOS).in("serial_retirado", serialesBA.slice(i, i + 100));
      (data || []).forEach(c => piezasBA.push(c));
    }
    normalizarMc(piezasBA);
    for (const ba of serialesBA) {
      const c = piezasBA.find(x => x.serial_retirado === ba && !entregadaC(x)) || piezasBA.find(x => x.serial_retirado === ba);
      if (!c) { batNoEncontradas.push(ba); continue; }
      if (c.m_control) { if (!mcs.includes(c.m_control) && !mcsDeBateria.includes(c.m_control)) mcsDeBateria.push(c.m_control); continue; }
      const { error } = await supabaseClient.from("componentes_retirados").update({ orden_reposicion_ot: otActual, repo_lista: nombre }).eq("id", c.id);
      if (error) { msg.textContent = "❌ No se pudo añadir la batería " + ba + ": " + error.message + " (¿SQL 89?)"; return false; }
      batSinMc.push(ba);
    }
  }
  const enOrden = new Set(compsOtActual.map(c => c.m_control));
  const fuera = [...mcs, ...mcsDeBateria].filter(m => !enOrden.has(m));
  const anadidos = [], sinPiezas = [];
  if (fuera.length) {
    const pendientes = [];
    for (let i = 0; i < fuera.length; i += 100) {
      const { data } = await supabaseClient.from("componentes_retirados").select(CAMPOS).in("m_control", fuera.slice(i, i + 100));
      (data || []).forEach(c => pendientes.push(c));
    }
    normalizarMc(pendientes);
    const porMc = {};
    pendientes.filter(c => !entregadaC(c)).forEach(c => { (porMc[c.m_control] = porMc[c.m_control] || []).push(c.id); });
    for (const mc of fuera) {
      if (!porMc[mc]) { sinPiezas.push(mc); continue; }
      const { error } = await supabaseClient.from("componentes_retirados").update({ orden_reposicion_ot: otActual }).in("id", porMc[mc]);
      if (error) { msg.textContent = "❌ No se pudieron añadir piezas de " + mc + ": " + error.message; return false; }
      anadidos.push(mc);
    }
  }
  const listables = mcs.filter(m => !sinPiezas.includes(m));
  const listablesBat = mcsDeBateria.filter(m => !sinPiezas.includes(m));
  if (listables.length && !(await guardarListaEquipos(listables, nombre, tipo))) { msg.textContent = ""; return false; }
  if (listablesBat.length && !(await guardarListaEquipos(listablesBat, nombre, "Batería"))) { msg.textContent = ""; return false; }
  if (activar) await ponerListaActiva(nombre);
  listaSel = nombre; listaAbierta = nombre;
  msg.innerHTML = `✅ Lista "${esc(nombre)}": ${listables.length} equipos` +
    (listablesBat.length ? `, ${listablesBat.length} baterías de equipos con MC como solo batería (${esc(listablesBat.join(", "))})` : "") +
    (batSinMc.length ? `, ${batSinMc.length} baterías sin MC (${esc(batSinMc.join(", "))})` : "") + " añadidos." +
    (anadidos.length ? ` ${anadidos.length} se trajeron desde otras OT.` : "") +
    (sinPiezas.length ? `<br>⚠️ Sin piezas pendientes en la base, no entran: ${esc(sinPiezas.join(", "))}` : "") +
    (batNoEncontradas.length ? `<br>⚠️ Baterías no encontradas: ${esc(batNoEncontradas.join(", "))}` : "");
  await recargarOt(); cargarOts();
  return true;
}

// Selector de MC de la orden para crear una lista sin escribirlos
const seleccionNl = new Set();
let otrasNl = [], otrasNlDe = "";
async function cargarOtrasNl() {
  const cont = document.getElementById("nl-picker-lista");
  if (otrasNlDe === otActual) return;
  const cli = clienteOtActual;
  if (!cli) { otrasNl = []; return; }
  cont.innerHTML = "<em>Cargando equipos de " + esc(cli) + " en otras OT…</em>";
  const { data } = await traerComps(`cliente.eq."${cli}",cliente_original.eq."${cli}"`);
  const grupos = {};
  (data || []).filter(c => c.m_control && (c.orden_reposicion_ot || c.id_ot) !== otActual && !entregadaC(c)).forEach(c => {
    const ot = c.orden_reposicion_ot || c.id_ot || "—";
    (grupos[c.m_control] = grupos[c.m_control] || { ots: new Set() }).ots.add(ot);
  });
  otrasNl = Object.entries(grupos).map(([mc, g]) => ({ clave: mc, mc, estado: "Pendiente en " + [...g.ots].sort().join(" · "), lista: "", tipo: "otra OT", pres: false }));
  otrasNlDe = otActual;
}
function renderPickerNl() {
  const cont = document.getElementById("nl-picker-lista");
  if (!cont) return;
  const txt = (document.getElementById("nl-picker-texto").value || "").trim().toLowerCase();
  const soloSinLista = document.getElementById("nl-picker-sinlista").checked;
  const soloPres = document.getElementById("nl-picker-pres").checked;
  const mcs = agruparPorMc(compsOtActual, otActual);
  mcs.forEach(aplicarTipoBateria);
  const items = mcs.map(m => {
    const eq = equiposCompletos[m.mc] || {};
    const pres = m.casillas.some(x => estadoX(x) === "Presupuesto pendiente");
    return { clave: m.mc, mc: m.mc, estado: m.estadoMc, lista: eq.lista || "", tipo: tipoRep(m.mc) === "Batería" ? "🔋 solo batería" : "", pres };
  });
  compsOtActual.filter(c => !c.m_control && tipoCanonico(c.tipo_componente) === "Batería" && c.serial_retirado).forEach(c => {
    items.push({ clave: c.serial_retirado, mc: "Sin MC · " + c.serial_retirado, estado: estadoCasilla(c), lista: c.repo_lista || "", tipo: "🔋 batería sin MC", pres: estadoCasilla(c) === "Presupuesto pendiente" });
  });
  // Equipos del mismo cliente con piezas pendientes en otras OT (al crear la lista se traen a esta orden)
  if (document.getElementById("nl-picker-otras").checked) {
    const yaEn = new Set(items.map(i => i.clave));
    otrasNl.forEach(i => { if (!yaEn.has(i.clave)) items.push(i); });
  }
  const vis = items.filter(i => (!txt || i.mc.toLowerCase().includes(txt) || (i.estado || "").toLowerCase().includes(txt)) && (!soloSinLista || !i.lista) && (!soloPres || i.pres));
  cont.innerHTML = vis.map(i => `<label class="nl-item"><input type="checkbox" class="nl-chk" value="${esc(i.clave)}" ${seleccionNl.has(i.clave) ? "checked" : ""}>
    <strong>${esc(i.mc)}</strong> <small>${esc(i.estado)}${i.lista ? " · 📋 " + esc(i.lista) : ""}${i.tipo ? " · " + esc(i.tipo) : ""}${i.pres ? " · 💰 a presupuestar" : ""}</small></label>`).join("") || "<em>Ningún equipo coincide.</em>";
  document.getElementById("nl-picker-contador").textContent = `${seleccionNl.size} marcados · ${vis.length} visibles de ${items.length}`;
  cont._visibles = vis.map(i => i.clave);
}
(function () {
  const cont = document.getElementById("nl-picker-lista");
  if (!cont) return;
  cont.addEventListener("change", e => {
    if (!e.target.classList.contains("nl-chk")) return;
    e.target.checked ? seleccionNl.add(e.target.value) : seleccionNl.delete(e.target.value);
    document.getElementById("nl-picker-contador").textContent = document.getElementById("nl-picker-contador").textContent.replace(/^\d+ marcados/, seleccionNl.size + " marcados");
  });
  ["nl-picker-texto", "nl-picker-sinlista", "nl-picker-pres"].forEach(id => document.getElementById(id).addEventListener(id === "nl-picker-texto" ? "input" : "change", renderPickerNl));
  document.getElementById("nl-picker-otras").addEventListener("change", async e => { if (e.target.checked) await cargarOtrasNl(); renderPickerNl(); });
  document.getElementById("nl-picker-todos").addEventListener("click", () => { (cont._visibles || []).forEach(k => seleccionNl.add(k)); renderPickerNl(); });
  document.getElementById("nl-picker-ninguno").addEventListener("click", () => { seleccionNl.clear(); renderPickerNl(); });
})();

// Nueva lista
document.getElementById("lista-nueva-btn").addEventListener("click", () => {
  const f = document.getElementById("lista-nueva-form");
  f.hidden = !f.hidden;
});
document.getElementById("nl-cancelar").addEventListener("click", () => { document.getElementById("lista-nueva-form").hidden = true; });
document.getElementById("nl-crear").addEventListener("click", async () => {
  if (!otActual) { document.getElementById("lista-msg").textContent = "Abre primero una orden."; return; }
  // Lo escrito/pegado + lo marcado en el selector (los MC y los seriales de batería sin MC)
  const texto = document.getElementById("nl-mcs").value + "\n" + [...seleccionNl].join("\n");
  const ok = await procesarPegado(document.getElementById("nl-nombre").value.trim(), texto,
    document.getElementById("nl-tipo").value, document.getElementById("nl-activa").checked, document.getElementById("lista-msg"));
  if (ok) { document.getElementById("lista-nueva-form").hidden = true; document.getElementById("nl-mcs").value = ""; seleccionNl.clear(); renderPickerNl(); }
});

// Filas de listas: desplegar / acciones
document.getElementById("tbody-listas").addEventListener("click", async (e) => {
  const msg = document.getElementById("lista-msg");
  const btn = e.target.closest("button[data-act]");
  const fila = e.target.closest("tr.orep-fila[data-lista]");
  if (!btn) {
    if (fila) { listaAbierta = listaAbierta === fila.dataset.lista ? null : fila.dataset.lista; renderListas(); }
    return;
  }
  const detalle = btn.closest("tr.orep-detalle-fila");
  const nombre = detalle.dataset.detalle;
  const marcados = [...detalle.querySelectorAll(".chk-item:checked")];
  const mcsMarc = marcados.filter(c => c.dataset.mc).map(c => c.dataset.mc);
  const idsMarc = marcados.filter(c => c.dataset.id).map(c => c.dataset.id);
  const act = btn.dataset.act;

  if (act === "activa" || act === "desactivar") {
    if (await ponerListaActiva(act === "activa" ? nombre : "")) {
      msg.textContent = act === "activa" ? `★ "${nombre}" es ahora la lista activa: es la que ve el operario.` : "Sin lista activa: el operario no verá nada por ahora.";
      renderDetalle();
    }
  } else if (act === "eliminar") {
    if (!confirm(`¿Eliminar la lista "${nombre}"? Los equipos y las piezas no se borran, solo dejan de estar en la lista.`)) return;
    const mcs = Object.values(equiposCompletos).filter(x => x.lista === nombre).map(x => x.m_control);
    const ids = compsOtActual.filter(c => !c.m_control && c.repo_lista === nombre).map(c => c.id);
    if (mcs.length && !(await guardarListaEquipos(mcs, null))) return;
    if (ids.length) await supabaseClient.from("componentes_retirados").update({ repo_lista: null }).in("id", ids);
    if (((ordenesPorOt[otActual] || {}).lista_activa || "") === nombre) await ponerListaActiva("");
    listaAbierta = null; if (listaSel === nombre) listaSel = "";
    await recargarOt(); msg.textContent = `Lista "${nombre}" eliminada.`;
  } else if (act === "quitar") {
    if (!mcsMarc.length && !idsMarc.length) { msg.textContent = "⚠️ Marca primero los equipos de la lista."; return; }
    if (mcsMarc.length && !(await guardarListaEquipos(mcsMarc, null))) return;
    if (idsMarc.length) await supabaseClient.from("componentes_retirados").update({ repo_lista: null }).in("id", idsMarc);
    await recargarOt(); msg.textContent = `✅ ${mcsMarc.length + idsMarc.length} quitados de la lista.`;
  } else if (act === "tipo") {
    if (!mcsMarc.length) { msg.textContent = "⚠️ Marca primero equipos con MC (las baterías sin MC siempre son de batería)."; return; }
    const tipo = detalle.querySelector(".sel-pasar-tipo").value;
    const filas = mcsMarc.map(mc => ({ id_ot: otActual, m_control: mc, tipo_reposicion: tipo, actualizado_en: new Date().toISOString() }));
    const { error } = await supabaseClient.from("reposicion_equipos").upsert(filas, { onConflict: "id_ot,m_control" });
    if (error) { alert("No se pudo guardar: " + error.message + "\n(¿SQL 88?)"); return; }
    await recargarOt(); msg.textContent = `✅ ${mcsMarc.length} equipos pasados a "${({ "Batería": "solo batería", "Lector Electrónico": "solo lector", "Cierre Electrónico": "solo cierre" })[tipo] || "equipos / piezas"}".`;
  } else if (act === "anadir") {
    await procesarPegado(nombre, detalle.querySelector(".txt-anadir").value, detalle.querySelector(".sel-anadir-tipo").value, false, msg);
  }
});


// =====================================================================
// ALBARÁN: seleccionar piezas y entregarlas con un número de albarán
// =====================================================================
function albaranesDe(m) {
  return [...new Set(m.casillas.map(x => x.comp && x.comp.repo_albaran).filter(Boolean))];
}
function badgeAlbaran(lista) {
  return lista.length ? `<span class="orep-badge orep-gris" title="Albarán de entrega">📄 ${esc(lista.join(", "))}</span>` : "";
}
// "entregar": aún no entregado (se marca entregado + albarán). "albaran": ya entregado (solo se anota/corrige el albarán).
function modoSel(m) {
  if (!esManager) return null;
  if (m.estadoMc === "Entregado") return "albaran";
  if (tipoRep(m.mc) !== "Piezas") return "entregar";
  return m.estadoMc === "Listo para entregar" ? "entregar" : null;
}
function modoSelComp(c) {
  if (!esManager) return null;
  return estadoCasilla(c) === "Entregado" ? "albaran" : "entregar";
}
function chkSel(clave, modo) {
  if (!modo) return "";
  return `<input type="checkbox" class="chk-sel-ent" data-clave="${esc(clave)}" ${seleccion.has(clave) ? "checked" : ""} title="${modo === "entregar" ? "Seleccionar para entregar con albarán" : "Ya entregado: seleccionar para anotar/corregir el albarán"}">`;
}
function actualizarBarra() {
  const b = document.getElementById("barra-seleccion");
  if (!b) return;
  if (!esManager || !elegiblesVista.length) { b.hidden = true; return; }
  const vis = new Set(elegiblesVista.map(x => x.clave));
  [...seleccion].forEach(k => { if (!vis.has(k)) seleccion.delete(k); });
  b.hidden = false;
  const nEnt = elegiblesVista.filter(x => x.modo === "entregar").length;
  b.innerHTML = `<span><strong>${seleccion.size}</strong> seleccionados</span>
    <button type="button" class="sec" id="sel-todos-ent" ${nEnt ? "" : "disabled"}>Seleccionar todos los pendientes de entrega (${nEnt})</button>
    <button type="button" class="sec" id="sel-limpiar" ${seleccion.size ? "" : "disabled"}>Limpiar</button>
    <button type="button" id="sel-albaran" ${seleccion.size ? "" : "disabled"}>📄 Entregar con albarán…</button>
    <button type="button" class="sec" id="sel-resumen-alb">🧾 Resumen por albarán</button>`;
  document.getElementById("sel-todos-ent").onclick = () => {
    elegiblesVista.filter(x => x.modo === "entregar").forEach(x => seleccion.add(x.clave));
    document.querySelectorAll(".chk-sel-ent").forEach(c => { c.checked = seleccion.has(c.dataset.clave); });
    actualizarBarra();
  };
  document.getElementById("sel-limpiar").onclick = () => {
    seleccion.clear();
    document.querySelectorAll(".chk-sel-ent").forEach(c => { c.checked = false; });
    actualizarBarra();
  };
  document.getElementById("sel-albaran").onclick = abrirDialogoAlbaran;
  document.getElementById("sel-resumen-alb").onclick = abrirMaterialesUsados;
}
document.addEventListener("change", e => {
  const c = e.target.closest && e.target.closest(".chk-sel-ent");
  if (!c) return;
  if (c.checked) seleccion.add(c.dataset.clave); else seleccion.delete(c.dataset.clave);
  actualizarBarra();
});

// Piezas (componentes y faltantes) de lo seleccionado
function resolverSeleccion() {
  const grupos = agruparPorMc(compsOtActual, otActual);
  const comps = [], faltsEnt = [];
  let nEntregar = 0, nSoloAlb = 0;
  seleccion.forEach(k => {
    if (k.startsWith("mc:")) {
      const g = grupos.find(x => x.mc === k.slice(3));
      if (!g) return;
      aplicarTipoBateria(g);
      const modo = modoSel(g);
      if (!modo) return;
      modo === "entregar" ? nEntregar++ : nSoloAlb++;
      g.casillas.forEach(x => {
        if (x.comp) comps.push({ c: x.comp, entregar: modo === "entregar" });
        else if (x.falt && estadoFalt(x.falt) && modo === "entregar") faltsEnt.push(x.falt);
      });
    } else {
      const c = compsOtActual.find(x => String(x.id) === k.slice(3));
      if (!c) return;
      const modo = modoSelComp(c);
      modo === "entregar" ? nEntregar++ : nSoloAlb++;
      comps.push({ c, entregar: modo === "entregar" });
    }
  });
  return { comps, faltsEnt, nEntregar, nSoloAlb };
}
function cerrarModal(id) { document.getElementById(id)?.remove(); }
function abrirDialogoAlbaran() {
  const r = resolverSeleccion();
  if (!seleccion.size) return;
  const previos = [...new Set(r.comps.map(x => x.c.repo_albaran).filter(Boolean))];
  const mcsSimPend = [...new Set(r.comps.filter(x => x.entregar && x.c.m_control && simsPendientes(x.c.m_control).length).map(x => x.c.m_control))];
  cerrarModal("modal-albaran");
  const m = document.createElement("div");
  m.id = "modal-albaran"; m.className = "modal-resumen";
  m.innerHTML = `<div class="modal-resumen-caja" style="max-width:520px;">
    <div class="modal-resumen-cab"><h3>📄 Entregar con albarán</h3><button type="button" class="modal-x">✕</button></div>
    <p class="modal-sub">${r.nEntregar} para marcar como entregados${r.nSoloAlb ? ` · ${r.nSoloAlb} ya entregados (solo se anota el albarán)` : ""}.${mcsSimPend.length ? `<br>📶 ${mcsSimPend.length} equipos tienen una SIM del cliente guardada sin colocar: ${esc(mcsSimPend.slice(0, 12).join(", "))}${mcsSimPend.length > 12 ? "…" : ""}` : ""}${previos.length ? `<br>⚠️ Algunas piezas ya tienen albarán (${esc(previos.join(", "))}); se sustituirá.` : ""}</p>
    <p><label>Nº de albarán<br><input type="text" id="alb-num" placeholder="Ej. ALB-2026-0123" style="width:100%;"></label></p>
    <p><label>Fecha de entrega<br><input type="date" id="alb-fecha" value="${hoy()}"></label></p>
    <div class="modal-acciones"><button type="button" class="btn-prim" id="alb-guardar">Guardar</button> <button type="button" class="btn-sec modal-cerrar">Cancelar</button></div>
    <p id="alb-msg" class="modal-nota"></p></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", e => { if (e.target === m || e.target.closest(".modal-x, .modal-cerrar")) m.remove(); });
  m.querySelector("#alb-num").focus();
  m.querySelector("#alb-guardar").addEventListener("click", async () => {
    const num = m.querySelector("#alb-num").value.trim();
    const fecha = m.querySelector("#alb-fecha").value || hoy();
    if (!num) { m.querySelector("#alb-msg").textContent = "Escribe el número de albarán."; return; }
    const btn = m.querySelector("#alb-guardar"); btn.disabled = true;
    const msg = m.querySelector("#alb-msg"); msg.textContent = "Guardando…";
    const ids = { alb: [], ent: [], entDev: [] };
    r.comps.forEach(({ c, entregar }) => {
      if (!entregar) ids.alb.push(c.id);
      else if ((c.destino || "").includes("Devolver al cliente")) ids.entDev.push(c.id);
      else ids.ent.push(c.id);
    });
    const lotes = [
      [ids.alb, { repo_albaran: num }],
      [ids.ent, { repo_albaran: num, repo_estado: "Entregado", repo_fecha_entrega: fecha }],
      [ids.entDev, { repo_albaran: num, repo_estado: "Entregado", repo_fecha_entrega: fecha, devuelto: true, devuelto_en: new Date().toISOString() }]
    ];
    let fallo = null;
    for (const [lista, cambios] of lotes) {
      for (let i = 0; i < lista.length && !fallo; i += 60) {
        const { error } = await supabaseClient.from("componentes_retirados").update(cambios).in("id", lista.slice(i, i + 60));
        if (error) fallo = error.message;
      }
    }
    for (let i = 0; i < r.faltsEnt.length && !fallo; i += 60) {
      const { error } = await supabaseClient.from("reposicion_faltantes")
        .update({ entregado: true, fecha_entrega: fecha, albaran: num }).in("id", r.faltsEnt.slice(i, i + 60).map(f => f.id));
      if (error) fallo = error.message;
    }
    if (fallo) { msg.textContent = "No se pudo guardar todo: " + fallo + " (¿corriste el SQL 105?)"; btn.disabled = false; return; }
    seleccion.clear();
    m.remove();
    await recargarOt();
    cargarOts();
  });
}

// =====================================================================
// BATERÍAS: pegar la columna de seriales nuevos y asignarlos por orden
// =====================================================================
async function previsualizarBaterias() {
  const texto = document.getElementById("bat-pegar-texto").value;
  const seriales = texto.split(/[\s,;]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
  const out = document.getElementById("bat-pegar-resultado");
  const vistos = new Set(), dup = new Set();
  seriales.forEach(s => { if (vistos.has(s)) dup.add(s); vistos.add(s); });
  const enUso = new Set(compsOtActual.map(c => String(c.repo_serial_nuevo || "").toUpperCase()).filter(Boolean));
  const yaUsados = [...vistos].filter(s => enUso.has(s));
  const pendientes = ordenBateriasVista.filter(c => !c.repo_serial_nuevo && necesitaCambio(c, estadoCasilla(c)) && estadoCasilla(c) !== "Entregado");
  planPegarBat = [];
  const n = Math.min(seriales.length, pendientes.length);
  for (let i = 0; i < n; i++) planPegarBat.push({ comp: pendientes[i], serial: seriales[i] });
  // Tipo de batería (recargable / no recargable / PKCELL): por modelo en Equipos, o sugerido por lote
  out.innerHTML = "<p>Comprobando tipos de batería…</p>";
  let tipos = { exacto: {}, sugerido: {} };
  try { tipos = await clasificarBateriasAuto(supabaseClient, planPegarBat.map(p => p.serial)); tipos.sugerido = {}; } catch (e) { /* sin tipo: no bloquea */ }
  const tipoElegidoPrev = document.getElementById("bat-pegar-tipo").value;
  const nombreTipo = s => tipoElegidoPrev || (tipos.exacto[s] || tipos.sugerido[s] || "").replace("Batería ", "");
  planPegarBat.forEach(p => { p.tipo = tipoElegidoPrev ? "Batería " + tipoElegidoPrev : (tipos.exacto[p.serial] || ""); p.tipoSeguro = !!p.tipo; });
  const resumenTipos = {};
  planPegarBat.forEach(p => { const k = p.tipo ? p.tipo.replace("Batería ", "") + (p.tipoSeguro ? "" : " (sugerido)") : "Sin tipo"; resumenTipos[k] = (resumenTipos[k] || 0) + 1; });
  const mezcla = Object.keys(resumenTipos).length > 1;
  const avisos = [];
  if (dup.size) avisos.push(`⚠️ Repetidos en lo pegado: ${[...dup].slice(0, 8).join(", ")}${dup.size > 8 ? "…" : ""}`);
  if (yaUsados.length) avisos.push(`⚠️ Ya asignados en esta orden: ${yaUsados.slice(0, 8).join(", ")}${yaUsados.length > 8 ? "…" : ""}`);
  if (seriales.length > pendientes.length) avisos.push(`⚠️ Hay ${seriales.length} seriales y solo ${pendientes.length} baterías pendientes en pantalla: sobran ${seriales.length - pendientes.length} (no se usarán).`);
  if (seriales.length < pendientes.length) avisos.push(`ℹ️ Quedarán ${pendientes.length - seriales.length} baterías sin serial.`);
  const filas = planPegarBat.slice(0, 200).map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.comp.m_control || "Sin MC")}</td><td>${esc(p.comp.serial_retirado || "—")}</td><td><strong>${esc(p.serial)}</strong></td><td>${p.tipo ? esc(nombreTipo(p.serial)) : "—"}</td></tr>`).join("");
  if (planPegarBat.length) avisos.push((mezcla ? "⚠️ Hay tipos mezclados. " : "") + "ℹ️ Tipos detectados: " + Object.entries(resumenTipos).map(([k, v]) => `${v} ${k}`).join(" · "));
  out.innerHTML = `${avisos.map(a => `<p class="modal-nota">${a}</p>`).join("")}
    ${planPegarBat.length ? `<div class="scroll-x-tabla" style="max-height:260px;"><table><thead><tr><th>#</th><th>MC</th><th>Batería retirada</th><th>Serial nuevo</th><th>Tipo</th></tr></thead><tbody>${filas}</tbody></table></div>
      ${planPegarBat.length > 200 ? `<p class="modal-nota">Se muestran las 200 primeras de ${planPegarBat.length}.</p>` : ""}
      <p><button type="button" id="bat-pegar-aplicar">✅ Asignar ${planPegarBat.length} seriales</button></p>` : "<p>No hay nada que asignar.</p>"}`;
  const ap = document.getElementById("bat-pegar-aplicar");
  if (ap) ap.addEventListener("click", aplicarBaterias);
}
async function aplicarBaterias() {
  const cat = document.getElementById("bat-pegar-cat").value;
  const tipoElegido = document.getElementById("bat-pegar-tipo").value;
  const ok = document.getElementById("bat-pegar-ok").checked;
  if (!planPegarBat.length) return;
  if (!confirm(`¿Asignar ${planPegarBat.length} seriales de batería${ok ? " y darles OK (listas para entregar)" : ""}?`)) return;
  const btn = document.getElementById("bat-pegar-aplicar"); btn.disabled = true; btn.textContent = "Guardando…";
  const tareas = planPegarBat.map(p => () => {
    const cambios = { repo_serial_nuevo: p.serial };
    if (cat) cambios.repo_categoria = Number(cat);
    const tipoFinal = tipoElegido || (p.tipoSeguro && p.tipo ? p.tipo.replace("Batería ", "") : "");
    if (tipoFinal) cambios.repo_bateria_tipo = tipoFinal;
    if (ok) cambios.repo_estado = "Listo para entregar";
    return supabaseClient.from("componentes_retirados").update(cambios).eq("id", p.comp.id);
  });
  let fallos = 0, primerError = "";
  for (let i = 0; i < tareas.length; i += 10) {
    const res = await Promise.all(tareas.slice(i, i + 10).map(t => t()));
    res.forEach(r => { if (r.error) { fallos++; primerError = primerError || r.error.message; } });
    btn.textContent = `Guardando… ${Math.min(i + 10, tareas.length)}/${tareas.length}`;
  }
  if (fallos) alert(`${fallos} baterías no se pudieron guardar: ${primerError}`);
  planPegarBat = [];
  document.getElementById("bat-pegar-texto").value = "";
  document.getElementById("bat-pegar-resultado").innerHTML = `<p>✅ Listo${fallos ? ` (con ${fallos} fallos)` : ""}.</p>`;
  await recargarOt();
  cargarOts();
}
document.getElementById("bat-pegar-prev").addEventListener("click", previsualizarBaterias);

// =====================================================================
// MATERIALES USADOS: resumen de lo que se ha repuesto en la orden
// =====================================================================
async function abrirMaterialesUsados(filtro, modo) {
  if (typeof filtro !== "string" || !["todos", "pendientes", "entregados"].includes(filtro)) filtro = "todos";
  const grupos = agruparPorMc(compsOtActual, otActual);
  const lineas = [];
  const listaDe = mc => (equiposCompletos[mc] && equiposCompletos[mc].lista) || "";
  // Misma regla que la pantalla: una pieza por equipo y tipo (si hay dos del mismo tipo, la que no se desechó)
  const mcsContados = new Set();
  const fueraDeListas = new Set();   // equipos con material pero sin lista: no salen en la pantalla, no se cuentan
  // Si la orden no usa listas (ningún equipo ni batería asignado a una), se cuenta toda la orden
  const hayListas = Object.values(equiposCompletos).some(e => e && e.lista) || compsOtActual.some(c => c.repo_lista);
  grupos.forEach(g => {
    aplicarTipoBateria(g);
    const enLista = !hayListas || !!listaDe(g.mc);
    g.casillas.forEach(x => {
      if (!enLista) {
        if ((x.comp && cuentaComoReposicion(x.comp, estadoCasilla(x.comp))) || (x.falt && x.falt.decision === "Se repone desde stock")) fueraDeListas.add(g.mc);
        return;
      }
      if (x.comp) {
        const est = estadoCasilla(x.comp);
        if (!cuentaComoReposicion(x.comp, est)) return;
        mcsContados.add(g.mc);
        lineas.push({ tipo: tipoCanonico(x.comp.tipo_componente || x.tipo), mc: g.mc, lista: listaDe(g.mc), retirado: x.comp.serial_retirado || "", nuevo: x.comp.repo_serial_nuevo || "",
          cat: x.comp.repo_categoria || 0, estado: est, albaran: x.comp.repo_albaran || "", fecha: x.comp.repo_fecha_entrega || "", id: x.comp.id, bt: x.comp.repo_bateria_tipo || "" });
      } else if (x.falt && x.falt.decision === "Se repone desde stock") {
        mcsContados.add(g.mc);
        lineas.push({ tipo: x.tipo, mc: g.mc, lista: listaDe(g.mc), retirado: "(no llegó)", nuevo: x.falt.serial_nuevo || "", cat: 0, estado: estadoFalt(x.falt) || "", albaran: x.falt.albaran || "", fecha: x.falt.fecha_entrega || "" });
      }
    });
  });
  // Baterías sin MC que están en alguna lista
  let nSinMc = 0;
  compsOtActual.filter(c => !c.m_control && tipoCanonico(c.tipo_componente) === "Batería" && c.repo_lista).forEach(c => {
    const est = estadoCasilla(c);
    if (!cuentaComoReposicion(c, est)) return;
    nSinMc++;
    lineas.push({ tipo: "Batería", mc: "Sin MC", lista: c.repo_lista, retirado: c.serial_retirado || "", nuevo: c.repo_serial_nuevo || "",
      cat: c.repo_categoria || 0, estado: est, albaran: c.repo_albaran || "", fecha: c.repo_fecha_entrega || "", id: c.id, bt: c.repo_bateria_tipo || "" });
  });
  // Las baterías se separan por tipo (recargable / no recargable / PKCELL), deducido del serial entregado
  let tiposBat = { exacto: {}, sugerido: {} };
  const serialesBat = lineas.filter(l => l.tipo === "Batería" && l.nuevo).map(l => String(l.nuevo).trim().toUpperCase());
  if (serialesBat.length) { try { tiposBat = await clasificarBateriasAuto(supabaseClient, serialesBat); } catch (e) { /* sin tipo */ } }
  lineas.forEach(l => {
    l.clave = l.tipo;
    if (l.tipo !== "Batería") return;
    const s = String(l.nuevo || "").trim().toUpperCase();
    // Prioridad: tipo guardado en la reposición > modelo en Equipos (por serial)
    const st = l.bt ? "Batería " + l.bt : (s && tiposBat.exacto[s]);
    l.clave = "Batería · " + (st ? st.replace("Batería ", "") : (s ? "Sin tipo" : "Sin serial aún"));
  });
  // Nombres oficiales de los reportes (LB A/B/C/D…), uno por tipo y categoría, para copiar tal cual a los departamentos
  const BASE_OFICIAL = {
    "Cierre Electrónico": "LB A R00 Modulo Cerradura Std.",
    "Lector Electrónico": "LB B R01 Modulo Identificación",
    "Módulo de Control": "LB C R00 Modulo Control",
    "Batería · Recargable": "LB D R00 Modulo Batería Recargable",
    "Batería · No Recargable": "LB D R00 Modulo Batería No Recargable",
    "Batería · PKCELL": "LB D R00 Modulo Batería PKCELL"   // este nombre no figura en el reporte de OT: confirmar
  };
  const nombreMaterial = l => {
    const base = BASE_OFICIAL[l.clave] || (l.clave.startsWith("Batería") ? "Batería (" + l.clave.replace("Batería · ", "") + ")" : l.clave);
    return base + (l.cat === 1 ? " 1ª" : l.cat === 2 ? " 2ª" : " (sin categoría)");
  };
  lineas.forEach(l => { l.nombre = nombreMaterial(l); });
  const todasLineas = lineas.slice();   // sin filtrar: el asignador de tipo de batería trabaja sobre todas
  if (modo === "seriales") { abrirSerialesUsados(todasLineas); return; }
  if (filtro !== "todos") {
    const quedan = lineas.filter(l => (l.estado === "Entregado") === (filtro === "entregados"));
    lineas.length = 0; quedan.forEach(l => lineas.push(l));
  }
  const claveOrden = n => n.startsWith("LB") ? n : "ZZ" + n;
  const tipos = [...new Set(lineas.map(l => l.nombre))].sort((a, b) => claveOrden(a).localeCompare(claveOrden(b)));
  const entregada = l => l.estado === "Entregado";
  const fila = t => {
    const L = lineas.filter(l => l.nombre === t);
    return [t, L.length, L.filter(entregada).length, L.length - L.filter(entregada).length];
  };
  const resumen = tipos.map(fila);
  const tot = resumen.reduce((a, f) => a.map((v, i) => i ? v + f[i] : "TOTAL"), ["TOTAL", 0, 0, 0]);
  const cab = ["Material", "Piezas", "Entregadas", "Pendientes"];
  const albs = {};
  lineas.filter(l => l.albaran).forEach(l => { const a = (albs[l.albaran] = albs[l.albaran] || {}); a[l.nombre] = (a[l.nombre] || 0) + 1; });
  const filasAlb = Object.keys(albs).sort().map(a => [a, ...tipos.map(t => albs[a][t] || 0), Object.values(albs[a]).reduce((x, y) => x + y, 0)]);
  const sinAlb = lineas.filter(l => entregada(l) && !l.albaran).length;
  const cabDet = ["Material", "MC", "Lista", "Retirado", "Nuevo", "Cat.", "Estado", "Albarán", "Fecha entrega"];
  const det = lineas.slice().sort((a, b) => claveOrden(a.nombre).localeCompare(claveOrden(b.nombre)) || a.mc.localeCompare(b.mc))
    .map(l => [l.nombre, l.mc, l.lista, l.retirado, l.nuevo, l.cat || "", l.estado, l.albaran, l.fecha]);
  const tabla = (c, d, extra) => `<div class="scroll-x-tabla" style="max-height:none;"><table class="tabla-resumen-comp"><thead><tr>${c.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${d.map(r => `<tr class="${extra && r[0] === "TOTAL" ? "res-total" : ""}">${r.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const plano = [cab, ...resumen, tot].map(r => r.join("\t")).join("\n") + "\n\n" + [cabDet, ...det].map(r => r.join("\t")).join("\n");
  cerrarModal("modal-materiales");
  const m = document.createElement("div");
  m.id = "modal-materiales"; m.className = "modal-resumen";
  m.innerHTML = `<div class="modal-resumen-caja">
    <div class="modal-resumen-cab"><h3>🔧 Materiales usados en la reposición</h3><button type="button" class="modal-x">✕</button></div>
    <p class="modal-sub">Orden ${esc(otActual)} · toda la orden (no depende del filtro de pantalla) · Mostrar: <select id="mat-filtro"><option value="todos"${filtro === "todos" ? " selected" : ""}>Todos</option><option value="pendientes"${filtro === "pendientes" ? " selected" : ""}>Pendientes</option><option value="entregados"${filtro === "entregados" ? " selected" : ""}>Entregados</option></select> · piezas repuestas en <strong>${mcsContados.size}</strong> equipos con MC${nSinMc ? ` y <strong>${nSinMc}</strong> baterías sin MC` : ""}</p>
    ${lineas.length ? tabla(cab, [...resumen, tot], true) : `<p>${filtro === "todos" ? "Todavía no hay materiales a reponer en esta orden." : "No hay piezas " + filtro + "."}</p>`}
    ${filasAlb.length ? `<h4>📄 Por albarán</h4>${tabla(["Albarán", ...tipos, "Total"], filasAlb)}` : ""}
    ${todasLineas.some(l => l.clave === "Batería · Sin tipo" && l.id) ? `<div class="modal-nota" id="mat-asignar-tipo">🔋 ${todasLineas.filter(l => l.clave === "Batería · Sin tipo" && l.id).length} baterías sin tipo. Asignar a todas: <select id="mat-tipo-sel"><option value="">— elige —</option><option>No Recargable</option><option>Recargable</option><option>PKCELL</option></select> <button type="button" class="btn-prim" id="mat-tipo-btn">Aplicar</button></div>` : ""}
    ${sinAlb ? `<p class="modal-nota">⚠️ ${sinAlb} piezas entregadas todavía sin albarán.</p>` : ""}
    ${lineas.length ? `<details><summary>Ver detalle pieza a pieza (${det.length})</summary>${tabla(cabDet, det)}</details>` : ""}
    <div class="modal-acciones"><button type="button" class="modal-copiar">📋 Copiar (resumen + detalle)</button> <button type="button" class="modal-cerrar btn-sec">Cerrar</button></div></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", e => { if (e.target === m || e.target.closest(".modal-x, .modal-cerrar")) m.remove(); });
  const btnTipo = m.querySelector("#mat-tipo-btn");
  if (btnTipo) btnTipo.addEventListener("click", async () => {
    const tipo = m.querySelector("#mat-tipo-sel").value;
    if (!tipo) { alert("Elige el tipo de batería."); return; }
    const ids = todasLineas.filter(l => l.clave === "Batería · Sin tipo" && l.id).map(l => l.id);
    if (!confirm(`¿Marcar ${ids.length} baterías como ${tipo}?`)) return;
    btnTipo.disabled = true; btnTipo.textContent = "Guardando…";
    for (let i = 0; i < ids.length; i += 60) {
      const { error } = await supabaseClient.from("componentes_retirados").update({ repo_bateria_tipo: tipo }).in("id", ids.slice(i, i + 60));
      if (error) { alert("No se pudo guardar: " + error.message + " (¿corriste el SQL 106?)"); btnTipo.disabled = false; btnTipo.textContent = "Aplicar"; return; }
    }
    await recargarOt();
    abrirMaterialesUsados(filtro);
  });
  const selFiltro = m.querySelector("#mat-filtro");
  if (selFiltro) selFiltro.addEventListener("change", () => abrirMaterialesUsados(selFiltro.value));
  m.querySelector(".modal-copiar").addEventListener("click", async e => {
    try { await navigator.clipboard.writeText(plano); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
  });
}
(function () { const b = document.getElementById("btn-materiales"); if (b) b.addEventListener("click", abrirMaterialesUsados); })();

// ---------- Seriales de todos los componentes usados (ver, copiar y descargar en Excel) ----------
function abrirSerialesUsados(todas) {
  const conSerial = todas.filter(l => String(l.nuevo || "").trim());
  const sinSerial = todas.length - conSerial.length;
  const claveOrden = n => n.startsWith("LB") ? n : "ZZ" + n;
  const filas = conSerial.slice().sort((a, b) => claveOrden(a.nombre).localeCompare(claveOrden(b.nombre)) || String(a.mc).localeCompare(String(b.mc)))
    .map(l => ({ material: l.nombre, mc: l.mc, nuevo: String(l.nuevo).trim(), retirado: l.retirado || "", cat: l.cat === 1 ? "1ª" : l.cat === 2 ? "2ª" : "", estado: l.estado || "", albaran: l.albaran || "", fecha: l.fecha ? String(l.fecha).slice(0, 10) : "", lista: l.lista || "" }));
  const materiales = [...new Set(filas.map(f => f.material))];
  cerrarModal("modal-seriales");
  const m = document.createElement("div");
  m.id = "modal-seriales"; m.className = "modal-resumen";
  m.innerHTML = `<div class="modal-resumen-caja">
    <div class="modal-resumen-cab"><h3>🔢 Seriales usados en la reposición</h3><button type="button" class="modal-x">✕</button></div>
    <p class="modal-sub">Orden ${esc(otActual)} · ${filas.length} piezas con serial nuevo${sinSerial ? ` · ⚠️ ${sinSerial} a reponer todavía sin serial` : ""}</p>
    <div class="materiales-controles" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
      <input type="text" id="ser-texto" placeholder="Buscar serial, MC o albarán…">
      <select id="ser-material"><option value="">Todos los materiales</option>${materiales.map(t => `<option>${esc(t)}</option>`).join("")}</select>
      <select id="ser-estado"><option value="">Todos los estados</option><option value="entregado">Entregados</option><option value="pendiente">No entregados aún</option></select>
      <span id="ser-contador" class="ot-meta"></span>
    </div>
    <div class="scroll-x-tabla" style="max-height:55vh;"><table class="tabla-resumen-comp"><thead><tr><th>Material</th><th>MC</th><th>Serial nuevo</th><th>Serial retirado</th><th>Cat.</th><th>Estado</th><th>Albarán</th><th>Fecha entrega</th></tr></thead><tbody id="ser-cuerpo"></tbody></table></div>
    <div class="modal-acciones"><button type="button" id="ser-copiar">📋 Copiar tabla</button> <button type="button" id="ser-excel" class="btn-primario">📥 Descargar Excel</button> <button type="button" class="modal-cerrar btn-sec">Cerrar</button></div></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", e => { if (e.target === m || e.target.closest(".modal-x, .modal-cerrar")) m.remove(); });
  let vista = filas;
  const pintar = () => {
    const t = m.querySelector("#ser-texto").value.trim().toLowerCase(), mat = m.querySelector("#ser-material").value, est = m.querySelector("#ser-estado").value;
    vista = filas.filter(f => (!mat || f.material === mat) && (!est || (f.estado === "Entregado") === (est === "entregado")) &&
      (!t || [f.nuevo, f.retirado, f.mc, f.albaran].some(x => String(x).toLowerCase().includes(t))));
    m.querySelector("#ser-cuerpo").innerHTML = vista.map(f => `<tr><td>${esc(f.material)}</td><td>${esc(f.mc)}</td><td><strong>${esc(f.nuevo)}</strong></td><td>${esc(f.retirado)}</td><td>${esc(f.cat)}</td><td>${esc(f.estado)}</td><td>${esc(f.albaran)}</td><td>${esc(f.fecha)}</td></tr>`).join("") || '<tr><td colspan="8">Sin resultados.</td></tr>';
    m.querySelector("#ser-contador").textContent = vista.length === filas.length ? `${filas.length} seriales` : `Mostrando ${vista.length} de ${filas.length}`;
  };
  ["#ser-texto", "#ser-material", "#ser-estado"].forEach(id => m.querySelector(id).addEventListener(id === "#ser-texto" ? "input" : "change", pintar));
  pintar();
  const cab = ["Material", "MC", "Serial nuevo", "Serial retirado", "Cat.", "Estado", "Albarán", "Fecha entrega", "Lista"];
  const fila = f => [f.material, f.mc, f.nuevo, f.retirado, f.cat, f.estado, f.albaran, f.fecha, f.lista];
  m.querySelector("#ser-copiar").addEventListener("click", async e => {
    try { await navigator.clipboard.writeText([cab, ...vista.map(fila)].map(r => r.join("\t")).join("\n")); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
  });
  m.querySelector("#ser-excel").addEventListener("click", () => {
    if (typeof XLSX === "undefined") { alert("No se cargó la librería de Excel. Recarga la página."); return; }
    const libro = XLSX.utils.book_new();
    const hoja = XLSX.utils.aoa_to_sheet([cab, ...vista.map(fila)]);
    hoja["!cols"] = [34, 14, 18, 18, 6, 22, 16, 14, 18].map(w => ({ wch: w }));
    XLSX.utils.book_append_sheet(libro, hoja, "Seriales");
    const porMat = {}; vista.forEach(f => { porMat[f.material] = (porMat[f.material] || 0) + 1; });
    const hojaRes = XLSX.utils.aoa_to_sheet([["Material", "Piezas"], ...Object.entries(porMat), ["TOTAL", vista.length]]);
    hojaRes["!cols"] = [{ wch: 40 }, { wch: 10 }];
    XLSX.utils.book_append_sheet(libro, hojaRes, "Resumen");
    XLSX.writeFile(libro, `${otActual}_seriales_usados.xlsx`);
  });
}
(function () { const b = document.getElementById("btn-seriales"); if (b) b.addEventListener("click", () => abrirMaterialesUsados("todos", "seriales")); })();


// =====================================================================
// SIMs del cliente (p. ej. NOS) retiradas en el taller: pasan al MC nuevo o vuelven al mismo equipo
// =====================================================================
const simsPendientes = mc => (simsPorMc[mc] || []).filter(s => s.estado === "Guardada");
function htmlSimsMc(mc) {
  const todas = simsPorMc[mc] || [];
  if (!todas.length) return "";
  const nuevoMc = planPlataforma(mc).nuevoMc || "";
  return todas.map(s => {
    const etiqueta = `${esc(s.operador || "SIM")} ${esc(simCorta(s.iccid))}`;
    if (s.estado === "Guardada") {
      return `<span class="orep-badge orep-reponer" title="SIM del cliente retirada en el taller${s.ubicacion ? " · guardada en " + esc(s.ubicacion) : ""}">📶 ${etiqueta} pendiente</span>` +
        (esManager ? ` <button type="button" class="btn-sim-lista" data-id="${s.id}" data-mc="${esc(mc)}" data-nuevo="${esc(nuevoMc)}">${nuevoMc ? `📶 SIM colocada en ${esc(nuevoMc)}` : "📶 SIM devuelta al equipo"}</button>` : "");
    }
    return `<span class="orep-badge orep-gris">📶 ${etiqueta} · ${esc(s.estado)}${s.mc_destino ? " → " + esc(s.mc_destino) : ""}</span>`;
  }).join(" ");
}
document.addEventListener("click", async e => {
  const btn = e.target.closest(".btn-sim-lista");
  if (!btn) return;
  const nuevo = btn.dataset.nuevo;
  btn.disabled = true;
  const { data: { user } } = await supabaseClient.auth.getUser();
  const { error } = await supabaseClient.from("sims_custodia").update({
    estado: nuevo ? "Pasada a MC nuevo" : "Devuelta al mismo equipo", mc_destino: nuevo || null,
    resuelta_por: user ? user.email : null, resuelta_en: new Date().toISOString() }).eq("id", btn.dataset.id);
  if (error) { alert("No se pudo guardar: " + error.message); btn.disabled = false; return; }
  await recargarOt();
});


// =====================================================================
// SIMs de la reposición: para cada equipo de la orden, qué SIM (guardada en custodia) hay que colocar y en qué MC nuevo
// =====================================================================
function abrirSimsReposicion(filtro) {
  filtro = filtro === true ? "pendientes" : (filtro || "pendientes");
  const grupos = agruparPorMc(compsOtActual, otActual);
  grupos.forEach(g => aplicarTipoBateria(g));
  const filas = [];
  grupos.sort((a, b) => a.mc.localeCompare(b.mc)).forEach(g => {
    if (tipoRep(g.mc) !== "Piezas") return;   // las reposiciones de solo batería / lector / cierre no llevan SIM: solo equipos
    const est = g.estadoMc;
    if (filtro === "pendientes" && est === "Entregado") return;
    if (filtro === "listo" && est !== "Listo para entregar") return;
    if (filtro === "entregado" && est !== "Entregado") return;
    const plan = planPlataforma(g.mc);
    const nuevoMc = (plan && plan.nuevoMc) || "";
    const sims = (simsPorMc[g.mc] || []).slice().sort((x, y) => (x.estado === "Guardada" ? -1 : 1));
    if (!sims.length) { filas.push({ mc: g.mc, nuevo: nuevoMc, equipo: g.estadoMc, iccid: "", op: "", estado: "Sin SIM guardada", donde: "", accion: "" }); return; }
    sims.forEach(s => filas.push({ mc: g.mc, nuevo: nuevoMc, equipo: g.estadoMc, iccid: s.iccid || "", op: s.operador || simOperador(s.iccid) || "", estado: s.estado,
      donde: s.ubicacion || "", accion: s.estado === "Guardada" ? (nuevoMc ? "Colocar en " + nuevoMc : "Pegada al mismo equipo") : (s.mc_destino ? "Colocada en " + s.mc_destino : "Ya devuelta al equipo") }));
  });
  const cab = ["MC retirado", "MC nuevo a entregar", "Estado del equipo", "ICCID", "Operador", "Estado de la SIM", "Dónde queda", "Qué hacer"];
  const datos = filas.map(f => [f.mc, f.nuevo || "—", f.equipo, f.iccid || "—", f.op || "—", f.estado, f.donde || "—", f.accion || "—"]);
  const nCon = filas.filter(f => f.iccid).length, nPend = filas.filter(f => f.estado === "Guardada").length;
  cerrarModal("modal-sims-rep");
  const m = document.createElement("div");
  m.id = "modal-sims-rep"; m.className = "modal-resumen";
  m.innerHTML = `<div class="modal-resumen-caja">
    <div class="modal-resumen-cab"><h3>📶 SIMs de la reposición</h3><button type="button" class="modal-x">✕</button></div>
    <p class="modal-sub">Orden ${esc(otActual)} · ${filas.length} equipos · ${nCon} con SIM guardada · <strong>${nPend}</strong> por colocar</p>
    <label style="display:block;margin:6px 0;">Mostrar: <select id="sims-rep-filtro">
      ${[["pendientes", "Por entregar (todos los que faltan)"], ["listo", "Listos para entregar"], ["entregado", "Entregados"], ["todos", "Todos"]].map(([v, t]) => `<option value="${v}" ${v === filtro ? "selected" : ""}>${t}</option>`).join("")}
    </select></label>
    ${filas.length ? `<div class="scroll-x-tabla" style="max-height:none;"><table class="tabla-resumen-comp"><thead><tr>${cab.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${datos.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "<p>No hay equipos con ese filtro.</p>"}
    <p class="modal-nota">«Sin SIM guardada»: la SIM de ese equipo no se registró (equipo sin cambio de SIM, o aún no guardada en la OT).</p>
    <div class="modal-acciones"><button type="button" class="modal-copiar">📋 Copiar (para Excel)</button> <button type="button" class="modal-cerrar btn-sec">Cerrar</button></div></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", e => { if (e.target === m || e.target.closest(".modal-x, .modal-cerrar")) m.remove(); });
  m.querySelector("#sims-rep-filtro").addEventListener("change", e => abrirSimsReposicion(e.target.value));
  const cp = m.querySelector(".modal-copiar");
  if (cp) cp.addEventListener("click", async () => {
    const texto = [cab, ...datos].map(r => r.join("\t")).join("\n");
    try { await navigator.clipboard.writeText(texto); cp.textContent = "✅ Copiado"; } catch (e) { alert("No se pudo copiar automáticamente."); }
    setTimeout(() => { cp.textContent = "📋 Copiar (para Excel)"; }, 1800);
  });
}
(function () { const b = document.getElementById("btn-sims-rep"); if (b) b.addEventListener("click", () => abrirSimsReposicion("pendientes")); })();

// =====================================================================
// INFORME POR OT PARA JEFATURA: varias OTs de un cliente en un solo Excel
// Qué se repuso, qué queda por reponer sin coste, qué es vandalismo y hay que presupuestar.
// Usa la misma lógica de estados que la pantalla (estadoCasilla, cuentaComoReposicion…) cargando cada OT por turnos.
// =====================================================================
const SIT = {
  REP: "✅ Repuesto al cliente",
  PRE: "💰 En presupuesto",
  VAND: "🔨 A presupuestar (vandalismo / equipo incompleto)",
  POR: "📦 Por reponer (sin coste)",
  AMMI: "🔧 En AMMI (garantía)",
  RECH: "❌ Sin reposición (rechazado / acordado)",
  OK: "👍 Equipo OK, sin cambios",
  REV: "🔍 En revisión / sin clasificar"
};
const SIT_ORDEN = [SIT.REP, SIT.POR, SIT.AMMI, SIT.PRE, SIT.VAND, SIT.RECH, SIT.OK, SIT.REV];

const SE_REPONE = {
  [SIT.REP]: "Sí · ya repuesto",
  [SIT.POR]: "Sí · sin coste (pendiente de entregar)",
  [SIT.AMMI]: "Sí · en AMMI (garantía)",
  [SIT.PRE]: "Solo con presupuesto",
  [SIT.VAND]: "No · hay que presupuestar",
  [SIT.RECH]: "No · rechazado / acordado no reponer",
  [SIT.OK]: "No · pieza OK, sin cambios",
  [SIT.REV]: "Pendiente de revisar"
};
const entregaDe = f => f.estado === "Entregado" ? "Entregado"
  : [SIT.POR, SIT.AMMI, SIT.PRE].includes(f.sit) ? "Pendiente de entregar"
  : f.sit === SIT.VAND ? "A presupuestar"
  : f.sit === SIT.REV ? "Por revisar" : "No se repone";
const ORDEN_TIPO = t => { const i = TIPOS.indexOf(tipoCanonico(t || "")); return i < 0 ? 9 : i; };

function situacionDe(c, est, cambio, pre) {
  if (est === "Entregado" && cambio) return SIT.REP;
  if (pre) return SIT.PRE;
  if (est === "Presupuesto rechazado" || est === "Sin reposición (acordado)") return SIT.RECH;
  if (c.vandalismo || est === "Presupuesto pendiente" || (c.destino === DESTINO_AMMI && c.garantia_cliente === "NO")) return SIT.VAND;
  if (!c.repo_estado && estadoAutomatico(c) === "En revisión") return SIT.REV;
  if (est === "En AMMI (garantía)" || (!c.repo_estado && c.destino === DESTINO_AMMI)) return SIT.AMMI;
  if (cambio) return SIT.POR;
  if (["Listo (sin cambios)", "Entregado", "Reparado recibido"].includes(est)) return SIT.OK;
  return SIT.REV;
}

// Filas de la OT que está cargada ahora mismo (compsOtActual, faltantes, equiposCompletos, presPorComp)
function filasInformeOtActual() {
  const orden = ordenesPorOt[otActual];
  const rep = orden ? codigoOrden(orden.numero) : "";
  const filas = [];
  compsOtActual.forEach(c => {
    const est = estadoCasilla(c), cambio = cuentaComoReposicion(c, est), pre = presPorComp[String(c.id)] || null;
    const eq = c.m_control && equiposCompletos[c.m_control];
    filas.push({
      ot: otActual, rep, mc: c.m_control || "Sin MC", cliente: c.cliente || clienteOtActual || "", entregaEq: (c.m_control && fechasEntrega[c.m_control]) ? String(fechasEntrega[c.m_control]).slice(0, 10) : "",
      tipo: tipoCanonico(c.tipo_componente || ""), retirado: c.serial_retirado || "",
      sit: situacionDe(c, est, cambio, pre), estado: est,
      pre: pre ? `PRE-${String(pre.numero).padStart(3, "0")}${pre.oferta ? " (" + pre.oferta + ")" : ""}: ${pre.aprobada === true ? "aprobada" : pre.aprobada === false ? "rechazada" : "pendiente de respuesta"} · ${pre.estado}` : "",
      nuevo: c.repo_serial_nuevo || "", cat: c.repo_categoria ? c.repo_categoria + "ª" : "", albaran: c.repo_albaran || "",
      fecha: c.repo_fecha_entrega ? String(c.repo_fecha_entrega).slice(0, 10) : "", lista: (eq && eq.lista) || c.repo_lista || "",
      vand: c.vandalismo ? "Sí" : "", garantia: c.garantia_cliente || "", destino: (c.destino || "").replace(/^[✓❌🚨]\s*/u, ""),
      completo: eq && eq.cambio_completo ? "Sí" : "", nota: [c.repo_nota, eq && eq.nota].filter(Boolean).join(" · ")
    });
  });
  // Piezas que no llegaron a revisión pero se acordó reponer desde stock
  faltantes.filter(f => f.id_ot === otActual && f.decision).forEach(f => {
    const est = estadoFalt(f);
    const sit = est === "Entregado" ? SIT.REP : est === "Sin reposición (acordado)" ? SIT.RECH : SIT.POR;
    filas.push({ ot: otActual, rep, mc: f.m_control, cliente: clienteOtActual || "", entregaEq: fechasEntrega[f.m_control] ? String(fechasEntrega[f.m_control]).slice(0, 10) : "", tipo: f.tipo_componente, retirado: "(no llegó)", sit, estado: est || "", pre: "",
      nuevo: f.serial_nuevo || "", cat: "", albaran: f.albaran || "", fecha: f.fecha_entrega ? String(f.fecha_entrega).slice(0, 10) : "",
      lista: (equiposCompletos[f.m_control] && equiposCompletos[f.m_control].lista) || "", vand: "", garantia: "", destino: "Pieza que no llegó: " + f.decision,
      completo: "", nota: f.nota || "" });
  });
  // Piezas que no llegaron y no tienen decisión: por regla, el equipo se presupuesta
  agruparPorMc(compsOtActual, otActual).forEach(m => {
    aplicarTipoBateria(m);
    m.casillas.filter(x => !x.comp && x.reglaPres).forEach(x => {
      filas.push({ ot: otActual, rep, mc: m.mc, cliente: clienteOtActual || "", entregaEq: fechasEntrega[m.mc] ? String(fechasEntrega[m.mc]).slice(0, 10) : "", tipo: x.tipo, retirado: "(no llegó)",
        sit: SIT.VAND, estado: "Presupuesto pendiente", pre: "", nuevo: "", cat: "", albaran: "", fecha: "", lista: (equiposCompletos[m.mc] && equiposCompletos[m.mc].lista) || "",
        vand: "", garantia: "", destino: "Pieza que no llegó (" + x.reglaPres + "): el equipo pierde la garantía y se presupuesta", completo: "", nota: "" });
    });
  });
  return filas.sort((a, b) => String(a.mc).localeCompare(b.mc) || ORDEN_TIPO(a.tipo) - ORDEN_TIPO(b.tipo));
}

const fmtF = f => f ? new Date(String(f).slice(0, 10) + "T00:00:00").toLocaleDateString("es-ES") : "";
const limpiarDestino = d => (d || "Sin destino").replace(/^[✓❌🚨]\s*/u, "");

// Un bloque por equipo, tal como se ve en la pantalla de la orden: cabecera + 4 componentes
function bloquesInformeOtActual() {
  const mcs = agruparPorMc(compsOtActual, otActual);
  mcs.forEach(aplicarTipoBateria);
  const bloques = mcs.map(m => {
    const eqc = equiposCompletos[m.mc] || {};
    const aCambiar = m.casillas.map(x => {
      if (x.comp) return necesitaCambio(x.comp, estadoCasilla(x.comp)) ? (x.comp.tipo_componente || x.tipo) : null;
      return x.falt && x.falt.decision === "Se repone desde stock" ? x.tipo : null;
    }).filter(Boolean);
    const otsOrigen = [...new Set(m.casillas.map(x => x.comp && x.comp.id_ot).filter(Boolean))].sort();
    const fr = fraccionesEq[m.mc];
    const cab = [m.mc, otsOrigen.length ? "OT " + otsOrigen.join(" · ") : "", m.estadoMc, m.cliente || "", "Fracción: " + (fr || "sin dato"),
      m.faltan.length ? "faltan: " + m.faltan.join(", ") : "", eqc.lista ? "Lista: " + eqc.lista : "",
      "Entrega: " + (fechasEntrega[m.mc] ? fmtF(fechasEntrega[m.mc]) : "sin fecha"), fechasFactura[m.mc] ? "Factura: " + fmtF(fechasFactura[m.mc]) : ""].filter(Boolean).join("  ·  ");
    const sub = [eqc.cambio_completo ? "🔄 Se cambia el equipo completo" : "", aCambiar.length ? "Cambiar: " + aCambiar.join(", ") : "Nada que cambiar", eqc.nota ? "Nota: " + eqc.nota : ""].filter(Boolean).join("  ·  ");
    const filas = m.casillas.map(x => {
      if (!x.comp) {
        const estF = estadoFalt(x.falt) || (x.reglaPres ? "Presupuesto pendiente · " + x.reglaPres : null);
        return { tipo: x.tipo, retirado: "—", destino: "No llegó", estado: estF || "Falta — aclarar con el cliente", clase: estF ? claseEstado(estF.split(" · ")[0]) : "orep-falta",
          ajuste: (x.falt && x.falt.decision) || "Pendiente de aclarar", nuevo: (x.falt && x.falt.serial_nuevo) || "", cat: "" };
      }
      const c = x.comp, est = estadoCasilla(c), nota = notaCasilla(c);
      return { tipo: (c.tipo_componente || x.tipo) + (c.orden_reposicion_ot ? " (desde " + c.id_ot + ")" : ""), retirado: c.serial_retirado || "—",
        destino: limpiarDestino(c.destino) + (nota ? "\n" + nota : ""), estado: etiquetaEstado(c, est), clase: claseEstado(est),
        ajuste: c.repo_estado ? nombreEstado(c.repo_estado) : "Automático", nuevo: c.repo_serial_nuevo || "", cat: c.repo_categoria ? c.repo_categoria + "ª categoría" : "" };
    });
    return { mc: m.mc, cab, sub, filas };
  });
  // Baterías sin MC identificado (solo las que están en alguna lista)
  compsOtActual.filter(c => !c.m_control && tipoCanonico(c.tipo_componente) === "Batería" && c.repo_lista).forEach(c => {
    const est = estadoCasilla(c);
    bloques.push({ mc: "Sin MC", cab: `Sin MC  ·  🔋 Solo batería  ·  ${c.cliente || ""}  ·  Lista: ${c.repo_lista}`, sub: "",
      filas: [{ tipo: c.tipo_componente || "Batería", retirado: c.serial_retirado || "—", destino: limpiarDestino(c.destino), estado: etiquetaEstado(c, est), clase: claseEstado(est),
        ajuste: c.repo_estado ? nombreEstado(c.repo_estado) : "Automático", nuevo: c.repo_serial_nuevo || "", cat: c.repo_categoria ? c.repo_categoria + "ª categoría" : "" }] });
  });
  return bloques;
}

let datosInforme = null;   // { filas, ots, bloques }

async function generarInforme(ots, estadoEl) {
  const antes = otActual;
  const filas = [], bloques = {};
  try {
    for (let i = 0; i < ots.length; i++) {
      estadoEl.textContent = `Cargando ${ots[i]} (${i + 1}/${ots.length})…`;
      otActual = ots[i];
      await recargarOt();
      filas.push(...filasInformeOtActual());
      bloques[ots[i]] = bloquesInformeOtActual();
    }
  } finally {
    otActual = antes;
    if (antes) { try { await recargarOt(); } catch (e) { console.error(e); } }
  }
  datosInforme = { filas, ots, bloques };
  return datosInforme;
}

function resumenInforme(d) {
  const cab = ["OT", "Orden", ...SIT_ORDEN, "Total"];
  const filas = d.ots.map(ot => {
    const delOt = d.filas.filter(f => f.ot === ot);
    return [ot, (delOt[0] && delOt[0].rep) || "", ...SIT_ORDEN.map(s => delOt.filter(f => f.sit === s).length), delOt.length];
  });
  const tot = ["TOTAL", "", ...SIT_ORDEN.map((s, i) => filas.reduce((a, f) => a + f[2 + i], 0)), filas.reduce((a, f) => a + f[2 + SIT_ORDEN.length], 0)];
  return { cab, filas: [...filas, tot] };
}

async function excelInforme(d, cliente) {
  if (typeof ExcelJS === "undefined") { alert("No se cargó la librería de Excel. Recarga la página."); return; }
  const wb = new ExcelJS.Workbook();
  const COLOR = { "orep-info": "FFD9E8F7", "orep-ok": "FFDFF3E4", "orep-reponer": "FFFFC77A", "orep-falta": "FFFBD5D1", "orep-proc": "FFFFF1D6", "orep-gris": "FFECECEC" };
  const relleno = argb => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
  const borde = { top: { style: "thin", color: { argb: "FFD0D7D2" } }, bottom: { style: "thin", color: { argb: "FFD0D7D2" } }, left: { style: "thin", color: { argb: "FFD0D7D2" } }, right: { style: "thin", color: { argb: "FFD0D7D2" } } };
  const hoy = new Date().toLocaleDateString("es-ES");

  // ---- Resumen
  const r = resumenInforme(d);
  const sigla = t => ({ "Módulo de Control": "MC", "Lector Electrónico": "LE", "Cierre Electrónico": "CE", "Batería": "BA" }[t] || t);
  const wsR = wb.addWorksheet("Resumen");
  wsR.addRow([`INFORME DE REPOSICIONES — ${cliente || ""}`]).font = { bold: true, size: 14 };
  wsR.addRow([`OTs: ${d.ots.join(", ")}  ·  generado el ${hoy}`]);
  wsR.addRow([]);
  wsR.addRow(["Piezas por OT y situación"]).font = { bold: true };
  const cabR = wsR.addRow(r.cab); cabR.font = { bold: true, color: { argb: "FFFFFFFF" } }; cabR.eachCell(c => { c.fill = relleno("FF2E7D32"); c.alignment = { wrapText: true, vertical: "middle" }; });
  r.filas.forEach((f, i) => { const fila = wsR.addRow(f); if (i === r.filas.length - 1) fila.font = { bold: true }; });
  wsR.addRow([]);
  wsR.addRow(["Totales por situación y componente"]).font = { bold: true };
  wsR.addRow(["Situación", "Piezas", "Detalle"]).font = { bold: true };
  SIT_ORDEN.forEach(sit => {
    const L = d.filas.filter(f => f.sit === sit), c = {};
    L.forEach(f => { c[sigla(f.tipo)] = (c[sigla(f.tipo)] || 0) + 1; });
    wsR.addRow([sit, L.length, Object.entries(c).map(([k, v]) => `${v} ${k}`).join(" · ") || "—"]);
  });
  wsR.addRow([]);
  wsR.addRow(["Significado"]).font = { bold: true };
  [[SIT.REP, "Pieza cambiada y ya entregada al cliente (con su serial nuevo)."], [SIT.POR, "Se puede reponer sin coste y todavía no se ha entregado."], [SIT.AMMI, "Enviada a AMMI en garantía."],
   [SIT.PRE, "Está en una orden de presupuesto (se indica cuál y en qué estado)."], [SIT.VAND, "Equipo con vandalismo o incompleto (pierde la garantía) y aún sin presupuesto: hay que añadirlo."],
   [SIT.RECH, "El cliente rechazó el presupuesto o se acordó no reponerla."], [SIT.OK, "Pieza correcta, devuelta sin cambios."]].forEach(x => wsR.addRow(x));
  wsR.getColumn(1).width = 44; wsR.getColumn(2).width = 12; for (let k = 3; k <= 3 + SIT_ORDEN.length; k++) wsR.getColumn(k).width = 18;

  // ---- Una hoja por OT, con el mismo diseño que la pantalla de la orden
  const ANCHOS = [26, 20, 46, 34, 24, 22, 18];
  d.ots.forEach(ot => {
    const ws = wb.addWorksheet(ot.slice(0, 31));
    ANCHOS.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    const orden = (d.filas.find(f => f.ot === ot) || {}).rep || "";
    ws.addRow([`${orden} — ${ot} — ${cliente || ""}`]).font = { bold: true, size: 14 };
    ws.addRow([`${(d.bloques[ot] || []).length} equipos  ·  generado el ${hoy}`]);
    ws.addRow([]);
    (d.bloques[ot] || []).forEach(b => {
      const filaCab = ws.addRow([b.cab]);
      ws.mergeCells(filaCab.number, 1, filaCab.number, 7);
      filaCab.font = { bold: true, size: 12 }; filaCab.getCell(1).fill = relleno("FFE6F2EA"); filaCab.getCell(1).alignment = { vertical: "middle", wrapText: true }; filaCab.height = 22;
      if (b.sub) {
        const fs = ws.addRow([b.sub]); ws.mergeCells(fs.number, 1, fs.number, 7);
        fs.getCell(1).fill = relleno("FFF4F8F2"); fs.getCell(1).font = { italic: true };
      }
      const th = ws.addRow(["Componente", "Serial retirado", "Destino", "Estado", "Ajuste manual", "Serial a entregar", "Categoría"]);
      th.font = { bold: true }; th.eachCell(c => { c.border = borde; c.fill = relleno("FFF1F3F1"); });
      b.filas.forEach(x => {
        const fr = ws.addRow([x.tipo, x.retirado, x.destino, x.estado, x.ajuste, x.nuevo, x.cat]);
        fr.eachCell(c => { c.border = borde; c.alignment = { vertical: "middle", wrapText: true }; });
        fr.getCell(4).fill = relleno(COLOR[x.clase] || "FFECECEC"); fr.getCell(4).font = { bold: true };
        fr.getCell(6).font = { bold: true };
        fr.height = x.destino.includes("\n") ? 32 : 20;
      });
      ws.addRow([]);
    });
  });

  // ---- Datos planos (todas las OTs), filtrables
  const COL = ["OT", "Orden", "MC", "Entrega del equipo", "Componente", "Serial retirado", "¿Se repone?", "Entrega", "Serial a entregar", "Cat.", "Albarán", "Fecha reposición", "Estado en reposición", "Presupuesto", "Lista", "Equipo completo", "Vandalismo", "Garantía", "Destino (revisión)", "Notas"];
  const fila = f => [f.ot, f.rep, f.mc, f.entregaEq, f.tipo, f.retirado, SE_REPONE[f.sit] || f.sit, entregaDe(f), f.nuevo, f.cat, f.albaran, f.fecha, f.estado, f.pre, f.lista, f.completo, f.vand, f.garantia, f.destino, f.nota];
  const anchos = [10, 9, 13, 12, 20, 16, 36, 20, 16, 5, 14, 12, 22, 40, 18, 9, 10, 9, 36, 40];
  const hojaPlana = (nombre, filasH) => {
    const ws = wb.addWorksheet(nombre);
    const th = ws.addRow(COL); th.font = { bold: true, color: { argb: "FFFFFFFF" } }; th.eachCell(c => { c.fill = relleno("FF2E7D32"); c.alignment = { wrapText: true, vertical: "middle" }; });
    filasH.forEach(f => ws.addRow(fila(f)));
    anchos.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COL.length } };
  };
  hojaPlana("Datos (filtrable)", d.filas);
  hojaPlana("A presupuestar", d.filas.filter(f => f.sit === SIT.VAND || f.sit === SIT.PRE));

  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  a.download = `Informe_${String(cliente || "cliente").replace(/[^A-Za-z0-9]+/g, "_")}_${d.ots.join("_")}.xlsx`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function abrirInformeOts() {
  if (typeof ExcelJS === "undefined") { alert("No se cargó la librería de Excel. Recarga la página."); return; }
  const conOrden = otsManuales.filter(o => ordenesPorOt[o.id_ot]);
  const clientes = [...new Set(conOrden.map(o => o.cliente || "—"))].sort();
  cerrarModal("modal-informe");
  const m = document.createElement("div");
  m.id = "modal-informe"; m.className = "modal-resumen";
  m.innerHTML = `<div class="modal-resumen-caja">
    <div class="modal-resumen-cab"><h3>📑 Informe por OT</h3><button type="button" class="modal-x">✕</button></div>
    <p class="modal-sub">Elige el cliente y las OTs que quieres juntar. Se genera un Excel con: resumen, lo que hay que presupuestar, lo que se puede reponer sin coste, lo ya repuesto y una hoja por OT.</p>
    <div class="materiales-controles" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
      <select id="inf-cliente"><option value="">— Cliente —</option>${clientes.map(c => `<option>${esc(c)}</option>`).join("")}</select>
    </div>
    <div id="inf-ots" style="margin:10px 0;display:flex;flex-wrap:wrap;gap:8px 18px;"></div>
    <div id="inf-resultado"></div>
    <p id="inf-estado" class="ot-meta"></p>
    <div class="modal-acciones"><button type="button" id="inf-generar" class="modal-copiar">Generar informe</button> <button type="button" id="inf-descargar" class="modal-copiar" hidden>📥 Descargar Excel</button> <button type="button" class="modal-cerrar btn-sec">Cerrar</button></div></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", e => { if (e.target === m || e.target.closest(".modal-x, .modal-cerrar")) m.remove(); });
  const selCli = m.querySelector("#inf-cliente");
  selCli.addEventListener("change", () => {
    const lista = conOrden.filter(o => (o.cliente || "—") === selCli.value).sort((a, b) => ordenesPorOt[a.id_ot].numero - ordenesPorOt[b.id_ot].numero);
    m.querySelector("#inf-ots").innerHTML = lista.map(o => `<label style="display:flex;gap:6px;align-items:center;margin:0;"><input type="checkbox" class="inf-ot" value="${esc(o.id_ot)}" checked> <strong>${esc(o.id_ot)}</strong> <small>${codigoOrden(ordenesPorOt[o.id_ot].numero)}</small></label>`).join("") || "<em>Sin OTs con orden.</em>";
  });
  m.querySelector("#inf-generar").addEventListener("click", async e => {
    const ots = [...m.querySelectorAll(".inf-ot:checked")].map(x => x.value);
    if (!ots.length) { alert("Marca al menos una OT."); return; }
    const estado = m.querySelector("#inf-estado"), btn = e.target;
    btn.disabled = true;
    try {
      const d = await generarInforme(ots, estado);
      const r = resumenInforme(d);
      m.querySelector("#inf-resultado").innerHTML = `<div class="scroll-x-tabla" style="max-height:none;"><table class="tabla-resumen-comp"><thead><tr>${r.cab.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${r.filas.map((f, i) => `<tr class="${i === r.filas.length - 1 ? "res-total" : ""}">${f.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      estado.textContent = `${d.filas.length} piezas en ${ots.length} OTs. Revisa el resumen y descarga el Excel.`;
      const dl = m.querySelector("#inf-descargar"); dl.hidden = false;
      dl.onclick = () => excelInforme(d, selCli.value);
    } catch (err) { console.error(err); estado.textContent = "Error: " + (err.message || err); }
    btn.disabled = false;
  });
}
(function () { const b = document.getElementById("btn-informe-ots"); if (b) b.addEventListener("click", abrirInformeOts); })();

// Descarga directa del informe de la orden abierta (cada equipo con sus piezas, seriales y qué se repone)
(function () {
  const b = document.getElementById("btn-informe-orden");
  if (!b) return;
  b.addEventListener("click", async () => {
    if (typeof ExcelJS === "undefined") { alert("No se cargó la librería de Excel. Recarga la página."); return; }
    if (!otActual) return;
    const txt = b.textContent; b.disabled = true; b.textContent = "Generando…";
    try {
      const d = await generarInforme([otActual], { set textContent(v) { b.textContent = v; } });
      await excelInforme(d, clienteOtActual);
    } catch (e) { console.error(e); alert("No se pudo generar el informe: " + (e.message || e)); }
    b.disabled = false; b.textContent = txt;
  });
})();
