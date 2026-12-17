// =========================================================================
// PÁGINA DE CONTENEDORES (manager)
// Lista y detalle de contenedores por ESTANCIAS: qué MC ha estado en cada
// contenedor y entre qué fechas, visitas durante cada estancia, número y nota.
// Usa contenedores-core.js y las tablas contenedor_estancia (SQL 97) y
// contenedores (SQL 95).
// =========================================================================

function esc(t) {
  return String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const fmtFecha = f => f ? new Date(f).toLocaleDateString("es-ES") : "—";

let filasEst = [];         // contenedor_estancia completo
let datosCont = {};        // contenedor_id -> {numero, nota}
let contenedorAbierto = null;

async function traerTodo(tabla, columnas, orden) {
  let todas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabaseClient.from(tabla).select(columnas).order(orden).range(desde, desde + 999);
    if (error) throw error;
    todas = todas.concat(data || []);
    if (!data || data.length < 1000) break;
  }
  return todas;
}

async function cargar() {
  const tbody = document.getElementById("tbody-cont");
  try {
    filasEst = await traerTodo("contenedor_estancia", "*", "id");
    datosCont = {};
    try { (await traerTodo("contenedores", "*", "contenedor_id")).forEach(r => { datosCont[r.contenedor_id] = r; }); } catch (e) { console.warn("Sin tabla contenedores (SQL 95)", e.message); }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6">Error: ${esc(err.message)} (¿Corriste el SQL 97?)</td></tr>`;
    return;
  }
  await pintarLista();
  cargarPendientes();
  cargarPropuestas();
}

let pagina = 1;
const POR_PAGINA = 100;
let ultimaBusqueda = "";
let modoCont = "cambios";      // "cambios" | "todos" (solo cuando hay un cliente elegido)
const equiposDeCliente = {};   // CLIENTE -> [{m_control, cliente}]

async function cargarEquiposDeCliente(cli) {
  if (equiposDeCliente[cli]) return equiposDeCliente[cli];
  let todas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabaseClient.from("equipos").select("m_control, cliente").ilike("cliente", cli).order("m_control").range(desde, desde + 999);
    if (error) throw error;
    todas = todas.concat(data || []);
    if (!data || data.length < 1000) break;
  }
  equiposDeCliente[cli] = todas;
  return todas;
}

// Chips de clientes con contador (un contenedor con varios clientes cuenta en cada uno)
function pintarChips(idsBase, g) {
  const sel = document.getElementById("sel-cliente");
  const actual = document.getElementById("filtro-cliente").value;
  const cuentas = {};
  idsBase.forEach(id => { new Set(clientesDe(g, id).map(c => c.toUpperCase())).forEach(c => { cuentas[c] = (cuentas[c] || 0) + 1; }); });
  sel.innerHTML = `<option value="">Todos los clientes (${idsBase.length})</option>` +
    Object.keys(cuentas).sort((x, y) => x.localeCompare(y)).map(c => `<option value="${esc(c)}">${esc(c)} (${cuentas[c]})</option>`).join("");
  sel.value = Object.prototype.hasOwnProperty.call(cuentas, actual) ? actual : "";
}
document.getElementById("sel-cliente").addEventListener("change", e => {
  document.getElementById("filtro-cliente").value = e.target.value;
  modoCont = "cambios"; pagina = 1; pintarLista();
});

// Filtro por tarjetas: "" (ninguno) | todos | conNumero | variosMC | mixtos | sinNumero
let filtroTipo = "";
const FILTROS_TIPO = {
  todos: () => true,
  conNumero: (id, g) => !!(datosCont[id] && datosCont[id].numero),
  sinNumero: (id, g) => !(datosCont[id] && datosCont[id].numero),
  variosMC: (id, g) => mcsDe(g, id).length > 1,
  mixtos: (id, g) => distintosClientes(clientesDe(g, id))
};
function pintarTarjetas(ids, g) {
  const n = k => ids.filter(id => FILTROS_TIPO[k](id, g)).length;
  const T = [["todos", "Todos", ids.length], ["conNumero", "Con número", n("conNumero")], ["sinNumero", "Sin número", n("sinNumero")], ["variosMC", "Con varios MC", n("variosMC")], ["mixtos", "Clientes mezclados (revisar)", n("mixtos")]];
  const cont = document.getElementById("tarjetas-cont");
  cont.innerHTML = T.map(([k, txt, c]) => `<button type="button" class="tarjeta-filtro${filtroTipo === k ? " activo" : ""}${k === "mixtos" && c ? " aviso" : ""}" data-k="${k}"><strong>${c}</strong><span>${txt}</span></button>`).join("");
  cont.querySelectorAll(".tarjeta-filtro").forEach(b => b.onclick = () => { filtroTipo = filtroTipo === b.dataset.k ? "" : b.dataset.k; pagina = 1; pintarLista(); });
}

// Pestañas
document.querySelectorAll(".tab-cont").forEach(b => b.addEventListener("click", () => {
  document.querySelectorAll(".tab-cont").forEach(x => x.classList.toggle("activo", x === b));
  ["consulta", "prop", "pend"].forEach(t => { document.getElementById("tab-" + t).hidden = t !== b.dataset.tab; });
}));
function marcarContador(id, n) { const el = document.getElementById(id); if (!el) return; el.textContent = n ? n : "0"; el.classList.toggle("hay", n > 0); }

