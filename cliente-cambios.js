// =========================================================================
// CAMBIO DE EQUIPOS Y COMPONENTES (Cliente)
// =========================================================================

let equiposCliente = [];
let nombreClienteActual = null;
let cambiosPropios = [];
let cambiosCargados = false;
let modoContenedor = false;   // false = cambio de batería · true = solo asociar contenedor (MC + Id Contenedor)

// Dos opciones desplegables: al abrir una, el formulario se muestra dentro de ella con los campos que necesita.
// modo: "bateria" | "contenedor" | null (todo cerrado)
function abrirOpcion(modo) {
  modoContenedor = modo === "contenedor";
  firmaConfirmada = null;
  ["bateria", "contenedor"].forEach(m => {
    const abierta = m === modo;
    document.getElementById("opcion-" + m).classList.toggle("abierta", abierta);
    document.getElementById("cuerpo-" + m).hidden = !abierta;
  });
  const form = document.getElementById("cambio-form");
  if (!modo) { document.getElementById("cambio-parking").appendChild(form); return; }
  document.getElementById("cuerpo-" + modo).appendChild(form);
  document.getElementById("bloque-seriales").hidden = modoContenedor;
  document.getElementById("bloque-comentarios").hidden = modoContenedor;
  document.getElementById("cont-sub").textContent = t(modoContenedor ? "cam.cont.obl" : "cam.cont.opc");
  document.getElementById("cambio-btn").textContent = t(modoContenedor ? "cam.enviar.con" : "cam.enviar.bat");
  document.getElementById("cambio-msg").hidden = true;
}
let opcionAbierta = null;
["bateria", "contenedor"].forEach(m => document.getElementById("cab-" + m).addEventListener("click", () => {
  opcionAbierta = opcionAbierta === m ? null : m;   // pulsar la abierta la cierra
  abrirOpcion(opcionAbierta);
}));

const textoEstado = e => { const c = "cam.estado." + e; const v = t(c); return v === c ? e : v; };
const textoTipo = tp => { if (!tp) return "—"; const c = "cam.tipo." + tp; const v = t(c); return v === c ? tp : v; };

async function traerTodasLasFilas(tabla, columnas, aplicarFiltro) {
  const TAM_PAGINA = 1000;
  let desde = 0;
  let todas = [];
  while (true) {
    let query = supabaseClient.from(tabla).select(columnas).range(desde, desde + TAM_PAGINA - 1);
    if (aplicarFiltro) query = aplicarFiltro(query);
    const { data, error } = await query;
    if (error) throw error;
    todas = todas.concat(data || []);
    if (!data || data.length < TAM_PAGINA) break;
    desde += TAM_PAGINA;
  }
  return todas;
}

// Por ahora el cliente solo registra baterías: serial = BA + 7 números (ej. BA2400203). El módulo empieza por MC.
const SERIAL_VALIDO = /^BA\d{7}$/;
const MC_VALIDO = /^MC\d+$/;
const limpiarSerial = v => String(v || "").replace(/\s+/g, "").toUpperCase();

function mostrarMensaje(el, texto, esError) {
  el.textContent = texto;
  el.style.whiteSpace = "pre-line";
  el.className = esError ? "resultado-msg resultado-error" : "resultado-msg resultado-ok";
  el.hidden = false;
}

// Equipos que el cliente puede anotar: instalados y también pendientes de instalar.
function esInstalado(eq) {
  const e = String(eq.estado_montaje || "").toLowerCase();
  return e.includes("instala") || e.includes("pendien");
}
const etiquetaMc = eq => eq.m_control + (eq.fraccion ? " — " + eq.fraccion : "") + (String(eq.estado_montaje || "").toLowerCase().includes("pendien") ? t("cam.pendiente") : "");

function pintarDatalist() {
  document.getElementById("datalist-equipos-cliente").innerHTML = equiposCliente
    .map(eq => `<option value="${eq.m_control}">${etiquetaMc(eq)}</option>`)
    .join("");
}

async function iniciar() {
  const { data: { user } } = await supabaseClient.auth.getUser();
  const { data: perfil } = await supabaseClient
    .from("perfiles")
    .select("cliente_nombre")
    .eq("id", user.id)
    .single();
  nombreClienteActual = perfil?.cliente_nombre || null;

  try {
    const todos = await traerTodasLasFilas("equipos", "m_control, fraccion, estado_montaje", (q) => q.order("m_control"));
    equiposCliente = todos.filter(esInstalado);
    pintarDatalist();
  } catch (err) {
    console.error(err);
  }

  cargarCambiosPropios();
}

