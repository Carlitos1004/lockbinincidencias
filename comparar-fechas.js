// =========================================================================
// COMPARAR FECHAS DE ENTREGA (UI) — solo manager
// 1) Lee el Excel FechasEntregasEquipos en el navegador.
// 2) Lo compara con fechas_entrega (y con equipos) leyendo Supabase.
// 3) Muestra qué coincide / falta / difiere / está en conflicto.
// 4) Importa solo lo que el manager aprueba. Nada se borra nunca.
// Requiere haber corrido sql/71-fechas-entrega-factura-contrato.sql
// =========================================================================

const CF_LOTE = 300;
const CF_MAX_FILAS = 300;

let cfResultado = null;

const cfArchivo = document.getElementById("cf-archivo");
const cfBtnAnalizar = document.getElementById("cf-analizar");
const cfSalida = document.getElementById("cf-salida");
const cfEstado = document.getElementById("cf-estado");

cfArchivo.addEventListener("change", () => { cfBtnAnalizar.disabled = !cfArchivo.files.length; });

function cfEsc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function cfLeerLibro(archivo) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = e => {
      try { resolve(XLSX.read(new Uint8Array(e.target.result), { type: "array", cellDates: true })); }
      catch (err) { reject(err); }
    };
    lector.onerror = () => reject(new Error("No se pudo leer el archivo"));
    lector.readAsArrayBuffer(archivo);
  });
}

function cfHoja(libro, nombre) {
  const h = libro.Sheets[nombre];
  return h ? XLSX.utils.sheet_to_json(h, { defval: null }) : null;
}

async function cfLeerTabla(tabla, columnas) {
  const todas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabaseClient.from(tabla).select(columnas).range(desde, desde + 999);
    if (error) throw new Error(`${tabla}: ${error.message}`);
    todas.push(...data);
    if (data.length < 1000) break;
  }
  return todas;
}

cfBtnAnalizar.addEventListener("click", async () => {
  cfBtnAnalizar.disabled = true;
  cfSalida.innerHTML = "";
  cfEstado.textContent = "Leyendo el Excel...";
  try {
    const libro = await cfLeerLibro(cfArchivo.files[0]);
    const eq = cfHoja(libro, "Equipos nuevos");
    const ms = cfHoja(libro, "Módulos sueltos");
    if (!eq) throw new Error('No encuentro la hoja "Equipos nuevos". ¿Es el archivo FechasEntregasEquipos?');
    const archivo = cfLeerArchivo(eq, ms || []);

    cfEstado.textContent = "Leyendo lo que ya hay en el sistema...";
    const bd = await cfLeerTabla("fechas_entrega", "identificador,cliente,fecha_entrega,fecha_factura,fecha_inicio_contrato");
    const equipos = await cfLeerTabla("equipos", "m_control,cliente,imei");

    cfResultado = cfComparar(archivo, bd, equipos);
    cfResultado._totales = { archivo: archivo.filas.length, bd: bd.length, equipos: equipos.length };
    cfResultado._imeiPorMc = equipos.filter(e => e.imei).map(e => [String(e.m_control).trim().toUpperCase(), e.imei]);
    cfEstado.textContent = "";
    cfPintar();
  } catch (err) {
    cfEstado.innerHTML = `<span class="resultado-msg resultado-error" style="display:block;">❌ ${cfEsc(err.message)}${/fecha_factura|fecha_inicio_contrato/.test(err.message) ? "<br>Corre primero <strong>sql/71-fechas-entrega-factura-contrato.sql</strong> en Supabase." : ""}</span>`;
  } finally {
    cfBtnAnalizar.disabled = false;
  }
});