function gruposPorId() {
  const g = {};
  filasEst.forEach(r => { (g[r.contenedor_id] = g[r.contenedor_id] || []).push(r); });
  Object.keys(g).forEach(id => g[id].sort(ordenEstancias));
  Object.keys(datosCont).forEach(id => { if (datosCont[id].numero && !g[id]) g[id] = []; });
  return g;
}
const mcsDe = (g, id) => [...new Set((g[id] || []).map(r => r.m_control))].concat((g[id] || []).length ? [] : [id]);
const clienteEq = {};   // MC sin estancias -> cliente (según la tabla equipos)
const clientesDe = (g, id) => {
  const l = [...new Set((g[id] || []).map(r => (r.cliente || "").trim()).filter(Boolean))];
  return l.length ? l : (clienteEq[id] ? [clienteEq[id]] : []);
};
// Contenedores sin estancias (p. ej. solo tienen número): el cliente se toma de la ficha del equipo (tabla equipos)
const clienteConsultado = new Set();
async function completarClientes(g) {
  const faltan = Object.keys(g).filter(id => !(g[id] || []).length && !clienteEq[id] && !clienteConsultado.has(id));
  for (let i = 0; i < faltan.length; i += 100) {
    const trozo = faltan.slice(i, i + 100);
    const { data, error } = await supabaseClient.from("equipos").select("m_control, cliente").in("m_control", trozo);
    if (error) { console.warn("No se pudo leer el cliente de los equipos:", error.message); return; }
    (data || []).forEach(e => { if ((e.cliente || "").trim()) clienteEq[e.m_control] = e.cliente.trim(); });
    trozo.forEach(id => clienteConsultado.add(id));
  }
}
const distintosClientes = lista => new Set(lista.map(c => c.toLowerCase())).size > 1;

async function pintarLista(textoBusqueda) {
  const tbody = document.getElementById("tbody-cont");
  if (textoBusqueda !== undefined) ultimaBusqueda = textoBusqueda;
  const q = (ultimaBusqueda || "").trim().toUpperCase();
  const g = gruposPorId();
  await completarClientes(g);
  let ids = Object.keys(g).filter(id => mcsDe(g, id).length > 1 || (datosCont[id] && datosCont[id].numero));
  if (q) ids = ids.filter(id => id.toUpperCase().includes(q) || String((datosCont[id] || {}).numero || "").toUpperCase() === q || mcsDe(g, id).some(m => m.toUpperCase().includes(q))
    || g[id].some(r => String(r.id_ot_entrada || "").toUpperCase().includes(q) || String(r.id_ot_salida || "").toUpperCase().includes(q)));
  pintarChips(ids, g);
  let cli = document.getElementById("filtro-cliente").value;
  if (cli && !ids.some(id => clientesDe(g, id).some(c => c.toUpperCase() === cli))) { cli = ""; document.getElementById("filtro-cliente").value = ""; pintarChips(ids, g); }
  const barra = document.getElementById("modo-cont");
  barra.hidden = !cli;
  if (cli) {
    barra.querySelectorAll("button").forEach(b => b.classList.toggle("activo", b.dataset.modo === modoCont));
    if (modoCont === "todos") {
      try {
        const eqs = await cargarEquiposDeCliente(cli);
        eqs.forEach(e => { if (!g[e.m_control]) { g[e.m_control] = []; clienteEq[e.m_control] = (e.cliente || "").trim(); } });
      } catch (err) { tbody.innerHTML = `<tr><td colspan="6">Error: ${esc(err.message)}</td></tr>`; return; }
      ids = Object.keys(g).filter(id => clientesDe(g, id).some(c => c.toUpperCase() === cli));
      if (q) ids = ids.filter(id => id.toUpperCase().includes(q) || String((datosCont[id] || {}).numero || "").toUpperCase() === q || mcsDe(g, id).some(m => m.toUpperCase().includes(q))
        || g[id].some(r => String(r.id_ot_entrada || "").toUpperCase().includes(q) || String(r.id_ot_salida || "").toUpperCase().includes(q)));
    } else ids = ids.filter(id => clientesDe(g, id).some(c => c.toUpperCase() === cli));
  }
  // tarjetas-resumen (cuentan lo que hay con la búsqueda y el cliente elegidos) y filtro de la tarjeta activa
  pintarTarjetas(ids, g);
  const hayFiltro = !!(q || cli || filtroTipo);
  document.getElementById("zona-tabla").hidden = !hayFiltro;
  document.getElementById("pista-cont").hidden = hayFiltro;
  if (!hayFiltro) return;
  if (filtroTipo) ids = ids.filter(id => FILTROS_TIPO[filtroTipo](id, g));
  ids.sort((a, b) => a.localeCompare(b));
  const pager = document.getElementById("pager-cont");
  if (!ids.length) {
    pager.innerHTML = "";
    tbody.innerHTML = `<tr><td colspan="6">${q || cli || filtroTipo ? "Ningún contenedor coincide." : "Todavía no hay contenedores con varios MC. Corre el SQL 97 o se irán creando al cambiar MC en Ruta."}</td></tr>`;
    return;
  }
  const total = ids.length;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  if (pagina > paginas) pagina = paginas;
  if (pagina < 1) pagina = 1;
  ids = ids.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);
  const info = { estancias: g, miembros: Object.fromEntries(ids.map(id => [id, mcsDe(g, id)])) };
  const visitas = await visitasDeContenedores(supabaseClient, info, ids);
  pager.innerHTML = paginas > 1
    ? `<button type="button" id="pg-ant" ${pagina <= 1 ? "disabled" : ""}>← Anterior</button><span>Página ${pagina} de ${paginas} · ${total} contenedores</span><button type="button" id="pg-sig" ${pagina >= paginas ? "disabled" : ""}>Siguiente →</button>`
    : `<span>${total} contenedor${total === 1 ? "" : "es"}</span>`;
  const ant = document.getElementById("pg-ant"), sig = document.getElementById("pg-sig");
  if (ant) ant.onclick = () => { pagina--; pintarLista(); };
  if (sig) sig.onclick = () => { pagina++; pintarLista(); };
  tbody.innerHTML = ids.map(id => {
    const ult = (visitas[id] || [])[0];
    const cls = clientesDe(g, id);
    const ultCambio = [...g[id]].filter(r => r.desde).sort((a, b) => (a.desde < b.desde ? 1 : -1))[0];
    return `<tr class="orep-fila" data-id="${esc(id)}">
      <td><strong>${esc((datosCont[id] || {}).numero || "—")}</strong></td>
      <td>${distintosClientes(cls) ? "⚠️ " : ""}${esc(cls.join(" / ") || "—")}</td>
      <td>${esc(id)}</td>
      <td>${esc(mcsDe(g, id).join(" → "))}</td>
      <td>${ultCambio ? fmtFecha(ultCambio.desde) + (ultCambio.id_ot_entrada ? " (" + esc(ultCambio.id_ot_entrada) + ")" : "") : "—"}</td>
      <td>${ult ? fmtFecha(ult.fecha) + " (" + esc(ult.id_ot) + ")" : "—"}</td></tr>`;
  }).join("");
  tbody.querySelectorAll(".orep-fila").forEach(tr => tr.addEventListener("click", () => abrirContenedor(tr.dataset.id)));
}

