// =========================================================================
// CONTROL DE BATERÍAS — una sola lista con la vida de cada batería.
// El tiempo corre desde que se ENTREGA (entrega al cliente > fecha de entrega de la reposición >
// fecha del ticket > fecha de instalación del equipo, esta última marcada "aprox.").
// Vida útil programada: 24 meses.
// =========================================================================
const DIAS_MES = 30.4375;
const UMBRALES = { prematura: 6, temprana: 12, corta: 18, planificar: 20, vida: 24 };   // en meses (24 = fin de la garantía)

const CLASES = {
  prematura: { txt: "🔴 Falla prematura", ayuda: "Duró menos de 6 meses" },
  temprana:  { txt: "🟠 Falla temprana",  ayuda: "Duró de 6 a 12 meses" },
  corta:     { txt: "🟡 Vida corta",      ayuda: "Duró de 12 a 18 meses" },
  tardia:    { txt: "🔵 Vida casi completa", ayuda: "Duró de 18 a 24 meses" },
  fuera:     { txt: "⚫ Más de 24 m · fuera de garantía", ayuda: "Superó los 24 meses de vida útil: ya no cubre garantía" },
  sinfallo:  { txt: "🔁 Retirada sin fallo", ayuda: "La batería estaba bien: volvió a stock o se reutilizó en otro equipo" },
  servicio:  { txt: "⚪ En servicio",      ayuda: "Activa, menos de 20 meses" },
  planificar:{ txt: "⏰ Planificar cambio", ayuda: "Activa, de 20 a 24 meses" }
};

let filas = [];
let lineasPres = [];

const esc = t => { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; };
const fmtFecha = f => f ? new Date(f).toLocaleDateString("es-ES") : "—";
const diasEntre = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 86400000));
const meses = dias => dias / DIAS_MES;
function textoDuracion(dias) {
  if (dias == null) return "—";
  const m = Math.floor(meses(dias)), d = Math.round(dias - m * DIAS_MES);
  return (m ? m + " m " : "") + d + " d";
}
function clasificar(estado, dias) {
  if (dias == null) return null;
  const m = meses(dias);
  if (estado === "Retirada") return m < UMBRALES.prematura ? "prematura" : m < UMBRALES.temprana ? "temprana" : m < UMBRALES.corta ? "corta" : m < UMBRALES.vida ? "tardia" : "fuera";
  return m >= UMBRALES.vida ? "fuera" : m >= UMBRALES.planificar ? "planificar" : "servicio";
}
const mediana = arr => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); const k = Math.floor(s.length / 2); return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };

async function traer(tabla, columnas, filtro) {
  let todas = [];
  for (let d = 0; ; d += 1000) {
    let q = supabaseClient.from(tabla).select(columnas).range(d, d + 999);
    if (filtro) q = filtro(q);
    const { data, error } = await q;
    if (error) throw error;
    todas = todas.concat(data || []);
    if (!data || data.length < 1000) break;
  }
  return todas;
}

cargarDatos();

