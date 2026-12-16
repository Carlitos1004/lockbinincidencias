// =========================================================================
// ÓRDENES DE MONTAJE (manager): revisar lo anotado por los montadores y aplicarlo.
// Aplicar una línea = poner el nº de contenedor en `contenedores` (del contenedor donde está el MC)
// + anotar «Montaje» en la Vida del equipo. Tablas: ordenes_montaje, montaje_lineas (SQL 120).
// =========================================================================
const $ = id => document.getElementById(id);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const etiq = e => e === "Abierta" ? "Abierta" : "Cerrada";   // Enviada / Revisada se muestran como «Cerrada»
const claseEst = e => e === "Abierta" ? "Abierta" : "Revisada";
const codigo = n => "MON-" + String(n).padStart(3, "0");
const fmtFecha = f => f ? new Date(String(f).slice(0, 10) + "T00:00:00").toLocaleDateString("es-ES") : "—";
const norm = t => String(t || "").trim().toUpperCase().replace(/\s+/g, "");

let miNombre = null;
(async () => { const { data: { user } } = await supabaseClient.auth.getUser(); if (!user) return; const { data } = await supabaseClient.from("perfiles").select("nombre").eq("id", user.id).maybeSingle(); miNombre = (data && data.nombre) || user.email; })();
let ordenes = [], cuentas = {}, ordenAbierta = null, lineas = [], efectos = {};

function msg(t, ok) { const el = $("om-msg"); el.textContent = t || ""; el.style.color = ok ? "#2e7d32" : "#b3372b"; }

async function cargar() {
  const { data, error } = await supabaseClient.from("ordenes_montaje").select("*").order("creado_en", { ascending: false });
  if (error) { $("om-tbody").innerHTML = `<tr><td colspan="7">Error: ${esc(error.message)} (¿Corriste el SQL 120?)</td></tr>`; return; }
  ordenes = data || [];
  const ids = ordenes.map(o => o.id); cuentas = {};
  for (let i = 0; i < ids.length; i += 100) {
    const { data: ls } = await supabaseClient.from("montaje_lineas").select("orden_id, aplicada_en").in("orden_id", ids.slice(i, i + 100));
    (ls || []).forEach(l => { const c = (cuentas[l.orden_id] = cuentas[l.orden_id] || { n: 0, ap: 0 }); c.n++; if (l.aplicada_en) c.ap++; });
  }
  const sel = $("f-cliente"), previo = sel.value;
  sel.innerHTML = `<option value="">Todos los clientes</option>` + [...new Set(ordenes.map(o => o.cliente))].sort().map(c => `<option>${esc(c)}</option>`).join("");
  sel.value = previo;
  pintarLista();
}

function pintarLista() {
  const fe = $("f-estado").value, fc = $("f-cliente").value;
  const v = ordenes.filter(o => (!fe || (fe === "Abierta" ? o.estado === "Abierta" : o.estado !== "Abierta")) && (!fc || o.cliente === fc));
  $("om-tbody").innerHTML = v.map(o => {
    const c = cuentas[o.id] || { n: 0, ap: 0 };
    return `<tr><td><strong>${codigo(o.numero)}</strong></td><td>${esc(o.cliente)}</td><td>${fmtFecha(o.fecha)}</td>
      <td>${esc(o.montador_nombre || "Sin asignar")}</td><td>${c.n}${c.ap ? ` <small>(${c.ap} aplicadas)</small>` : ""}</td>
      <td><span class="om-chip om-${claseEst(o.estado)}">${etiq(o.estado)}</span></td><td><button type="button" class="om-ver" data-id="${o.id}">Abrir</button></td></tr>`;
  }).join("") || `<tr><td colspan="7">No hay órdenes con esos filtros.</td></tr>`;
  $("om-tbody").querySelectorAll(".om-ver").forEach(b => b.onclick = () => abrir(b.dataset.id));
}
["f-estado", "f-cliente"].forEach(id => $(id).addEventListener("change", pintarLista));
$("f-refrescar").onclick = async () => {
  const btn = $("f-refrescar"); btn.disabled = true;
  try {
    await cargar();
    // si hay una orden abierta, se recargan también sus líneas
    if (ordenAbierta && !$("om-detalle").hidden) { const id = ordenAbierta.id; if (ordenes.some(o => o.id === id)) await abrir(id); }
    const hora = new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    msg(`↻ Actualizado a las ${hora}: ${ordenes.length} órdenes.`, true);
  } finally { btn.disabled = false; }
};