// Buscar: por MC (aunque no esté enlazado) o por número de contenedor
document.getElementById("buscar-btn").addEventListener("click", buscar);
document.getElementById("buscar-cont").addEventListener("keydown", e => { if (e.key === "Enter") buscar(); });
async function buscar() {
  const q = document.getElementById("buscar-cont").value.trim().toUpperCase();
  const msg = document.getElementById("msg-lista");
  msg.textContent = "";
  pagina = 1;
  await pintarLista(q);
  if (!q) return;
  const porNum = Object.values(datosCont).filter(d => String(d.numero || "").toUpperCase() === q);
  if (porNum.length === 1) { abrirContenedor(porNum[0].contenedor_id); return; }
  if (porNum.length > 1) { msg.textContent = `Hay ${porNum.length} contenedores con el Nº ${q} (de distintos clientes). Elige uno de la lista.`; return; }
  if (/^MC\d+/.test(q)) {
    const r = await resolverContenedores(supabaseClient, [q]);
    abrirContenedor(r.contenedorDe[q]);
  }
}

async function abrirContenedor(id) {
  contenedorAbierto = id;
  const cont = document.getElementById("detalle-cont");
  cont.hidden = false;
  cont.innerHTML = `<div class="caja-cont">Cargando...</div>`;
  const g = gruposPorId();
  const estancias = g[id] || [];
  const mcs = mcsDe(g, id);
  const info = datosCont[id] || {};

  const { data: eqs } = await supabaseClient.from("equipos").select("m_control, cliente, fraccion, estado_montaje, fecha_instalacion").in("m_control", mcs);
  const eqPor = {}; (eqs || []).forEach(e => { eqPor[e.m_control] = e; });
  const visitasC = await visitasDeContenedores(supabaseClient, { estancias: g, miembros: { [id]: mcs } }, [id]);
  const todas = visitasC[id] || [];

  const trEst = (estancias.length ? estancias : [{ m_control: id, desde: null, hasta: null, origen: "inicial" }]).map(r => {
    const e = eqPor[r.m_control] || {};
    return `<tr>
      <td><strong>${esc(r.m_control)}</strong>${r.m_control === id ? " <small>(origen)</small>" : ""}${e.estado_montaje ? `<br><small>${esc(e.estado_montaje)}${e.fraccion ? " · " + esc(e.fraccion) : ""}</small>` : ""}</td>
      <td>${r.id ? `<input type="date" class="inp-desde" data-id="${r.id}" value="${esc(String(r.desde || "").slice(0, 10))}" title="Vacío = desde el inicio">${r.desde ? "" : "<br><small>desde el inicio</small>"}` : "desde el inicio"}</td>
      <td>${r.id ? `<input type="date" class="inp-hasta" data-id="${r.id}" value="${esc(String(r.hasta || "").slice(0, 10))}" title="Vacío = sigue puesto">${r.hasta ? "" : "<br><small><strong>sigue puesto</strong></small>"}` : "<strong>sigue puesto</strong>"}</td>
      <td>${esc(r.cliente || "—")}</td>
      <td>${esc(r.mc_anterior || "—")}</td>
      <td>${r.id_ot_entrada ? esc(r.id_ot_entrada) : "—"} → ${r.id_ot_salida ? esc(r.id_ot_salida) : "—"}</td>
      <td>${esc(r.origen || "—")}</td>
      <td style="white-space:nowrap;">${r.id ? `<button type="button" class="sec btn-fechas" data-id="${r.id}">Guardar fechas</button>
        <button type="button" class="sec btn-mover" data-id="${r.id}" data-mc="${esc(r.m_control)}" title="${r.hasta ? "Este MC ya salió de aquí: lo coloca en otro contenedor" : "Retira el MC de aquí y lo coloca en otro contenedor"}">Mover a otro contenedor</button>
        <button type="button" class="sec btn-quitar" data-id="${r.id}" data-mc="${esc(r.m_control)}">Quitar</button>` : ""}</td></tr>`;
  }).join("");
  const trVis = todas.length ? todas.map(h => `<tr>
      <td>${fmtFecha(h.fecha)}</td><td><a href="ot-detalle.html?ot=${encodeURIComponent(h.id_ot)}">${esc(h.id_ot)}</a></td><td>${esc(h.m_control)}</td><td>${esc(h.cliente || "—")}</td>
      <td>${esc(h.falla || "")}</td><td>${esc(h.accion_calle || h.comentarios || "")}</td></tr>`).join("")
    : `<tr><td colspan="6">Sin visitas registradas.</td></tr>`;

  const clientesCont = clientesDe(g, id);
  const avisoMixto = distintosClientes(clientesCont)
    ? `<p class="msg-cont" style="color:#c0392b;font-weight:700;">⚠️ Las estancias de este contenedor figuran con clientes distintos (${esc(clientesCont.join(" / "))}). Revisa y quita la estancia que no corresponda.</p>` : "";
  // Nota informativa: otros contenedores en los que han estado los MC de este
  const previos = filasEst.filter(r => r.contenedor_id !== id && mcs.includes(r.m_control)).sort(ordenEstancias);
  const avisoPrevios = previos.length ? `<div class="msg-cont" style="background:#eef5ff;border:1.5px solid #bcd3f0;border-radius:10px;padding:8px 12px;margin:8px 0;color:#1f4e8c;">
      <strong>ℹ️ Estos MC también estuvieron en otros contenedores:</strong>
      <ul style="margin:6px 0 0 18px;">${previos.map(r => {
        const d = datosCont[r.contenedor_id] || {};
        return `<li><strong>${esc(r.m_control)}</strong> estuvo en el contenedor ${d.numero ? "Nº " + esc(d.numero) + " · " : ""}${esc(r.contenedor_id)}
          (${r.desde ? fmtFecha(r.desde) : "desde el inicio"} → ${r.hasta ? fmtFecha(r.hasta) : "sigue puesto"}) <button type="button" class="sec btn-ir-cont" data-id="${esc(r.contenedor_id)}">Ver ese contenedor</button></li>`;
      }).join("")}</ul></div>` : "";
  cont.innerHTML = `<div class="caja-cont">
    <h3>Contenedor ${esc(info.numero ? "Nº " + info.numero + " · " : "")}${esc(id)}</h3>
    ${avisoMixto}${avisoPrevios}
    <div class="fila-form">
      <label>Número: <input type="text" id="cont-numero" value="${esc(info.numero || "")}" placeholder="Ej: 115" style="width:110px;"></label>
      <label style="flex:1;min-width:240px;">Nota: <input type="text" id="cont-nota" value="${esc(info.nota || "")}" placeholder="Ubicación, referencia..." style="width:100%;"></label>
      <button type="button" id="cont-guardar">Guardar</button>
    </div>
    <p id="cont-msg" class="msg-cont"></p>

    <h4>Estancias: qué MC ha tenido este contenedor y cuándo</h4>
    <div class="scroll-x-tabla" style="max-height:none;"><table class="tabla-revision">
      <thead><tr><th>MC</th><th>Desde</th><th>Hasta</th><th>Cliente (OT)</th><th>MC anterior</th><th>OT entrada → salida</th><th>Origen</th><th></th></tr></thead>
      <tbody>${trEst}</tbody></table></div>
    <div class="fila-form">
      <input type="text" id="cont-add" placeholder="Añadir MC a este contenedor (ej: MC2501432)" style="min-width:290px;">
      <label>desde <input type="date" id="cont-add-fecha" value="${new Date().toISOString().slice(0, 10)}"></label>
      <button type="button" id="cont-add-btn">Añadir</button>
    </div>
    <div class="fila-form" id="mover-box" hidden style="background:#fff8e1;border:1.5px solid #f0d58a;border-radius:10px;padding:10px;">
      <strong id="mover-titulo"></strong>
      <label>Contenedor destino (Nº o ID): <input type="text" id="mover-destino" placeholder="Ej: 914/2024" list="mover-lista" style="min-width:200px;"></label>
      <datalist id="mover-lista"></datalist>
      <label>fecha <input type="date" id="mover-fecha" value="${new Date().toISOString().slice(0, 10)}"></label>
      <button type="button" id="mover-ok">Mover</button> <button type="button" class="sec" id="mover-cancelar">Cancelar</button>
    </div>
    <p class="msg-cont" style="color:#555;">Al añadir un MC, el que estaba puesto en este contenedor termina su estancia en esa fecha, y si el MC estaba en otro contenedor también se cierra allí.</p>

    <h4>Visitas durante las estancias</h4>
    <div class="scroll-x-tabla" style="max-height:360px;"><table class="tabla-revision">
      <thead><tr><th>Fecha</th><th>OT</th><th>MC</th><th>Cliente</th><th>Falla</th><th>Acción</th></tr></thead>
      <tbody>${trVis}</tbody></table></div>
    <div class="fila-form"><button type="button" class="sec" id="cont-cerrar">Cerrar</button></div>
  </div>`;
  cont.scrollIntoView({ behavior: "smooth" });

  document.getElementById("cont-cerrar").onclick = () => { cont.hidden = true; contenedorAbierto = null; };
  document.getElementById("cont-guardar").onclick = () => guardarDatos(id);
  document.getElementById("cont-add-btn").onclick = () => anadirMc(id);
  cont.querySelectorAll(".btn-quitar").forEach(b => b.onclick = () => quitarEstancia(id, b.dataset.id, b.dataset.mc));
  cont.querySelectorAll(".btn-ir-cont").forEach(b => b.onclick = () => abrirContenedor(b.dataset.id));
  cont.querySelectorAll(".btn-fechas").forEach(b => b.onclick = () => guardarFechas(id, b.dataset.id));
  cont.querySelectorAll(".btn-mover").forEach(b => b.onclick = () => abrirMover(id, b.dataset.id, b.dataset.mc));
}