async function cargarDatos() {
  const tb = document.getElementById("tbody-baterias");
  let comp, equipos, entregas = [], itemsEntrega = [], bateriasOk = [];
  lineasPres = [];
  try {
    comp = await traer("componentes_retirados",
      "id, cliente, m_control, id_ot, fecha, serial_nuevo, serial_retirado, tipo_componente, categoria, reparacion, repo_fecha_entrega, destino, vandalismo, garantia_cliente",
      q => q.in("tipo_componente", ["Batería Recargable", "Batería No Recargable", "Batería PKCELL", "Batería"]).order("id"));
    equipos = await traer("equipos", "m_control, cliente, serie_bateria, modelo_bateria, fecha_instalacion", q => q.order("m_control"));
    // No son baterías de campo: registros históricos de AMMI (hoja vieja), seriales que no son de batería ("SIN ETIQUETA", un MC, "(EQUIPO NO ENCONTRADO…)") y material de showroom/pruebas
    const noEsSerial = v => { const x = String(v || "").trim().toUpperCase(); return !x || !/^BA[0-9]/.test(x) || x.startsWith("BAPROTO"); };
    const showroom = c => /showroom/i.test(String(c || ""));
    comp = comp.filter(r => !/^Registro histórico/i.test(String(r.reparacion || "")) && !showroom(r.cliente) && !(noEsSerial(r.serial_retirado) && noEsSerial(r.serial_nuevo)));
    equipos = equipos.map(e => (noEsSerial(e.serie_bateria) || showroom(e.cliente)) ? { ...e, serie_bateria: null } : e);
  } catch (err) { tb.innerHTML = `<tr><td colspan="11">Error: ${esc(err.message)}</td></tr>`; return; }
  try {   // baterías marcadas «OK, se reutiliza en otro equipo» en las listas de reposición
    bateriasOk = await traer("reposicion_equipos", "id_ot, m_control, bateria_ok", q => q.eq("bateria_ok", true));
  } catch (e) { /* sin ese dato */ }
  try {   // líneas de presupuesto (vandalismo): una pieza con presupuesto no es garantía
    lineasPres = await traer("presupuesto_lineas", "componente_id, m_control, tipo_componente, alcance, id_ot, aprobada, ordenes_presupuesto(numero, estado)");
  } catch (e) { /* sin presupuestos */ }
  try {   // entregas a clientes (si todavía no existe el SQL 108, se sigue sin ellas)
    entregas = await traer("entregas_cliente", "id, cliente, fecha, albaran");
    itemsEntrega = await traer("entregas_cliente_items", "entrega_id, tipo, subtipo, serial, estado, mc_instalado, categoria", q => q.eq("tipo", "Batería"));
  } catch (e) { /* sin stock en clientes */ }

  // Tipo real de cada batería por serial: lo clasificado al serializar materiales manda; si no, el modelo del equipo (BA01/02/03)
  let tipoSerializado = {};
  try {
    const ms = await traer("materiales_serializados", "serial, tipo_componente, fecha_sacado", q => q.like("tipo_componente", "Batería %").order("fecha_sacado", { ascending: true }));
    ms.forEach(m => { const mt = String(m.tipo_componente || "").match(/^(Batería (?:Recargable|No Recargable|PKCELL))/); if (mt) tipoSerializado[String(m.serial).trim().toUpperCase()] = mt[1]; });
  } catch (e) { /* sin serializados */ }

  const norm = s => String(s || "").trim().toUpperCase();
  const okReutilizada = new Set(bateriasOk.map(b => b.id_ot + "|" + b.m_control));
  // La batería estaba bien si Revisión la mandó a stock como OK, o si en reposiciones se marcó para reutilizar
  const sinFalloDe = r => /^✓\s*Equipo OK/.test(String(r.destino || "")) || okReutilizada.has(r.id_ot + "|" + r.m_control);
  const entregaPorId = Object.fromEntries(entregas.map(e => [e.id, e]));
  const entregaPorSerial = {};
  itemsEntrega.forEach(i => { const e = entregaPorId[i.entrega_id]; if (e) entregaPorSerial[norm(i.serial)] = { ...i, fecha: e.fecha, cliente: e.cliente }; });

  const ultimo = (lista, clave) => { const o = {}; lista.forEach(c => { const s = norm(c[clave]); if (!s) return; if (!o[s] || new Date(c.fecha) > new Date(o[s].fecha)) o[s] = c; }); return o; };
  const instal = ultimo(comp, "serial_nuevo");
  const retiros = ultimo(comp, "serial_retirado");
  // Todas las instalaciones y retiros de cada serial (una recargable puede tener varios ciclos de carga)
  const agrupar = clave => { const o = {}; comp.forEach(c => { const k = norm(c[clave]); if (k) (o[k] = o[k] || []).push(c); }); Object.values(o).forEach(l => l.sort((a, b) => new Date(a.fecha) - new Date(b.fecha))); return o; };
  const instalTodas = agrupar("serial_nuevo"), retirosTodos = agrupar("serial_retirado");
  const equipoPorMC = Object.fromEntries(equipos.filter(e => e.m_control).map(e => [e.m_control, e]));
  const equipoPorBateria = {};
  equipos.forEach(e => { if (e.serie_bateria) equipoPorBateria[norm(e.serie_bateria)] = e; });
  const tipoDeModelo = m => { m = String(m || "").toUpperCase(); return m.startsWith("BA02") ? "Batería Recargable" : m.startsWith("BA01") ? "Batería No Recargable" : m.startsWith("BA03") ? "Batería PKCELL" : "Batería"; };

  // Desde cuándo corre el tiempo
  function inicio(serial, reg, eq) {
    const ent = entregaPorSerial[serial];
    if (ent) return { fecha: ent.fecha, origen: "entrega al cliente" };
    if (reg && reg.repo_fecha_entrega) return { fecha: reg.repo_fecha_entrega, origen: "entrega de la reposición" };
    if (reg) return { fecha: reg.fecha, origen: "fecha del ticket" };
    if (eq && eq.fecha_instalacion) return { fecha: eq.fecha_instalacion, origen: "instalación del equipo (aprox.)", aprox: true };
    return { fecha: null, origen: "sin fecha" };
  }

  filas = [];
  const vistos = new Set();
  // Retiradas: una fila por cada retiro (cada ciclo de carga cuenta por separado)
  Object.entries(retirosTodos).forEach(([serial, lista]) => {
    vistos.add(serial);
    const hechos = new Set();
    lista.forEach(r => {
      const clave = String(r.fecha).slice(0, 10) + "|" + r.id_ot; if (hechos.has(clave)) return; hechos.add(clave);
      const previas = (instalTodas[serial] || []).filter(c => new Date(c.fecha) <= new Date(r.fecha));
      const reg = previas.length ? previas[previas.length - 1] : null;
      const i = inicio(serial, reg, equipoPorMC[r.m_control]);
      const dias = i.fecha ? diasEntre(i.fecha, r.fecha) : null;
      let sinFallo = sinFalloDe(r), cargaAgotada = false;
      // Una recargable que vuelve a stock normalmente solo se descargó: se recarga y vuelve a la calle.
      // Su carga también debe durar ~2 años, así que cuenta como un ciclo de carga, no como "sin fallo".
      if (sinFallo && r.tipo_componente === "Batería Recargable") { sinFallo = false; cargaAgotada = true; }
      const pres = lineasPres.find(l => (l.componente_id != null && String(l.componente_id) === String(r.id)) ||
        (l.m_control === r.m_control && l.id_ot === r.id_ot && (l.alcance === "Equipo completo" || l.tipo_componente === "Equipo completo")));
      filas.push({ serial, tipo: r.tipo_componente, cliente: r.cliente, mc: r.m_control, categoria: r.categoria, estado: "Retirada", sinFallo, cargaAgotada,
        presupuesto: pres ? "PRE-" + String((pres.ordenes_presupuesto || {}).numero || "").padStart(3, "0") : "", vandalismo: !!r.vandalismo, garantiaNo: r.garantia_cliente === "NO",
        desde: i.fecha, origen: i.origen, aprox: !!i.aprox, hasta: r.fecha, dias, clase: sinFallo ? "sinfallo" : clasificar("Retirada", dias),
        causa: cargaAgotada ? "Carga agotada → vuelve a stock para recargar" : sinFallo ? (r.destino || "Batería OK reutilizada") : r.reparacion, idOt: r.id_ot });
    });
  });
  // Activas por historial (instaladas como repuesto y no retiradas después)
  Object.entries(instal).forEach(([serial, c]) => {
    if (retiros[serial] && new Date(retiros[serial].fecha) >= new Date(c.fecha)) return;   // ya salió como retirada
    vistos.add(serial);
    const i = inicio(serial, c, null);
    const dias = i.fecha ? diasEntre(i.fecha, new Date()) : null;
    filas.push({ serial, tipo: c.tipo_componente, cliente: c.cliente, mc: c.m_control, categoria: c.categoria, estado: "Activa",
      desde: i.fecha, origen: i.origen, aprox: false, hasta: null, dias, clase: clasificar("Activa", dias), causa: null, idOt: c.id_ot });
  });
  // Activas originales del equipo (sin historial)
  equipos.forEach(e => {
    const serial = norm(e.serie_bateria);
    if (!serial || vistos.has(serial)) return;
    const i = inicio(serial, null, e);
    if (!i.fecha) return;
    vistos.add(serial);
    const dias = diasEntre(i.fecha, new Date());
    filas.push({ serial, tipo: tipoDeModelo(e.modelo_bateria), cliente: e.cliente, mc: e.m_control, categoria: null, estado: "Activa",
      desde: i.fecha, origen: i.origen, aprox: !!i.aprox, hasta: null, dias, clase: clasificar("Activa", dias), causa: null, idOt: null });
  });
  // Entregadas al cliente que aún guarda en su stock
  Object.entries(entregaPorSerial).forEach(([serial, it]) => {
    if (it.estado !== "En stock del cliente" || vistos.has(serial)) return;
    vistos.add(serial);
    const dias = diasEntre(it.fecha, new Date());
    filas.push({ serial, tipo: "Batería" + (it.subtipo ? " " + it.subtipo : ""), cliente: it.cliente, mc: null, categoria: it.categoria ? it.categoria + "ª" : null, estado: "En stock del cliente",
      desde: it.fecha, origen: "entrega al cliente", aprox: false, hasta: null, dias, clase: clasificar("Activa", dias), causa: null, idOt: null });
  });
  // Piezas con entrega que ya están en un equipo: la entrega manda sobre la fecha del equipo (ya aplicado en inicio())
  // Tipo real por serial: 1) clasificación al serializar materiales, 2) modelo del equipo que la lleva ahora (BA03 = PKCELL), 3) el que traía la fila
  filas.forEach(f => {
    const ser = norm(f.serial);
    const eq = equipoPorBateria[ser];
    const t = tipoSerializado[ser] || (eq && tipoDeModelo(eq.modelo_bateria) !== "Batería" ? tipoDeModelo(eq.modelo_bateria) : null);
    if (t) f.tipo = t;
    else if (f.tipo === "Batería" && f.mc) {   // sin pista por serial: el modelo de batería del equipo (MC) al que pertenecía
      const porMc = equipoPorMC[f.mc] && tipoDeModelo(equipoPorMC[f.mc].modelo_bateria);
      if (porMc && porMc !== "Batería") { f.tipo = porMc; f.tipoPorEquipo = true; }
    }
  });
  poblarFiltros();
  renderResumen();
  renderTabla();
  renderTendencia();
  iniciarGarantias();
}

