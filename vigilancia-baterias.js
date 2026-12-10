// Vigilancia de baterías: lee bateria_estado / bateria_lecturas (solo manager) y lanza la lectura bajo demanda.
(function () {
  const ORDEN = { alarma: 0, vigilar: 1, sin_lectura: 2, sin_datos: 3, ok: 4 };
  const ETQ = {
    alarma: ["🔴 Alarma", "#f5b5b5"], vigilar: ["🟠 Vigilar", "#fde2a0"], sin_lectura: ["⚪ Sin lecturas", "#d8d8d8"],
    sin_datos: ["⚪ Pocos datos", "#e4e4e4"], ok: ["🟢 OK", "#bfe3bf"]
  };
  let filas = [], vigilados = [], filtroEstado = "";
  const $ = id => document.getElementById(id);
  const esc = t => { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; };
  const num = v => v == null ? "—" : Number(v).toFixed(2) + " V";
  const fecha = f => f ? new Date(f).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

  async function traer(tabla, cols, filtro) {
    let todas = [];
    for (let d = 0; ; d += 1000) {
      let q = supabaseClient.from(tabla).select(cols).range(d, d + 999);
      if (filtro) q = filtro(q);
      const { data, error } = await q;
      if (error) throw error;
      todas = todas.concat(data || []);
      if (!data || data.length < 1000) break;
    }
    return todas;
  }

  async function cargar() {
    try {
      vigilados = await traer("bateria_vigilancia", "cliente,activo,creado_en", q => q.order("cliente"));
      filas = await traer("bateria_estado", "*");
    } catch (e) {
      $("vb-cuerpo").innerHTML = `<tr><td colspan="10">No se pudo leer (¿está ejecutado el SQL 118?): ${esc(e.message || e)}</td></tr>`;
      return;
    }
    pintarChips(); pintarClientes(); pintar();
  }

  function pintarChips() {
    $("vb-chips").innerHTML = vigilados.map(v => `<span class="vb-chip ${v.activo ? "" : "off"}">${esc(v.cliente)}
      <button title="${v.activo ? "Pausar" : "Activar"}" data-act="${esc(v.cliente)}">${v.activo ? "⏸" : "▶"}</button>
      <button title="Quitar de la vigilancia" data-del="${esc(v.cliente)}">✕</button></span>`).join("") || "<em>Ninguno</em>";
  }
  function pintarClientes() {
    const sel = $("vb-cliente"), actual = sel.value;
    const cl = [...new Set(filas.map(f => f.cliente).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">Todos los clientes</option>' + cl.map(c => `<option>${esc(c)}</option>`).join("");
    sel.value = cl.includes(actual) ? actual : "";
  }

  function pintar() {
    const cuenta = k => filas.filter(f => f.estado === k).length;
    const tarj = [["alarma", "vb-alarma", "Alarma"], ["vigilar", "vb-vigilar", "Vigilar"], ["sin_lectura", "vb-sin", "Sin lecturas"], ["ok", "vb-ok", "OK"]];
    $("vb-resumen").innerHTML = tarj.map(([k, c, t]) => `<div class="vb-card ${c} ${filtroEstado === k ? "sel" : ""}" data-estado="${k}"><strong>${cuenta(k)}</strong>${t}</div>`).join("");
    const txt = $("vb-texto").value.trim().toUpperCase(), cli = $("vb-cliente").value;
    const vista = filas.filter(f => (!filtroEstado || f.estado === filtroEstado) && (!cli || f.cliente === cli) &&
      (!txt || [f.mc, f.cliente, f.serial_bateria].some(x => String(x || "").toUpperCase().includes(txt))))
      .sort((a, b) => (ORDEN[a.estado] - ORDEN[b.estado]) || String(a.cliente).localeCompare(b.cliente) || String(a.mc).localeCompare(b.mc));
    const ult = filas.reduce((m, f) => f.actualizado_en > m ? f.actualizado_en : m, "");
    $("vb-estado").textContent = ult ? "Última lectura automática: " + fecha(ult) : "Aún no se ha leído nada: pulsa «Leer ahora».";
    $("vb-cuerpo").innerHTML = vista.map(f => {
      const [t, col] = ETQ[f.estado] || [f.estado, "#eee"];
      return `<tr class="vb-fila" data-mc="${esc(f.mc)}" style="cursor:pointer">
        <td><span class="vb-tag" style="background:${col}">${t}</span></td><td>${esc(f.mc)}</td><td>${esc(f.cliente)}</td>
        <td>${esc(f.serial_bateria || "—")}</td><td>${esc(f.modelo_bateria || "—")}</td><td>${num(f.base)}</td><td>${num(f.ultimo_valor)}</td>
        <td>${f.caida == null ? "—" : Number(f.caida).toFixed(2) + " V"}</td><td>${fecha(f.ultima_lectura)}</td><td>${esc(f.motivo || "")}</td></tr>`;
    }).join("") || '<tr><td colspan="10">Sin resultados.</td></tr>';
  }

  async function detalle(tr) {
    const sig = tr.nextElementSibling;
    if (sig && sig.classList.contains("vb-detalle")) { sig.remove(); return; }
    const mc = tr.dataset.mc;
    const fila = document.createElement("tr"); fila.className = "vb-detalle";
    fila.innerHTML = '<td colspan="10">Cargando gráfico…</td>'; tr.after(fila);
    try {
      const desde = new Date(Date.now() - 150 * 86400000).toISOString();
      const lect = await traer("bateria_lecturas", "fecha_lectura,valor", q => q.eq("mc", mc).gte("fecha_lectura", desde).order("fecha_lectura"));
      const est = filas.find(f => f.mc === mc);
      fila.firstChild.innerHTML = lect.length < 2 ? "Aún hay muy pocas lecturas guardadas de este equipo." : grafico(lect, est) +
        `<div style="font-size:12px;margin-top:4px">${lect.length} lecturas guardadas · <a href="buscar-serial.html?q=${encodeURIComponent(mc)}">Ver equipo</a></div>`;
    } catch (e) { fila.firstChild.textContent = "Error: " + (e.message || e); }
  }

  function grafico(lect, est) {
    const W = 760, H = 180, P = 34;
    const t = lect.map(l => new Date(l.fecha_lectura).getTime()), v = lect.map(l => Number(l.valor));
    const base = est && est.base != null ? Number(est.base) : null;
    const todos = v.concat(base != null ? [base] : []);
    let mn = Math.min(...todos), mx = Math.max(...todos); const pad = (mx - mn) * 0.15 || 0.2; mn -= pad; mx += pad;
    const t0 = Math.min(...t), t1 = Math.max(...t) || t0 + 1;
    const X = x => P + (x - t0) / ((t1 - t0) || 1) * (W - P - 8), Y = y => H - 20 - (y - mn) / (mx - mn) * (H - 34);
    const pts = lect.map((l, i) => X(t[i]).toFixed(1) + "," + Y(v[i]).toFixed(1)).join(" ");
    const lineaBase = base == null ? "" : `<line x1="${P}" x2="${W - 8}" y1="${Y(base)}" y2="${Y(base)}" stroke="#2e7d32" stroke-dasharray="4 3"/><text x="${P + 2}" y="${Y(base) - 3}" font-size="10" fill="#2e7d32">nivel normal ${base.toFixed(2)} V</text>`;
    const umbral = (base == null) ? "" : [["alarma", "#c62828", Math.max(base * VIG.alarmaRel, VIG.alarmaMinV)], ["vigilar", "#ef6c00", Math.max(base * VIG.vigilarRel, VIG.vigilarMinV)]]
      .map(([n, c, d]) => `<line x1="${P}" x2="${W - 8}" y1="${Y(base - d)}" y2="${Y(base - d)}" stroke="${c}" stroke-dasharray="2 3"/><text x="${W - 70}" y="${Y(base - d) - 3}" font-size="10" fill="${c}">${n}</text>`).join("");
    const f = x => new Date(x).toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit" });
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;height:auto">
      <text x="2" y="12" font-size="10">${mx.toFixed(1)} V</text><text x="2" y="${H - 22}" font-size="10">${mn.toFixed(1)} V</text>
      ${lineaBase}${umbral}<polyline fill="none" stroke="#1565c0" stroke-width="1.6" points="${pts}"/>
      <text x="${P}" y="${H - 4}" font-size="10">${f(t0)}</text><text x="${W - 40}" y="${H - 4}" font-size="10">${f(t1)}</text></svg>`;
  }

  async function leerAhora() {
    const b = $("vb-leer"); b.disabled = true; $("vb-estado").textContent = "Leyendo la plataforma… puede tardar hasta un minuto.";
    try {
      const { data: { session } } = await supabaseClient.auth.getSession();
      const r = await fetch("/api/lockbin-api?accion=capturar_lecturas", { headers: { Authorization: `Bearer ${session.access_token}` } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || j.message || "HTTP " + r.status);
      await cargar();
      let msg = j.aviso || `Listo: ${j.equipos} equipos, ${j.lecturas} lecturas procesadas.`;
      if (j.clientesSinEquipos && j.clientesSinEquipos.length) {
        msg += " Sin equipos en la plataforma para: " + j.clientesSinEquipos.join(", ") + " (revisa el nombre).";
        msg += j.nombresParecidos && j.nombresParecidos.length ? " Nombres parecidos en la plataforma: " + j.nombresParecidos.join(" | ") : ` (La plataforma devolvió ${j.totalEquiposPlataforma} equipos de ${j.totalClientesPlataforma} clientes en ${j.paginasLeidas} páginas.)`;
      }
      $("vb-estado").textContent = msg;
    } catch (e) { $("vb-estado").textContent = "Error: " + (e.message || e); }
    b.disabled = false;
  }

  document.addEventListener("click", async e => {
    const card = e.target.closest(".vb-card"); if (card) { filtroEstado = filtroEstado === card.dataset.estado ? "" : card.dataset.estado; pintar(); return; }
    const fila = e.target.closest(".vb-fila"); if (fila) { detalle(fila); return; }
    const del = e.target.closest("[data-del]"), act = e.target.closest("[data-act]");
    if (del && confirm("¿Quitar " + del.dataset.del + " de la vigilancia? (se conservan sus lecturas)")) {
      await supabaseClient.from("bateria_vigilancia").delete().eq("cliente", del.dataset.del); cargar();
    }
    if (act) {
      const v = vigilados.find(x => x.cliente === act.dataset.act);
      await supabaseClient.from("bateria_vigilancia").update({ activo: !v.activo }).eq("cliente", v.cliente); cargar();
    }
  });
  $("vb-add").addEventListener("click", async () => {
    const c = $("vb-nuevo").value.trim().toUpperCase(); if (!c) return;
    const { error } = await supabaseClient.from("bateria_vigilancia").upsert({ cliente: c, activo: true });
    if (error) { alert(error.message); return; }
    $("vb-nuevo").value = ""; cargar();
  });
  $("vb-leer").addEventListener("click", leerAhora);
  $("vb-texto").addEventListener("input", pintar);
  $("vb-cliente").addEventListener("change", pintar);
  cargar();
})();