// ---------- Editar las fechas de una estancia ----------
async function guardarFechas(id, estId) {
  const desde = document.querySelector(`.inp-desde[data-id="${estId}"]`).value || null;
  const hasta = document.querySelector(`.inp-hasta[data-id="${estId}"]`).value || null;
  if (desde && hasta && hasta < desde) { mensaje("⚠️ La fecha «hasta» no puede ser anterior a «desde».", true); return; }
  const { error } = await supabaseClient.from("contenedor_estancia").update({ desde, hasta }).eq("id", estId);
  if (error) { mensaje("No se pudieron guardar las fechas: " + error.message, true); return; }
  await cargar();
  abrirContenedor(id);
  setTimeout(() => mensaje("✅ Fechas guardadas."), 50);
}

// ---------- Mover un MC a otro contenedor (existente o nuevo) ----------
function abrirMover(id, estId, mc) {
  const g = gruposPorId();
  const est = filasEst.find(r => String(r.id) === String(estId));
  const box = document.getElementById("mover-box");
  box.hidden = false;
  document.getElementById("mover-titulo").textContent = est && est.hasta ? `Colocar ${mc} (ya salió de aquí) en otro contenedor` : `Mover ${mc} a otro contenedor`;
  if (est && est.hasta) document.getElementById("mover-fecha").value = String(est.hasta).slice(0, 10);
  const nums = [...new Set(Object.values(datosCont).filter(d => d.numero && d.contenedor_id !== id).map(d => d.numero))].sort();
  document.getElementById("mover-lista").innerHTML = nums.map(n => `<option value="${esc(n)}">`).join("");
  document.getElementById("mover-destino").value = "";
  document.getElementById("mover-destino").focus();
  document.getElementById("mover-cancelar").onclick = () => { box.hidden = true; };
  document.getElementById("mover-ok").onclick = () => moverMc(id, est, mc);
}

