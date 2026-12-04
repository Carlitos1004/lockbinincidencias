// =========================================================================
// ALERTAS DE CLIENTES (Manager)
// Bandeja de lo que los clientes reportan desde su propio panel — NO crea
// tickets/OT solo. El Manager revisa y decide: marcar como vista/atendida,
// o crear una OT libre (en ot-detalle.html) si hace falta una visita.
// =========================================================================

// Pestaña «Reportes de fallas» desactivada por ahora (los clientes no la usan). Para volver a usarla: true + quitar «hidden» en alertas-clientes.html
const MOSTRAR_FALLAS = false;
let fallasData = [];
let cambiosData = [];
let contenedoresData = [];   // cambios_cliente con tipo «Contenedor» (solo asocian un contenedor a un MC)

cargarTodo();

async function cargarTodo() {
  await Promise.all([MOSTRAR_FALLAS ? cargarFallas() : Promise.resolve(), cargarCambios()]);
  renderResumen();
}

function renderResumen() {
  const fallasNuevas = fallasData.filter(f => f.estado === "Nueva").length;
  const cambiosNuevos = cambiosData.filter(c => c.estado === "Nueva").length;
  const contNuevos = contenedoresData.filter(c => c.estado === "Nueva").length;
  document.getElementById("resumen-alertas").innerHTML = `
    ${MOSTRAR_FALLAS ? `<div class="tarjeta-resumen ${fallasNuevas > 0 ? 'tarjeta-alerta' : ''}"><strong>${fallasNuevas}</strong><span>Reportes de fallas nuevos</span></div>` : ""}
    <div class="tarjeta-resumen ${cambiosNuevos > 0 ? 'tarjeta-alerta' : ''}"><strong>${cambiosNuevos}</strong><span>Cambios reportados nuevos</span></div>
    <div class="tarjeta-resumen ${contNuevos > 0 ? 'tarjeta-alerta' : ''}"><strong>${contNuevos}</strong><span>Contenedores asociados nuevos</span></div>
  `;
}

// ================= TABS =================
document.getElementById("tab-fallas-btn").addEventListener("click", () => cambiarPestana("fallas"));
document.getElementById("tab-cambios-btn").addEventListener("click", () => cambiarPestana("cambios"));
document.getElementById("tab-contenedores-btn").addEventListener("click", () => cambiarPestana("contenedores"));

function cambiarPestana(cual) {
  document.getElementById("vista-fallas-box").hidden = cual !== "fallas";
  document.getElementById("vista-cambios-box").hidden = cual !== "cambios";
  document.getElementById("vista-contenedores-box").hidden = cual !== "contenedores";
  document.getElementById("tab-contenedores-btn").classList.toggle("tab-vista-activa", cual === "contenedores");
  document.getElementById("tab-fallas-btn").classList.toggle("tab-vista-activa", cual === "fallas");
  document.getElementById("tab-cambios-btn").classList.toggle("tab-vista-activa", cual === "cambios");
}

// ================= REPORTES DE FALLAS =================