function poblarFiltros() {
  const tipos = [...new Set(filas.map(f => f.tipo))].sort();
  document.getElementById("filtro-tipo").innerHTML = '<option value="">Todos los tipos</option>' + tipos.map(t => `<option>${esc(t)}</option>`).join("");
  document.getElementById("filtro-clase").innerHTML = '<option value="">Todas las clases</option>' +
    Object.entries(CLASES).map(([k, v]) => `<option value="${k}">${v.txt}</option>`).join("") + '<option value="sin_fecha">Sin fecha (no se puede calcular)</option>';
}

function filtradas() {
  const est = document.getElementById("filtro-estado").value, cl = document.getElementById("filtro-clase").value;
  const tipo = document.getElementById("filtro-tipo").value, cli = document.getElementById("filtro-cliente").value.trim().toLowerCase();
  const txt = document.getElementById("filtro-texto").value.trim().toUpperCase();
  return filas.filter(f => (!est || f.estado === est) && (!tipo || f.tipo === tipo) && (!cli || (f.cliente || "").toLowerCase().includes(cli)) &&
    (!cl || (cl === "sin_fecha" ? f.dias == null : f.clase === cl)) && (!txt || f.serial.includes(txt) || (f.mc || "").toUpperCase().includes(txt)));
}

function renderResumen() {
  const retTodas = filas.filter(f => f.estado === "Retirada"), act = filas.filter(f => f.estado !== "Retirada");
  const ret = retTodas.filter(f => !f.sinFallo);          // solo las que fallaron cuentan en las estadísticas
  const nSinFallo = retTodas.length - ret.length;
  const retFecha = ret.filter(f => f.dias != null);
  const cuenta = (lista, k) => lista.filter(f => f.clase === k).length;
  const tarjeta = (n, txt, clase, extra) => `<div class="tarjeta-resumen" data-clase="${clase || ""}" style="${clase ? "cursor:pointer;" : ""}"><strong>${n}</strong><span>${txt}</span>${extra ? `<small>${extra}</small>` : ""}</div>`;
  const pct = n => retFecha.length ? Math.round(n * 100 / retFecha.length) + "%" : "";
  const med = mediana(retFecha.map(f => f.dias));
  document.getElementById("resumen-baterias").innerHTML =
    tarjeta(act.length, "En servicio o en stock del cliente") +
    tarjeta(ret.length, "Retiradas por falla") +
    tarjeta(nSinFallo, "🔁 Retiradas sin fallo (OK)", "sinfallo") +
    tarjeta(cuenta(retFecha, "prematura"), "🔴 Fallas prematuras (&lt; 6 m)", "prematura", pct(cuenta(retFecha, "prematura"))) +
    tarjeta(cuenta(retFecha, "temprana"), "🟠 Fallas tempranas (6–12 m)", "temprana", pct(cuenta(retFecha, "temprana"))) +
    tarjeta(cuenta(retFecha, "corta"), "🟡 Vida corta (12–18 m)", "corta", pct(cuenta(retFecha, "corta"))) +
    tarjeta(cuenta(retFecha, "tardia"), "🔵 Vida casi completa (18–24 m)", "tardia", pct(cuenta(retFecha, "tardia"))) +
    tarjeta(cuenta(retFecha, "fuera") + cuenta(act, "fuera"), "⚫ Más de 24 m · fuera de garantía", "fuera", "retiradas + activas") +
    tarjeta(cuenta(act, "planificar"), "⏰ Activas a planificar (20–24 m)", "planificar") +
    tarjeta(med != null ? textoDuracion(med) : "—", "Duración mediana de las retiradas");
  document.querySelectorAll("#resumen-baterias [data-clase]").forEach(t => t.addEventListener("click", () => {
    if (!t.dataset.clase) return;
    document.getElementById("filtro-clase").value = t.dataset.clase;
    document.getElementById("filtro-estado").value = ""; renderTabla();
  }));

  // Por tipo de batería (solo retiradas con fecha)
  const porTipo = {};
  retFecha.forEach(f => { (porTipo[f.tipo] = porTipo[f.tipo] || []).push(f.dias); });
  const sinFecha = ret.length - retFecha.length;
  document.getElementById("por-tipo").innerHTML = Object.keys(porTipo).length
    ? `<table class="tabla-revision" style="max-width:640px;"><thead><tr><th>Tipo</th><th>Retiradas por falla</th><th>Duración mediana</th><th>Duración media</th><th>Prematuras (&lt; 6 m)</th></tr></thead><tbody>` +
      Object.entries(porTipo).sort().map(([t, d]) => `<tr><td>${esc(t)}</td><td>${d.length}</td><td>${textoDuracion(mediana(d))}</td><td>${textoDuracion(d.reduce((a, b) => a + b, 0) / d.length)}</td><td>${d.filter(x => meses(x) < UMBRALES.prematura).length}</td></tr>`).join("") +
      `</tbody></table>${sinFecha ? `<p style="font-size:.85rem;color:var(--gris-500);">${sinFecha} retirada(s) sin fecha de entrega conocida no entran en estos cálculos.</p>` : ""}` : "";
}