async function moverMc(id, est, mc) {
  const txt = document.getElementById("mover-destino").value.trim();
  const fecha = document.getElementById("mover-fecha").value || new Date().toISOString().slice(0, 10);
  if (!txt) { mensaje("Escribe el número (o ID) del contenedor destino.", true); return; }
  if (est.hasta && fecha < String(est.hasta).slice(0, 10)) { mensaje("⚠️ La fecha es anterior a la salida de este MC del contenedor.", true); return; }
  if (est.desde && fecha < String(est.desde).slice(0, 10)) { mensaje("⚠️ La fecha es anterior a la entrada de este MC en el contenedor.", true); return; }
  const g = gruposPorId();
  const norm = t => String(t || "").trim().toUpperCase().replace(/\s+/g, "");
  const cli = String(est.cliente || "").trim().toUpperCase();
  // ¿existe ya el destino? (por ID o por número, del mismo cliente si se conoce)
  let candidatos = Object.keys(g).filter(cid => cid !== id && (norm(cid) === norm(txt) || (datosCont[cid] && norm(datosCont[cid].numero) === norm(txt))));
  const mismos = candidatos.filter(cid => !cli || !clientesDe(g, cid).length || clientesDe(g, cid).some(c => c.toUpperCase() === cli));
  if (mismos.length) candidatos = mismos;
  if (candidatos.length > 1) { mensaje(`Hay ${candidatos.length} contenedores que coinciden (${candidatos.join(", ")}). Escribe el ID exacto.`, true); return; }
  const destExiste = candidatos[0] || null;
  if (destExiste === id) { mensaje("Ese ya es este contenedor.", true); return; }
  const texto = destExiste
    ? `¿Mover ${mc} al contenedor existente ${(datosCont[destExiste] || {}).numero ? "Nº " + datosCont[destExiste].numero + " · " : ""}${destExiste} el ${fmtFecha(fecha)}?\n(El MC que esté puesto allí termina su estancia ese día.)`
    : `¿Crear el contenedor nuevo Nº ${txt} y mover ahí a ${mc} el ${fmtFecha(fecha)}?`;
  if (!confirm(texto)) return;
  try {
    // 1) termina la estancia aquí (y cualquier otra abierta de este MC)
    for (const r of filasEst.filter(r => r.m_control === mc && !r.hasta)) {
      const { error } = await supabaseClient.from("contenedor_estancia").update({ hasta: fecha }).eq("id", r.id);
      if (error) throw error;
    }
    let destId = destExiste;
    if (destId) {
      for (const r of filasEst.filter(r => r.contenedor_id === destId && !r.hasta && r.m_control !== mc)) {
        const { error } = await supabaseClient.from("contenedor_estancia").update({ hasta: fecha }).eq("id", r.id);
        if (error) throw error;
      }
    } else {
      // contenedor nuevo: su ID es el del MC si está libre; si no, uno propio
      destId = (!g[mc] && !datosCont[mc]) ? mc : `${mc}-${Date.now().toString(36).toUpperCase()}`;
      const { error } = await supabaseClient.from("contenedores").upsert({ contenedor_id: destId, numero: txt, nota: null, actualizado_en: new Date().toISOString() }, { onConflict: "contenedor_id" });
      if (error) throw error;
    }
    const { error } = await supabaseClient.from("contenedor_estancia").insert({ contenedor_id: destId, m_control: mc, desde: fecha, hasta: null, cliente: est.cliente || null, mc_anterior: null, origen: "manual" });
    if (error) throw error;
    await cargar();
    abrirContenedor(destId);
    setTimeout(() => mensaje(`✅ ${mc} movido al contenedor ${txt}.`), 50);
  } catch (err) { mensaje("No se pudo mover: " + (err.message || err), true); }
}

function mensaje(texto, error) {
  const el = document.getElementById("cont-msg");
  if (!el) return;
  el.textContent = texto; el.style.color = error ? "#c0392b" : "#2e7d32";
}

