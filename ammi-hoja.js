// =========================================================================
// AMMI — IMPORTAR LA HOJA DE AMMI (pegada desde Excel)
// Columnas que se usan (por el nombre de la cabecera): NOMBRE, SERIAL NUMBER (lo enviado),
// REPOSICIÓN/REPARACIÓN/PDTE, SN utilizado (lo que llega), Fecha envío, Causa confirmada, ACCION REALIZADA, Fruto DS.
//   · Reparación + SN distinto  → carcasa nueva, mismo IMEI (MC anterior → MC nuevo, queda en Vida del Equipo)
//   · Reposición                → AMMI descartó la pieza; el SN utilizado es la que llega
//   · PDTE / vacío              → se omite (aún no ha vuelto)
// La categoría NO se toma de la hoja: se deja en blanco o se elige aquí.
// =========================================================================
(function () {
  const $ = id => document.getElementById(id);
  const esc = t => { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; };
  const TIPO = { LE: "Lector Electrónico", CE: "Cierre Electrónico", BA: "Batería", MC: "Módulo de Control" };
  const trozos = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
  const msg = (t, e) => { const p = $("ah-msg"); p.textContent = t || ""; p.style.color = e ? "#c0392b" : ""; p.style.whiteSpace = "pre-wrap"; };
  const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
  let filas = [];

  const aIso = f => { const m = String(f || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };

  // TSV de Excel: las celdas con saltos de línea vienen entre comillas
  function filasTsv(texto) {
    const t = String(texto || ""), filas = []; let fila = [], cel = "", q = false;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (q) {
        if (c === '"') { if (t[i + 1] === '"') { cel += '"'; i++; } else q = false; } else cel += c;
      } else if (c === '"' && cel === "") q = true;
      else if (c === "\t") { fila.push(cel); cel = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; fila.push(cel); filas.push(fila); fila = []; cel = ""; }
      else cel += c;
    }
    if (cel !== "" || fila.length) { fila.push(cel); filas.push(fila); }
    return filas;
  }

  function parsear(texto) {
    const lineas = filasTsv(texto);
    let h = lineas.findIndex(c => c.some(x => norm(x).startsWith("SERIAL NUMBER")));
    const idx = { nombre: 3, ref: 1, enviado: 5, causa: 7, accion: 8, res: 9, usado: 10, fecha: 11, obs: -1, alb: -1, importe: -1 };
    if (h >= 0) {
      const col = pred => lineas[h].findIndex(x => pred(norm(x)));
      const set = (k, i) => { if (i >= 0) idx[k] = i; };
      set("nombre", col(x => x === "NOMBRE")); set("ref", col(x => x.startsWith("FRUTO"))); set("enviado", col(x => x.startsWith("SERIAL NUMBER")));
      set("causa", col(x => x.startsWith("CAUSA CONFIRMADA"))); set("accion", col(x => x.startsWith("ACCION")));
      set("res", col(x => x.includes("REPARACI") && x.includes("REPOSICI"))); set("usado", col(x => x.startsWith("SN UTILIZADO"))); set("fecha", col(x => x.startsWith("FECHA ENV")));
      set("obs", col(x => x === "OBS")); set("alb", col(x => x.startsWith("NUMERO DE ALBARAN"))); set("importe", col(x => x === "IMPORTE"));
    }
    const val = (c, k) => idx[k] >= 0 ? String(c[idx[k]] || "").replace(/\s+/g, " ").trim() : "";
    const out = [], vistos = new Set();
    lineas.slice(h >= 0 ? h + 1 : 0).forEach(c => {
      const enviado = (val(c, "enviado").toUpperCase().match(/(?:LE|CE|BA|MC)\d{7}/) || [""])[0];
      if (!enviado || vistos.has(enviado)) return;
      vistos.add(enviado);
      const usado = (val(c, "usado").toUpperCase().match(/(?:LE|CE|BA|MC)\d{7}/) || [""])[0];
      const res = norm(val(c, "res"));
      const pref = enviado.slice(0, 2);
      let resultado = "omitir";
      if (res.includes("REPOSIC")) resultado = "repos";
      else if (res.includes("REPARAC")) resultado = pref === "MC" && usado && usado !== enviado ? "carcasa" : "rep";
      const obs = val(c, "obs");
      out.push({ enviado, pref, tipo: TIPO[pref], resultado, nuevo: usado && usado !== enviado ? usado : "", fecha: aIso(val(c, "fecha")),
        ref: val(c, "ref"), causa: val(c, "causa"), accion: val(c, "accion"), facturada: res.includes("FACTURADA"),
        obs: obs && obs !== "/" ? obs : "", alb: val(c, "alb"), importe: val(c, "importe") });
    });
    return out;
  }

  async function mcEnPlataforma(imei, token) {
    try {
      const r = await fetch(`/api/lockbin-api?accion=dispositivos&imei=${encodeURIComponent(imei)}&pageNo=0&pageSize=5`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return null;
      const j = await r.json();
      const it = (j.items || []).find(x => String(x.imei || "") === imei) || (j.items || [])[0];
      return it ? String(it.serialBoard || "").toUpperCase() : "";
    } catch (e) { return null; }
  }

  async function revisar() {
    const items = parsear($("ah-texto").value);
    $("ah-resultado").hidden = true; $("ah-final").hidden = true;
    if (!items.length) { msg("⚠️ No encuentro filas con serial enviado. Pega la hoja completa desde Excel, con la fila de cabecera.", true); return; }
    msg(`Revisando ${items.length} filas…`);
    try {
      const seriales = items.map(i => i.enviado);
      let envios = [];
      for (const ch of trozos(seriales, 80)) {
        const sel = "id, m_control, tipo_componente, serial_retirado, cliente, fecha, id_ot, ammi_fecha_regreso";
        const a = await supabaseClient.from("componentes_retirados").select(sel).in("serial_retirado", ch).eq("destino", DESTINO_AMMI);
        if (a.error) throw a.error;
        const mcs = ch.filter(s => s.startsWith("MC"));
        const b = mcs.length ? await supabaseClient.from("componentes_retirados").select(sel).in("m_control", mcs).eq("destino", DESTINO_AMMI) : { data: [] };
        envios = envios.concat(a.data || [], b.data || []);
      }
      const eqMc = {};
      for (const ch of trozos(seriales.filter(s => s.startsWith("MC")), 80)) {
        const { data } = await supabaseClient.from("equipos").select("m_control, imei, cliente").in("m_control", ch);
        (data || []).forEach(e => { eqMc[e.m_control] = e; });
      }
      const nuevos = items.map(i => i.nuevo).filter(n => n.startsWith("MC"));
      const yaEq = new Set();
      for (const ch of trozos(nuevos, 80)) { const { data } = await supabaseClient.from("equipos").select("m_control").in("m_control", ch); (data || []).forEach(e => yaEq.add(e.m_control)); }
      // ¿El serial que llega ya figura como regreso de OTRO envío? (cambio intermedio / registrado ayer con otro MC anterior)
      const regPorNuevo = {};
      const llegan = [...new Set(items.map(i => i.nuevo).filter(Boolean))];
      for (const ch of trozos(llegan, 80)) {
        const sel2 = "id, fecha, m_control, serial_retirado, ammi_mc_nuevo, ammi_serial_reposicion, ammi_fecha_regreso";
        const a = await supabaseClient.from("componentes_retirados").select(sel2).in("ammi_mc_nuevo", ch);
        const b = await supabaseClient.from("componentes_retirados").select(sel2).in("ammi_serial_reposicion", ch);
        [...(a.data || []), ...(b.data || [])].forEach(r => { regPorNuevo[r.ammi_mc_nuevo || r.ammi_serial_reposicion] = r; });
      }
      filas = items.map(it => {
        const propios = envios.filter(r => r.serial_retirado === it.enviado || (it.pref === "MC" && r.m_control === it.enviado && /m[oó]dulo/i.test(r.tipo_componente || "")));
        const pend = propios.filter(r => !r.ammi_fecha_regreso).sort((a, b) => new Date(b.fecha) - new Date(a.fecha))[0];
        const hecho = propios.find(r => r.ammi_fecha_regreso);
        const eq = eqMc[it.enviado];
        const f = { ...it, pend, imei: (eq && eq.imei) || "", cliente: (pend && pend.cliente) || (eq && eq.cliente) || "", mc: it.pref === "MC" ? it.enviado : ((pend && pend.m_control) || ""), estado: "", texto: "", platMc: null };
        if (it.resultado === "omitir") { f.estado = "omitir"; f.texto = "⏸ Pendiente en AMMI (PDTE): se omite"; }
        else if (hecho && !pend) { f.estado = "ya"; f.texto = "✅ Ya tiene regreso registrado"; }
        else if (pend) { f.estado = "pend"; f.texto = "🕓 Envío pendiente → se registra el regreso"; }
        else { f.estado = "nuevo"; f.texto = "🆕 No figura como enviado → se anota como registro nuevo"; }
        if (f.estado === "ya") { const r = propios.find(x => x.ammi_fecha_regreso) || {}; f.texto = `✅ Ya registrado (${r.m_control || it.enviado}${it.nuevo ? " → " + it.nuevo : ""})`; }
        const otro = it.nuevo && regPorNuevo[it.nuevo];
        if (otro && f.estado !== "ya" && (otro.serial_retirado || otro.m_control) !== it.enviado && otro.m_control !== it.enviado) {
          f.aviso = true;
          if (otro.ammi_mc_nuevo === it.nuevo && it.resultado === "carcasa" && otro.m_control !== it.enviado) { f.cadenaId = otro.id; f.cadenaMc = otro.m_control; }
          f.texto += ` · ⚠️ ${it.nuevo} ya figura como regreso de ${otro.serial_retirado || otro.m_control} (¿otro MC anterior o cambio intermedio?)`;
        }
        // Mismo MC y mismo serial nuevo ya registrados en OTRO envío de ese MC → regreso hecho; el envío pendiente sobra (duplicado)
        if (otro && otro.ammi_fecha_regreso && f.estado === "pend" && (otro.m_control === it.enviado || otro.serial_retirado === it.enviado) && otro.id !== f.pend.id) {
          const fe = otro.fecha ? new Date(otro.fecha).toLocaleDateString("es-ES") : "?";
          f.estado = "ya"; f.aviso = true;
          f.texto = `✅ Ya registrado (${otro.m_control || it.enviado} → ${it.nuevo}, envío del ${fe}) · ⚠️ DUPLICADO: este MC tiene otro envío pendiente (${f.pend.fecha ? new Date(f.pend.fecha).toLocaleDateString("es-ES") : "?"}) que sobra. Corrígelo en la lista de AMMI: unifica la fecha de envío y borra el registro pendiente`;
        }
        if (yaEq.has(it.nuevo)) f.texto += " · ⚠️ el serial nuevo ya existe en Equipos";
        return f;
      });
      // MC: ¿con qué MC está ese IMEI en la plataforma? (para saber cuál hay que deshabilitar)
      const { data: { session } } = await supabaseClient.auth.getSession();
      const mcs = filas.filter(f => f.pref === "MC" && f.imei && f.estado !== "ya" && f.estado !== "omitir");
      for (let i = 0; i < mcs.length; i += 5) {
        msg(`Consultando la plataforma… ${Math.min(i + 5, mcs.length)} de ${mcs.length}`);
        await Promise.all(mcs.slice(i, i + 5).map(async f => {
          f.platMc = session ? await mcEnPlataforma(f.imei, session.access_token) : null;
          if (f.platMc && f.platMc !== f.enviado && f.platMc !== f.nuevo) { f.texto += ` · ⚠️ en la plataforma el IMEI está con ${f.platMc}`; }
        }));
      }
      const orden = { pend: 1, nuevo: 1, ya: 2, omitir: 3 };
      filas.sort((a, b) => (b.aviso ? 1 : 0) - (a.aviso ? 1 : 0) || orden[a.estado] - orden[b.estado]);   // primero lo que requiere atención
      pintar(); msg("");
    } catch (e) { msg("❌ " + (e.message || e), true); }
  }

  const OPC = { carcasa: "🔧 Reparado con carcasa nueva (MC nuevo)", rep: "🔧 Reparado (mismo serial)", repos: "🔁 Reposición (llega otra pieza)", omitir: "⏸ Omitir" };
  function pintar() {
    const n = k => filas.filter(f => f.estado === k).length;
    const mcFalta = filas.filter(f => f.pref === "MC" && (f.estado === "pend" || f.estado === "nuevo")).map(f => f.enviado);
    $("ah-resumen").textContent = `${filas.length} filas: ${n("pend")} pendientes · ${n("nuevo")} sin envío registrado · ${n("ya")} ya registradas · ${n("omitir")} en AMMI aún` +
      (mcFalta.length ? ` — MC aún sin regreso: ${mcFalta.join(", ")}` : "");
    $("ah-tbody").innerHTML = filas.map((f, i) => {
      const bloq = f.estado === "ya" || f.estado === "omitir";
      return `<tr data-i="${i}">
        <td><input type="checkbox" class="ah-chk" ${bloq ? "disabled" : f.aviso ? "" : "checked"}></td>
        <td>${esc(f.tipo)}</td><td class="celda-mono"><strong>${esc(f.enviado)}</strong></td>
        <td><select class="ah-res" ${bloq ? "disabled" : ""}>${Object.entries(OPC).filter(([k]) => k !== "omitir" || bloq).map(([k, v]) => `<option value="${k}" ${k === f.resultado ? "selected" : ""}>${v}</option>`).join("")}</select></td>
        <td><input type="text" class="ah-nuevo" value="${esc(f.nuevo)}" placeholder="Serial que llega" ${bloq ? "disabled" : ""} style="width:115px;text-transform:uppercase;"></td>
        <td><select class="ah-cat" ${bloq ? "disabled" : ""}><option value="">Sin categoría</option><option ${f.resultado === "repos" ? "selected" : ""}>1ra categoría</option><option>2da categoría</option></select></td>
        <td>${esc(f.fecha ? f.fecha.split("-").reverse().join("/") : "—")}</td>
        <td>${esc(f.cliente || "—")}</td><td>${esc(f.texto)}${f.cadenaId ? `<br><label class="opcion-check" style="margin-top:4px;"><input type="checkbox" class="ah-cadena" checked> 🔗 Corregir la cadena: el regreso de <strong>${esc(f.cadenaMc)}</strong> pasa a ser ${esc(f.cadenaMc)} → ${esc(f.enviado)}, y este ${esc(f.enviado)} → ${esc(f.nuevo)}</label>` : ""}</td></tr>`;
    }).join("");
    $("ah-resultado").hidden = false;
  }

  async function aplicar() {
    const catG = $("ah-categoria").value, desvincular = $("ah-desvincular").checked, fechaDef = $("ah-fecha").value;
    const sel = [...$("ah-tbody").querySelectorAll("tr")].filter(tr => tr.querySelector(".ah-chk").checked).map(tr => {
      const f = filas[parseInt(tr.dataset.i, 10)];
      const resultado = tr.querySelector(".ah-res").value;
      return { ...f, resultado, nuevo: tr.querySelector(".ah-nuevo").value.trim().toUpperCase(), corregirCadena: !!(tr.querySelector(".ah-cadena") && tr.querySelector(".ah-cadena").checked),
        cat: resultado === "repos" ? CATEGORIA_1RA : (tr.querySelector(".ah-cat").value || catG || "") };   // toda reposición es 1ra categoría
    });
    if (!sel.length) { msg("No hay ninguna fila seleccionada.", true); return; }
    const malos = [];
    sel.forEach(f => {
      if (!f.fecha && !fechaDef) malos.push(`${f.enviado}: no tiene fecha en la hoja; elige una fecha por defecto`);
      if ((f.resultado === "carcasa" || f.resultado === "repos") && !(f.nuevo.startsWith(f.pref) && /^[A-Z]{2}\d{7}$/.test(f.nuevo))) malos.push(`${f.enviado}: falta el serial que llega (${f.pref} + 7 números)`);
    });
    if (malos.length) { msg("⚠️ " + malos.join("\n"), true); return; }
    const c = k => sel.filter(f => f.resultado === k).length;
    if (!confirm(`Se registrará el regreso de AMMI de ${sel.length} piezas: ${c("carcasa")} con carcasa nueva, ${c("rep")} reparadas con el mismo serial, ${c("repos")} reposiciones.\n` +
      `${sel.filter(f => !f.cat).length} quedan SIN categoría (la defines después en la tabla).\n` +
      (desvincular ? "Los MC enviados que sigan activos en la plataforma se DARÁN DE BAJA.\n" : "No se desvincula nada en la plataforma.\n") + "\n¿Continuar?")) return;
    $("ah-aplicar").disabled = true;
    const log = [], deshab = []; let ok = 0;
    for (let k = 0; k < sel.length; k++) {
      const f = sel[k];
      msg(`Procesando ${k + 1} de ${sel.length}: ${f.enviado}…\n` + log.slice(-5).join("\n"));
      try {
        const fecha = f.fecha || fechaDef;
        const nota = [f.ref && `AMMI ${f.ref}`, f.causa && `Causa: ${f.causa}`, f.accion && `Acción: ${f.accion}`,
          f.facturada && ("Facturada" + (f.alb ? ` (${f.alb}${f.importe ? " · " + f.importe + " €" : ""})` : "")), f.obs && `Obs. AMMI: ${f.obs}`].filter(Boolean).join(" · ");
        const datos = { ammi_fecha_regreso: fecha, ammi_categoria_regreso: f.cat || null, ammi_notas_regreso: nota || null,
          ammi_es_reposicion: f.resultado === "repos", ammi_serial_reposicion: f.resultado === "repos" ? f.nuevo : null,
          ammi_cambio_carcasa: f.resultado === "carcasa", ammi_mc_nuevo: f.resultado === "carcasa" ? f.nuevo : null };
        // Cadena de cambios: el regreso anotado en otro MC antiguo pasa a terminar en este MC
        if (f.corregirCadena && f.cadenaId) {
          const { error: ec } = await supabaseClient.from("componentes_retirados").update({ ammi_mc_nuevo: f.enviado }).eq("id", f.cadenaId);
          if (ec) { log.push(`❌ ${f.enviado}: no se pudo corregir la cadena de ${f.cadenaMc} (${ec.message})`); continue; }
          const { data: evs } = await supabaseClient.from("historial_equipo").select("id, imei").eq("mc", f.nuevo).eq("mc_anterior", f.cadenaMc).eq("tipo_evento", "Regresó de AMMI");
          for (const ev of (evs || [])) {
            await supabaseClient.from("historial_equipo").update({ mc: f.enviado, notas: `Reparado por AMMI con cambio de carcasa: serial ${f.cadenaMc} → ${f.enviado} (mismo IMEI). Corregido al importar la hoja de AMMI.` }).eq("id", ev.id);
            if (ev.imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: ev.imei });
          }
        }
        let error;
        if (f.pend) ({ error } = await supabaseClient.from("componentes_retirados").update(datos).eq("id", f.pend.id));
        else ({ error } = await supabaseClient.from("componentes_retirados").insert({
          fecha: new Date(fecha + "T12:00:00").toISOString(), cliente: f.cliente || null, m_control: f.mc || null, tipo_componente: f.tipo, serial_retirado: f.enviado,
          estado: "Revisado", reparacion: "Registro creado al importar la hoja de AMMI (no figuraba el envío).", destino: DESTINO_AMMI, ...datos }));
        if (error) { log.push(`❌ ${f.enviado}: ${error.message}`); continue; }
        let linea = (f.corregirCadena ? `🔗 ${f.cadenaMc} → ${f.enviado} corregido · ` : "") + `✅ ${f.enviado}` + (f.resultado === "carcasa" ? ` → ${f.nuevo}` : f.resultado === "repos" ? ` (reposición${f.nuevo ? " " + f.nuevo : ""})` : " (reparado)");
        if (f.resultado === "carcasa") {
          const aviso = await registrarCambioCarcasaEnVidaDelEquipo({ m_control: f.enviado, id_ot: f.pend ? f.pend.id_ot : null }, f.nuevo, fecha, nota, f.imei || null);
          linea += aviso ? ` · ⚠️ ${aviso}` : " · 📒 Vida";
        }
        if (f.pref === "MC") {
          if (desvincular) {
            for (const mc of [...new Set([f.platMc, f.enviado].filter(m => m && m !== f.nuevo))]) {
              const r = await desvincularEnPlataforma(supabaseClient, mc);
              if (!r.ok) linea += ` · ⚠️ ${mc}: no se pudo desvincular (${r.mensaje || r.resultado})`;
              else if (r.resultado === "desvinculado") {
                await supabaseClient.from("historial_equipo").insert({ imei: f.imei || null, mc, tipo_evento: "Desvinculación", cliente: f.cliente || null, notas: "Desvinculado al recibirlo de AMMI (importación de la hoja)" });
                if (f.imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: f.imei });
                await supabaseClient.from("equipos").update({ estado_montaje: "Desvinculado", actualizado_en: new Date().toISOString() }).eq("m_control", mc);
                linea += ` · 🔓 ${mc} dado de baja`;
              }
            }
          }
          const aDeshab = f.platMc === null ? f.enviado : f.platMc;
          if (aDeshab && aDeshab !== f.nuevo) deshab.push(aDeshab);
        }
        log.push(linea); ok++;
      } catch (e) { log.push(`❌ ${f.enviado}: ${e.message || e}`); }
    }
    $("ah-aplicar").disabled = false;
    msg(`Terminado: ${ok} de ${sel.length} registradas.\n` + log.join("\n"));
    if (deshab.length) { const l = [...new Set(deshab)]; $("ah-final").hidden = false; $("ah-deshabilitar").value = l.join("\n"); $("ah-final-n").textContent = l.length; }
    if (typeof cargarEnvios === "function") cargarEnvios();
  }

  $("btn-toggle-ah").addEventListener("click", () => { $("form-ah").hidden = !$("form-ah").hidden; });
  $("ah-revisar").addEventListener("click", revisar);
  $("ah-aplicar").addEventListener("click", aplicar);
  $("ah-todos").addEventListener("click", () => $("ah-tbody").querySelectorAll(".ah-chk:not(:disabled)").forEach(c => { c.checked = true; }));
  $("ah-ninguno").addEventListener("click", () => $("ah-tbody").querySelectorAll(".ah-chk").forEach(c => { c.checked = false; }));
  $("ah-copiar").addEventListener("click", async e => {
    try { await navigator.clipboard.writeText($("ah-deshabilitar").value); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
    setTimeout(() => { e.target.textContent = "📋 Copiar lista"; }, 2000);
  });
  $("ah-fecha").value = new Date().toISOString().slice(0, 10);
})();