function renderTabla() {
  const lista = filtradas().sort((a, b) => {
    const ra = a.estado === "Retirada", rb = b.estado === "Retirada";
    if (ra !== rb) return ra ? 1 : -1;                        // primero las que siguen en servicio, de más a menos antiguas
    return ra ? new Date(b.hasta) - new Date(a.hasta) : (b.dias ?? -1) - (a.dias ?? -1);
  });
  document.getElementById("contador").textContent = `${lista.length} de ${filas.length} baterías`;
  const color = c => ({ prematura: "#fdeaea", temprana: "#fff1e0", corta: "#fffbe6", tardia: "#eef4ff", planificar: "#fff1e0", fuera: "#ececec" }[c] || "");
  document.getElementById("tbody-baterias").innerHTML = lista.length ? lista.map(f => `
    <tr style="background:${color(f.clase)}">
      <td class="celda-mono"><a href="buscar-serial.html" class="ir-historial" data-q="${esc(f.serial)}" title="Ver historial de esta batería">${esc(f.serial)}</a></td><td>${esc(f.tipo)}${f.tipoPorEquipo ? ' <span title="Tipo deducido por el modelo del equipo (MC), no por el serial: puede no ser exacto si en ese equipo se cambió el modelo de batería">*</span>' : ""}</td><td>${esc(f.cliente || "—")}</td><td>${f.mc ? `<a href="buscar-serial.html" class="ir-historial" data-q="${esc(f.mc)}" title="Ver historial de este equipo">${esc(f.mc)}</a>` : "—"}</td>
      <td>${esc(f.estado)}</td>
      <td title="Desde: ${esc(f.origen)}">${fmtFecha(f.desde)}${f.aprox ? " <small>(aprox.)</small>" : ""}</td>
      <td>${f.hasta ? fmtFecha(f.hasta) : "hoy"}</td>
      <td>${textoDuracion(f.dias)}</td>
      <td title="${f.clase ? esc(CLASES[f.clase].ayuda) : "Sin fecha de entrega"}">${f.clase ? CLASES[f.clase].txt : "—"}</td>
      <td>${esc(f.causa || "—")}</td>
      <td>${f.idOt ? `<a href="ot-detalle.html?ot=${esc(f.idOt)}">${esc(f.idOt)}</a>` : "—"}</td>
    </tr>`).join("") : `<tr><td colspan="11">Ninguna coincide.</td></tr>`;
}