async function guardarDatos(id) {
  const numero = document.getElementById("cont-numero").value.trim() || null;
  const nota = document.getElementById("cont-nota").value.trim() || null;
  if (numero) {
    const g = gruposPorId();
    const misClientes = clientesDe(g, id).map(c => c.toUpperCase());
    const choque = Object.values(datosCont).find(d => d.contenedor_id !== id && String(d.numero || "").trim().toUpperCase() === numero.toUpperCase()
      && (misClientes.length ? clientesDe(g, d.contenedor_id).some(c => misClientes.includes(c.toUpperCase())) : !clientesDe(g, d.contenedor_id).length));
    if (choque) { mensaje(`⚠️ El Nº ${numero} ya lo tiene otro contenedor del mismo cliente (${choque.contenedor_id}). No se guardó.`, true); return; }
  }
  const { error } = await supabaseClient.from("contenedores").upsert({ contenedor_id: id, numero, nota, actualizado_en: new Date().toISOString() }, { onConflict: "contenedor_id" });
  if (error) { mensaje("No se pudo guardar: " + error.message + " (¿Corriste el SQL 95?)", true); return; }
  datosCont[id] = { contenedor_id: id, numero, nota };
  mensaje("✅ Guardado.");
  await pintarLista();
}

async function anadirMc(id) {
  const mc = document.getElementById("cont-add").value.trim().toUpperCase();
  const fecha = document.getElementById("cont-add-fecha").value || new Date().toISOString().slice(0, 10);
  if (!/^MC\d+/.test(mc)) { mensaje("Escribe un MC válido (ej: MC2501432).", true); return; }
  try {
    const hay = filasEst.filter(r => r.contenedor_id === id);
    // El contenedor "vacío" (solo su MC de origen) necesita su estancia inicial
    if (!hay.length && mc !== id) {
      const { error } = await supabaseClient.from("contenedor_estancia").insert({ contenedor_id: id, m_control: id, desde: null, hasta: fecha, origen: "manual" });
      if (error) throw error;
    } else {
      // el MC que estaba puesto termina su estancia
      for (const r of hay.filter(r => !r.hasta)) {
        if (r.m_control === mc) { mensaje(`${mc} ya está puesto en este contenedor.`, true); return; }
        const { error } = await supabaseClient.from("contenedor_estancia").update({ hasta: fecha }).eq("id", r.id);
        if (error) throw error;
      }
    }
    // el MC añadido deja de estar en cualquier otro sitio
    for (const r of filasEst.filter(r => r.m_control === mc && !r.hasta)) {
      await supabaseClient.from("contenedor_estancia").update({ hasta: fecha }).eq("id", r.id);
    }
    const { error } = await supabaseClient.from("contenedor_estancia").insert({ contenedor_id: id, m_control: mc, desde: fecha, hasta: null, origen: "manual" });
    if (error) throw error;
  } catch (err) { mensaje("No se pudo añadir: " + (err.message || err), true); return; }
  await cargar();
  abrirContenedor(id);
}

async function quitarEstancia(id, estId, mc) {
  if (!confirm(`¿Quitar la estancia de ${mc} en este contenedor? Sus visitas dejarán de contarse aquí. (No se reabre la estancia anterior: ajusta su fecha "hasta" si hace falta.)`)) return;
  const { error } = await supabaseClient.from("contenedor_estancia").delete().eq("id", estId);
  if (error) { mensaje("No se pudo quitar: " + error.message, true); return; }
  await cargar();
  abrirContenedor(id);
}

// ---------- Cambios de MC registrados en las OT que aún no están en ningún contenedor ----------
let pendientes = [];
async function cargarPendientes() {
  const tbody = document.getElementById("tbody-pend");
  try {
    let filas = [];
    for (let desde = 0; ; desde += 1000) {
      const { data, error } = await supabaseClient.from("historial_fallas")
        .select("m_control, id_ot, fecha, nuevo_serial, cliente").ilike("nuevo_serial", "%MC%").order("fecha", { ascending: false }).range(desde, desde + 999);
      if (error) throw error;
      filas = filas.concat(data || []);
      if (!data || data.length < 1000) break;
    }
    const g = gruposPorId();
    // estancias registradas por (MC nuevo, OT de entrada) y por contenedor del MC retirado
    const registrado = new Set(filasEst.filter(r => r.id_ot_entrada).map(r => r.m_control + "|" + r.id_ot_entrada));
    const vistos = new Set();
    pendientes = [];
    filas.forEach(h => {
      const viejo = String(h.m_control || "").toUpperCase();
      String(h.nuevo_serial || "").toUpperCase().split(/[\s,;]+/).filter(t => /^MC\d+$/.test(t)).forEach(nuevo => {
        if (nuevo === viejo || !/^MC\d+$/.test(viejo)) return;
        if (registrado.has(nuevo + "|" + h.id_ot)) return;
        const clave = viejo + ">" + nuevo + ">" + h.id_ot;
        if (vistos.has(clave)) return;
        vistos.add(clave);
        // ¿el contenedor donde estaba el MC retirado pertenece a otro cliente?
        const stViejo = filasEst.filter(r => r.m_control === viejo && dentroDeEstancia(h.fecha, r)).pop();
        const clientesCont = stViejo ? clientesDe(g, stViejo.contenedor_id) : [];
        const cli = (h.cliente || "").trim().toLowerCase();
        const sospechoso = !!(cli && clientesCont.length && !clientesCont.some(c => c.toLowerCase() === cli));
        pendientes.push({ viejo, nuevo, id_ot: h.id_ot, fecha: h.fecha, cliente: h.cliente || "", sospechoso, clientesCont });
      });
    });
    document.getElementById("enlazar-todos").hidden = pendientes.filter(p => !p.sospechoso).length < 2;
    marcarContador("tab-pend-n", pendientes.length);
    if (!pendientes.length) { tbody.innerHTML = `<tr><td colspan="6">No hay cambios de MC pendientes de registrar en contenedores. ✅</td></tr>`; return; }
    tbody.innerHTML = pendientes.map((p, i) => `<tr>
      <td>${fmtFecha(p.fecha)}</td><td><a href="ot-detalle.html?ot=${encodeURIComponent(p.id_ot)}">${esc(p.id_ot)}</a></td>
      <td>${esc(p.viejo)}<br><small>${esc(p.cliente || "—")}</small></td><td>${esc(p.nuevo)}</td>
      <td>${p.sospechoso ? `<span style="color:#c0392b;font-weight:700;">⚠️ El contenedor del MC retirado figura con otro cliente (${esc(p.clientesCont.join(" / "))})</span>` : ""}</td>
      <td><button type="button" class="btn-enlazar-pend" data-i="${i}">Enlazar</button></td></tr>`).join("");
    tbody.querySelectorAll(".btn-enlazar-pend").forEach(b => b.addEventListener("click", async () => {
      const p = pendientes[parseInt(b.dataset.i, 10)];
      b.disabled = true;
      const r = await registrarCambioMc(supabaseClient, p.viejo, p.nuevo, p.id_ot, "historial", p.fecha, p.cliente);
      if (!r.ok) { alert("No se pudo enlazar: " + r.error); b.disabled = false; return; }
      await cargar();
    }));
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6">Error: ${esc(err.message)}</td></tr>`;
  }
}