// ---------- Detalle ----------
async function abrir(id) {
  ordenAbierta = ordenes.find(o => o.id === id);
  const det = $("om-detalle"); det.hidden = false; det.innerHTML = "Cargando…";
  det.scrollIntoView({ behavior: "smooth" });
  const { data, error } = await supabaseClient.from("montaje_lineas").select("*").eq("orden_id", id).order("creado_en");
  if (error) { det.textContent = "Error: " + error.message; return; }
  lineas = data || [];
  await calcularEfectos();
  pintarDetalle();
}

// Para cada línea: en qué contenedor está el MC, qué número tiene hoy y si habría choque
async function calcularEfectos() {
  efectos = {};
  const mcs = [...new Set(lineas.map(l => l.m_control))];
  const info = await resolverContenedores(supabaseClient, mcs);
  const { data: eqs } = await supabaseClient.from("equipos").select("m_control, cliente, imei").in("m_control", mcs);
  const eqPor = {}; (eqs || []).forEach(e => { eqPor[e.m_control] = e; });
  let todos = [];
  for (let d = 0; ; d += 1000) {
    const { data } = await supabaseClient.from("contenedores").select("contenedor_id, numero, nota").range(d, d + 999);
    todos = todos.concat(data || []); if (!data || data.length < 1000) break;
  }
  const porNum = {}; todos.forEach(c => { if (c.numero) (porNum[norm(c.numero)] = porNum[norm(c.numero)] || []).push(c.contenedor_id); });
  const filaCont = {}; todos.forEach(c => { filaCont[c.contenedor_id] = c; });
  lineas.forEach(l => {
    const cid = info.contenedorDe[l.m_control] || l.m_control, actual = info.numeros[cid] || "", eq = eqPor[l.m_control];
    let estado = "ok", texto = `Pondrá el Nº ${l.numero_contenedor} al contenedor ${cid}`;
    const otros = (porNum[norm(l.numero_contenedor)] || []).filter(x => x !== cid);
    if (l.aplicada_en) { estado = "hecho"; texto = "Ya aplicada"; }
    else if (!eq) { estado = "aviso"; texto = "El MC no existe en Equipos"; }
    else if (actual && norm(actual) === norm(l.numero_contenedor)) { estado = "igual"; texto = `Ya tiene el Nº ${actual} (solo se anotará en la Vida)`; }
    else if (actual) { estado = "aviso"; texto = `Ya tiene el Nº ${actual}: aplicar lo reemplaza`; }
    else if (otros.length) { estado = "aviso"; texto = `El Nº ${l.numero_contenedor} ya lo tiene el contenedor ${otros.join(", ")}`; }
    efectos[l.id] = { cid, actual, eq, estado, texto, nota: (filaCont[cid] || {}).nota || null };
  });
}

