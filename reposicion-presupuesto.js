// =========================================================================
// REP-001 (histórica): añadir equipos «NO REPONER» a una orden de presupuesto como equipo completo.
// Las líneas se crean a mano (sin componente_id) con nota «Histórica REP-001 · caja … · motivo».
// =========================================================================
(function () {
  const btn = document.getElementById("btn-pres-rep");
  if (!btn) return;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cod = n => "PRE-" + String(n).padStart(3, "0");

  btn.addEventListener("click", async () => {
    if (!esManager) { alert("Solo el Manager puede crear presupuestos."); return; }
    btn.disabled = true;
    let ords, lins;
    try {
      const a = await supabaseClient.from("ordenes_presupuesto").select("*").order("numero", { ascending: false });
      if (a.error) throw a.error; ords = a.data || [];
      const mcs = [...new Set(reposicionesData.map(r => r.mc))]; lins = [];
      for (let i = 0; i < mcs.length; i += 100) {
        const b = await supabaseClient.from("presupuesto_lineas").select("id, orden_id, m_control, alcance, cubierta_por_equipo").in("m_control", mcs.slice(i, i + 100));
        if (b.error) throw b.error; lins = lins.concat(b.data || []);
      }
    } catch (e) { alert("No se pudo cargar: " + (e.message || e)); btn.disabled = false; return; }
    btn.disabled = false;
    if (!ords.length) { alert("No hay órdenes de presupuesto. Crea una primero en Órdenes de presupuesto."); return; }

    const enPre = {}; lins.forEach(l => { (enPre[l.m_control] = enPre[l.m_control] || new Set()).add(l.orden_id); });
    const lista = reposicionesData.filter(r => r.tipo_registro === "NO REPONER" && /^MC\d+$/i.test(r.mc)).sort((a, b) => a.mc.localeCompare(b.mc));
    const fondo = document.createElement("div");
    fondo.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:14px;";
    fondo.innerHTML = `<div style="background:#fff;border-radius:12px;width:min(900px,96vw);max-height:92vh;display:flex;flex-direction:column;">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 20px;border-bottom:1px solid #e3e9e4;"><h3 style="margin:0">💰 Añadir equipos «No reponer» a un presupuesto</h3><button type="button" id="rp-cerrar" class="btn-secundario">✕ Cerrar</button></div>
      <div style="padding:10px 20px;overflow:auto;flex:1;">
        <label>Orden de presupuesto: <select id="rp-orden">${ords.map(o => `<option value="${o.id}">${cod(o.numero)} · ${esc(o.cliente || "")}</option>`).join("")}</select></label>
        <p class="ot-meta">Se añaden como <b>equipo completo</b>. Los que ya figuran en una orden de presupuesto salen bloqueados.</p>
        <table class="pre-tabla"><thead><tr><th></th><th>MC</th><th>Caja</th><th>Motivo</th><th>En presupuesto</th></tr></thead><tbody id="rp-cuerpo"></tbody></table>
      </div>
      <div style="padding:10px 20px;border-top:1px solid #e3e9e4;display:flex;gap:10px;justify-content:flex-end;align-items:center;"><span id="rp-estado" class="ot-meta"></span><button type="button" id="rp-anadir" class="btn-primario">Añadir marcados</button></div></div>`;
    document.body.appendChild(fondo);
    const q = s => fondo.querySelector(s);
    const ordNum = id => { const o = ords.find(x => x.id === id); return o ? cod(o.numero) : "?"; };
    q("#rp-cuerpo").innerHTML = lista.map(r => {
      const ya = enPre[r.mc] ? [...enPre[r.mc]].map(ordNum).join(", ") : "";
      return `<tr ${ya ? 'style="opacity:.55"' : ""}><td><input type="checkbox" class="rp-chk" data-id="${r.id}" ${ya ? "disabled" : "checked"}></td><td><strong>${esc(r.mc)}</strong></td><td>${esc(r.caja || "—")}</td><td>${esc(r.motivo || "—")}</td><td>${esc(ya || "—")}</td></tr>`;
    }).join("") || '<tr><td colspan="5">No hay equipos «No reponer».</td></tr>';
    const cerrar = () => fondo.remove();
    q("#rp-cerrar").addEventListener("click", cerrar);
    fondo.addEventListener("click", e => { if (e.target === fondo) cerrar(); });
    q("#rp-anadir").addEventListener("click", async () => {
      const ids = [...fondo.querySelectorAll(".rp-chk:checked")].map(x => x.dataset.id);
      if (!ids.length) { alert("Marca al menos un equipo."); return; }
      const orden = q("#rp-orden").value;
      if (!confirm(`¿Añadir ${ids.length} equipo(s) a ${ordNum(orden)} como equipo completo?`)) return;
      const filas = ids.map(id => reposicionesData.find(r => r.id === id)).filter(Boolean).map(r => ({
        orden_id: orden, m_control: r.mc, tipo_componente: "Módulo de Control", serial: r.mc, id_ot: null, componente_id: null, aprobada: null, alcance: "Equipo completo",
        notas: "Histórica REP-001" + (r.caja ? " · caja " + r.caja : "") + (r.motivo ? " · " + r.motivo : "") }));
      q("#rp-anadir").disabled = true; q("#rp-estado").textContent = "Añadiendo…";
      const { error } = await supabaseClient.from("presupuesto_lineas").insert(filas);
      if (error) { alert("No se pudo añadir: " + error.message); q("#rp-anadir").disabled = false; q("#rp-estado").textContent = ""; return; }
      cerrar();
      await cargarPresupuestos(); renderTabla();
      alert(`Añadidos ${filas.length} equipos a ${ordNum(orden)}.`);
    });
  });
})();