document.getElementById("enlazar-todos").addEventListener("click", async () => {
  const lista = pendientes.filter(p => !p.sospechoso);
  if (!confirm(`¿Registrar los ${lista.length} cambios sin problema? (Los ${pendientes.length - lista.length} marcados con ⚠️ se dejan para revisar a mano.)`)) return;
  const msg = document.getElementById("msg-pend");
  let ok = 0;
  // en orden cronológico, para que las cadenas se formen bien
  for (const p of [...lista].sort((a, b) => new Date(a.fecha) - new Date(b.fecha))) {
    msg.textContent = `Enlazando... ${ok}/${lista.length}`;
    const r = await registrarCambioMc(supabaseClient, p.viejo, p.nuevo, p.id_ot, "historial", p.fecha, p.cliente);
    if (r.ok) ok++;
  }
  msg.textContent = `✅ ${ok} registrados.`;
  await cargar();
});

document.getElementById("filtro-cliente").addEventListener("change", () => pintarLista(document.getElementById("buscar-cont").value));

cargar();

document.getElementById("limpiar-btn").addEventListener("click", () => {
  document.getElementById("buscar-cont").value = ""; document.getElementById("filtro-cliente").value = "";
  document.getElementById("msg-lista").textContent = ""; document.getElementById("detalle-cont").hidden = true;
  filtroTipo = ""; modoCont = "cambios"; pagina = 1; pintarLista("");
});

document.querySelectorAll("#modo-cont button").forEach(b => b.addEventListener("click", () => { modoCont = b.dataset.modo; pagina = 1; pintarLista(); }));


// ---------- Números de contenedor propuestos por los clientes (cambios_cliente.id_contenedor) ----------
let propuestas = [];
const normNum = t => String(t || "").trim().toUpperCase().replace(/\s+/g, "");
function msgProp(t, error) { const el = document.getElementById("msg-prop"); el.textContent = t; el.style.color = error ? "#c0392b" : "#2e7d32"; }