function renderTendencia() {
  const porMes = {};
  filas.filter(f => f.estado === "Retirada" && !f.sinFallo && f.hasta).forEach(r => {
    const d = new Date(r.hasta), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
    const o = (porMes[k] = porMes[k] || { total: 0, prem: 0 }); o.total++; if (r.clase === "prematura") o.prem++;
  });
  const ks = Object.keys(porMes).sort().reverse();
  document.getElementById("tbody-tendencia-baterias").innerHTML = ks.length
    ? ks.map(k => { const [y, m] = k.split("-"); return `<tr><td>${new Date(y, m - 1, 1).toLocaleDateString("es-ES", { year: "numeric", month: "long" })}</td><td>${porMes[k].total}</td><td>${porMes[k].prem}</td></tr>`; }).join("")
    : `<tr><td colspan="3">Sin datos todavía.</td></tr>`;
}

["filtro-estado", "filtro-clase", "filtro-tipo", "filtro-cliente", "filtro-texto"].forEach(id => document.getElementById(id).addEventListener("input", renderTabla));
function pestana(cual) {
  document.getElementById("vista-lista-box").hidden = cual !== "lista";
  document.getElementById("vista-tendencia-box").hidden = cual !== "tendencia";
  document.getElementById("vista-garantias-box").hidden = cual !== "garantias";
  document.querySelector(".panel-body").classList.toggle("gar-ancho", cual === "garantias");
  document.getElementById("tab-garantias-btn").classList.toggle("tab-vista-activa", cual === "garantias");
  document.getElementById("tab-lista-btn").classList.toggle("tab-vista-activa", cual === "lista");
  document.getElementById("tab-tendencia-btn").classList.toggle("tab-vista-activa", cual === "tendencia");
}
document.getElementById("tab-lista-btn").addEventListener("click", () => pestana("lista"));
document.getElementById("tab-tendencia-btn").addEventListener("click", () => pestana("tendencia"));
document.getElementById("tab-garantias-btn").addEventListener("click", () => pestana("garantias"));

