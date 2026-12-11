// =========================================================================
// EXPORTAR UNA ORDEN DE PRESUPUESTO A EXCEL (con fotos incrustadas) para enviar a posventa
// Usa las variables de ordenes-presupuesto.js (ordenes, lineasPorOrden, ordenActual, codigo, esClaveComp).
// Una fila por equipo/pieza de la orden. Hasta 3 fotos incrustadas por fila; el resto, como enlaces.
// =========================================================================
(function () {
  const MAX_FOTOS = 3, ANCHO_FOTO = 200, ALTO_FOTO = 150;
  const btn = document.getElementById("det-exportar-excel");
  if (!btn) return;
  const btnVer = document.getElementById("det-ver-resumen");
  const estado = document.getElementById("det-exportar-estado");
  const dicen = t => { if (estado) estado.textContent = t || ""; };
  const esc = t => { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; };

  async function traerPorLotes(tabla, columnas, campo, valores) {
    let out = [];
    for (let i = 0; i < valores.length; i += 100) {
      const { data, error } = await supabaseClient.from(tabla).select(columnas).in(campo, valores.slice(i, i + 100));
      if (error) throw error;
      out = out.concat(data || []);
    }
    return out;
  }

  // Descarga una imagen y la reduce (JPEG) para que el Excel no pese una barbaridad. Devuelve null si no se puede (CORS, 404…)
  async function imagenReducida(url) {
    try {
      const r = await fetch(url, { mode: "cors" });
      if (!r.ok) return null;
      const bmp = await createImageBitmap(await r.blob());
      const k = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement("canvas");
      cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
      const b64 = cv.toDataURL("image/jpeg", 0.8).split(",")[1];
      return { b64, w: cv.width, h: cv.height };
    } catch (e) { return null; }
  }

  async function reunir() {
    const o = ordenes.find(x => x.id === ordenActual);
    // El Excel y el resumen siguen el «Ordenar por» elegido en pantalla (por OT: OT y luego MC)
    const porOt = (document.getElementById("lf-orden") || {}).value === "ot";
    const ls = (lineasPorOrden[ordenActual] || []).slice().sort((a, b) => (porOt ? String(a.id_ot || "~").localeCompare(String(b.id_ot || "~"), undefined, { numeric: true }) : 0) || a.m_control.localeCompare(b.m_control) || (a.tipo_componente || "").localeCompare(b.tipo_componente || ""));
    if (!o || !ls.length) { alert("La orden está vacía."); return null; }
    {
      dicen("Reuniendo datos…");
      const mcs = [...new Set(ls.map(l => l.m_control))];
      const idsComp = [...new Set(ls.filter(l => esClaveComp(l.componente_id)).map(l => String(l.componente_id)))];
      const idsNota = [...new Set(ls.filter(l => /^N/.test(String(l.componente_id || ""))).map(l => String(l.componente_id).slice(1)))];

      // Piezas de esos equipos (las de las líneas y, para «Equipo completo», todas las del mismo MC y OT)
      const piezasMc = await traerPorLotes("componentes_retirados", "id, m_control, tipo_componente, serial_retirado, id_ot, id_registro, foto_revision, destino, reparacion", "m_control", mcs);
      const piezaPorId = {}; piezasMc.forEach(c => { piezaPorId[String(c.id)] = c; });
      const faltan = idsComp.filter(id => !piezaPorId[id]);
      if (faltan.length) (await traerPorLotes("componentes_retirados", "id, m_control, tipo_componente, serial_retirado, id_ot, id_registro, foto_revision, destino, reparacion", "id", faltan)).forEach(c => { piezaPorId[String(c.id)] = c; });

      const piezasDeLinea = l => {
        const base = piezaPorId[String(l.componente_id)] || null;
        if (l.alcance === "Equipo completo") {
          const ot = (base && base.id_ot) || l.id_ot;
          const todas = piezasMc.filter(c => c.m_control === l.m_control && (!ot || c.id_ot === ot));
          if (base && !todas.some(c => String(c.id) === String(base.id))) todas.push(base);
          return todas;
        }
        return base ? [base] : [];
      };
      const piezasPorLinea = new Map(ls.map(l => [l.id, piezasDeLinea(l)]));
      const todasPiezas = [...new Set([...piezasPorLinea.values()].flat().map(c => String(c.id)))];
      const regs = [...new Set([...piezasPorLinea.values()].flat().map(c => c.id_registro).filter(Boolean))];

      const [fRev, fRep, tickets, notas, fNota] = await Promise.all([
        traerPorLotes("fotos_revision", "componente_id, url", "componente_id", todasPiezas),
        traerPorLotes("fotos_reporte", "id_registro, url", "id_registro", regs),
        traerPorLotes("historial_fallas", "id_registro, falla, comentarios, accion_calle, link_foto", "id_registro", regs),
        traerPorLotes("notas_equipo", "id, nota, foto_url", "id", idsNota),
        traerPorLotes("fotos_nota_equipo", "nota_id, url", "nota_id", idsNota)
      ]);
      const ticketPorReg = {}; tickets.forEach(t => { ticketPorReg[t.id_registro] = t; });
      const notaPorId = {}; notas.forEach(n => { notaPorId[String(n.id)] = n; });

      // Filas
      const filas = ls.map(l => {
        const piezas = piezasPorLinea.get(l.id) || [];
        const urls = new Set(), motivos = [];
        const completoL = l.alcance === "Equipo completo";
        piezas.forEach(c => {
          const hallazgo = String(c.reparacion || "").trim();
          if (hallazgo) { const m = (completoL ? (c.tipo_componente || "Pieza") + ": " : "") + hallazgo; if (!motivos.includes(m)) motivos.push(m); }
          if (c.foto_revision) urls.add(c.foto_revision);
          fRev.filter(f => String(f.componente_id) === String(c.id)).forEach(f => urls.add(f.url));
          if (c.id_registro) {
            fRep.filter(f => f.id_registro === c.id_registro).forEach(f => urls.add(f.url));
            const t = ticketPorReg[c.id_registro];
            if (t) { if (t.link_foto) urls.add(t.link_foto); const m = [t.falla, t.comentarios].filter(Boolean).join(" — "); if (m && !motivos.some(x => x.includes(t.falla || "\u0000")) && !motivos.includes(m)) motivos.push("Reporte de campo: " + m); }
          }
        });
        const idN = /^N/.test(String(l.componente_id || "")) ? String(l.componente_id).slice(1) : null;
        if (idN && notaPorId[idN]) {
          if (notaPorId[idN].foto_url) urls.add(notaPorId[idN].foto_url);
          fNota.filter(f => String(f.nota_id) === idN).forEach(f => urls.add(f.url));
          motivos.push("Nota de equipo: " + notaPorId[idN].nota);
        }
        const completo = l.alcance === "Equipo completo";
        return {
          mc: l.m_control,
          que: completo ? "Equipo completo" : "Solo la pieza",
          comp: completo && piezas.length ? [...new Set(piezas.map(c => c.tipo_componente))].join(", ") : (l.tipo_componente || ""),
          serial: completo && piezas.length ? piezas.map(c => (c.tipo_componente || "") + ": " + (c.serial_retirado || "—")).join("\n") : (l.serial || (piezas[0] && piezas[0].serial_retirado) || ""),
          ot: l.id_ot || (piezas[0] && piezas[0].id_ot) || "",
          motivo: motivos.join("\n"),
          resp: l.aprobada === true ? "Acepta pagar" : l.aprobada === false ? "Rechaza" : "Pendiente",
          fotos: [...urls]
        };
      });
      return { o, ls, filas, mcs };
    }
  }

  async function exportar() {
    btn.disabled = true;
    try {
      const d = await reunir(); if (!d) { btn.disabled = false; return; }
      const { o, ls, filas, mcs } = d;
      // Excel
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Presupuesto");
      const cod = codigo(o.numero);
      ws.mergeCells("A1:J1"); ws.getCell("A1").value = `${cod} — ${o.cliente || ""}`; ws.getCell("A1").font = { bold: true, size: 14 };
      const rc = resumenConteo(ls);
      ws.mergeCells("A3:J3"); ws.getCell("A3").value = `Contenido: ${rc.detalle}  ·  Total: ${rc.total}`; ws.getCell("A3").font = { bold: true };
      ws.mergeCells("A2:J2");
      ws.getCell("A2").value = `Oferta: ${o.numero_oferta || "—"}  ·  Estado: ${o.estado}  ·  ${ls.length} líneas  ·  ${mcs.length} equipos` + (o.notas ? "  ·  " + o.notas : "");
      const cab = ws.getRow(4);
      ["MC", "Se cambia", "Componente(s)", "Serial retirado", "OT", "Falla / motivo", "Respuesta cliente", "Foto 1", "Foto 2", "Foto 3", "Más fotos (enlaces)"].forEach((t, i) => {
        const c = cab.getCell(i + 1); c.value = t; c.font = { bold: true, color: { argb: "FFFFFFFF" } };
        c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2E7D32" } }; c.alignment = { vertical: "middle", wrapText: true };
      });
      [14, 16, 26, 28, 10, 40, 16, 28, 28, 28, 50].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
      ws.views = [{ state: "frozen", ySplit: 4 }];

      let hechas = 0;
      const total = filas.reduce((s, f) => s + Math.min(f.fotos.length, MAX_FOTOS), 0);
      for (let i = 0; i < filas.length; i++) {
        const f = filas[i], rowN = 5 + i;
        const row = ws.getRow(rowN);
        [f.mc, f.que, f.comp, f.serial, f.ot, f.motivo, f.resp].forEach((v, k) => { const c = row.getCell(k + 1); c.value = v; c.alignment = { vertical: "top", wrapText: true }; });
        const enlaces = [];
        let conFoto = false;
        for (let k = 0; k < f.fotos.length; k++) {
          if (k < MAX_FOTOS) {
            dicen(`Descargando fotos… ${hechas}/${total}`);
            const img = await imagenReducida(f.fotos[k]); hechas++;
            if (img) {
              const id = wb.addImage({ base64: img.b64, extension: "jpeg" });
              const esc = Math.min(ANCHO_FOTO / img.w, ALTO_FOTO / img.h);
              ws.addImage(id, { tl: { col: 7 + k, row: rowN - 1 }, ext: { width: img.w * esc, height: img.h * esc }, editAs: "oneCell" });
              conFoto = true; continue;
            }
          }
          enlaces.push(f.fotos[k]);
        }
        if (enlaces.length) { const c = row.getCell(11); c.value = enlaces.join("\n"); c.alignment = { vertical: "top", wrapText: true }; }
        row.height = conFoto ? 120 : Math.max(30, 15 * Math.max(1, (f.serial.match(/\n/g) || []).length + 1));
        if (!f.fotos.length) row.getCell(8).value = "Sin fotos";
      }
      // Hoja de totales
      const wt = wb.addWorksheet("Totales");
      wt.columns = [{ width: 34 }, { width: 12 }];
      wt.addRow(["Resumen " + cod, ""]).font = { bold: true, size: 13 };
      wt.addRow(["Equipos completos", rc.completos]);
      Object.keys(rc.sueltas).forEach(k => { if (rc.sueltas[k]) wt.addRow(["Solo " + SIGLAS[k][1] + " (sueltos)", rc.sueltas[k]]); });
      Object.entries(rc.otros).forEach(([t, n]) => wt.addRow(["Solo " + t, n]));
      wt.addRow([]);
      wt.addRow(["TOTAL a suministrar", ""]).font = { bold: true };
      Object.keys(rc.totales).forEach(k => { if (rc.totales[k]) wt.addRow([k + " — " + SIGLAS[k][1], rc.totales[k]]); });
      Object.entries(rc.otros).forEach(([t, n]) => wt.addRow([t, n]));
      dicen("Generando archivo…");
      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = `${cod}_${String(o.cliente || "").replace(/[^A-Za-z0-9]+/g, "_")}.xlsx`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      dicen(`✅ Excel descargado (${filas.length} líneas, ${hechas} fotos incrustadas).`);
    } catch (e) {
      console.error(e); dicen(""); alert("No se pudo exportar: " + (e.message || e));
    }
    btn.disabled = false;
  }
  btn.addEventListener("click", exportar);

  // Ventana de resumen (sin descargar nada, sin fotos)
  async function verResumen() {
    btnVer.disabled = true; dicen("Reuniendo datos…");
    try {
      const d = await reunir(); if (!d) return;
      const { o, ls, filas, mcs } = d, rc = resumenConteo(ls);
      const cuerpo = filas.map(f => `<tr style="vertical-align:top"><td>${esc(f.mc)}</td><td>${esc(f.que)}</td><td>${esc(f.comp)}</td>
        <td style="white-space:pre-line">${esc(f.motivo) || "<em>—</em>"}</td><td>${esc(f.resp)}</td><td>${f.fotos.length}</td></tr>`).join("");
      const fondo = document.createElement("div");
      fondo.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:30px 12px;";
      fondo.innerHTML = `<div style="background:#fff;border-radius:10px;max-width:1100px;width:100%;padding:20px 24px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;"><h2 style="margin:0">${esc(codigo(o.numero))} — ${esc(o.cliente || "")}</h2>
          <button type="button" id="rs-cerrar" class="btn-secundario">✕ Cerrar</button></div>
        <p style="margin:8px 0">Oferta: <b>${esc(o.numero_oferta || "—")}</b> · Estado: <b>${esc(o.estado)}</b> · ${ls.length} líneas · ${mcs.length} equipos${o.notas ? " · " + esc(o.notas) : ""}</p>
        <div class="pre-caja" style="background:#eef3ee;padding:10px 12px;border-radius:8px;">
          <div><b>Contenido:</b> ${esc(rc.detalle)}</div>
          <div><b>Total a suministrar:</b> ${esc(rc.total)} <small>(MC = módulo de control · BA = batería · LE = lector · CE = cierre)</small></div></div>
        <div style="overflow-x:auto;margin-top:12px;"><table class="tabla-revision"><thead><tr><th>MC</th><th>Se cambia</th><th>Componente(s)</th><th>Falla / hallazgo (Revisión)</th><th>Respuesta cliente</th><th>Fotos</th></tr></thead><tbody>${cuerpo}</tbody></table></div>
      </div>`;
      document.body.appendChild(fondo);
      const cerrar = () => fondo.remove();
      fondo.querySelector("#rs-cerrar").addEventListener("click", cerrar);
      fondo.addEventListener("click", e => { if (e.target === fondo) cerrar(); });
      dicen("");
    } catch (e) { console.error(e); dicen(""); alert("No se pudo cargar el resumen: " + (e.message || e)); }
    finally { btnVer.disabled = false; }
  }
  if (btnVer) btnVer.addEventListener("click", verResumen);
})();