async function cargarPropuestas() {
  const tbody = document.getElementById("tbody-prop");
  let filas = [];
  try {
    for (let desde = 0; ; desde += 1000) {
      const { data, error } = await supabaseClient.from("cambios_cliente")
        .select("id, fecha, cliente, m_control, id_contenedor").not("id_contenedor", "is", null).is("contenedor_estado", null).order("fecha", { ascending: false }).range(desde, desde + 999);
      if (error) throw error;
      filas = filas.concat((data || []).filter(f => String(f.id_contenedor || "").trim()));
      if (!data || data.length < 1000) break;
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7">No se pudieron cargar: ${esc(err.message)} (¿Corriste los SQL 111 y 113?)</td></tr>`;
    return;
  }
  const info = await resolverContenedores(supabaseClient, filas.map(f => f.m_control));
  const g = gruposPorId();
  await completarClientes(g);
  propuestas = filas.map(f => {
    const mc = String(f.m_control || "").toUpperCase(), cid = info.contenedorDe[mc] || mc;
    const actual = info.numeros[cid] || "", propuesto = normNum(f.id_contenedor);
    const cli = String(f.cliente || "").trim().toUpperCase();
    let aviso = "", tipo = "";
    if (actual && normNum(actual) === propuesto) { aviso = "Ya tiene ese número"; tipo = "igual"; }
    else if (actual) { aviso = `⚠️ Ya tiene el Nº ${actual}: aceptar lo reemplazaría`; tipo = "difiere"; }
    else {
      const choque = Object.values(datosCont).find(d => d.contenedor_id !== cid && normNum(d.numero) === propuesto && clientesDe(g, d.contenedor_id).some(c => c.toUpperCase() === cli));
      if (choque) { aviso = `⚠️ El Nº ${propuesto} ya lo tiene otro contenedor del mismo cliente (${choque.contenedor_id})`; tipo = "choque"; var otroId = choque.contenedor_id; }
    }
    return { ...f, mc, cid, actual, propuesto, aviso, tipo, otroId: tipo === "choque" ? otroId : "" };
  });
  // La misma propuesta repetida (mismo contenedor y número) solo se aplica una vez, pero todas se marcan resueltas
  document.getElementById("prop-contador").textContent = propuestas.length ? `(${propuestas.length} pendientes)` : "";
  marcarContador("tab-prop-n", propuestas.length);
  document.getElementById("prop-aceptar-todos").hidden = propuestas.filter(p => !p.aviso || p.tipo === "igual").length < 2;
  if (!propuestas.length) { tbody.innerHTML = `<tr><td colspan="7">No hay números propuestos pendientes. ✅</td></tr>`; return; }
  tbody.innerHTML = propuestas.map((p, i) => `<tr>
    <td>${fmtFecha(p.fecha)}</td><td>${esc(p.cliente || "—")}</td><td>${esc(p.mc)}</td>
    <td><small>${esc(p.cid)}</small>${p.actual ? `<br>Nº ${esc(p.actual)}` : ""}</td>
    <td><strong>${esc(p.propuesto)}</strong></td>
    <td>${p.aviso ? `<span style="color:${p.tipo === "igual" ? "#2e7d32" : "#c0392b"};font-weight:600;">${esc(p.aviso)}</span>` : ""}</td>
    <td><div class="acciones-fila">
      ${p.tipo === "choque" ? `<button type="button" class="btn-secundario btn-compacto btn-prop-ver" data-i="${i}">Ver ${esc(p.otroId)}</button>` : ""}
      <button type="button" class="btn-primario btn-compacto btn-prop-aceptar" data-i="${i}">${p.tipo === "igual" ? "Marcar resuelta" : p.tipo === "choque" ? "Aceptar igualmente" : "Aceptar"}</button>
      <button type="button" class="btn-secundario btn-compacto btn-prop-descartar" data-i="${i}">Descartar</button>
    </div></td></tr>`).join("");
  tbody.querySelectorAll(".btn-prop-aceptar").forEach(b => b.addEventListener("click", () => resolverPropuesta(propuestas[parseInt(b.dataset.i, 10)], true)));
  tbody.querySelectorAll(".btn-prop-ver").forEach(b => b.addEventListener("click", () => {
    const p = propuestas[parseInt(b.dataset.i, 10)];
    document.querySelector('.tab-cont[data-tab="consulta"]').click();
    abrirContenedor(p.otroId);
  }));
  tbody.querySelectorAll(".btn-prop-descartar").forEach(b => b.addEventListener("click", () => resolverPropuesta(propuestas[parseInt(b.dataset.i, 10)], false)));
}

async function marcarPropuesta(id, estado) {
  const { data: { user } } = await supabaseClient.auth.getUser();
  const { error } = await supabaseClient.from("cambios_cliente").update({ contenedor_estado: estado, contenedor_resuelto_por: user.email, contenedor_resuelto_en: new Date().toISOString() }).eq("id", id);
  return error;
}

async function resolverPropuesta(p, aceptar, sinPreguntar) {
  if (aceptar && p.tipo === "choque" && !sinPreguntar && !confirm(`El Nº ${p.propuesto} ya lo tiene el contenedor ${p.otroId} (mismo cliente).\nSi aceptas, ambos contenedores tendrán el mismo número (puede ser el mismo contenedor físico). ¿Aceptar igualmente?`)) return false;
  if (aceptar && p.tipo === "difiere" && !sinPreguntar && !confirm(`El contenedor ${p.cid} ya tiene el Nº ${p.actual}.\n¿Reemplazarlo por ${p.propuesto}?`)) return false;
  if (aceptar && p.tipo !== "igual") {
    const previo = datosCont[p.cid] || {};
    const { error } = await supabaseClient.from("contenedores").upsert({ contenedor_id: p.cid, numero: p.propuesto, nota: previo.nota || null, actualizado_en: new Date().toISOString() }, { onConflict: "contenedor_id" });
    if (error) { msgProp("No se pudo guardar: " + error.message, true); return false; }
    datosCont[p.cid] = { ...previo, contenedor_id: p.cid, numero: p.propuesto, nota: previo.nota || null };
  }
  const e = await marcarPropuesta(p.id, aceptar ? "aceptado" : "descartado");
  if (e) { msgProp("Se guardó el número pero no se pudo marcar la propuesta: " + e.message, true); return false; }
  if (!sinPreguntar) { msgProp(aceptar ? `✅ Contenedor ${p.cid}: Nº ${p.propuesto}` : "Descartada."); await pintarLista(); await cargarPropuestas(); }
  return true;
}

document.getElementById("prop-aceptar-todos").addEventListener("click", async () => {
  const lista = propuestas.filter(p => !p.aviso || p.tipo === "igual");
  const contenedores = new Set(lista.map(p => p.cid)).size;
  if (!confirm(`¿Aceptar ${lista.length} propuestas sin aviso? (afectan a ${contenedores} contenedores; si un mismo contenedor tiene la misma propuesta repetida, se marcan todas)`)) return;
  let ok = 0, dejadas = 0;
  const hechas = new Map();   // contenedor -> número que ya se le aplicó en esta pasada
  const botonTodos = document.getElementById("prop-aceptar-todos"); botonTodos.disabled = true;
  let hecho = 0;
  for (const p of lista) {
    msgProp(`⏳ Aceptando ${++hecho} de ${lista.length}…`);
    if (p.tipo !== "igual" && hechas.has(p.cid)) {
      if (hechas.get(p.cid) === p.propuesto) { if (await resolverPropuesta({ ...p, tipo: "igual" }, true, true)) ok++; }   // la misma propuesta repetida: solo se marca resuelta
      else dejadas++;                                                                                                    // otro número distinto para el mismo contenedor: queda para revisar
      continue;
    }
    if (await resolverPropuesta(p, true, true)) { ok++; if (p.tipo !== "igual") hechas.set(p.cid, p.propuesto); }
  }
  msgProp(`✅ ${ok} propuestas aceptadas.` + (dejadas ? ` ${dejadas} quedan pendientes: proponen un número distinto para un contenedor que ya recibió otro. Revísalas una por una.` : ""));
  botonTodos.disabled = false;
  await pintarLista(); await cargarPropuestas();
});