// Los seriales y MC de la tabla abren «Buscar por serial» con su historial ya cargado
document.getElementById("tbody-baterias").addEventListener("click", ev => {
  const a = ev.target.closest(".ir-historial"); if (!a) return;
  sessionStorage.setItem("lockbin_prellenar_busqueda", a.dataset.q);
  sessionStorage.setItem("lockbin_volver_url", "control-baterias.html");
  sessionStorage.setItem("lockbin_volver_texto", "Volver a Control de Baterías");
});


// =========================================================================
// GARANTÍAS: cambios de batería por falla en un rango de fechas.
// Cuenta como garantía una batería retirada POR FALLA que:
//   · no tiene presupuesto (ni línea en una orden de presupuesto),
//   · no está marcada como vandalismo ni «sin garantía» en la revisión,
//   · y duró menos de 24 meses (a partir de ahí ya no cubre garantía).
// Las retiradas «sin fallo» (batería OK) no son cambios por garantía.
// =========================================================================
function motivoGarantia(f) {
  if (f.presupuesto) return "presupuesto";
  if (f.vandalismo || f.garantiaNo) return "vandalismo";
  if (f.dias == null) return "sinfecha";
  if (meses(f.dias) >= UMBRALES.vida) return "fuera";
  return "garantia";
}
const MOTIVOS = {
  garantia:    { txt: "🛡️ Garantía", fondo: "" },
  presupuesto: { txt: "💰 Con presupuesto (no es garantía)", fondo: "#eef4ff" },
  vandalismo:  { txt: "🚨 Vandalismo / sin garantía (no es garantía)", fondo: "#fdeaea" },
  fuera:       { txt: "⚫ Más de 24 m (fuera de garantía)", fondo: "#ececec" },
  sinfecha:    { txt: "❓ Sin fecha de entrega (revisar)", fondo: "#fffbe6" }
};
let garantiasVista = [];
let garCliente = "";   // cliente elegido pulsando en la lista de la derecha (nombre exacto, en mayúsculas)