async function cargarFallas() {
  const tbody = document.getElementById("fallas-cliente-tbody");
  const { data, error } = await supabaseClient
    .from("alertas_cliente")
    .select("*")
    .order("fecha", { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="6">Error: ${error.message}</td></tr>`;
    return;
  }
  fallasData = data || [];
  renderFallas();
}

function renderFallas() {
  const fCliente = document.getElementById("filtro-fallas-cliente").value.trim().toLowerCase();
  const fEstado = document.getElementById("filtro-fallas-estado").value;

  const filtradas = fallasData.filter(f =>
    (!fCliente || (f.cliente || "").toLowerCase().includes(fCliente)) &&
    (!fEstado || f.estado === fEstado)
  );

  const tbody = document.getElementById("fallas-cliente-tbody");
  if (filtradas.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6">Ningún reporte coincide.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtradas.map(f => `
    <tr class="${f.estado === 'Nueva' ? 'fila-alerta' : ''}">
      <td>${new Date(f.fecha).toLocaleDateString("es-ES")}</td>
      <td>${f.cliente || "—"}</td>
      <td>${f.m_control}${f.id_contenedor ? `<br><small>Cont.: ${f.id_contenedor}</small>` : ""}</td>
      <td>${f.mensaje}</td>
      <td>${f.estado}</td>
      <td><div class="acciones-fila">
        ${f.estado === "Nueva" ? `<button class="btn-marcar-vista-falla btn-secundario btn-compacto" data-id="${f.id}">Marcar vista</button>` : ""}
        ${f.estado !== "Atendida" ? `<button class="btn-atender-falla btn-primario btn-compacto" data-id="${f.id}">Marcar atendida</button>` : ""}
        <button class="btn-crear-ot-falla btn-secundario btn-compacto" data-id="${f.id}">Crear OT →</button>
      </div></td>
    </tr>
  `).join("");

  tbody.querySelectorAll(".btn-marcar-vista-falla").forEach(btn => {
    btn.addEventListener("click", () => actualizarEstadoFalla(btn.dataset.id, "Vista"));
  });
  tbody.querySelectorAll(".btn-atender-falla").forEach(btn => {
    btn.addEventListener("click", () => actualizarEstadoFalla(btn.dataset.id, "Atendida"));
  });
  tbody.querySelectorAll(".btn-crear-ot-falla").forEach(btn => {
    btn.addEventListener("click", () => {
      const f = fallasData.find(x => String(x.id) === btn.dataset.id);
      if (!f) return;
      sessionStorage.setItem("lockbin_prellenar_ot_cliente", f.cliente || "");
      sessionStorage.setItem("lockbin_prellenar_ot_motivo", `Reporte del cliente en ${f.m_control}: ${f.mensaje}`);
      window.location.href = "ot-detalle.html";
    });
  });
}

async function actualizarEstadoFalla(id, nuevoEstado) {
  const { data: { user } } = await supabaseClient.auth.getUser();
  await supabaseClient.from("alertas_cliente").update({
    estado: nuevoEstado,
    atendido_por: user.email,
    atendido_en: new Date().toISOString()
  }).eq("id", id);
  await cargarFallas();
  renderResumen();
}

["filtro-fallas-cliente", "filtro-fallas-estado"].forEach(id => {
  document.getElementById(id).addEventListener("input", renderFallas);
});

// ================= CAMBIOS REPORTADOS =================

async function cargarCambios() {
  const tbody = document.getElementById("cambios-cliente-mgr-tbody");
  const { data, error } = await supabaseClient
    .from("cambios_cliente")
    .select("*")
    .order("fecha", { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="9">Error: ${error.message}</td></tr>`;
    return;
  }
  cambiosData = (data || []).filter(c => c.tipo_componente !== "Contenedor");
  contenedoresData = (data || []).filter(c => c.tipo_componente === "Contenedor");
  renderCambios();
  renderContenedores();
}

function renderCambios() {
  const fCliente = document.getElementById("filtro-cambios-cliente").value.trim().toLowerCase();
  const fEstado = document.getElementById("filtro-cambios-estado").value;

  const filtrados = cambiosData.filter(c =>
    (!fCliente || (c.cliente || "").toLowerCase().includes(fCliente)) &&
    (!fEstado || c.estado === fEstado)
  );

  const tbody = document.getElementById("cambios-cliente-mgr-tbody");
  if (filtrados.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9">Ningún cambio coincide.</td></tr>`;
    actualizarBotonesMasivo(filtrados);
    return;
  }

  tbody.innerHTML = filtrados.map(c => `
    <tr class="${c.estado === 'Nueva' ? 'fila-alerta' : ''}">
      <td>${aplicableEnMasa(c) ? `<input type="checkbox" class="chk-cambio" data-id="${c.id}" ${seleccion.has(String(c.id)) ? "checked" : ""}>` : ""}</td>
      <td>${new Date(c.fecha).toLocaleDateString("es-ES")}</td>
      <td>${c.cliente || "—"}</td>
      <td>${c.m_control}${c.id_contenedor ? `<br><small>Cont.: ${c.id_contenedor}</small>` : ""}</td>
      <td>${c.tipo_componente || "—"}</td>
      <td>${c.serial_anterior || "—"} → ${c.serial_nuevo || "—"}${serialSospechoso(c) ? `<br><small style="color:#b3261e;">⚠️ Serial no válido (debe ser BA + 7 números): revísalo antes de aplicar</small>` : ""}</td>
      <td>${c.descripcion || "—"}</td>
      <td>${c.estado}</td>
      <td><div class="acciones-fila">
        ${c.estado === "Nueva" ? `<button class="btn-marcar-vista-cambio btn-secundario btn-compacto" data-id="${c.id}">Marcar vista</button>` : ""}
        ${puedeAplicarEnPlataforma(c) ? `<button class="btn-plataforma-cambio btn-primario btn-compacto" data-id="${c.id}">🌐 Aplicar en plataforma</button>` : ""}
        ${c.estado !== "Aplicado en equipos" ? `<button class="btn-aplicar-cambio btn-primario btn-compacto" data-id="${c.id}">Marcar aplicado</button>` : ""}
        <a href="buscar-serial.html" class="btn-secundario btn-compacto btn-ver-mc-cambio" data-mc="${c.m_control}">Ver equipo →</a>
      </div></td>
    </tr>
  `).join("");

  tbody.querySelectorAll(".chk-cambio").forEach(chk => chk.addEventListener("change", () => {
    if (chk.checked) seleccion.add(chk.dataset.id); else seleccion.delete(chk.dataset.id);
    actualizarBotonesMasivo(filtrados);
  }));
  actualizarBotonesMasivo(filtrados);
  tbody.querySelectorAll(".btn-marcar-vista-cambio").forEach(btn => {
    btn.addEventListener("click", () => actualizarEstadoCambio(btn.dataset.id, "Vista"));
  });
  tbody.querySelectorAll(".btn-plataforma-cambio").forEach(btn => {
    btn.addEventListener("click", () => aplicarCambioEnPlataforma(btn));
  });
  tbody.querySelectorAll(".btn-aplicar-cambio").forEach(btn => {
    btn.addEventListener("click", () => actualizarEstadoCambio(btn.dataset.id, "Aplicado en equipos"));
  });
  tbody.querySelectorAll(".btn-ver-mc-cambio").forEach(a => {
    a.addEventListener("click", () => sessionStorage.setItem("lockbin_prellenar_busqueda", a.dataset.mc));
  });
}

function renderContenedores() {
  const fCliente = document.getElementById("filtro-cont-cliente").value.trim().toLowerCase();
  const fEstado = document.getElementById("filtro-cont-estado").value;
  const lista = contenedoresData.filter(c => (!fCliente || (c.cliente || "").toLowerCase().includes(fCliente)) && (!fEstado || c.estado === fEstado));
  const tbody = document.getElementById("cont-mgr-tbody");
  if (!lista.length) { tbody.innerHTML = `<tr><td colspan="6">Ningún contenedor asociado coincide.</td></tr>`; return; }
  tbody.innerHTML = lista.map(c => `
    <tr class="${c.estado === 'Nueva' ? 'fila-alerta' : ''}">
      <td>${new Date(c.fecha).toLocaleDateString("es-ES")}</td>
      <td>${c.cliente || "—"}</td>
      <td>${c.m_control}</td>
      <td><strong>${c.id_contenedor || "—"}</strong></td>
      <td>${c.estado}</td>
      <td><div class="acciones-fila">
        ${c.estado === "Nueva" ? `<button class="btn-marcar-vista-cont btn-secundario btn-compacto" data-id="${c.id}">Marcar vista</button>` : ""}
        <a href="contenedores.html" class="btn-secundario btn-compacto">Ir a Contenedores →</a>
      </div></td>
    </tr>`).join("");
  tbody.querySelectorAll(".btn-marcar-vista-cont").forEach(b => b.addEventListener("click", () => actualizarEstadoCambio(b.dataset.id, "Vista")));
}
["filtro-cont-cliente", "filtro-cont-estado"].forEach(id => document.getElementById(id).addEventListener("input", renderContenedores));
document.getElementById("btn-todos-vistos-cont").addEventListener("click", () => marcarTodosVistos("cambios_cliente", contenedoresData, "filtro-cont-cliente", cargarCambios));

async function actualizarEstadoCambio(id, nuevoEstado) {
  const { data: { user } } = await supabaseClient.auth.getUser();
  await supabaseClient.from("cambios_cliente").update({
    estado: nuevoEstado,
    atendido_por: user.email,
    atendido_en: new Date().toISOString()
  }).eq("id", id);
  await cargarCambios();
  renderResumen();
}

// Marca como vistos todos los «Nueva» que se están viendo (respeta el filtro de cliente)
async function marcarTodosVistos(tabla, lista, filtroClienteId, recargar) {
  const fCliente = document.getElementById(filtroClienteId).value.trim().toLowerCase();
  const ids = lista.filter(x => x.estado === "Nueva" && (!fCliente || (x.cliente || "").toLowerCase().includes(fCliente))).map(x => x.id);
  if (!ids.length) { alert("No hay ninguno nuevo por marcar."); return; }
  if (!confirm(`¿Marcar como vistos ${ids.length} reporte(s) nuevos${fCliente ? " (solo los del cliente filtrado)" : ""}?`)) return;
  const { data: { user } } = await supabaseClient.auth.getUser();
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await supabaseClient.from(tabla).update({ estado: "Vista", atendido_por: user.email, atendido_en: new Date().toISOString() }).in("id", ids.slice(i, i + 100));
    if (error) { alert("No se pudieron marcar: " + error.message); break; }
  }
  await recargar();
  renderResumen();
}
document.getElementById("btn-todos-vistos-cambios").addEventListener("click", () => marcarTodosVistos("cambios_cliente", cambiosData, "filtro-cambios-cliente", cargarCambios));
document.getElementById("btn-todas-vistas-fallas").addEventListener("click", () => marcarTodosVistos("alertas_cliente", fallasData, "filtro-fallas-cliente", cargarFallas));