function cfTabla(titulo, cabecera, filas, abierto) {
  const mostrar = filas.slice(0, CF_MAX_FILAS);
  const mas = filas.length > mostrar.length ? `<p style="margin:6px 0;">Se muestran las primeras ${CF_MAX_FILAS}. Descarga el CSV para ver todas.</p>` : "";
  return `<details class="caja-formulario" style="margin-top:12px;" ${abierto ? "open" : ""}>
    <summary style="cursor:pointer;font-weight:600;">${titulo}</summary>
    <div class="tabla-garantias-wrap" style="margin-top:8px;overflow-x:auto;">
      <table class="tabla-revision"><thead><tr>${cabecera.map(c => `<th>${c}</th>`).join("")}</tr></thead>
      <tbody>${mostrar.join("") || `<tr><td colspan="${cabecera.length}">Nada que mostrar</td></tr>`}</tbody></table>
    </div>${mas}</details>`;
}

function cfPintar() {
  const r = cfResultado;
  const f = d => d || "—";
  const tarjeta = (n, t) => `<div class="caja-formulario" style="flex:1;min-width:150px;text-align:center;"><div style="font-size:1.6rem;font-weight:700;">${n}</div><div>${t}</div></div>`;

  const html = [];
  html.push(`<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:16px;">
    ${tarjeta(r.nuevos.length, "Nuevos (faltan en el sistema)")}
    ${tarjeta(r.completar.length, "Se pueden completar (factura/contrato)")}
    ${tarjeta(r.difieren.length, "Fechas distintas")}
    ${tarjeta(r.conflictos.length, "MC repetidos con datos distintos")}
    ${tarjeta(r.iguales.length, "Ya iguales")}
  </div>
  <p style="margin-top:10px;">Archivo: ${r._totales.archivo} filas (${r.repetidosIguales} repetidas idénticas, ${r.sinIdentificador} sin identificador, descartadas). En el sistema: ${r._totales.bd} fechas de entrega y ${r._totales.equipos} equipos. Solo en el sistema (no tocados): ${r.soloBD.length}.</p>`);

  if (r.difieren.length) {
    html.push(`<div class="caja-formulario" style="margin-top:12px;">
      <label style="cursor:pointer;"><input type="checkbox" id="cf-usar-todas">
      <strong>Usar la fecha del archivo en TODAS las fechas distintas (${r.difieren.length})</strong></label>
      <p style="margin:6px 0 0;">Se aplica a las ${r.difieren.length}, no solo a las que se ven en la tabla. Si no lo marcas, solo se cambian las que marques una a una.</p>
    </div>`);
  }
  html.push(cfTabla(`Fechas distintas (${r.difieren.length}) — marca las que quieras sustituir por la del archivo`,
    ["Usar archivo", "Identificador", "Campo", "Sistema", "Archivo"],
    r.difieren.map(d => `<tr><td><input type="checkbox" class="cf-usar" data-id="${cfEsc(d.id)}"></td><td>${cfEsc(d.id)}</td>
      <td>${d.campos.join(", ")}</td>
      <td>E: ${f(d.bd.fecha_entrega)}<br>F: ${f(d.bd.fecha_factura)}<br>C: ${f(d.bd.fecha_inicio_contrato)}</td>
      <td>E: ${f(d.archivo.entrega)}<br>F: ${f(d.archivo.factura)}<br>C: ${f(d.archivo.contrato)}</td></tr>`), r.difieren.length > 0));

  html.push(cfTabla(`MC repetidos con datos distintos (${r.conflictos.length}) — normalmente son equipos que pasaron de un cliente a otro; por defecto se guarda todo`,
    ["Identificador", "En el sistema", "Elegir"],
    r.conflictos.map(c => `<tr><td>${cfEsc(c.id)}</td>
      <td>${c.bd ? `${cfEsc(c.bd.cliente)}<br>E: ${f(c.bd.fecha_entrega)}` : "—"}</td>
      <td><select class="cf-conf" data-id="${cfEsc(c.id)}"><option value="auto" selected>Automático: la entrega más reciente es la actual y todas quedan en el historial</option><option value="-1">Omitir (no importar)</option>
      ${c.variantes.map((v, i) => `<option value="${i}">Solo esta es la actual: ${cfEsc(v.cliente)} · entrega ${f(v.entrega)} · factura ${f(v.factura)} · contrato ${f(v.contrato)}</option>`).join("")}</select></td></tr>`), r.conflictos.length > 0));

  html.push(cfTabla(`Nuevos (${r.nuevos.length})`, ["Identificador", "Cliente", "Entrega", "Factura", "Contrato"],
    r.nuevos.map(n => `<tr><td>${cfEsc(n.id)}</td><td>${cfEsc(n.cliente)}</td><td>${f(n.entrega)}</td><td>${f(n.factura)}</td><td>${f(n.contrato)}</td></tr>`)));

  html.push(cfTabla(`Se completan con factura/contrato (${r.completar.length})`, ["Identificador", "Entrega", "Factura (archivo)", "Contrato (archivo)"],
    r.completar.map(n => `<tr><td>${cfEsc(n.id)}</td><td>${f(n.bd.fecha_entrega || n.archivo.entrega)}</td><td>${f(n.archivo.factura)}</td><td>${f(n.archivo.contrato)}</td></tr>`)));

  if (r.clientesDistintos.length) {
    html.push(cfTabla(`Mismo identificador, cliente escrito distinto (${r.clientesDistintos.length}) — solo informativo`, ["Identificador", "Sistema", "Archivo"],
      r.clientesDistintos.map(c => `<tr><td>${cfEsc(c.id)}</td><td>${cfEsc(c.bd)}</td><td>${cfEsc(c.archivo)}</td></tr>`)));
  }

  html.push(cfTabla(`Equipos del sistema que seguirían SIN fecha de entrega (${r.equiposSinFecha.length})`, ["MC", "Cliente"],
    r.equiposSinFecha.map(e => `<tr><td>${cfEsc(e.m_control)}</td><td>${cfEsc(e.cliente)}</td></tr>`)));

  html.push(cfTabla(`MC del archivo que no existen en la tabla de equipos (${r.equiposEnArchivoNoEnBD.length}) — solo informativo`, ["MC"],
    r.equiposEnArchivoNoEnBD.map(m => `<tr><td>${cfEsc(m)}</td></tr>`)));

  html.push(`<div class="caja-formulario" style="margin-top:16px;">
    <p style="font-weight:600;">Descargar informe</p>
    <button class="btn-secundario btn-compacto" type="button" id="cf-csv">Descargar CSV completo</button>
  </div>
  <div class="caja-formulario" style="margin-top:16px;">
    <p style="font-weight:600;">Importar</p>
    <p>Se importarán: los nuevos, los completados, las «fechas distintas» que marques y los «repetidos» donde elijas una opción. No se borra nada.</p>
    <button class="btn-primario" type="button" id="cf-importar">Importar lo aprobado</button>
    <div id="cf-resultado" style="margin-top:10px;"></div>
  </div>`);

  cfSalida.innerHTML = html.join("");
  const todas = document.getElementById("cf-usar-todas");
  if (todas) todas.addEventListener("change", () => {
    document.querySelectorAll(".cf-usar").forEach(c => { c.checked = todas.checked; c.disabled = todas.checked; });
  });
  document.getElementById("cf-csv").addEventListener("click", cfDescargarCsv);
  document.getElementById("cf-importar").addEventListener("click", cfImportar);
}

