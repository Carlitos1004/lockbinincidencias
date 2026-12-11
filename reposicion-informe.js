// =========================================================================
// INFORME EN EXCEL DE LA ORDEN HISTÓRICA REP-001 (equipos_reposicion + reposicion_componentes)
// Mismo diseño que el informe de las órdenes por OT: hoja con un bloque por equipo, datos filtrables y resumen.
// Cruza cada MC con Revisión de Taller (componentes_retirados) para traer OT de origen, serial retirado y destino.
// =========================================================================
(function () {
  const btn = document.getElementById("btn-informe-rep");
  if (!btn) return;
  const TIPOS = ["Módulo de Control", "Lector Electrónico", "Cierre Electrónico", "Batería"];
  const canon = t => /bater/i.test(t || "") ? "Batería" : (t || "");
  const orden = t => { const i = TIPOS.indexOf(canon(t)); return i < 0 ? 9 : i; };
  const fmt = f => f ? new Date(String(f).slice(0, 10) + "T00:00:00").toLocaleDateString("es-ES") : "";
  const limpiar = d => (d || "").replace(/^[✓❌🚨]\s*/u, "");

  async function cargarRevision(mcs) {
    const out = {};
    for (let i = 0; i < mcs.length; i += 100) {
      const { data, error } = await supabaseClient.from("componentes_retirados")
        .select("m_control, tipo_componente, serial_retirado, id_ot, destino, vandalismo").in("m_control", mcs.slice(i, i + 100)).order("id");
      if (error) throw error;
      (data || []).forEach(c => { (out[c.m_control] = out[c.m_control] || []).push(c); });
    }
    return out;
  }

  async function generar() {
    if (typeof ExcelJS === "undefined") { alert("No se cargó la librería de Excel. Recarga la página."); return; }
    const txt = btn.textContent; btn.disabled = true; btn.textContent = "Generando…";
    try {
      const reps = reposicionesData.slice().sort((a, b) => a.mc.localeCompare(b.mc));
      const rev = await cargarRevision([...new Set(reps.map(r => r.mc))]);
      const bloques = reps.map(r => {
        const revMc = rev[r.mc] || [];
        const ots = [...new Set(revMc.map(c => c.id_ot).filter(Boolean))].sort();
        const origen = ots.length ? ots.join(" · ") : (r.caja ? "Caja " + String(r.caja).replace(/^caja\s*/i, "") : "—");
        const comps = (componentesPorReposicion[r.id] || []).slice().sort((a, b) => orden(a.tipo_componente) - orden(b.tipo_componente));
        const noRep = r.tipo_registro === "NO REPONER";
        const estado = noRep ? "No se repone" : r.estado === "Repuesto" ? "Repuesto" : "Pendiente";
        const entrega = noRep ? "No se repone" : r.estado === "Repuesto" ? "Entregado" : "Pendiente de entregar";
        const filas = comps.map(c => {
          const rv = revMc.filter(x => canon(x.tipo_componente) === canon(c.tipo_componente)).pop() || {};
          return { tipo: c.tipo_componente, cat: c.categoria || "", retirado: rv.serial_retirado || "—", destino: limpiar(rv.destino) || "—", vand: rv.vandalismo ? "Sí" : "", nuevo: c.serial_nuevo || "" };
        });
        const pres = (typeof presPorMc !== "undefined" && presPorMc[r.mc]) ? presPorMc[r.mc].join(" / ") : "";
        return { r, origen, pres, estado, entrega, noRep, filas,
          cab: [r.mc, r.caja ? "Caja " + String(r.caja).replace(/^caja\s*/i, "") : "", r.tipo_registro, "Origen: " + origen, r.cliente || "", "Entrega original: " + (fmt(r.fecha_entrega_original) || "—"),
            estado === "Repuesto" ? "Repuesto el " + (fmt(r.fecha_reposicion) || "—") : estado, pres ? "💰 " + pres : ""].filter(Boolean).join("  ·  "),
          sub: [r.motivo ? "Motivo: " + r.motivo : "", r.notas ? "Notas: " + r.notas : ""].filter(Boolean).join("  ·  ") };
      });

      const wb = new ExcelJS.Workbook();
      const rell = argb => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
      const borde = { top: { style: "thin", color: { argb: "FFD0D7D2" } }, bottom: { style: "thin", color: { argb: "FFD0D7D2" } }, left: { style: "thin", color: { argb: "FFD0D7D2" } }, right: { style: "thin", color: { argb: "FFD0D7D2" } } };
      const COLOR = { "Repuesto": "FFDFF3E4", "Pendiente": "FFFFF1D6", "No se repone": "FFECECEC" };
      const hoy = new Date().toLocaleDateString("es-ES");
      const rep = bloques.filter(b => !b.noRep);

      // Resumen
      const ws0 = wb.addWorksheet("Resumen");
      ws0.addRow(["INFORME DE LA ORDEN DE REPOSICIÓN REP-001 (histórica)"]).font = { bold: true, size: 14 };
      ws0.addRow([`Generado el ${hoy}`]); ws0.addRow([]);
      const t0 = ws0.addRow(["", "Equipos", "Piezas"]); t0.font = { bold: true };
      const piezas = bs => bs.reduce((a, b) => a + b.filas.length, 0);
      [["A reponer", rep], ["   · Repuestos (entregados)", rep.filter(b => b.estado === "Repuesto")], ["   · Pendientes de entregar", rep.filter(b => b.estado === "Pendiente")], ["No reponer (referencia)", bloques.filter(b => b.noRep)]]
        .forEach(([n, bs]) => ws0.addRow([n, bs.length, piezas(bs)]));
      ws0.addRow([]);
      const cab2 = ws0.addRow(["Piezas a reponer por componente", "Repuestas", "Pendientes", "Total"]); cab2.font = { bold: true };
      TIPOS.forEach(t => {
        const n = e => rep.filter(b => b.estado === e).reduce((a, b) => a + b.filas.filter(f => canon(f.tipo) === t).length, 0);
        ws0.addRow([t, n("Repuesto"), n("Pendiente"), n("Repuesto") + n("Pendiente")]);
      });
      ws0.addRow([]);
      const cab3 = ws0.addRow(["Por origen (equipos a reponer)", "Equipos", "Repuestos", "Pendientes"]); cab3.font = { bold: true };
      [...new Set(rep.map(b => b.origen))].sort().forEach(o => { const L = rep.filter(b => b.origen === o); ws0.addRow([o, L.length, L.filter(b => b.estado === "Repuesto").length, L.filter(b => b.estado === "Pendiente").length]); });
      ws0.getColumn(1).width = 40; [2, 3, 4].forEach(i => { ws0.getColumn(i).width = 14; });

      // Hoja con el diseño por equipo
      const ws = wb.addWorksheet("REP-001");
      [26, 18, 36, 30, 20, 24, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
      ws.addRow(["Orden de reposición REP-001 (histórica)"]).font = { bold: true, size: 14 };
      ws.addRow([`${bloques.length} equipos  ·  generado el ${hoy}`]); ws.addRow([]);
      bloques.forEach(b => {
        const fc = ws.addRow([b.cab]); ws.mergeCells(fc.number, 1, fc.number, 7);
        fc.font = { bold: true, size: 12 }; fc.getCell(1).fill = rell(b.noRep ? "FFFBE9D8" : "FFE6F2EA"); fc.getCell(1).alignment = { vertical: "middle", wrapText: true }; fc.height = 22;
        if (b.sub) { const fs = ws.addRow([b.sub]); ws.mergeCells(fs.number, 1, fs.number, 7); fs.getCell(1).font = { italic: true }; fs.getCell(1).fill = rell("FFF4F8F2"); }
        const th = ws.addRow(["Componente", "Serial retirado", "Destino (revisión)", "Estado", "Serial nuevo", "Categoría", "Vandalismo"]);
        th.font = { bold: true }; th.eachCell(c => { c.border = borde; c.fill = rell("FFF1F3F1"); });
        b.filas.forEach(f => {
          const fr = ws.addRow([f.tipo, f.retirado, f.destino, b.estado, f.nuevo, f.cat, f.vand]);
          fr.eachCell(c => { c.border = borde; c.alignment = { vertical: "middle", wrapText: true }; });
          fr.getCell(4).fill = rell(COLOR[b.estado]); fr.getCell(4).font = { bold: true }; fr.getCell(5).font = { bold: true };
        });
        if (!b.filas.length) ws.addRow(["(sin componentes anotados)"]);
        ws.addRow([]);
      });

      // Datos planos filtrables
      const wd = wb.addWorksheet("Datos (filtrable)");
      const COL = ["MC", "Caja", "Origen", "Tipo", "Entrega original", "Componente", "Categoría", "Serial retirado", "Serial nuevo", "Entrega", "Fecha reposición", "Destino (revisión)", "Vandalismo", "Motivo (no reponer)", "Notas", "Presupuesto"];
      const th = wd.addRow(COL); th.font = { bold: true, color: { argb: "FFFFFFFF" } }; th.eachCell(c => { c.fill = rell("FF2E7D32"); c.alignment = { wrapText: true, vertical: "middle" }; });
      bloques.forEach(b => b.filas.forEach(f => wd.addRow([b.r.mc, b.r.caja || "", b.origen, b.r.tipo_registro, fmt(b.r.fecha_entrega_original), f.tipo, f.cat, f.retirado, f.nuevo, b.entrega, fmt(b.r.fecha_reposicion), f.destino, f.vand, b.r.motivo || "", b.r.notas || "", b.pres])));
      [13, 10, 14, 12, 14, 20, 14, 16, 16, 20, 14, 36, 10, 30, 30, 26].forEach((w, i) => { wd.getColumn(i + 1).width = w; });
      wd.views = [{ state: "frozen", ySplit: 1 }];
      wd.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COL.length } };

      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = "Informe_REP-001_historica.xlsx";
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { console.error(e); alert("No se pudo generar el informe: " + (e.message || e)); }
    btn.disabled = false; btn.textContent = txt;
  }
  btn.addEventListener("click", generar);
})();