["filtro-cambios-cliente", "filtro-cambios-estado"].forEach(id => {
  document.getElementById(id).addEventListener("input", renderCambios);
});


// ================= APLICAR EN LA PLATAFORMA un cambio reportado por el cliente =================
const CAMBIO_PLATAFORMA = {
  "Batería": { clave: "battery", col: "serie_bateria", sigla: "BA" },
  "Lector Electrónico": { clave: "reader", col: "serie_lector", sigla: "LE" },
  "Cierre Electrónico": { clave: "lock", col: "serie_cierre", sigla: "CE" }
};
const serialSospechoso = c => [c.serial_anterior, c.serial_nuevo].some(s => s && !/^BA\d{7}$/i.test(String(s).replace(/\s+/g, "")));
function puedeAplicarEnPlataforma(c) {
  return !!CAMBIO_PLATAFORMA[c.tipo_componente] && !!(c.serial_nuevo || "").trim() && c.estado !== "Aplicado en equipos";
}

// Aplica UN cambio en la plataforma + Vida del equipo + ficha de Equipos + marca el cambio como aplicado.
// No pregunta ni muestra nada: devuelve { ok, res: "cambiado" | "sin_cambio" | "fallo", mensaje }.
async function aplicarCambio(c) {
  const def = CAMBIO_PLATAFORMA[c.tipo_componente];
  const nuevo = c.serial_nuevo.trim().toUpperCase();
  try {
    const r = await componentesEnPlataforma(supabaseClient, c.m_control, { [def.clave]: nuevo });
    if (r.resultado === "no_esta_en_plataforma") return { ok: false, res: "fallo", mensaje: `${c.m_control} no está activo en la plataforma` };
    const comp = (r.componentes || []).find(x => x.componente === def.clave);
    const res = comp ? comp.resultado : "error";
    if (res !== "cambiado" && res !== "sin_cambio") return { ok: false, res: "fallo", mensaje: r.mensaje || "la plataforma no lo aplicó" };
    const { data: eq } = await supabaseClient.from("equipos").select("imei, cliente").eq("m_control", c.m_control).maybeSingle();
    const imei = eq && eq.imei || null;
    if (res === "cambiado") {   // Vida del equipo + ficha de Equipos
      const notas = `${c.tipo_componente}: ${c.serial_anterior || "—"} → ${nuevo} (reportado por el cliente)`;
      const { data: ya } = await supabaseClient.from("historial_equipo").select("id").eq("mc", c.m_control).eq("tipo_evento", "Cambio de componente").eq("notas", notas).limit(1);
      if (!(ya && ya.length)) {
        const { error: eH } = await supabaseClient.from("historial_equipo").insert({ imei, mc: c.m_control, tipo_evento: "Cambio de componente", cliente: c.cliente || (eq && eq.cliente) || null, [def.col]: nuevo, notas });
        if (eH) console.warn("Vida:", eH.message); else if (imei) await supabaseClient.rpc("recalcular_registro_maestro", { p_imei: imei });
      }
    }
    await supabaseClient.from("equipos").update({ [def.col]: nuevo, actualizado_en: new Date().toISOString() }).eq("m_control", c.m_control);
    // Si la pieza venía del stock que le entregamos al cliente, queda como instalada
    await supabaseClient.from("entregas_cliente_items").update({ estado: "Instalada", mc_instalado: c.m_control, instalada_en: new Date().toISOString() })
      .eq("serial", nuevo).eq("estado", "En stock del cliente");
    const { data: { user } } = await supabaseClient.auth.getUser();
    await supabaseClient.from("cambios_cliente").update({ estado: "Aplicado en equipos", atendido_por: user.email, atendido_en: new Date().toISOString() }).eq("id", c.id);
    return { ok: true, res };
  } catch (e) {
    return { ok: false, res: "fallo", mensaje: e.message };
  }
}