function cfDescargarCsv() {
  const r = cfResultado;
  const l = [["categoria", "identificador", "cliente", "entrega_archivo", "factura_archivo", "contrato_archivo", "entrega_sistema", "factura_sistema", "contrato_sistema", "detalle"]];
  const a = (cat, id, ar, bd, det) => l.push([cat, id, ar?.cliente || bd?.cliente || "", ar?.entrega || "", ar?.factura || "", ar?.contrato || "",
    bd?.fecha_entrega || "", bd?.fecha_factura || "", bd?.fecha_inicio_contrato || "", det || ""]);
  r.nuevos.forEach(n => a("nuevo", n.id, n, null));
  r.completar.forEach(n => a("completar", n.id, n.archivo, n.bd));
  r.difieren.forEach(n => a("difiere", n.id, n.archivo, n.bd, n.campos.join("+")));
  r.conflictos.forEach(c => c.variantes.forEach(v => a("conflicto", c.id, v, c.bd)));
  r.clientesDistintos.forEach(c => l.push(["cliente_distinto", c.id, c.archivo, "", "", "", "", "", "", "sistema: " + c.bd]));
  r.equiposSinFecha.forEach(e => l.push(["equipo_sin_fecha", e.m_control, e.cliente || "", "", "", "", "", "", "", ""]));
  r.soloBD.forEach(b => a("solo_sistema", b.identificador, null, b));
  const csv = l.map(f => f.map(c => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = "comparacion-fechas-entrega.csv"; link.click();
  URL.revokeObjectURL(url);
}

async function cfImportar() {
  const boton = document.getElementById("cf-importar");
  const caja = document.getElementById("cf-resultado");
  const todas = document.getElementById("cf-usar-todas");
  const usarArchivoEn = (todas && todas.checked)
    ? new Set(cfResultado.difieren.map(d => d.id))
    : new Set([...document.querySelectorAll(".cf-usar:checked")].map(c => c.dataset.id));
  const elegidoConflicto = new Map([...document.querySelectorAll(".cf-conf")].map(s => [s.dataset.id, s.value === "auto" ? "auto" : Number(s.value)]));
  const opcionesImport = { usarArchivoEn, elegidoConflicto };
  const filas = cfPrepararEscritura(cfResultado, opcionesImport);
  if (!filas.length) { caja.textContent = "No hay nada que importar."; return; }
  const nConf = [...elegidoConflicto.values()].filter(v => v === "auto" || v >= 0).length;
  if (!confirm(`Se van a escribir ${filas.length} filas en fechas_entrega (nuevas y actualizadas).\nFechas distintas sustituidas por las del archivo: ${usarArchivoEn.size}.\nRepetidos resueltos: ${nConf} de ${cfResultado.conflictos.length}.\n¿Continuar?`)) return;

  boton.disabled = true;
  try {
    for (let i = 0; i < filas.length; i += CF_LOTE) {
      caja.textContent = `Importando ${Math.min(i + CF_LOTE, filas.length)} de ${filas.length}...`;
      const { error } = await supabaseClient.from("fechas_entrega").upsert(filas.slice(i, i + CF_LOTE), { onConflict: "identificador" });
      if (error) throw new Error(`filas ${i + 1}-${i + CF_LOTE}: ${error.message}`);
    }
    const nHist = await cfGuardarHistorial(opcionesImport, caja);
    caja.innerHTML = `<span class="resultado-msg resultado-ok" style="display:block;">✅ ${filas.length} filas importadas${nHist ? ` y ${nHist} entregas anotadas en el historial de los equipos` : ""}. Vuelve a pulsar «Comparar» para verificar que todo quedó igual.</span>`;
  } catch (err) {
    caja.innerHTML = `<span class="resultado-msg resultado-error" style="display:block;">❌ ${cfEsc(err.message)}. Lo anterior a ese error quedó guardado; puedes repetir sin duplicar.</span>`;
  } finally {
    boton.disabled = false;
  }
}


// Anota en historial_equipo (tipo "Entrega a cliente") cada entrega de los MC repetidos. No duplica si se repite la importación.
async function cfGuardarHistorial(opciones, caja) {
  const eventos = cfEventosHistorial(cfResultado, opciones);
  if (!eventos.length) return 0;
  const mcs = [...new Set(eventos.map(e => e.mc))];
  const clave = (mc, cli, dia) => [mc, cfNormCliente(cli), dia].join("|");
  const ya = new Set();
  for (let i = 0; i < mcs.length; i += 100) {
    const { data, error } = await supabaseClient.from("historial_equipo").select("mc, cliente, fecha").eq("tipo_evento", "Entrega a cliente").in("mc", mcs.slice(i, i + 100));
    if (error) throw new Error("historial: " + error.message);
    (data || []).forEach(h => ya.add(clave(h.mc, h.cliente, String(h.fecha).slice(0, 10))));
  }
  const imeiPorMc = new Map((cfResultado._imeiPorMc || []));
  const nuevas = eventos.filter(e => !ya.has(clave(e.mc, e.cliente, e.entrega))).map(e => ({
    mc: e.mc, imei: imeiPorMc.get(e.mc) || null, tipo_evento: "Entrega a cliente", cliente: e.cliente || null,
    fecha: e.entrega + "T12:00:00Z",
    notas: ["Entrega a cliente", e.factura ? "factura " + e.factura : null, e.contrato ? "inicio contrato " + e.contrato : null, "(importado de FechasEntregasEquipos)"].filter(Boolean).join(" · ")
  }));
  if (nuevas.length) {
    caja.textContent = `Anotando ${nuevas.length} entregas en el historial...`;
    const { error } = await supabaseClient.from("historial_equipo").insert(nuevas);
    if (error) throw new Error("historial: " + error.message);
  }
  return nuevas.length;
}

// =========================================================================
// CONSULTA por MC o serial
// =========================================================================

const csTexto = document.getElementById("cs-texto");
const csResultado = document.getElementById("cs-resultado");
document.getElementById("cs-buscar").addEventListener("click", cfConsultar);
csTexto.addEventListener("keydown", e => { if (e.key === "Enter") cfConsultar(); });

function cfVence(entrega) {
  if (!entrega) return "—";
  const d = new Date(entrega + "T12:00:00");
  d.setDate(d.getDate() + DIAS_GARANTIA);
  return d.toISOString().slice(0, 10);
}

async function cfConsultar() {
  const t = csTexto.value.trim().toUpperCase().replace(/[^A-Z0-9\-_ ]/g, "");
  if (t.length < 3) { csResultado.textContent = "Escribe al menos 3 caracteres."; return; }
  csResultado.textContent = "Buscando...";
  try {
    const patron = `%${t.replace(/ /g, "")}%`;
    const [fe, eq] = await Promise.all([
      supabaseClient.from("fechas_entrega")
        .select("identificador,cliente,fecha_entrega,fecha_factura,fecha_inicio_contrato")
        .ilike("identificador", patron).order("identificador").limit(50),
      supabaseClient.from("equipos")
        .select("m_control,cliente,imei,serie_bateria,serie_cierre,serie_lector")
        .or(["m_control", "imei", "serie_bateria", "serie_cierre", "serie_lector"].map(c => `${c}.ilike.${patron}`).join(","))
        .limit(50)
    ]);
    if (fe.error) throw new Error(fe.error.message);
    if (eq.error) throw new Error(eq.error.message);

    // Fecha de los MC encontrados vía equipos (por si el serial pertenece a un MC)
    const mcs = [...new Set(eq.data.map(e => e.m_control))];
    const porMc = new Map(fe.data.map(r => [r.identificador.toUpperCase(), r]));
    const faltan = mcs.filter(m => !porMc.has(String(m).toUpperCase()));
    if (faltan.length) {
      const extra = await supabaseClient.from("fechas_entrega")
        .select("identificador,cliente,fecha_entrega,fecha_factura,fecha_inicio_contrato").in("identificador", faltan);
      (extra.data || []).forEach(r => porMc.set(r.identificador.toUpperCase(), r));
    }

    const f = d => d || "—";
    const filas = [];
    fe.data.forEach(r => filas.push({ ident: r.identificador, cliente: r.cliente, via: "Fecha registrada", r }));
    eq.data.forEach(e => {
      const campo = ["m_control", "imei", "serie_bateria", "serie_cierre", "serie_lector"].find(c => String(e[c] || "").toUpperCase().includes(t.replace(/ /g, "")));
      if (campo === "m_control" && porMc.has(String(e.m_control).toUpperCase()) && fe.data.some(x => x.identificador === e.m_control)) return;
      filas.push({ ident: e.m_control, cliente: e.cliente, via: campo === "m_control" ? "Equipo" : `Coincide en ${campo.replace("serie_", "serial ")}: ${e[campo]}`, r: porMc.get(String(e.m_control).toUpperCase()) || null });
    });

    if (!filas.length) { csResultado.textContent = "Sin resultados."; return; }
    csResultado.innerHTML = `<div class="tabla-garantias-wrap" style="overflow-x:auto;"><table class="tabla-revision">
      <thead><tr><th>Identificador</th><th>Cliente</th><th>Encontrado como</th><th>Entrega</th><th>Factura</th><th>Inicio contrato</th><th>Garantía</th></tr></thead><tbody>
      ${filas.map(x => `<tr><td>${cfEsc(x.ident)}</td><td>${cfEsc(x.cliente || x.r?.cliente)}</td><td>${cfEsc(x.via)}</td>
        <td>${f(x.r?.fecha_entrega)}</td><td>${f(x.r?.fecha_factura)}</td><td>${f(x.r?.fecha_inicio_contrato)}</td>
        <td>${x.r?.fecha_entrega ? `${calcularGarantiaTiempo(x.r.fecha_entrega)}<br>hasta ${cfVence(x.r.fecha_entrega)}` : "Sin fecha registrada"}</td></tr>`).join("")}
      </tbody></table></div>${filas.length >= 50 ? "<p>Se muestran los primeros resultados; afina la búsqueda.</p>" : ""}`;
  } catch (err) {
    csResultado.innerHTML = `<span class="resultado-msg resultado-error" style="display:block;">❌ ${cfEsc(err.message)}</span>`;
  }
}


// =========================================================================
// PESTAÑAS + HISTORIAL DE ENTREGAS
// Muestra, por MC o serial, la entrega ACTUAL (tabla fechas_entrega) y las anteriores (eventos «Entrega a cliente» del historial del equipo).
// =========================================================================
let hiFilas = [], hiVista = [], hiCargado = false;

function hiPestana(cual) {
  document.getElementById("vista-comparar-box").hidden = cual !== "comparar";
  document.getElementById("vista-hist-box").hidden = cual !== "hist";
  document.getElementById("tab-comparar-btn").classList.toggle("tab-vista-activa", cual === "comparar");
  document.getElementById("tab-hist-btn").classList.toggle("tab-vista-activa", cual === "hist");
  if (cual === "hist") hiCargar();
}
document.getElementById("tab-comparar-btn").addEventListener("click", () => hiPestana("comparar"));
document.getElementById("tab-hist-btn").addEventListener("click", () => hiPestana("hist"));

async function hiCargar() {
  if (hiCargado) return;
  const tb = document.getElementById("hi-tbody");
  try {
    const fe = await cfLeerTabla("fechas_entrega", "identificador,cliente,fecha_entrega,fecha_factura,fecha_inicio_contrato");
    let ev = [];
    for (let d = 0; ; d += 1000) {
      const { data, error } = await supabaseClient.from("historial_equipo").select("mc,cliente,fecha,notas").eq("tipo_evento", "Entrega a cliente").order("id").range(d, d + 999);
      if (error) throw new Error(error.message);
      ev = ev.concat(data || []);
      if (!data || data.length < 1000) break;
    }
    const porMc = {};
    ev.forEach(e => { (porMc[String(e.mc).toUpperCase()] = porMc[String(e.mc).toUpperCase()] || []).push(e); });
    hiFilas = [];
    fe.forEach(r => {
      const id = String(r.identificador).toUpperCase(), historial = porMc[id];
      if (!historial) { hiFilas.push({ id, cliente: r.cliente, entrega: r.fecha_entrega, factura: r.fecha_factura, contrato: r.fecha_inicio_contrato, estado: "unica", varias: false }); return; }
      const lista = historial.map(h => ({ cliente: h.cliente, entrega: String(h.fecha).slice(0, 10), notas: h.notas })).sort((a, b) => b.entrega.localeCompare(a.entrega));
      // La entrega actual está en fechas_entrega; si no aparece entre los eventos, se añade
      if (!lista.some(x => x.entrega === r.fecha_entrega)) lista.unshift({ cliente: r.cliente, entrega: r.fecha_entrega, factura: r.fecha_factura, contrato: r.fecha_inicio_contrato });
      lista.sort((a, b) => String(b.entrega).localeCompare(String(a.entrega)));
      lista.forEach((x, i) => hiFilas.push({ id, cliente: x.cliente, entrega: x.entrega,
        factura: x.factura !== undefined ? x.factura : ((x.notas || "").match(/factura (\d{4}-\d{2}-\d{2})/) || [])[1] || null,
        contrato: x.contrato !== undefined ? x.contrato : ((x.notas || "").match(/contrato (\d{4}-\d{2}-\d{2})/) || [])[1] || null,
        estado: i === 0 ? "actual" : "anterior", varias: true }));
    });
    hiCargado = true;
    hiRender();
  } catch (err) {
    tb.innerHTML = `<tr><td colspan="6">❌ ${cfEsc(err.message)}</td></tr>`;
  }
}

function hiRender() {
  const texto = document.getElementById("hi-texto").value.trim().toUpperCase().replace(/\s+/g, "");
  const desde = document.getElementById("hi-desde").value, hasta = document.getElementById("hi-hasta").value;
  const soloVarias = document.getElementById("hi-varias").checked;
  hiVista = hiFilas.filter(r => (!texto || r.id.includes(texto) || cfNormCliente(r.cliente).replace(/ /g, "").includes(texto.replace(/[^A-Z0-9]/g, "")))
    && (!soloVarias || r.varias) && (!desde || (r.entrega || "") >= desde) && (!hasta || (r.entrega || "") <= hasta))
    .sort((a, b) => a.id.localeCompare(b.id) || String(b.entrega).localeCompare(String(a.entrega)));
  const nMc = new Set(hiFilas.filter(r => r.varias).map(r => r.id)).size;
  document.getElementById("hi-contador").textContent = `${hiVista.length} filas · ${nMc} equipos con varias entregas en total`;
  const f = d => d || "—";
  const MAX = 500;
  document.getElementById("hi-tbody").innerHTML = hiVista.length ? hiVista.slice(0, MAX).map(r => `
    <tr style="${r.estado === "anterior" ? "background:#f4f4f4;color:#666;" : ""}">
      <td>${cfEsc(r.id)}</td><td>${cfEsc(r.cliente || "—")}</td><td>${f(r.entrega)}</td><td>${f(r.factura)}</td><td>${f(r.contrato)}</td>
      <td>${r.estado === "actual" ? "✅ Actual" : r.estado === "anterior" ? "↩️ Anterior" : "Única"}</td></tr>`).join("") + (hiVista.length > MAX ? `<tr><td colspan="6">Se muestran las primeras ${MAX}. Afina el filtro o copia la lista.</td></tr>` : "")
    : `<tr><td colspan="6">Nada con esos filtros.</td></tr>`;
}
["hi-texto", "hi-desde", "hi-hasta", "hi-varias"].forEach(id => document.getElementById(id).addEventListener("input", hiRender));
document.getElementById("hi-copiar").addEventListener("click", async e => {
  const txt = [["Identificador", "Cliente", "Entrega", "Factura", "Inicio contrato", "Estado"], ...hiVista.map(r => [r.id, r.cliente || "", r.entrega || "", r.factura || "", r.contrato || "", r.estado])].map(r => r.join("\t")).join("\n");
  try { await navigator.clipboard.writeText(txt); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
  setTimeout(() => { e.target.textContent = "📋 Copiar lista"; }, 2000);
});
