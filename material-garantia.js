// =========================================================================
// MATERIAL ENTREGADO POR GARANTÍA (pestaña de garantias.html)
// Regla: todo componente cambiado en calle (componentes_retirados) que NO tiene presupuesto se considera
// entregado por garantía, aunque la batería ya estuviera fuera de plazo (> 24 m): la empresa lo asume.
// Histórico filtrable por cliente y fechas. Se calcula al abrir la pestaña; no guarda nada aparte.
// =========================================================================
(function () {
  const DIAS_MES = 30.4375, MESES_VIDA = 24;
  const MOTIVOS = {
    garantia:   { txt: "🛡️ Garantía", fondo: "" },
    fuera:      { txt: "⚫ Fuera de plazo (> 24 m) · asumida", fondo: "#ececec" },
    vandalismo: { txt: "🚨 Marcada vandalismo / sin garantía · sin presupuesto", fondo: "#fdeaea" }
  };
  let diagMg = "", filasMg = [], vista = [], cargado = false, cargando = false, clienteSel = "";

  const $ = id => document.getElementById(id);
  const esc = t => { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; };
  const fmtFecha = f => f ? new Date(f).toLocaleDateString("es-ES") : "—";
  const aIso = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const norm = s => String(s || "").trim().toUpperCase();
  const textoDuracion = dias => { const m = Math.floor(dias / DIAS_MES), d = Math.round(dias - m * DIAS_MES); return (m ? m + " m " : "") + d + " d"; };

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

  async function cargar() {
    if (cargado || cargando) return;
    cargando = true;
    try {
      const comp = await traer("componentes_retirados",
        "id, id_registro, estado, orden_reposicion_ot, cliente, m_control, id_ot, fecha, serial_nuevo, serial_retirado, tipo_componente, destino, reparacion, vandalismo, garantia_cliente, excluir_materiales, repo_bateria_tipo, repo_estado, repo_serial_nuevo, repo_fecha_entrega",
        q => q.order("id"));
      let lineasPres = [], entregas = [], itemsEntrega = [], equipos = [];
      try { lineasPres = await traer("presupuesto_lineas", "componente_id, m_control, tipo_componente, alcance, id_ot"); } catch (e) {}
      try {
        entregas = await traer("entregas_cliente", "id, fecha");
        itemsEntrega = await traer("entregas_cliente_items", "entrega_id, serial", q => q.eq("tipo", "Batería"));
      } catch (e) {}
      try { equipos = await traer("equipos", "m_control, fecha_instalacion, serie_bateria, modelo_bateria"); } catch (e) {}
      // Órdenes de reposición: el material que sale de ahí también corre como garantía (si no tiene presupuesto)
      let ordenesRep = [], equiposRep = [], compsRep = [], faltantes = [];
      try { ordenesRep = await traer("ordenes_reposicion", "id, numero, id_ot"); } catch (e) {}
      try { equiposRep = await traer("equipos_reposicion", "id, mc, cliente, tipo_registro, estado, fecha_reposicion, orden_id"); } catch (e) {}
      try { compsRep = await traer("reposicion_componentes", "reposicion_id, tipo_componente, serial_nuevo"); } catch (e) {}
      try { faltantes = await traer("reposicion_faltantes", "id_ot, m_control, tipo_componente, decision, serial_nuevo, entregado, fecha_entrega"); } catch (e) {}
      const codRep = n => "REP-" + String(n).padStart(3, "0");
      const repDeOt = {}, ordenHistorica = new Set();
      ordenesRep.forEach(o => { if (o.id_ot) repDeOt[o.id_ot] = codRep(o.numero); else ordenHistorica.add(o.id); });

      const fechaEntrega = Object.fromEntries(entregas.map(e => [e.id, e.fecha]));
      const entregaPorSerial = {};
      itemsEntrega.forEach(i => { if (fechaEntrega[i.entrega_id]) entregaPorSerial[norm(i.serial)] = fechaEntrega[i.entrega_id]; });
      const instalPorMC = Object.fromEntries(equipos.filter(e => e.m_control).map(e => [e.m_control, e.fecha_instalacion]));
      const instalaciones = {};   // serial nuevo -> filas donde se instaló
      comp.forEach(c => { const k = norm(c.serial_nuevo); if (k) (instalaciones[k] = instalaciones[k] || []).push(c); });

      // Desde cuándo corría la batería retirada (misma prioridad que Control de Baterías)
      function inicioBateria(r) {
        const s = norm(r.serial_retirado);
        if (entregaPorSerial[s]) return entregaPorSerial[s];
        const previas = (instalaciones[s] || []).filter(c => new Date(c.fecha) <= new Date(r.fecha)).sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
        const reg = previas[previas.length - 1];
        if (reg) return reg.repo_fecha_entrega || reg.fecha;
        return instalPorMC[r.m_control] || null;
      }

      // Solo cambios en calle reales: con OT, y sin los registros históricos de AMMI (importados o añadidos a mano), que no llevan OT ni material nuevo
      const entregadoRep = r => !!(r.repo_serial_nuevo || r.repo_estado === "Entregado");
      const dg = { ordenes: ordenesRep.length, conEntrega: comp.filter(entregadoRep).length, sinOt: 0, historico: 0, presupuesto: 0 };
      comp.filter(entregadoRep).forEach(r => { if (!r.id_ot) dg.sinOt++; else if (/^Registro histórico/i.test(String(r.reparacion || ""))) dg.historico++; });
      filasMg = comp.filter(r => (!r.excluir_materiales || entregadoRep(r)) && r.id_ot && !/^Registro histórico/i.test(String(r.reparacion || ""))
        && (!(repDeOt[r.orden_reposicion_ot || r.id_ot]) || entregadoRep(r))).map(r => {                    // en una orden de reposición solo cuenta lo ya entregado
        const pres = lineasPres.find(l => (l.componente_id != null && String(l.componente_id) === String(r.id)) ||
          (r.m_control && l.m_control === r.m_control && l.id_ot === r.id_ot && (l.alcance === "Equipo completo" || l.tipo_componente === "Equipo completo")));
        if (pres) { if (entregadoRep(r)) dg.presupuesto++; return null; }          // con presupuesto: no es garantía
        const esBat = /bater/i.test(r.tipo_componente || "");
        let dias = null;
        if (esBat) { const i = inicioBateria(r); if (i) dias = Math.max(0, Math.round((new Date(r.fecha) - new Date(i)) / 86400000)); }
        let motivo = "garantia";
        if (r.vandalismo || r.garantia_cliente === "NO") motivo = "vandalismo";
        else if (dias != null && dias / DIAS_MES >= MESES_VIDA) motivo = "fuera";
        const enRep = repDeOt[r.orden_reposicion_ot || r.id_ot] || (entregadoRep(r) ? "Reposición" : "");   // la pieza puede contarse en la orden de otra OT
        return { fecha: enRep ? (r.repo_fecha_entrega || r.fecha) : r.fecha, tipo: (enRep && /^bater[ií]a$/i.test(r.tipo_componente || "") && r.repo_bateria_tipo) ? r.repo_bateria_tipo : (r.tipo_componente || "—"), cliente: r.cliente, mc: r.m_control, retirado: r.serial_retirado,
                 nuevo: enRep ? (r.repo_serial_nuevo || r.serial_nuevo) : r.serial_nuevo,
                 motivo, idOt: r.id_ot, origen: enRep || "Calle",
                 deRuta: !enRep && !!r.id_registro && !/cliente|faltante|perdid/i.test(r.estado || ""),   // cambio marcado en Ruta (aunque no se escaneara el serial nuevo)
                 duracion: dias != null ? textoDuracion(dias) : "" };
      }).filter(Boolean);

      // Piezas que no llegaron y se repusieron desde stock (orden de reposición de una OT)
      const clientePorOt = {}; comp.forEach(c => { if (c.id_ot && c.cliente) clientePorOt[c.id_ot] = c.cliente; });
      const completoOt = (mc, ot) => lineasPres.some(l => l.m_control === mc && l.id_ot === ot && (l.alcance === "Equipo completo" || l.tipo_componente === "Equipo completo"));
      faltantes.filter(f => /stock/i.test(f.decision || "") && (f.serial_nuevo || f.entregado) && !completoOt(f.m_control, f.id_ot)).forEach(f => {
        filasMg.push({ fecha: f.fecha_entrega || "", tipo: f.tipo_componente || "—", cliente: clientePorOt[f.id_ot] || "", mc: f.m_control, retirado: "", nuevo: f.serial_nuevo || "",
                       motivo: "garantia", idOt: f.id_ot, origen: repDeOt[f.id_ot] || "Reposición", duracion: "" });
      });

      // Reposición histórica (REP-001): piezas con serial nuevo asignado, salvo equipos que están en un presupuesto
      const mcPresupuestado = new Set(lineasPres.filter(l => !l.id_ot || l.alcance === "Equipo completo" || l.tipo_componente === "Equipo completo").map(l => l.m_control));
      equiposRep.filter(e => e.tipo_registro === "REPONER" && (!e.orden_id || ordenHistorica.has(e.orden_id)) && !mcPresupuestado.has(e.mc)).forEach(e => {
        compsRep.filter(c => c.reposicion_id === e.id && c.serial_nuevo).forEach(c => {
          filasMg.push({ fecha: e.fecha_reposicion || "", tipo: c.tipo_componente || "—", cliente: e.cliente, mc: e.mc, retirado: "", nuevo: c.serial_nuevo,
                         motivo: "garantia", idOt: "", origen: "REP-001", duracion: "" });
        });
      });

      // Baterías de reposiciones antiguas (hechas antes de separar el tipo): el tipo se deduce del serial entregado
      let matSer = [];
      try { matSer = await traer("materiales_serializados", "serial, tipo_componente"); } catch (e) {}
      const tipoPorSerial = {};
      matSer.forEach(m => { if (/bater/i.test(m.tipo_componente || "") && !/pendiente subtipo/i.test(m.tipo_componente)) tipoPorSerial[norm(m.serial)] = m.tipo_componente; });
      equipos.forEach(e => {
        const k = norm(e.serie_bateria), mod = String(e.modelo_bateria || "").toUpperCase();
        if (!k || tipoPorSerial[k]) return;
        if (mod.startsWith("BA01")) tipoPorSerial[k] = "Batería No Recargable";
        else if (mod.startsWith("BA02")) tipoPorSerial[k] = "Batería Recargable";
        else if (mod.startsWith("BA03")) tipoPorSerial[k] = "Batería PKCELL";
      });
      filasMg.forEach(f => { if (/^bater[ií]a$/i.test(f.tipo || "") && tipoPorSerial[norm(f.nuevo)]) f.tipo = tipoPorSerial[norm(f.nuevo)]; });
      diagMg = `Revisión: ${dg.ordenes} órdenes de reposición leídas · ${dg.conEntrega} piezas con entrega/serial en reposiciones · descartadas: ${dg.presupuesto} por presupuesto, ${dg.sinOt} sin OT, ${dg.historico} históricas · en la lista: ${filasMg.filter(f => f.origen !== "Calle").length} de reposición.`;
      cargado = true;
      $("mg-tipo").innerHTML = '<option value="">Todos los tipos</option>' + [...new Set(filasMg.map(f => f.tipo))].sort().map(t => `<option>${esc(t)}</option>`).join("");
      $("mg-motivo").innerHTML = '<option value="">Todos los motivos</option>' + Object.entries(MOTIVOS).map(([k, v]) => `<option value="${k}">${v.txt}</option>`).join("");
      rango("anio");
    } catch (err) {
      $("tbody-mg").innerHTML = `<tr><td colspan="10">Error: ${esc(err.message)}</td></tr>`;
    }
    cargando = false;
  }

  function rango(k) {
    const h = new Date(); let d = null, a = h;
    if (k === "mes") d = new Date(h.getFullYear(), h.getMonth(), 1);
    else if (k === "mespas") { d = new Date(h.getFullYear(), h.getMonth() - 1, 1); a = new Date(h.getFullYear(), h.getMonth(), 0); }
    else if (k === "trim") d = new Date(h.getFullYear(), Math.floor(h.getMonth() / 3) * 3, 1);
    else if (k === "anio") d = new Date(h.getFullYear(), 0, 1);
    else a = null;                                                                 // "todo": sin límites
    $("mg-desde").value = d ? aIso(d) : "";
    $("mg-hasta").value = a ? aIso(a) : "";
    render();
  }

  function render() {
    const desde = $("mg-desde").value, hasta = $("mg-hasta").value, tipo = $("mg-tipo").value, motivoSel = $("mg-motivo").value;
    const cli = $("mg-cliente").value.trim().toLowerCase();
    if (cli) clienteSel = "";
    const claveCli = f => (f.cliente || "—").trim().toUpperCase();
    const origenSel = $("mg-origen").value;
    const base = filasMg.filter(f => { const d = String(f.fecha).slice(0, 10); return (!desde || d >= desde) && (!hasta || d <= hasta) && (!tipo || f.tipo === tipo)
      && (!origenSel || (origenSel === "calle" ? f.origen === "Calle" : f.origen !== "Calle")); });
    const enRangoTodas = base.filter(f => clienteSel ? claveCli(f) === clienteSel : (!cli || (f.cliente || "").toLowerCase().includes(cli)));
    // Solo cuenta como material usado lo que tiene serial nuevo; las filas sin serial se ven aparte (tarjeta "Sin serial nuevo")
    const enRango = enRangoTodas.filter(f => f.nuevo);
    const cuenta = k => enRango.filter(f => f.motivo === k).length;
    const tarjeta = (n, txt, k) => `<div class="tarjeta-resumen" data-motivo="${k}" style="cursor:pointer;"><strong>${n}</strong><span>${txt}</span></div>`;
    $("mg-resumen").innerHTML =
      tarjeta(enRango.length, "📦 Materiales usados (sin presupuesto)", "todos") +
      tarjeta(cuenta("garantia"), "🛡️ Dentro de plazo", "garantia") +
      tarjeta(cuenta("fuera"), "⚫ Fuera de plazo (asumidos)", "fuera") +
      tarjeta(cuenta("vandalismo"), "🚨 Marcados vandalismo", "vandalismo") +
      "";
    document.querySelectorAll("#mg-resumen [data-motivo]").forEach(t => t.addEventListener("click", () => {
      const sel = $("mg-motivo");
      sel.value = t.dataset.motivo === "todos" || sel.value === t.dataset.motivo ? "" : t.dataset.motivo;
      render();
    }));
    const agrupa = (lista, clave) => { const o = {}; lista.forEach(f => { const k = clave(f); o[k] = (o[k] || 0) + 1; }); return Object.entries(o).sort((a, b) => b[1] - a[1]); };
    const tablita = (cab, datos) => datos.length ? `<table class="tabla-revision" style="width:100%;margin-bottom:14px;"><thead><tr><th>${cab}</th><th>Usados</th></tr></thead><tbody>${datos.map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join("")}</tbody></table>` : "";
    $("mg-izq").innerHTML = tablita("Material usado por tipo", agrupa(enRango, f => f.tipo));
    const filasCli = agrupa(base, claveCli);                                       // la lista no se recorta al elegir un cliente
    $("mg-der").innerHTML = filasCli.length
      ? `<table class="tabla-revision" style="width:100%;margin-bottom:14px;"><thead><tr><th>Cliente <small>(pulsa para filtrar)</small></th><th>Usados</th></tr></thead><tbody>${filasCli.map(([k, n]) =>
          `<tr class="mg-cli-fila" data-cli="${esc(k)}" style="cursor:pointer;${k === clienteSel ? "background:#e3efd0;font-weight:600;" : ""}"><td>${esc(k)}</td><td>${n}</td></tr>`).join("")}</tbody></table>` : "";
    vista = enRango.filter(f => !motivoSel || f.motivo === motivoSel).sort((a, b) => new Date(b.fecha || 0) - new Date(a.fecha || 0));
    let dgEl = $("mg-diag");
    if (!dgEl) { dgEl = document.createElement("div"); dgEl.id = "mg-diag"; dgEl.style.cssText = "font-size:.8rem;color:#777;margin:4px 0;"; $("mg-contador").parentNode.insertAdjacentElement("afterend", dgEl); }
    dgEl.textContent = diagMg;
    $("mg-contador").textContent = `${vista.length} de ${enRango.length} materiales en el rango` + (clienteSel ? ` · cliente: ${clienteSel}` : "");
    $("tbody-mg").innerHTML = vista.length ? vista.map(f => `
      <tr style="background:${MOTIVOS[f.motivo].fondo}">
        <td>${fmtFecha(f.fecha)}</td><td>${esc(f.tipo)}</td><td>${esc(f.cliente || "—")}</td>
        <td>${esc(f.mc || "—")}</td>
        <td class="celda-mono"><strong>${esc(f.nuevo)}</strong></td><td class="celda-mono">${esc(f.retirado || "—")}</td>
        <td>${f.duracion || "—"}</td><td>${MOTIVOS[f.motivo].txt}</td>
        <td>${f.idOt ? `<a href="ot-detalle.html?ot=${esc(f.idOt)}">${esc(f.idOt)}</a>` : "—"}</td>
        <td>${esc(f.origen || "Calle")}</td>
      </tr>`).join("") : `<tr><td colspan="10">Ninguna en este rango.</td></tr>`;
  }

  ["mg-desde", "mg-hasta", "mg-tipo", "mg-cliente", "mg-motivo", "mg-origen"].forEach(id => $(id).addEventListener("input", render));
  document.querySelectorAll("[data-mgrango]").forEach(b => b.addEventListener("click", () => rango(b.dataset.mgrango)));
  $("mg-der").addEventListener("click", ev => {
    const tr = ev.target.closest(".mg-cli-fila"); if (!tr) return;
    clienteSel = clienteSel === tr.dataset.cli ? "" : tr.dataset.cli;              // volver a pulsarlo lo quita
    $("mg-cliente").value = "";
    render();
  });
  $("mg-copiar").addEventListener("click", async e => {
    const cab = ["Fecha cambio", "Tipo", "Cliente", "MC", "Serial nuevo (material usado)", "Serial retirado", "Duración", "Motivo", "OT", "Origen"];
    const txt = [cab, ...vista.map(f => [fmtFecha(f.fecha), f.tipo, f.cliente || "", f.mc || "", f.nuevo || "", f.retirado || "", f.duracion || "", MOTIVOS[f.motivo].txt, f.idOt || "", f.origen || "Calle"])].map(r => r.join("\t")).join("\n");
    try { await navigator.clipboard.writeText(txt); e.target.textContent = "✅ Copiado"; } catch { e.target.textContent = "No se pudo copiar"; }
    setTimeout(() => { e.target.textContent = "📋 Copiar lista"; }, 2000);
  });

  // Pestañas de la página
  function pestana(cual) {
    $("vista-ot-box").hidden = cual !== "ot";
    $("vista-mg-box").hidden = cual !== "mg";
    $("tab-ot-btn").classList.toggle("tab-vista-activa", cual === "ot");
    $("tab-mg-btn").classList.toggle("tab-vista-activa", cual === "mg");
    if (cual === "mg") cargar();
  }
  $("tab-ot-btn").addEventListener("click", () => pestana("ot"));
  $("tab-mg-btn").addEventListener("click", () => pestana("mg"));
})();
