// =========================================================================
// AMMI — REGRESO DE COMPONENTES POR LOTES (lectores, cierres, baterías, módulos)
// Una línea por pieza:  SERIAL_ENVIADO            → AMMI la reparó (mismo serial)
//                       SERIAL_ENVIADO SERIAL_NUEVO → AMMI mandó una de reposición (1ra categoría)
// Se busca cada serial entre los envíos pendientes; si no figuraba, se crea el registro.
// (Los Módulos de Control con carcasa nueva y el mismo IMEI van en «Recepción por lotes».)
// =========================================================================
(function () {
  const $ = id => document.getElementById(id);
  const esc = t => { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; };
  const TIPO = { LE: "Lector Electrónico", CE: "Cierre Electrónico", BA: "Batería", MC: "Módulo de Control" };
  const COL_EQ = { LE: "serie_lector", CE: "serie_cierre", BA: "serie_bateria", MC: "m_control" };
  const trozos = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
  const msg = (t, e) => { const p = $("lc-msg"); p.textContent = t || ""; p.style.color = e ? "#c0392b" : ""; p.style.whiteSpace = "pre-wrap"; };
  let filas = [];

  function parsear(texto) {
    const out = [], vistos = new Set();
    String(texto || "").toUpperCase().split(/\r\n|\r|\n/).forEach(l => {
      const t = l.match(/(?<![A-Z0-9])(?:LE|CE|BA|MC)\d{7}(?!\d)/g) || [];
      if (!t.length || vistos.has(t[0])) return;
      vistos.add(t[0]);
      out.push({ serial: t[0], nuevo: t[1] && t[1] !== t[0] ? t[1] : "" });
    });
    return out;
  }

  async function revisar() {
    const items = parsear($("lc-texto").value);
    $("lc-resultado").hidden = true;
    if (!items.length) { msg("⚠️ No encuentro ningún serial (LE, CE, BA o MC + 7 números).", true); return; }
    msg(`Revisando ${items.length} piezas…`);
    try {
      const seriales = items.map(i => i.serial);
      let envios = [];
      for (const ch of trozos(seriales, 80)) {
        const a = await supabaseClient.from("componentes_retirados").select("id, m_control, tipo_componente, serial_retirado, cliente, fecha, ammi_fecha_regreso, ammi_serial_reposicion, ammi_es_reposicion")
          .in("serial_retirado", ch).eq("destino", DESTINO_AMMI);
        if (a.error) throw a.error;
        const b = await supabaseClient.from("componentes_retirados").select("id, m_control, tipo_componente, serial_retirado, cliente, fecha, ammi_fecha_regreso, ammi_serial_reposicion, ammi_es_reposicion")
          .in("m_control", ch.filter(s => s.startsWith("MC"))).eq("destino", DESTINO_AMMI);
        envios = envios.concat(a.data || [], b.data || []);
      }
      // si el envío no figuraba: de qué equipo es la pieza
      const eqPor = {};
      for (const pref of ["LE", "CE", "BA", "MC"]) {
        const lista = seriales.filter(s => s.startsWith(pref));
        for (const ch of trozos(lista, 80)) {
          const { data } = await supabaseClient.from("equipos").select(`m_control, cliente, ${COL_EQ[pref]}`).in(COL_EQ[pref], ch);
          (data || []).forEach(e => { eqPor[String(e[COL_EQ[pref]]).toUpperCase()] = e; });
        }
      }
      filas = items.map(it => {
        const pref = it.serial.slice(0, 2);
        const propios = envios.filter(r => r.serial_retirado === it.serial || (pref === "MC" && r.m_control === it.serial && /m[oó]dulo/i.test(r.tipo_componente || "")));
        const pend = propios.filter(r => !r.ammi_fecha_regreso).sort((a, b) => new Date(b.fecha) - new Date(a.fecha))[0];
        const hecho = propios.find(r => r.ammi_fecha_regreso);
        const eq = eqPor[it.serial];
        const f = { ...it, pref, tipo: TIPO[pref], pend, mc: (pend && pend.m_control) || (eq && eq.m_control) || "", cliente: (pend && pend.cliente) || (eq && eq.cliente) || "", estado: "", texto: "" };
        if (it.nuevo && !it.nuevo.startsWith(pref)) { f.estado = "mal"; f.texto = `⚠️ El serial nuevo ${it.nuevo} no es del mismo tipo (${pref})`; }
        else if (pend) { f.estado = "pend"; f.texto = "🕓 Envío pendiente → se registra el regreso"; }
        else if (hecho) { f.estado = "ya"; f.texto = "✅ Ya tiene regreso registrado"; }
        else { f.estado = "nuevo"; f.texto = "🆕 No figura como enviado → se anota como registro nuevo" + (eq ? "" : " (sin equipo conocido)"); }
        return f;
      });
      pintar(); msg("");
    } catch (e) { msg("❌ " + (e.message || e), true); }
  }

  function pintar() {
    const n = k => filas.filter(f => f.estado === k).length;
    $("lc-resumen").textContent = `${filas.length} piezas: ${n("pend")} pendientes · ${n("nuevo")} sin envío registrado · ${n("ya")} ya registradas` + (n("mal") ? ` · ${n("mal")} con error` : "");
    $("lc-tbody").innerHTML = filas.map((f, i) => {
      const bloq = f.estado === "ya" || f.estado === "mal";
      return `<tr data-i="${i}">
        <td><input type="checkbox" class="lc-chk" ${bloq ? "disabled" : "checked"}></td>
        <td>${esc(f.tipo)}</td><td class="celda-mono"><strong>${esc(f.serial)}</strong></td><td>${esc(f.mc || "—")}</td><td>${esc(f.cliente || "—")}</td>
        <td><select class="lc-res" ${bloq ? "disabled" : ""}><option value="rep" ${f.nuevo ? "" : "selected"}>🔧 Reparado (mismo serial)</option><option value="repos" ${f.nuevo ? "selected" : ""}>🔁 Reposición (serial nuevo)</option></select>
            <input type="text" class="lc-nuevo" value="${esc(f.nuevo)}" placeholder="Serial nuevo" ${f.nuevo ? "" : "hidden"} style="width:120px;text-transform:uppercase;"></td>
        <td><select class="lc-cat" ${bloq ? "disabled" : ""}><option value="">Global</option><option>1ra categoría</option><option>2da categoría</option></select></td>
        <td>${esc(f.texto)}</td></tr>`;
    }).join("");
    $("lc-tbody").querySelectorAll("tr").forEach(tr => {
      const res = tr.querySelector(".lc-res"), nu = tr.querySelector(".lc-nuevo");
      res.addEventListener("change", () => { nu.hidden = res.value !== "repos"; if (res.value === "repos") nu.focus(); });
    });
    $("lc-resultado").hidden = false;
  }

  async function aplicar() {
    const fecha = $("lc-fecha").value, catG = $("lc-categoria").value, notas = $("lc-notas").value.trim();
    if (!fecha) { msg("⚠️ Elige la fecha de regreso.", true); return; }
    const sel = [...$("lc-tbody").querySelectorAll("tr")].filter(tr => tr.querySelector(".lc-chk").checked).map(tr => {
      const f = filas[parseInt(tr.dataset.i, 10)], repos = tr.querySelector(".lc-res").value === "repos";
      return { ...f, repos, nuevoSerial: repos ? tr.querySelector(".lc-nuevo").value.trim().toUpperCase() : "", cat: repos ? CATEGORIA_1RA : (tr.querySelector(".lc-cat").value || catG) };
    });
    if (!sel.length) { msg("No hay ninguna pieza seleccionada.", true); return; }
    const malos = [];
    sel.forEach(f => {
      if (!f.cat) malos.push(`${f.serial}: falta la categoría (elige la global o una por pieza)`);
      if (f.repos && (!f.nuevoSerial.startsWith(f.pref) || !/^[A-Z]{2}\d{7}$/.test(f.nuevoSerial))) malos.push(`${f.serial}: serial nuevo no válido`);
    });
    if (malos.length) { msg("⚠️ " + malos.join("\n"), true); return; }
    const nRep = sel.filter(f => f.repos).length, nNuevo = sel.filter(f => !f.pend).length;
    if (!confirm(`Se registrará el regreso de AMMI de ${sel.length} piezas (${sel.length - nRep} reparadas, ${nRep} de reposición` + (nNuevo ? `; ${nNuevo} sin envío previo se crean como registro nuevo` : "") + ").\n\n¿Continuar?")) return;
    $("lc-aplicar").disabled = true;
    const log = []; let ok = 0;
    for (let k = 0; k < sel.length; k++) {
      const f = sel[k];
      msg(`Procesando ${k + 1} de ${sel.length}: ${f.serial}…`);
      const datos = { ammi_fecha_regreso: fecha, ammi_categoria_regreso: f.cat, ammi_notas_regreso: notas || null, ammi_es_reposicion: f.repos, ammi_serial_reposicion: f.repos ? f.nuevoSerial : null };
      let error;
      if (f.pend) ({ error } = await supabaseClient.from("componentes_retirados").update(datos).eq("id", f.pend.id));
      else ({ error } = await supabaseClient.from("componentes_retirados").insert({
        fecha: new Date(fecha + "T12:00:00").toISOString(), cliente: f.cliente || null, m_control: f.mc || null, tipo_componente: f.tipo, serial_retirado: f.serial,
        estado: "Revisado", reparacion: "Registro creado en la recepción por lotes de AMMI (no figuraba el envío).", destino: DESTINO_AMMI, ...datos }));
      if (error) log.push(`❌ ${f.serial}: ${error.message}`); else ok++;
    }
    $("lc-aplicar").disabled = false;
    msg(`Terminado: ${ok} de ${sel.length} registradas.` + (log.length ? "\n" + log.join("\n") : ""));
    if (typeof cargarEnvios === "function") cargarEnvios();
    if (ok) { $("lc-texto").value = ""; $("lc-resultado").hidden = true; }
  }

  $("btn-toggle-lc").addEventListener("click", () => { $("form-lc").hidden = !$("form-lc").hidden; });
  $("lc-revisar").addEventListener("click", revisar);
  $("lc-aplicar").addEventListener("click", aplicar);
  $("lc-todos").addEventListener("click", () => $("lc-tbody").querySelectorAll(".lc-chk:not(:disabled)").forEach(c => { c.checked = true; }));
  $("lc-ninguno").addEventListener("click", () => $("lc-tbody").querySelectorAll(".lc-chk").forEach(c => { c.checked = false; }));
  $("lc-fecha").value = new Date().toISOString().slice(0, 10);
})();