async function cargarCambiosPropios() {
  const tbody = document.getElementById("cambios-cliente-tbody");
  const { data, error } = await supabaseClient
    .from("cambios_cliente")
    .select("*")
    .order("fecha", { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="7">${t("cam.error", { msg: error.message })}</td></tr>`;
    return;
  }
  cambiosPropios = data || [];
  cambiosCargados = true;
  pintarCambios();
}

function pintarCambios() {
  const tbody = document.getElementById("cambios-cliente-tbody");
  if (!cambiosPropios.length) {
    tbody.innerHTML = `<tr><td colspan="7">${t("cam.vacio")}</td></tr>`;
    return;
  }
  tbody.innerHTML = cambiosPropios.map(c => `
    <tr>
      <td>${new Date(c.fecha).toLocaleDateString(localeFechas())}</td>
      <td>${c.m_control}</td>
      <td>${c.id_contenedor || "—"}</td>
      <td>${textoTipo(c.tipo_componente)}</td>
      <td>${c.tipo_componente === "Contenedor" ? "—" : `${c.serial_anterior || "—"} → ${c.serial_nuevo || "—"}`}</td>
      <td>${c.descripcion || "—"}</td>
      <td>${textoEstado(c.estado)}</td>
    </tr>
  `).join("");
}

// Al cambiar de idioma se vuelven a pintar las partes generadas por código
document.addEventListener("lockbin:idioma", () => {
  pintarDatalist();
  if (cambiosCargados) pintarCambios();
  if (opcionAbierta) abrirOpcion(opcionAbierta);
});

document.getElementById("cambio-btn").addEventListener("click", async () => {
  const mc = document.getElementById("cambio-mc").value.trim().toUpperCase();
  const tipo = modoContenedor ? "Contenedor" : "Batería"; // por ahora solo baterías; o la asociación de un contenedor a un MC
  const serialAnterior = modoContenedor ? "" : limpiarSerial(document.getElementById("cambio-serial-anterior").value);
  const serialNuevo = modoContenedor ? "" : limpiarSerial(document.getElementById("cambio-serial-nuevo").value);
  const descripcion = modoContenedor ? "" : document.getElementById("cambio-descripcion").value.trim();
  const idContenedor = document.getElementById("cambio-contenedor").value.trim();
  const msg = document.getElementById("cambio-msg");

  if (!mc) {
    mostrarMensaje(msg, t("cam.v.mc"), true);
    return;
  }
  if (!MC_VALIDO.test(mc)) {
    mostrarMensaje(msg, t("cam.v.mcFormato"), true);
    return;
  }
  if (!equiposCliente.some(eq => eq.m_control === mc)) {
    mostrarMensaje(msg, t("cam.v.mcNo"), true);
    return;
  }
  for (const [valor, nombre] of [[serialAnterior, "retirado"], [serialNuevo, "nuevo"]]) {
    if (valor && !SERIAL_VALIDO.test(valor)) {
      mostrarMensaje(msg, t("cam.v.serial", { cual: t("cam.v.cual." + nombre), valor }), true);
      return;
    }
  }
  if (modoContenedor && !idContenedor) {
    mostrarMensaje(msg, t("cam.v.cont"), true);
    return;
  }
  if (!modoContenedor && !serialAnterior && !serialNuevo && !descripcion) {
    mostrarMensaje(msg, t("cam.v.algo"), true);
    return;
  }

  const btn = document.getElementById("cambio-btn");

  // Comprobación de los seriales de batería: avisa, pero deja enviar si el cliente confirma.
  if (!modoContenedor && (serialAnterior || serialNuevo)) {
    const firma = [mc, serialAnterior, serialNuevo].join("|");
    if (firmaConfirmada !== firma) {
      btn.disabled = true;
      btn.textContent = t("cam.verificando");
      const avisos = await avisosSeriales(mc, serialAnterior, serialNuevo);
      btn.disabled = false;
      if (avisos.length) {
        firmaConfirmada = firma;   // el siguiente clic con los mismos datos envía
        btn.textContent = t("cam.enviar.igual");
        mostrarMensaje(msg, avisos.join("\n") + "\n\n" + t("cam.ver.confirmar"), true);
        return;
      }
    }
  }

  btn.disabled = true;
  btn.textContent = t("cam.enviando");

  const { error } = await supabaseClient.from("cambios_cliente").insert({
    cliente: nombreClienteActual,
    m_control: mc,
    tipo_componente: tipo,
    serial_anterior: serialAnterior || null,
    serial_nuevo: serialNuevo || null,
    descripcion: descripcion || null,
    ...(idContenedor ? { id_contenedor: idContenedor } : {})
  });

  btn.disabled = false;
  btn.textContent = t(modoContenedor ? "cam.enviar.con" : "cam.enviar.bat");

  if (error) {
    mostrarMensaje(msg, "❌ " + error.message, true);
    return;
  }

  firmaConfirmada = null;
  mostrarMensaje(msg, t(modoContenedor ? "cam.ok.con" : "cam.ok.bat"), false);
  document.getElementById("cambio-mc").value = "";
  document.getElementById("cambio-contenedor").value = "";
  document.getElementById("cambio-serial-anterior").value = "";
  document.getElementById("cambio-serial-nuevo").value = "";
  document.getElementById("cambio-descripcion").value = "";
  cargarCambiosPropios();
});

// ---------- Comprobación de seriales (Equipos del cliente y material que le enviamos) ----------
let firmaConfirmada = null;   // datos para los que el cliente ya vio los avisos y decidió enviar igual

async function avisosSeriales(mc, anterior, nuevo) {
  const { data, error } = await supabaseClient.rpc("verificar_seriales_cliente", { p_mc: mc, p_anterior: anterior || null, p_nuevo: nuevo || null });
  if (error) { console.warn("Verificación de seriales:", error.message); return []; }   // si falla, no se frena al cliente
  const avisos = [];
  const a = data && data.anterior, n = data && data.nuevo;
  if (a && a.estado === "otro_mc") avisos.push(t("cam.ver.ant.otro", { s: anterior, mc: a.mc, mcSel: mc }));
  if (a && a.estado === "no_encontrado") avisos.push(t("cam.ver.ant.no", { s: anterior }));
  if (n && n.estado === "no_enviada") avisos.push(t("cam.ver.nue.no", { s: nuevo }));
  if (n && n.estado === "instalada_otro") avisos.push(t("cam.ver.nue.otro", { s: nuevo, mc: n.mc }));
  return avisos;
}

// Si cambia cualquier dato después de ver los avisos, se vuelve a comprobar
["cambio-mc", "cambio-serial-anterior", "cambio-serial-nuevo"].forEach(id => document.getElementById(id).addEventListener("input", () => {
  if (firmaConfirmada === null) return;
  firmaConfirmada = null;
  document.getElementById("cambio-btn").textContent = t(modoContenedor ? "cam.enviar.con" : "cam.enviar.bat");
  document.getElementById("cambio-msg").hidden = true;
}));

// ---------- Escaneo de QR con la cámara del móvil / tablet ----------
let scannerCliente = null;

function detenerScannerCliente() {
  if (scannerCliente) {
    const s = scannerCliente;
    scannerCliente = null;
    s.stop().then(() => s.clear()).catch(() => {});
  }
  document.getElementById("scan-zona").hidden = true;
}

function iniciarScannerCliente(idDestino) {
  if (typeof Html5Qrcode === "undefined") {
    alert(t("cam.qr.noLib"));
    return;
  }
  detenerScannerCliente();
  const zona = document.getElementById("scan-zona");
  zona.hidden = false;
  document.getElementById("qr-lector-cliente").innerHTML = "";
  zona.scrollIntoView({ behavior: "smooth", block: "center" });

  scannerCliente = new Html5Qrcode("qr-lector-cliente");
  scannerCliente.start(
    { facingMode: "environment" },
    { fps: 10, qrbox: 220 },
    (texto) => {
      const valor = texto.trim().toUpperCase();
      detenerScannerCliente();
      const input = document.getElementById(idDestino);
      input.value = valor;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    () => {} // frames sin QR: normal mientras enfoca
  ).catch(err => {
    detenerScannerCliente();
    alert(t("cam.qr.noCam") + "\n\n" + err);
  });
}

["cambio-serial-anterior", "cambio-serial-nuevo"].forEach(id => {   // al salir del campo se limpia: sin espacios y en mayúsculas
  const el = document.getElementById(id);
  el.addEventListener("blur", () => { el.value = limpiarSerial(el.value); });
});

document.querySelectorAll(".btn-scan[data-destino]").forEach(btn =>
  btn.addEventListener("click", () => iniciarScannerCliente(btn.dataset.destino)));
document.getElementById("scan-cancelar").addEventListener("click", detenerScannerCliente);

document.getElementById("cambio-exportar").addEventListener("click", () => {
  if (!cambiosPropios.length) { alert(t("cam.exp.vacio")); return; }
  descargarCsv(t("cam.exp.archivo"),
    t("cam.exp.cab"),
    cambiosPropios.map(c => [new Date(c.fecha).toLocaleDateString(localeFechas()), c.m_control, c.id_contenedor || "", c.tipo_componente ? textoTipo(c.tipo_componente) : "", c.serial_anterior || "", c.serial_nuevo || "", c.descripcion || "", textoEstado(c.estado)]));
});

iniciar();
