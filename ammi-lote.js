// =========================================================================
// AMMI — RECEPCIÓN POR LOTES
// Lista de MC nuevos (con su IMEI) que llegan de AMMI con carcasa nueva:
//  1) se busca el MC anterior por el IMEI (Equipos / Vida del Equipo)
//  2) si el envío estaba pendiente se le registra el regreso; si no, se crea el registro
//  3) se anota el cambio de carcasa en Vida del Equipo (mismo IMEI, MC nuevo)
//  4) se desvincula en la plataforma el MC anterior si sigue activo (nunca se borra nada de la web)
//  5) al final sale la lista de MC anteriores para deshabilitar a mano en la plataforma
// =========================================================================
(function () {
  const $ = id => document.getElementById(id);
  const esc = t => { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; };
  let filas = [];

  // De un texto (pegado o de un CSV) saca pares MC nuevo + IMEI: cada MC con el primer número de 15 cifras que le sigue
  function parsear(texto) {
    const t = String(texto || "").toUpperCase();
    const pos = [...t.matchAll(/MC\d{7}(?!\d)/g)];
    const res = [], vistos = new Set();
    pos.forEach((m, i) => {
      if (vistos.has(m[0])) return;
      vistos.add(m[0]);
      const seg = t.slice(m.index + m[0].length, i + 1 < pos.length ? pos[i + 1].index : t.length);
      const im = seg.match(/(?<!\d)\d{15}(?!\d)/);
      res.push({ mcNuevo: m[0], imei: im ? im[0] : "" });
    });
    return res;
  }
  const trozos = (arr, n) => { const o = []; for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n)); return o; };
  const msg = (t, error) => { const p = $("lote-msg"); p.textContent = t || ""; p.style.color = error ? "#c0392b" : ""; p.style.whiteSpace = "pre-wrap"; };

  // MC con el que está ese IMEI ahora mismo en «dispositivos» de la plataforma ("" si no aparece, null si no se pudo consultar)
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
    const items = parsear($("lote-texto").value);
    $("lote-resultado").hidden = true; $("lote-final").hidden = true;
    if (!items.length) { msg("⚠️ No encuentro ningún MC (formato MC + 7 números) en el texto.", true); return; }
    msg(`Revisando ${items.length} equipos…`);
    try {
      const imeis = [...new Set(items.map(i => i.imei).filter(Boolean))];
      const nuevos = items.map(i => i.mcNuevo);
      const eqPorImei = {}, hisPorImei = {};
      for (const ch of trozos(imeis, 80)) {
        const { data: e1, error: er1 } = await supabaseClient.from("equipos").select("m_control, imei, cliente").in("imei", ch);
        if (er1) throw er1;
        (e1 || []).forEach(e => { (eqPorImei[e.imei] = eqPorImei[e.imei] || []).push(e); });
        const { data: h1, error: er2 } = await supabaseClient.from("historial_equipo").select("imei, mc, fecha").in("imei", ch).order("fecha", { ascending: false });
        if (er2) throw er2;
        (h1 || []).forEach(h => { if (h.mc) (hisPorImei[h.imei] = hisPorImei[h.imei] || []).push(h.mc); });
      }
      const existentes = new Set();
      for (const ch of trozos(nuevos, 80)) {
        const { data } = await supabaseClient.from("equipos").select("m_control").in("m_control", ch);
        (data || []).forEach(e => existentes.add(e.m_control));
      }
      // MC candidatos a ser el anterior de cada IMEI
      const candPorImei = {};
      items.forEach(it => {
        const l = [...(eqPorImei[it.imei] || []).map(e => e.m_control), ...(hisPorImei[it.imei] || [])].filter(m => m && m !== it.mcNuevo);
        candPorImei[it.imei] = [...new Set(l)];
      });
      const todosCand = [...new Set(Object.values(candPorImei).flat())];
      let envios = [];
      for (const ch of trozos(todosCand, 80)) {
        const { data, error } = await supabaseClient.from("componentes_retirados")
          .select("id, m_control, tipo_componente, ammi_fecha_regreso, ammi_mc_nuevo, fecha").in("m_control", ch).eq("destino", DESTINO_AMMI);
        if (error) throw error;
        envios = envios.concat(data || []);
      }
      let yaReg = [];
      for (const ch of trozos(nuevos, 80)) {
        const { data } = await supabaseClient.from("componentes_retirados").select("m_control, ammi_mc_nuevo").in("ammi_mc_nuevo", ch);
        yaReg = yaReg.concat(data || []);
      }
      filas = items.map(it => {
        const f = { ...it, oldMc: "", estado: "", texto: "", cliente: "" };
        const ya = yaReg.find(r => r.ammi_mc_nuevo === it.mcNuevo);
        const cands = candPorImei[it.imei] || [];
        const pend = envios.filter(r => cands.includes(r.m_control) && /m[oó]dulo/i.test(r.tipo_componente || "") && !r.ammi_fecha_regreso)
          .sort((a, b) => new Date(b.fecha) - new Date(a.fecha))[0];
        const eqs = eqPorImei[it.imei] || [];
        if (ya) { f.estado = "ya"; f.oldMc = ya.m_control; f.texto = "✅ Ya registrado como regreso de AMMI"; }
        else if (!it.imei) { f.estado = "desconocido"; f.texto = "❓ Sin IMEI en la lista: escribe el MC anterior"; }
        else if (pend) { f.estado = "pend"; f.oldMc = pend.m_control; f.texto = "🕓 Envío pendiente de regreso → se registra el regreso"; }
        else if (cands.length) { f.estado = "nuevo"; f.oldMc = (eqs[0] && eqs[0].m_control !== it.mcNuevo ? eqs[0].m_control : cands[0]); f.texto = "🆕 No figura como enviado → se anota como registro nuevo"; }
        else { f.estado = "desconocido"; f.texto = "❓ IMEI no encontrado: escribe el MC anterior para poder registrarlo"; }
        f.cliente = (eqs[0] && eqs[0].cliente) || "";
        if (existentes.has(it.mcNuevo)) f.texto += " · ⚠️ el MC nuevo ya existe en Equipos";
        return f;
      });
      // ¿Con qué MC está cada IMEI en la plataforma? (de 5 en 5)
      msg("Consultando la plataforma…");
      const { data: { session } } = await supabaseClient.auth.getSession();
      for (let i = 0; i < filas.length; i += 5) {
        await Promise.all(filas.slice(i, i + 5).map(async f => {
          f.platMc = f.imei && session ? await mcEnPlataforma(f.imei, session.access_token) : null;
          if (f.platMc === null) f.texto += " · plataforma: no se pudo consultar";
          else if (f.platMc === "") f.texto += " · plataforma: el IMEI no aparece en dispositivos (nada que deshabilitar)";
          else if (f.platMc === f.mcNuevo) f.texto += " · plataforma: el IMEI ya está con el MC nuevo";
          else if (f.oldMc && f.platMc !== f.oldMc) { f.texto += ` · ⚠️ en la plataforma el IMEI está con ${f.platMc}, no con ${f.oldMc} (¿hubo un cambio intermedio?)`; f.aviso = true; }
          else f.texto += ` · plataforma: ${f.platMc} (a deshabilitar)`;
        }));
      }
      pintar();
      msg("");
    } catch (e) { msg("❌ " + (e.message || e), true); }
  }

  function pintar() {
    const n = k => filas.filter(f => f.estado === k).length;
    $("lote-resumen").textContent = `${filas.length} equipos: ${n("pend")} con envío pendiente · ${n("nuevo")} sin envío registrado · ${n("desconocido")} sin MC anterior · ${n("ya")} ya registrados`;
    $("lote-tbody").innerHTML = filas.map((f, i) => `<tr data-i="${i}">
      <td><input type="checkbox" class="lote-chk" ${f.estado === "ya" || f.estado === "desconocido" || f.aviso ? "" : "checked"} ${f.estado === "ya" ? "disabled" : ""}></td>
      <td class="celda-mono"><strong>${esc(f.mcNuevo)}</strong></td>
      <td class="celda-mono">${esc(f.imei || "—")}</td>
      <td>${f.estado === "pend" || f.estado === "ya" ? `<span class="celda-mono">${esc(f.oldMc)}</span>` : `<input type="text" class="lote-old" value="${esc(f.oldMc)}" placeholder="MC anterior" maxlength="9" style="width:120px;text-transform:uppercase;">`}</td>
      <td>${esc(f.cliente || "—")}</td><td>${esc(f.texto)}</td></tr>`).join("");
    $("lote-tbody").querySelectorAll(".lote-old").forEach(inp => inp.addEventListener("input", () => {
      inp.value = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const c = inp.closest("tr").querySelector(".lote-chk"); if (!c.disabled) c.checked = /^MC\d{7}$/.test(inp.value);
    }));
    $("lote-resultado").hidden = false;
  }

  async function aplicar() {
    const fecha = $("lote-fecha").value, categoria = $("lote-categoria").value, notasG = $("lote-notas").value.trim();
    const desvincular = $("lote-desvincular").checked;
    if (!fecha || !categoria) { msg("⚠️ Elige la fecha de regreso y la categoría.", true); return; }
    const sel = [...$("lote-tbody").querySelectorAll("tr")].filter(tr => tr.querySelector(".lote-chk").checked).map(tr => {
      const f = filas[parseInt(tr.dataset.i, 10)], inp = tr.querySelector(".lote-old");
      return { ...f, oldMc: inp ? inp.value.trim().toUpperCase() : f.oldMc, platMc: f.platMc };
    });
    if (!sel.length) { msg("No hay ningún equipo seleccionado.", true); return; }
    const malos = sel.filter(f => !/^MC\d{7}$/.test(f.oldMc) || f.oldMc === f.mcNuevo);
    if (malos.length) { msg("⚠️ Falta un MC anterior válido en: " + malos.map(m => m.mcNuevo).join(", ") + ". Corrígelo o desmárcalo.", true); return; }
    if (!confirm(`Se registrará el regreso de AMMI (cambio de carcasa, mismo IMEI) de ${sel.length} equipos.\n` +
      (desvincular ? "Los MC anteriores que sigan activos se DARÁN DE BAJA en la plataforma (dejarán de comunicar).\n" : "No se desvincula nada en la plataforma.\n") +
      "En la web no se borra nada: todo queda en el historial.\n\n¿Continuar?")) return;
    $("lote-aplicar").disabled = true;
    const log = [], hechos = [], deshab = [];
    for (let k = 0; k < sel.length; k++) {
      const f = sel[k];
      msg(`Procesando ${k + 1} de ${sel.length}: ${f.mcNuevo}…\n` + log.slice(-6).join("\n"));
      try {
        const { data: eq } = await supabaseClient.from("equipos").select("cliente, imei").eq("m_control", f.oldMc).maybeSingle();
        const imei = f.imei || (eq && eq.imei) || null, cliente = (eq && eq.cliente) || f.cliente || null;
        const { data: ps } = await supabaseClient.from("componentes_retirados").select("id, id_ot, tipo_componente, fecha")
          .eq("m_control", f.oldMc).eq("destino", DESTINO_AMMI).is("ammi_fecha_regreso", null);
        const pend = (ps || []).filter(r => /m[oó]dulo/i.test(r.tipo_componente || "")).sort((a, b) => new Date(b.fecha) - new Date(a.fecha))[0];
        const datosRegreso = { ammi_fecha_regreso: fecha, ammi_categoria_regreso: categoria, ammi_notas_regreso: notasG || null, ammi_cambio_carcasa: true, ammi_mc_nuevo: f.mcNuevo };
        let errDb;
        if (pend) ({ error: errDb } = await supabaseClient.from("componentes_retirados").update({ ...datosRegreso, ammi_es_reposicion: false }).eq("id", pend.id));
        else ({ error: errDb } = await supabaseClient.from("componentes_retirados").insert({
          fecha: new Date(fecha + "T12:00:00").toISOString(), cliente, m_control: f.oldMc, tipo_componente: "Módulo de Control", serial_retirado: f.oldMc,
          estado: "Revisado", reparacion: "Registro creado en la recepción por lotes de AMMI (no figuraba el envío).", destino: DESTINO_AMMI, ...datosRegreso }));
        if (errDb) { log.push(`❌ ${f.mcNuevo}: ${errDb.message}`); continue; }
        const aviso = await registrarCambioCarcasaEnVidaDelEquipo({ m_control: f.oldMc, id_ot: pend ? pend.id_ot : null }, f.mcNuevo, fecha, notasG, imei);
        let linea = `✅ ${f.oldMc} → ${f.mcNuevo}` + (pend ? " (regreso de un envío pendiente)" : " (registro nuevo)") + (aviso ? ` · ⚠️ ${aviso}` : " · 📒 Vida");
        if (desvincular) {
          if (f.platMc && f.platMc !== f.oldMc && f.platMc !== f.mcNuevo) {
            const rp = await desvincularEnPlataforma(supabaseClient, f.platMc);
            linea += rp.ok ? ` · ${f.platMc}: ${rp.resultado === "desvinculado" ? "🔓 dado de baja" : "ya estaba dado de baja"}` : ` · ⚠️ ${f.platMc}: no se pudo desvincular (${rp.mensaje || rp.resultado})`;
          }
          const r = await desvincularEnPlataforma(supabaseClient, f.oldMc);
          if (!r.ok) linea += ` · ⚠️ no se pudo desvincular (${r.mensaje || r.resultado})`;
          else {
            if (r.resultado === "desvinculado") {
              await supabaseClient.from("historial_equipo").insert({ imei, mc: f.oldMc, tipo_evento: "Desvinculación", cliente, notas: "Desvinculado al recibirlo de AMMI (recepción por lotes)" });
              if (imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: imei });
              linea += " · 🔓 dado de baja en la plataforma";
            } else linea += " · ya estaba dado de baja";
            await supabaseClient.from("equipos").update({ estado_montaje: "Desvinculado", actualizado_en: new Date().toISOString() }).eq("m_control", f.oldMc);
          }
        }
        log.push(linea);
        // para deshabilitar en «dispositivos»: el MC que tiene ese IMEI en la plataforma (si no se pudo consultar, el anterior)
        const aDeshab = f.platMc === null ? f.oldMc : f.platMc;
        if (aDeshab && aDeshab !== f.mcNuevo) deshab.push(aDeshab);
        hechos.push(f.oldMc);
      } catch (e) { log.push(`❌ ${f.mcNuevo}: ${e.message || e}`); }
    }
    $("lote-aplicar").disabled = false;
    msg(`Terminado: ${hechos.length} de ${sel.length} registrados.\n` + log.join("\n"));
    if (hechos.length) {
      const lista = [...new Set(deshab)];
      $("lote-final").hidden = false;
      $("lote-deshabilitar").value = lista.join("\n");
      $("lote-final-n").textContent = lista.length;
    }
    if (typeof cargarEnvios === "function") cargarEnvios();
  }

  $("btn-toggle-lote").addEventListener("click", () => { $("form-lote").hidden = !$("form-lote").hidden; });
  $("lote-archivo").addEventListener("change", e => {
    const fch = e.target.files[0]; if (!fch) return;
    const rd = new FileReader(); rd.onload = () => { $("lote-texto").value = String(rd.result || ""); }; rd.readAsText(fch);
  });
  $("lote-revisar").addEventListener("click", revisar);
  $("lote-aplicar").addEventListener("click", aplicar);
  $("lote-todos").addEventListener("click", () => $("lote-tbody").querySelectorAll(".lote-chk:not(:disabled)").forEach(c => { c.checked = true; }));
  $("lote-ninguno").addEventListener("click", () => $("lote-tbody").querySelectorAll(".lote-chk").forEach(c => { c.checked = false; }));
  $("lote-copiar").addEventListener("click", async e => {
    try { await navigator.clipboard.writeText($("lote-deshabilitar").value); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
    setTimeout(() => { e.target.textContent = "📋 Copiar lista"; }, 2000);
  });
  $("lote-fecha").value = new Date().toISOString().slice(0, 10);
})();