async function aplicarCambioEnPlataforma(btn) {
  const c = cambiosData.find(x => String(x.id) === String(btn.dataset.id));
  if (!c) return;
  const def = CAMBIO_PLATAFORMA[c.tipo_componente];
  const nuevo = c.serial_nuevo.trim().toUpperCase();
  if (!confirm(`En la plataforma, en ${c.m_control}, se pondrá: ${def.sigla}=${nuevo}` +
    `\n(el cliente ${c.cliente || "—"} reportó: ${c.serial_anterior || "—"} → ${nuevo})\n\n¿Aplicar y registrar el cambio?`)) return;
  const texto = btn.textContent; btn.disabled = true; btn.textContent = "Aplicando...";
  const r = await aplicarCambio(c);
  btn.disabled = false; btn.textContent = texto;
  if (!r.ok) { alert("❌ No se pudo aplicar: " + r.mensaje + ". Puedes volver a intentarlo."); return; }
  await cargarCambios(); renderResumen();
  alert(r.res === "cambiado" ? "✅ Aplicado en la plataforma y registrado en la Vida del equipo." : "ℹ️ La plataforma ya tenía ese serial. Cambio marcado como aplicado.");
}

// ---------- Aplicar varios o todos ----------
const seleccion = new Set();   // ids de cambios marcados
// Entran en la aplicación masiva solo los que se pueden aplicar y tienen un serial válido (BA + 7 números)
const aplicableEnMasa = c => puedeAplicarEnPlataforma(c) && !serialSospechoso(c);
const visiblesCambios = () => {
  const fCliente = document.getElementById("filtro-cambios-cliente").value.trim().toLowerCase();
  const fEstado = document.getElementById("filtro-cambios-estado").value;
  return cambiosData.filter(c => (!fCliente || (c.cliente || "").toLowerCase().includes(fCliente)) && (!fEstado || c.estado === fEstado));
};
function actualizarBotonesMasivo(filtrados) {
  const aplicables = (filtrados || visiblesCambios()).filter(aplicableEnMasa);
  [...seleccion].forEach(id => { if (!cambiosData.some(c => String(c.id) === id && aplicableEnMasa(c))) seleccion.delete(id); });
  const nSel = aplicables.filter(c => seleccion.has(String(c.id))).length;
  const btn = document.getElementById("btn-aplicar-seleccion");
  btn.disabled = nSel === 0; btn.textContent = `🌐 Aplicar seleccionados en plataforma (${nSel})`;
  document.getElementById("btn-aplicar-todos").disabled = aplicables.length === 0;
  const chkTodos = document.getElementById("chk-todos-cambios");
  chkTodos.disabled = aplicables.length === 0;
  chkTodos.checked = aplicables.length > 0 && nSel === aplicables.length;
}
document.getElementById("chk-todos-cambios").addEventListener("change", e => {
  visiblesCambios().filter(aplicableEnMasa).forEach(c => { if (e.target.checked) seleccion.add(String(c.id)); else seleccion.delete(String(c.id)); });
  renderCambios();
});