function pintarDetalle() {
  const o = ordenAbierta, det = $("om-detalle");
  const pendientes = lineas.filter(l => !l.aplicada_en);
  det.innerHTML = `<h3 style="margin-top:0;">${codigo(o.numero)} · ${esc(o.cliente)} <span class="om-chip om-${claseEst(o.estado)}">${etiq(o.estado)}</span></h3>
    <div class="om-info">${fmtFecha(o.fecha)} · ${esc(o.montador_nombre || "sin asignar")}${o.comentario ? `<br>💬 ${esc(o.comentario)}` : ""}</div>
    <table class="tabla-revision" style="margin-top:12px;"><thead><tr><th><input type="checkbox" id="d-todas" title="Marcar las sin avisos"></th><th>MC</th><th>Nº contenedor</th><th>Lo que anotó</th><th>Efecto al aplicar</th></tr></thead>
    <tbody>${lineas.map(l => {
      const e = efectos[l.id];
      return `<tr><td><input type="checkbox" class="d-chk" data-id="${l.id}" ${l.aplicada_en ? "disabled" : (e.estado === "ok" || e.estado === "igual" ? "checked" : "")}></td>
        <td><strong>${esc(l.m_control)}</strong><br><small>${esc(e.cid !== l.m_control ? "contenedor " + e.cid : "")}</small></td><td><strong>${esc(l.numero_contenedor)}</strong></td>
        <td>${l.nota ? esc(l.nota) + "<br>" : ""}${l.aviso ? `<span class="om-av">⚠️ ${esc(l.aviso)}</span>` : "<span class='om-info'>sin avisos</span>"}</td>
        <td class="${e.estado === "aviso" ? "om-av" : e.estado === "hecho" ? "om-ok" : ""}">${e.estado === "aviso" ? "⚠️ " : e.estado === "hecho" ? "✅ " : ""}${esc(e.texto)}</td></tr>`;
    }).join("") || `<tr><td colspan="5">Sin líneas.</td></tr>`}</tbody></table>
    ${o.estado !== "Revisada" ? `<div class="om-filtros" style="margin-top:12px;"><label>Asignada a <select id="d-montador">${opcionesMontadores(o.asignado_a)}</select></label>
      <button type="button" class="om-btn sec" id="d-asignar">Guardar asignación</button></div>` : ""}
    <div class="om-acciones">
      <button type="button" class="om-btn" id="d-aplicar" ${pendientes.length ? "" : "disabled"}>✅ Aplicar las marcadas</button>
      <button type="button" class="om-btn sec" id="d-reabrir" ${o.estado === "Abierta" ? "disabled" : ""}>↩ Reabrir (el montador puede seguir añadiendo)</button>
      <button type="button" class="om-btn sec" id="d-revisada" ${o.estado === "Revisada" ? "disabled" : ""}>🔒 Cerrar la orden</button>
      <button type="button" class="om-btn peligro" id="d-borrar">🗑 Borrar orden</button>
      <button type="button" class="om-btn sec" id="d-cerrar">Cerrar</button>
    </div>`;
  $("d-todas").onchange = ev => det.querySelectorAll(".d-chk:not(:disabled)").forEach(c => { c.checked = ev.target.checked ? ["ok", "igual"].includes(efectos[c.dataset.id].estado) : false; });
  $("d-aplicar").onclick = aplicar;
  if ($("d-asignar")) $("d-asignar").onclick = asignar;
  $("d-cerrar").onclick = () => { det.hidden = true; };
  $("d-reabrir").onclick = () => cambiarEstado("Abierta");
  $("d-revisada").onclick = () => cambiarEstado("Revisada");
  $("d-borrar").onclick = borrar;
}

async function aplicar() {
  const marcadas = [...document.querySelectorAll(".d-chk:checked")].map(c => lineas.find(l => l.id === c.dataset.id)).filter(Boolean);
  if (!marcadas.length) { msg("Marca al menos una línea."); return; }
  const conAviso = marcadas.filter(l => efectos[l.id].estado === "aviso").length;
  if (!confirm(`Se aplicarán ${marcadas.length} línea(s)${conAviso ? `, ${conAviso} de ellas con aviso (reemplazan un número o no se encontró el MC)` : ""}.\n\n¿Continuar?`)) return;
  $("d-aplicar").disabled = true;
  const fallos = []; let hechas = 0;
  for (const l of marcadas) {
    const e = efectos[l.id];
    try {
      const { error } = await supabaseClient.from("contenedores").upsert({ contenedor_id: e.cid, numero: l.numero_contenedor, nota: e.nota, actualizado_en: new Date().toISOString() }, { onConflict: "contenedor_id" });
      if (error) throw error;
      const { error: eV } = await supabaseClient.from("historial_equipo").insert({
        imei: e.eq ? e.eq.imei || null : null, mc: l.m_control, tipo_evento: "Montaje", cliente: ordenAbierta.cliente, fecha: l.creado_en,
        notas: `Montado en el contenedor Nº ${l.numero_contenedor} (${codigo(ordenAbierta.numero)}, ${ordenAbierta.montador_nombre || ordenAbierta.usuario_nombre || "montador"})${l.nota ? " · " + l.nota : ""}`
      });
      if (eV) throw eV;
      const { error: eL } = await supabaseClient.from("montaje_lineas").update({ aplicada_en: new Date().toISOString() }).eq("id", l.id);
      if (eL) throw eL;
      hechas++;
    } catch (err) { fallos.push(`${l.m_control}: ${err.message || err}`); }
  }
  msg(`✅ ${hechas} aplicada(s)` + (fallos.length ? `\n⚠️ ${fallos.length} con problema:\n` + fallos.join("\n") : ""), !fallos.length);
  await abrir(ordenAbierta.id);
  await cargar();
}