function aIso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function rangoRapido(k) {
  const h = new Date(); let d, a;
  if (k === "mes") { d = new Date(h.getFullYear(), h.getMonth(), 1); a = h; }
  else if (k === "mespas") { d = new Date(h.getFullYear(), h.getMonth() - 1, 1); a = new Date(h.getFullYear(), h.getMonth(), 0); }
  else if (k === "trim") { d = new Date(h.getFullYear(), Math.floor(h.getMonth() / 3) * 3, 1); a = h; }
  else { d = new Date(h.getFullYear(), 0, 1); a = h; }
  document.getElementById("gar-desde").value = aIso(d);
  document.getElementById("gar-hasta").value = aIso(a);
  renderGarantias();
}
function renderGarantias() {
  const desde = document.getElementById("gar-desde").value, hasta = document.getElementById("gar-hasta").value;
  const tipo = document.getElementById("gar-tipo").value, cli = document.getElementById("gar-cliente").value.trim().toLowerCase();
  const motivoSel = document.getElementById("gar-motivo").value;
  if (cli) garCliente = "";   // escribir en el campo de cliente anula el cliente elegido en la lista
  const claveCli = f => (f.cliente || "—").trim().toUpperCase();
  const sinFiltroCli = filas.filter(f => f.estado === "Retirada" && !f.sinFallo && f.hasta).filter(f => {
    const d = String(f.hasta).slice(0, 10);
    return (!desde || d >= desde) && (!hasta || d <= hasta) && (!tipo || f.tipo === tipo);
  }).map(f => ({ ...f, motivo: motivoGarantia(f) }));
  const enRango = sinFiltroCli.filter(f => garCliente ? claveCli(f) === garCliente : (!cli || (f.cliente || "").toLowerCase().includes(cli)));
  const cuenta = k => enRango.filter(f => f.motivo === k).length;
  const tarjeta = (n, txt, k, extra) => `<div class="tarjeta-resumen" data-motivo="${k || ""}" style="${k ? "cursor:pointer;" : ""}"><strong>${n}</strong><span>${txt}</span>${extra ? `<small>${extra}</small>` : ""}</div>`;
  document.getElementById("gar-resumen").innerHTML =
    tarjeta(enRango.length, "Baterías cambiadas por falla en el rango", "todos") +
    tarjeta(cuenta("garantia"), "🛡️ Cambiadas por garantía", "garantia") +
    tarjeta(cuenta("presupuesto"), "💰 Con presupuesto", "presupuesto") +
    tarjeta(cuenta("vandalismo"), "🚨 Vandalismo / sin garantía", "vandalismo") +
    tarjeta(cuenta("fuera"), "⚫ Más de 24 m", "fuera") +
    tarjeta(cuenta("sinfecha"), "❓ Sin fecha de entrega", "sinfecha");
  document.querySelectorAll("#gar-resumen [data-motivo]").forEach(t => t.addEventListener("click", () => {
    if (!t.dataset.motivo) return;
    document.getElementById("gar-motivo").value = t.dataset.motivo === "todos" || document.getElementById("gar-motivo").value === t.dataset.motivo ? "" : t.dataset.motivo;
    renderGarantias();
  }));
  // Desglose de las de garantía por tipo de batería y por cliente
  const gar = enRango.filter(f => f.motivo === "garantia");
  const agrupa = clave => { const o = {}; gar.forEach(f => { const k = clave(f); o[k] = (o[k] || 0) + 1; }); return Object.entries(o).sort((a, b) => b[1] - a[1]); };
  const tablita = (cab, datos) => datos.length ? `<table class="tabla-revision" style="width:100%;margin-bottom:14px;"><thead><tr><th>${cab}</th><th>Garantías</th></tr></thead><tbody>${datos.map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join("")}</tbody></table>` : "";
  document.getElementById("gar-izq").innerHTML = gar.length ? tablita("Tipo de batería", agrupa(f => f.tipo)) + tablita("Duración", agrupa(f => CLASES[f.clase] ? CLASES[f.clase].txt : "—")) : "<p style='font-size:.85rem;color:var(--gris-500);'>Sin garantías en el rango.</p>";
  // La lista de clientes no se recorta al elegir uno, para poder cambiar de cliente; se agrupa sin distinguir mayúsculas
  const porCli = {}; sinFiltroCli.filter(f => f.motivo === "garantia").forEach(f => { const k = claveCli(f); porCli[k] = (porCli[k] || 0) + 1; });
  const filasCli = Object.entries(porCli).sort((a, b) => b[1] - a[1]);
  document.getElementById("gar-der").innerHTML = filasCli.length
    ? `<table class="tabla-revision" style="width:100%;margin-bottom:14px;"><thead><tr><th>Cliente <small>(pulsa para ver sus baterías)</small></th><th>Garantías</th></tr></thead><tbody>${filasCli.map(([k, n]) =>
        `<tr class="gar-cli-fila" data-cli="${esc(k)}" style="cursor:pointer;${k === garCliente ? "background:#e3efd0;font-weight:600;" : ""}"><td>${esc(k)}</td><td>${n}</td></tr>`).join("")}</tbody></table>` : "";
  garantiasVista = enRango.filter(f => !motivoSel || f.motivo === motivoSel).sort((a, b) => new Date(b.hasta) - new Date(a.hasta));
  document.getElementById("gar-contador").textContent = `${garantiasVista.length} de ${enRango.length} baterías en el rango` + (garCliente ? ` · cliente: ${garCliente}` : "");
  document.getElementById("tbody-garantias").innerHTML = garantiasVista.length ? garantiasVista.map(f => `
    <tr style="background:${MOTIVOS[f.motivo].fondo}">
      <td>${fmtFecha(f.hasta)}</td>
      <td class="celda-mono"><a href="buscar-serial.html" class="ir-historial" data-q="${esc(f.serial)}">${esc(f.serial)}</a></td><td>${esc(f.tipo)}${f.tipoPorEquipo ? ' <span title="Tipo deducido por el modelo del equipo (MC), no por el serial: puede no ser exacto si en ese equipo se cambió el modelo de batería">*</span>' : ""}</td><td>${esc(f.cliente || "—")}</td>
      <td>${f.mc ? `<a href="buscar-serial.html" class="ir-historial" data-q="${esc(f.mc)}">${esc(f.mc)}</a>` : "—"}</td>
      <td>${fmtFecha(f.desde)}${f.aprox ? " <small>(aprox.)</small>" : ""}</td><td>${textoDuracion(f.dias)}</td>
      <td>${MOTIVOS[f.motivo].txt}${f.presupuesto ? " · " + esc(f.presupuesto) : ""}</td>
      <td>${esc(f.causa || "—")}</td>
      <td>${f.idOt ? `<a href="ot-detalle.html?ot=${esc(f.idOt)}">${esc(f.idOt)}</a>` : "—"}</td>
    </tr>`).join("") : `<tr><td colspan="10">Ninguna en este rango.</td></tr>`;
}
function iniciarGarantias() {
  document.getElementById("gar-tipo").innerHTML = '<option value="">Todos los tipos</option>' + [...new Set(filas.map(f => f.tipo))].sort().map(t => `<option>${esc(t)}</option>`).join("");
  document.getElementById("gar-motivo").innerHTML = '<option value="">Todos los motivos</option>' + Object.entries(MOTIVOS).map(([k, v]) => `<option value="${k}">${v.txt}</option>`).join("");
  rangoRapido("anio");
}
["gar-desde", "gar-hasta", "gar-tipo", "gar-cliente", "gar-motivo"].forEach(id => document.getElementById(id).addEventListener("input", renderGarantias));
document.getElementById("gar-der").addEventListener("click", ev => {
  const tr = ev.target.closest(".gar-cli-fila"); if (!tr) return;
  garCliente = garCliente === tr.dataset.cli ? "" : tr.dataset.cli;                   // volver a pulsarlo lo quita
  document.getElementById("gar-cliente").value = "";
  document.getElementById("gar-motivo").value = "";                                    // se ven todas sus baterías, no solo las de garantía
  renderGarantias();
});
document.querySelectorAll("[data-rango]").forEach(b => b.addEventListener("click", () => rangoRapido(b.dataset.rango)));
document.getElementById("gar-copiar").addEventListener("click", async e => {
  const cab = ["Fecha cambio", "Serial retirado", "Tipo", "Cliente", "MC", "Entregada", "Duración (días)", "Motivo", "Presupuesto", "Causa", "OT"];
  const txt = [cab, ...garantiasVista.map(f => [fmtFecha(f.hasta), f.serial, f.tipo, f.cliente || "", f.mc || "", fmtFecha(f.desde), f.dias == null ? "" : f.dias, MOTIVOS[f.motivo].txt, f.presupuesto, f.causa || "", f.idOt || ""])].map(r => r.join("\t")).join("\n");
  try { await navigator.clipboard.writeText(txt); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
  setTimeout(() => { e.target.textContent = "📋 Copiar lista"; }, 2000);
});
document.getElementById("tbody-garantias").addEventListener("click", ev => {
  const a = ev.target.closest(".ir-historial"); if (!a) return;
  sessionStorage.setItem("lockbin_prellenar_busqueda", a.dataset.q);
  sessionStorage.setItem("lockbin_volver_url", "control-baterias.html");
  sessionStorage.setItem("lockbin_volver_texto", "Volver a Control de Baterías");
});