async function aplicarVarios(lista) {
  const msg = document.getElementById("msg-aplicar-masivo");
  if (!lista.length) return;
  lista = [...lista].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));   // los más antiguos primero (si un MC tiene dos cambios, se respeta el orden)
  const muestra = lista.slice(0, 8).map(c => `• ${c.m_control}: ${CAMBIO_PLATAFORMA[c.tipo_componente].sigla}=${c.serial_nuevo.trim().toUpperCase()}`).join("\n");
  if (!confirm(`Se aplicarán en la plataforma ${lista.length} cambio(s), uno por uno:\n\n${muestra}${lista.length > 8 ? `\n… y ${lista.length - 8} más` : ""}\n\nCada uno queda registrado en la Vida del equipo. ¿Continuar?`)) return;
  const botones = ["btn-aplicar-seleccion", "btn-aplicar-todos"].map(id => document.getElementById(id));
  botones.forEach(b => { b.disabled = true; });
  let ok = 0, igual = 0; const fallos = [];
  for (let i = 0; i < lista.length; i++) {
    const c = lista[i];
    msg.textContent = `Aplicando ${i + 1} de ${lista.length}… (${c.m_control})`;
    const r = await aplicarCambio(c);
    if (!r.ok) fallos.push(`${c.m_control}: ${r.mensaje}`);
    else if (r.res === "cambiado") ok++; else igual++;
  }
  msg.textContent = "";
  seleccion.clear();
  await cargarCambios(); renderResumen();
  alert(`Terminado.\n✅ Aplicados: ${ok}\nℹ️ Ya estaban en la plataforma: ${igual}\n${fallos.length ? `❌ No se pudieron aplicar (${fallos.length}):\n${fallos.join("\n")}\n(siguen pendientes: puedes reintentarlos)` : "❌ Fallos: 0"}`);
}
document.getElementById("btn-aplicar-seleccion").addEventListener("click", () => aplicarVarios(visiblesCambios().filter(c => aplicableEnMasa(c) && seleccion.has(String(c.id)))));
document.getElementById("btn-aplicar-todos").addEventListener("click", () => {
  const lista = visiblesCambios().filter(aplicableEnMasa);
  const sospechosos = visiblesCambios().filter(c => puedeAplicarEnPlataforma(c) && serialSospechoso(c)).length;
  if (sospechosos) alert(`${sospechosos} cambio(s) con serial no válido (no es BA + 7 números) se dejan fuera: revísalos a mano.`);
  aplicarVarios(lista);
});