async function cambiarEstado(estado, silencioso) {
  const cambios = { estado };
  if (estado === "Revisada") { cambios.revisada_en = new Date().toISOString(); cambios.revisada_por = miNombre; }
  if (estado === "Abierta") { cambios.enviada_en = null; cambios.revisada_en = null; }
  if (!silencioso && estado === "Abierta" && !confirm("¿Reabrir la orden para que el montador pueda seguir añadiendo equipos?")) return;
  const { error } = await supabaseClient.from("ordenes_montaje").update(cambios).eq("id", ordenAbierta.id);
  if (error) { msg("No se pudo cambiar el estado: " + error.message); return; }
  ordenAbierta.estado = estado;
  await cargar(); pintarDetalle();
  if (!silencioso) msg(`Orden ${estado === "Abierta" ? "reabierta" : "cerrada"}.`, true);
}

async function borrar() {
  if (!confirm(`¿Borrar ${codigo(ordenAbierta.numero)} y todas sus líneas? Lo ya aplicado a Contenedores y a la Vida NO se deshace.`)) return;
  const { error } = await supabaseClient.from("ordenes_montaje").delete().eq("id", ordenAbierta.id);
  if (error) { msg("No se pudo borrar: " + error.message); return; }
  $("om-detalle").hidden = true; ordenAbierta = null; await cargar(); msg("Orden borrada.", true);
}

// ---------- Crear órdenes y asignarlas ----------
let montadores = [];
const opcionesMontadores = sel => `<option value="">Sin asignar</option>` + montadores.map(m => `<option value="${m.id}" ${m.id === sel ? "selected" : ""}>${esc(m.nombre)}</option>`).join("");

async function cargarMontadores() {
  const { data, error } = await supabaseClient.rpc("montaje_montadores");
  montadores = error ? [] : (data || []);
  if (error) console.warn("montaje_montadores:", error.message);
}

$("nv-abrir").onclick = async () => {
  $("nv-form").hidden = false; $("nv-abrir").hidden = true;
  $("nv-fecha").value = new Date().toISOString().slice(0, 10);
  const { data } = await supabaseClient.rpc("montaje_clientes");
  $("nv-cliente").innerHTML = `<option value="">— Elige el cliente —</option>` + (data || []).map(c => `<option value="${esc(c.cliente)}">${esc(c.cliente)}</option>`).join("");
  $("nv-montador").innerHTML = opcionesMontadores(null).replace("Sin asignar", "Sin asignar (la toma quien quiera)");
};
$("nv-cancelar").onclick = () => { $("nv-form").hidden = true; $("nv-abrir").hidden = false; };
$("nv-crear").onclick = async () => {
  const cliente = $("nv-cliente").value;
  if (!cliente) { msg("Elige el cliente."); return; }
  const asignado = $("nv-montador").value || null, m = montadores.find(x => x.id === asignado);
  const { data: { user } } = await supabaseClient.auth.getUser();
  const fila = { cliente, comentario: $("nv-comentario").value.trim() || null,
    usuario_id: user.id, usuario_nombre: miNombre, asignado_a: asignado, montador_nombre: m ? m.nombre : null };
  if ($("nv-fecha").value) fila.fecha = $("nv-fecha").value;
  const { data, error } = await supabaseClient.from("ordenes_montaje").insert(fila).select().single();
  if (error) { msg("No se pudo crear: " + error.message + " (¿Corriste el SQL 121?)"); return; }
  $("nv-form").hidden = true; $("nv-abrir").hidden = false; $("nv-comentario").value = "";
  await cargar();
  msg(`✅ ${codigo(data.numero)} creada${m ? " y asignada a " + m.nombre : " (sin asignar)"}.`, true);
};

async function asignar() {
  const id = $("d-montador").value || null, m = montadores.find(x => x.id === id);
  const { error } = await supabaseClient.from("ordenes_montaje").update({ asignado_a: id, montador_nombre: m ? m.nombre : null }).eq("id", ordenAbierta.id);
  if (error) { msg("No se pudo asignar: " + error.message); return; }
  ordenAbierta.asignado_a = id; ordenAbierta.montador_nombre = m ? m.nombre : null;
  await cargar(); pintarDetalle();
  msg(id ? `Asignada a ${m.nombre}.` : "Orden sin asignar.", true);
}

cargarMontadores().then(cargar);
