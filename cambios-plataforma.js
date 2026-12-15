// Cambios de componentes y desvinculaciones en la plataforma (solo manager).
const SIG = { battery: "BA", lock: "CE", reader: "LE" };
const COL = { battery: "serie_bateria", lock: "serie_cierre", reader: "serie_lector" };
const NOMBRE = { battery: "Batería", lock: "Cierre", reader: "Lector" };
const IDS = { battery: "cp-bateria", lock: "cp-cierre", reader: "cp-lector" };
const $ = id => document.getElementById(id);
const mcActual = () => $("cp-mc").value.trim().toUpperCase();
let consultado = null;   // MC consultado

async function puente(params) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) throw new Error("Sesión vencida. Vuelve a entrar.");
  const r = await fetch("/api/lockbin-api?" + new URLSearchParams(params), { headers: { Authorization: `Bearer ${session.access_token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
  return j;
}

async function consultar() {
  const mc = mcActual();
  if (!/^MC\d{4,12}$/.test(mc)) { $("cp-actual").textContent = "Escribe un MC válido (MC + números)."; return null; }
  $("cp-actual").textContent = "Consultando…";
  ["bateria", "cierre", "lector"].forEach(k => { $("cp-act-" + k).textContent = ""; });
  try {
    const j = await puente({ accion: "equipos", serialBoard: mc });
    const e = (j.items || []).find(x => String(x.serialBoard || "").toUpperCase() === mc);
    const { data: loc } = await supabaseClient.from("equipos").select("cliente, estado_montaje, serie_bateria, serie_cierre, serie_lector").eq("m_control", mc).maybeSingle();
    consultado = mc;
    if (!e) {
      $("cp-actual").innerHTML = `⚠️ <strong>${mc}</strong> no está activo en la plataforma (desvinculado o sin setup).` + (loc ? ` En nuestros Equipos: ${loc.estado_montaje || "—"}.` : " Tampoco está en nuestros Equipos.");
      return null;
    }
    $("cp-actual").innerHTML = `✅ <strong>${mc}</strong> · ${e.customerName || e.deviceCustomerName || (loc && loc.cliente) || "sin cliente"} · estado en nuestros Equipos: ${loc ? loc.estado_montaje || "—" : "no está"}`;
    $("cp-act-bateria").textContent = "(ahora: " + (e.serialBattery || "—") + ")";
    $("cp-act-cierre").textContent = "(ahora: " + (e.serialLock || "—") + ")";
    $("cp-act-lector").textContent = "(ahora: " + (e.serialReader || "—") + ")";
    return { e, loc };
  } catch (err) {
    $("cp-actual").textContent = "❌ " + err.message;
    return null;
  }
}
$("cp-consultar").addEventListener("click", consultar);
$("cp-mc").addEventListener("keydown", ev => { if (ev.key === "Enter") consultar(); });
$("cp-mc").addEventListener("input", () => { consultado = null; });
$("cp-conf-desv").addEventListener("change", ev => { $("cp-desvincular").disabled = !ev.target.checked; });

async function datosEquipo(mc) {
  const { data } = await supabaseClient.from("equipos").select("imei, cliente").eq("m_control", mc).maybeSingle();
  return data || {};
}

$("cp-aplicar").addEventListener("click", async () => {
  const mc = mcActual(), sal = $("cp-salida");
  if (!/^MC\d{4,12}$/.test(mc)) { sal.textContent = "Escribe un MC válido."; return; }
  const comps = {};
  for (const k of Object.keys(IDS)) {
    const v = $(IDS[k]).value.trim().toUpperCase();
    if (!v) continue;
    if (!v.startsWith(SIG[k])) { sal.textContent = `El serial de ${NOMBRE[k].toLowerCase()} debería empezar por ${SIG[k]} (escribiste ${v}).`; return; }
    comps[k] = v;
  }
  if (!Object.keys(comps).length) { sal.textContent = "Escribe al menos un serial nuevo."; return; }
  if (!confirm(`En la plataforma, en ${mc}, se pondrá:\n${Object.entries(comps).map(([k, v]) => `${SIG[k]} = ${v}`).join("\n")}\n\n¿Aplicar?`)) return;
  const btn = $("cp-aplicar"); btn.disabled = true; sal.textContent = "Aplicando…";
  try {
    const antes = await consultar();   // para poner el serial anterior en la Vida
    const previos = antes ? { battery: antes.e.serialBattery, lock: antes.e.serialLock, reader: antes.e.serialReader } : {};
    const r = await componentesEnPlataforma(supabaseClient, mc, comps);
    if (r.resultado === "no_esta_en_plataforma") { sal.textContent = `⚠️ ${mc} no está activo en la plataforma: no se cambió nada.`; return; }
    const ETIQ = { cambiado: "✅ cambiado", sin_cambio: "ya estaba así", error: "❌ error", no_intentado: "— no intentado" };
    let texto = (r.ok ? "🌐 Aplicado." : "⚠️ No se pudo completar" + (r.mensaje ? " (" + r.mensaje + ")" : "") + ". Puedes volver a pulsar: lo ya aplicado no se repite.") + "\n" +
      (r.componentes || []).map(c => `  ${SIG[c.componente]}: ${c.valor} → ${ETIQ[c.resultado] || c.resultado}`).join("\n");
    const hechos = (r.componentes || []).filter(c => c.resultado === "cambiado" || c.resultado === "sin_cambio");
    const cambiados = hechos.filter(c => c.resultado === "cambiado");
    if (hechos.length) {
      const eq = await datosEquipo(mc);
      const nota = $("cp-nota").value.trim();
      let vida = false;
      for (const c of cambiados) {
        const notas = `${NOMBRE[c.componente]}: ${previos[c.componente] || "—"} → ${c.valor} (cambio manual en plataforma)${nota ? " · " + nota : ""}`;
        const { error } = await supabaseClient.from("historial_equipo").insert({ imei: eq.imei || null, mc, tipo_evento: "Cambio de componente", cliente: eq.cliente || null, [COL[c.componente]]: c.valor, notas });
        if (error) texto += `\n⚠️ No se pudo anotar en la Vida (${c.componente}): ${error.message}`; else vida = true;
        // si la pieza era del stock entregado a un cliente, queda como instalada
        await supabaseClient.from("entregas_cliente_items").update({ estado: "Instalada", mc_instalado: mc, instalada_en: new Date().toISOString() }).eq("serial", c.valor).eq("estado", "En stock del cliente");
      }
      const upd = { actualizado_en: new Date().toISOString() };
      hechos.forEach(c => { upd[COL[c.componente]] = c.valor; });
      const { error: eU } = await supabaseClient.from("equipos").update(upd).eq("m_control", mc);
      if (eU) texto += `\n⚠️ No se pudo actualizar nuestra ficha de Equipos: ${eU.message}`;
      if (vida && eq.imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: eq.imei });
      if (vida) texto += "\n📒 Anotado en la Vida del equipo.";
    }
    sal.textContent = texto;
    ["bateria", "cierre", "lector"].forEach(k => { $("cp-" + k).value = ""; });
    await consultar();
  } catch (e) { sal.textContent = "❌ " + e.message; }
  finally { btn.disabled = false; }
});

const mcsDeLista = () => [...new Set((($("cp-desv-lista").value || "").toUpperCase().match(/MC\d{4,12}/g)) || [])];
$("cp-desv-lista").addEventListener("input", () => {
  const n = mcsDeLista().length;
  $("cp-desv-cuenta").textContent = n ? `${n} MC detectado(s). Se desvincularán estos y no el de arriba.` : "Si lo dejas vacío, se desvincula solo el MC de arriba.";
});

// Desvincula un MC: plataforma + Vida + Equipos. Devuelve {ok, texto}
async function desvincularUno(mc, nota) {
  const r = await desvincularEnPlataforma(supabaseClient, mc);
  const T = { desvinculado: "🔓 dado de baja en la plataforma", ya_dado_de_baja: "ℹ️ ya estaba dado de baja", no_esta_en_plataforma: "ℹ️ no tenía equipo en la plataforma (ya desvinculado)" };
  if (!r.ok) return { ok: false, texto: `⚠️ ${mc}: la plataforma no aceptó la baja${r.mensaje ? " (" + r.mensaje + ")" : ""}.` };
  const extra = [];
  const eq = await datosEquipo(mc);
  if (r.resultado === "desvinculado") {
    const { error } = await supabaseClient.from("historial_equipo").insert({ imei: eq.imei || null, mc, tipo_evento: "Desvinculación", cliente: eq.cliente || null, notas: "Desvinculado manualmente en la plataforma" + (nota ? " · " + nota : "") });
    if (error) extra.push("⚠️ no se anotó en la Vida (" + error.message + ")"); else { extra.push("📒 Vida"); if (eq.imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: eq.imei }); }
  }
  const { error: eU } = await supabaseClient.from("equipos").update({ estado_montaje: "Desvinculado", actualizado_en: new Date().toISOString() }).eq("m_control", mc);
  extra.push(eU ? "⚠️ no se marcó Desvinculado en Equipos (" + eU.message + ")" : "✅ Equipos");
  return { ok: true, texto: `${mc}: ${T[r.resultado] || r.resultado} · ${extra.join(" · ")}` };
}

$("cp-desvincular").addEventListener("click", async () => {
  const sal = $("cp-salida");
  const lista = mcsDeLista();
  const mcs = lista.length ? lista : [mcActual()].filter(m => /^MC\d{4,12}$/.test(m));
  if (!mcs.length) { sal.textContent = "Escribe un MC válido, o pega una lista de MC."; return; }
  if (!confirm(`Se DARÁ DE BAJA en la plataforma ${mcs.length === 1 ? mcs[0] : mcs.length + " equipos:\n" + mcs.join(", ")}.\nDejarán de comunicar.\n\n¿Continuar?`)) return;
  const btn = $("cp-desvincular"); btn.disabled = true;
  const nota = $("cp-nota").value.trim();
  const lineas = []; let fallos = 0;
  try {
    for (let k = 0; k < mcs.length; k++) {   // uno tras otro: una baja no debe repetirse a ciegas
      sal.textContent = `Desvinculando ${k + 1} de ${mcs.length}: ${mcs[k]}…\n` + lineas.join("\n");
      const r = await desvincularUno(mcs[k], nota).catch(e => ({ ok: false, texto: `❌ ${mcs[k]}: ${e.message}` }));
      if (!r.ok) fallos++;
      lineas.push(r.texto);
    }
    sal.textContent = (fallos ? `⚠️ ${mcs.length - fallos} de ${mcs.length} desvinculados; ${fallos} con problema (puedes volver a lanzar solo esos).` : `✅ ${mcs.length} desvinculado(s).`) + "\n" + lineas.join("\n");
    $("cp-conf-desv").checked = false;
    if (!fallos) $("cp-desv-lista").value = "";
    $("cp-desv-lista").dispatchEvent(new Event("input"));
  } finally { btn.disabled = !$("cp-conf-desv").checked; }
});

// =========================================================================
// CAMBIO POR LOTES: una línea por equipo («MC  serial [serial…]»), con vista previa antes de aplicar
// =========================================================================
const TIPO_POR_PREFIJO = { BA: "battery", CE: "lock", LE: "reader" };
let lote = [];   // [{ mc, comps, e, estado, texto }]

function leerLote() {
  const filas = [], problemas = [];
  ($("cp-lote-texto").value || "").toUpperCase().split(/\r?\n/).forEach((linea, i) => {
    const toks = linea.split(/[\s,;\t]+/).map(t => t.trim()).filter(Boolean);
    if (!toks.length) return;
    const mc = toks.find(t => /^MC\d{4,12}$/.test(t));
    if (!mc) { problemas.push(`Línea ${i + 1}: no encuentro un MC (${linea.trim()})`); return; }
    const comps = {};
    toks.filter(t => t !== mc).forEach(t => {
      const tipo = TIPO_POR_PREFIJO[t.slice(0, 2)];
      if (!tipo || !/^[A-Z]{2}\d{4,}$/.test(t)) { problemas.push(`Línea ${i + 1}: «${t}» no parece un serial (BA…, CE… o LE…)`); return; }
      if (comps[tipo] && comps[tipo] !== t) problemas.push(`Línea ${i + 1}: dos seriales de ${NOMBRE[tipo].toLowerCase()} para ${mc}`);
      comps[tipo] = t;
    });
    if (!Object.keys(comps).length) { problemas.push(`Línea ${i + 1}: ${mc} no trae ningún serial nuevo`); return; }
    filas.push({ mc, comps });
  });
  // duplicados dentro del propio lote
  const vistoMc = {}, vistoSerial = {};
  filas.forEach(f => {
    Object.entries(f.comps).forEach(([k, v]) => {
      const clave = f.mc + "|" + k;
      if (vistoMc[clave]) problemas.push(`${f.mc}: ${NOMBRE[k].toLowerCase()} repetido en el lote`);
      vistoMc[clave] = true;
      if (vistoSerial[v] && vistoSerial[v] !== f.mc) problemas.push(`El serial ${v} aparece en ${vistoSerial[v]} y en ${f.mc}`);
      vistoSerial[v] = f.mc;
    });
  });
  return { filas, problemas };
}

$("cp-lote-texto").addEventListener("input", () => {
  lote = []; $("cp-lote-aplicar").disabled = true; $("cp-lote-tabla").innerHTML = "";
  const n = leerLote().filas.length;
  $("cp-lote-cuenta").textContent = n ? `${n} equipo(s) detectado(s).` : "Una línea por equipo.";
});

$("cp-lote-revisar").addEventListener("click", async () => {
  const sal = $("cp-lote-salida"), { filas, problemas } = leerLote();
  lote = []; $("cp-lote-aplicar").disabled = true;
  if (problemas.length) { sal.textContent = "⚠️ Corrige esto antes de seguir:\n" + problemas.join("\n"); $("cp-lote-tabla").innerHTML = ""; return; }
  if (!filas.length) { sal.textContent = "Pega al menos una línea."; return; }
  const btn = $("cp-lote-revisar"); btn.disabled = true;
  try {
    for (let i = 0; i < filas.length; i++) {
      sal.textContent = `Consultando la plataforma ${i + 1} de ${filas.length}…`;
      const f = filas[i];
      try {
        const j = await puente({ accion: "equipos", serialBoard: f.mc });
        f.e = (j.items || []).find(x => String(x.serialBoard || "").toUpperCase() === f.mc) || null;
      } catch (err) { f.e = null; f.error = err.message; }
      f.estado = f.error ? "error" : !f.e ? "no_activo" : "ok";
    }
    lote = filas;
    const ACT = { battery: "serialBattery", lock: "serialLock", reader: "serialReader" };
    $("cp-lote-tabla").innerHTML = `<table class="tabla-revision"><thead><tr><th>MC</th><th>Cliente</th><th>Componente</th><th>Ahora</th><th>Nuevo</th><th>Resultado previsto</th></tr></thead><tbody>` +
      filas.map(f => Object.entries(f.comps).map(([k, v], j) => {
        const ahora = f.e ? (f.e[ACT[k]] || "—") : "—";
        const prev = f.estado === "error" ? "❌ " + f.error : f.estado === "no_activo" ? "⚠️ No está activo en la plataforma: se omite" : String(ahora).toUpperCase() === v ? "ya estaba así" : "✅ se cambiará";
        return `<tr><td>${j ? "" : "<strong>" + f.mc + "</strong>"}</td><td>${j || !f.e ? "" : (f.e.customerName || f.e.deviceCustomerName || "—")}</td><td>${NOMBRE[k]}</td><td>${ahora}</td><td><strong>${v}</strong></td><td>${prev}</td></tr>`;
      }).join("")).join("") + `</tbody></table>`;
    const aplicables = filas.filter(f => f.estado === "ok").length;
    sal.textContent = `${aplicables} de ${filas.length} equipos se pueden cambiar.` + (aplicables < filas.length ? " Los demás se omitirán." : "");
    $("cp-lote-aplicar").disabled = !aplicables;
  } finally { btn.disabled = false; }
});

// Aplica un equipo: plataforma + Vida + Equipos (igual que el cambio individual)
async function aplicarUno(f, nota) {
  const mc = f.mc, previos = { battery: f.e.serialBattery, lock: f.e.serialLock, reader: f.e.serialReader };
  const r = await componentesEnPlataforma(supabaseClient, mc, f.comps);
  if (r.resultado === "no_esta_en_plataforma") return { ok: false, texto: `⚠️ ${mc}: no está activo en la plataforma, no se cambió nada.` };
  const ETIQ = { cambiado: "✅", sin_cambio: "ya estaba así", error: "❌ error", no_intentado: "— no intentado" };
  const partes = (r.componentes || []).map(c => `${SIG[c.componente]} ${c.valor} ${ETIQ[c.resultado] || c.resultado}`);
  const hechos = (r.componentes || []).filter(c => c.resultado === "cambiado" || c.resultado === "sin_cambio");
  const cambiados = hechos.filter(c => c.resultado === "cambiado");
  const extra = [];
  if (hechos.length) {
    const eq = await datosEquipo(mc);
    let vida = false;
    for (const c of cambiados) {
      const notas = `${NOMBRE[c.componente]}: ${previos[c.componente] || "—"} → ${c.valor} (cambio manual en plataforma, por lotes)${nota ? " · " + nota : ""}`;
      const { error } = await supabaseClient.from("historial_equipo").insert({ imei: eq.imei || null, mc, tipo_evento: "Cambio de componente", cliente: eq.cliente || null, [COL[c.componente]]: c.valor, notas });
      if (error) extra.push("⚠️ no se anotó en la Vida: " + error.message); else vida = true;
      await supabaseClient.from("entregas_cliente_items").update({ estado: "Instalada", mc_instalado: mc, instalada_en: new Date().toISOString() }).eq("serial", c.valor).eq("estado", "En stock del cliente");
    }
    const upd = { actualizado_en: new Date().toISOString() };
    hechos.forEach(c => { upd[COL[c.componente]] = c.valor; });
    const { error: eU } = await supabaseClient.from("equipos").update(upd).eq("m_control", mc);
    if (eU) extra.push("⚠️ no se actualizó Equipos: " + eU.message);
    if (vida && eq.imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: eq.imei });
    if (vida) extra.push("📒 Vida");
  }
  return { ok: r.ok, texto: `${r.ok ? "🌐" : "⚠️"} ${mc}: ${partes.join(" · ")}${extra.length ? " · " + extra.join(" · ") : ""}${!r.ok && r.mensaje ? " (" + r.mensaje + ")" : ""}` };
}

$("cp-lote-aplicar").addEventListener("click", async () => {
  const sal = $("cp-lote-salida"), aplicables = lote.filter(f => f.estado === "ok");
  if (!aplicables.length) return;
  const nCambios = aplicables.reduce((a, f) => a + Object.keys(f.comps).length, 0);
  if (!confirm(`Se aplicarán ${nCambios} cambio(s) de componentes en ${aplicables.length} equipo(s) de la plataforma.\n\n¿Aplicar el lote?`)) return;
  const btn = $("cp-lote-aplicar"), rev = $("cp-lote-revisar"); btn.disabled = true; rev.disabled = true;
  const nota = $("cp-lote-nota").value.trim(), lineas = []; let fallos = 0;
  try {
    for (let k = 0; k < aplicables.length; k++) {   // uno tras otro; si se corta, lo ya aplicado no se repite al volver a lanzar
      sal.textContent = `Aplicando ${k + 1} de ${aplicables.length}: ${aplicables[k].mc}…\n` + lineas.join("\n");
      const r = await aplicarUno(aplicables[k], nota).catch(e => ({ ok: false, texto: `❌ ${aplicables[k].mc}: ${e.message}` }));
      if (!r.ok) fallos++;
      lineas.push(r.texto);
    }
    sal.textContent = (fallos ? `⚠️ ${aplicables.length - fallos} de ${aplicables.length} equipos aplicados; ${fallos} con problema (puedes volver a lanzar solo esos).` : `✅ ${aplicables.length} equipo(s) aplicados.`) + "\n" + lineas.join("\n");
    if (!fallos) { $("cp-lote-texto").value = ""; $("cp-lote-tabla").innerHTML = ""; lote = []; $("cp-lote-cuenta").textContent = "Una línea por equipo."; }
  } finally { rev.disabled = false; btn.disabled = !lote.length; }
});
