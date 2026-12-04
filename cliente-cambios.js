// =========================================================================
// CAMBIO DE EQUIPOS Y COMPONENTES (Cliente)
// =========================================================================

let equiposCliente = [];
let nombreClienteActual = null;
let cambiosPropios = [];
let modoContenedor = false;   // false = cambio de batería · true = solo asociar contenedor (MC + Id Contenedor)

// Dos opciones desplegables: al abrir una, el formulario se muestra dentro de ella con los campos que necesita.
// modo: "bateria" | "contenedor" | null (todo cerrado)
function abrirOpcion(modo) {
  modoContenedor = modo === "contenedor";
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
  document.getElementById("cont-sub").textContent = modoContenedor ? "Id Contenedor (obligatorio): número o placa del contenedor" : "Id Contenedor (opcional): número o placa del contenedor";
  document.getElementById("cambio-btn").textContent = modoContenedor ? "Enviar contenedor" : "Enviar cambio";
  document.getElementById("cambio-msg").hidden = true;
}
let opcionAbierta = null;
["bateria", "contenedor"].forEach(m => document.getElementById("cab-" + m).addEventListener("click", () => {
  opcionAbierta = opcionAbierta === m ? null : m;   // pulsar la abierta la cierra
  abrirOpcion(opcionAbierta);
}));

const ICONOS_ESTADO_CLIENTE = {
  "Nueva": "🆕 Nueva",
  "Vista": "Vista",
  "Atendida": "✅ Atendida",
  "Aplicado en equipos": "✅ Aplicado en equipos"
};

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
  el.className = esError ? "resultado-msg resultado-error" : "resultado-msg resultado-ok";
  el.hidden = false;
}

// Equipos que el cliente puede anotar: instalados y también pendientes de instalar.
function esInstalado(eq) {
  const e = String(eq.estado_montaje || "").toLowerCase();
  return e.includes("instala") || e.includes("pendien");
}
const etiquetaMc = eq => eq.m_control + (eq.fraccion ? " — " + eq.fraccion : "") + (String(eq.estado_montaje || "").toLowerCase().includes("pendien") ? " (pendiente de instalar)" : "");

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
    document.getElementById("datalist-equipos-cliente").innerHTML = equiposCliente
      .map(eq => `<option value="${eq.m_control}">${etiquetaMc(eq)}</option>`)
      .join("");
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
    tbody.innerHTML = `<tr><td colspan="7">Error: ${error.message}</td></tr>`;
    return;
  }
  if (!data || data.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7">Todavía no has reportado ningún cambio.</td></tr>`;
    return;
  }

  cambiosPropios = data;
  tbody.innerHTML = data.map(c => `
    <tr>
      <td>${new Date(c.fecha).toLocaleDateString("es-ES")}</td>
      <td>${c.m_control}</td>
      <td>${c.id_contenedor || "—"}</td>
      <td>${c.tipo_componente || "—"}</td>
      <td>${c.tipo_componente === "Contenedor" ? "—" : `${c.serial_anterior || "—"} → ${c.serial_nuevo || "—"}`}</td>
      <td>${c.descripcion || "—"}</td>
      <td>${ICONOS_ESTADO_CLIENTE[c.estado] || c.estado}</td>
    </tr>
  `).join("");
}

document.getElementById("cambio-btn").addEventListener("click", async () => {
  const mc = document.getElementById("cambio-mc").value.trim().toUpperCase();
  const tipo = modoContenedor ? "Contenedor" : "Batería"; // por ahora solo baterías; o la asociación de un contenedor a un MC
  const serialAnterior = modoContenedor ? "" : limpiarSerial(document.getElementById("cambio-serial-anterior").value);
  const serialNuevo = modoContenedor ? "" : limpiarSerial(document.getElementById("cambio-serial-nuevo").value);
  const descripcion = modoContenedor ? "" : document.getElementById("cambio-descripcion").value.trim();
  const idContenedor = document.getElementById("cambio-contenedor").value.trim();
  const msg = document.getElementById("cambio-msg");

  if (!mc) {
    mostrarMensaje(msg, "⚠️ Escribe, elige o escanea el módulo (MC).", true);
    return;
  }
  if (!MC_VALIDO.test(mc)) {
    mostrarMensaje(msg, "⚠️ El módulo debe empezar por MC (por ejemplo MC2401041).", true);
    return;
  }
  if (!equiposCliente.some(eq => eq.m_control === mc)) {
    mostrarMensaje(msg, "⚠️ Ese MC no aparece entre tus equipos. Revisa que esté bien escrito.", true);
    return;
  }
  for (const [valor, nombre] of [[serialAnterior, "retirado"], [serialNuevo, "nuevo"]]) {
    if (valor && !SERIAL_VALIDO.test(valor)) {
      mostrarMensaje(msg, `⚠️ El serial del componente ${nombre} («${valor}») no es válido. Debe ser BA seguido de 7 números (por ejemplo BA2400203). Revisa que esté completo o escanéalo con la cámara.`, true);
      return;
    }
  }
  if (modoContenedor && !idContenedor) {
    mostrarMensaje(msg, "⚠️ Escribe el Id Contenedor (número o placa) o léelo con la cámara.", true);
    return;
  }
  if (!modoContenedor && !serialAnterior && !serialNuevo && !descripcion) {
    mostrarMensaje(msg, "⚠️ Cuéntanos al menos algo: un serial o una descripción del cambio.", true);
    return;
  }

  const btn = document.getElementById("cambio-btn");
  btn.disabled = true;
  btn.textContent = "Enviando...";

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
  btn.textContent = modoContenedor ? "Enviar contenedor" : "Enviar cambio";

  if (error) {
    mostrarMensaje(msg, "❌ " + error.message, true);
    return;
  }

  mostrarMensaje(msg, modoContenedor ? "✅ Contenedor registrado. Lo revisaremos y lo asociaremos." : "✅ Cambio reportado. Lo revisaremos y actualizaremos el sistema.", false);
  document.getElementById("cambio-mc").value = "";
  document.getElementById("cambio-contenedor").value = "";
  document.getElementById("cambio-serial-anterior").value = "";
  document.getElementById("cambio-serial-nuevo").value = "";
  document.getElementById("cambio-descripcion").value = "";
  cargarCambiosPropios();
});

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
    alert("El lector de QR no se pudo cargar. Revisa tu conexión y recarga la página.");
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
    alert("No se pudo acceder a la cámara. Permite el acceso a la cámara en el navegador y vuelve a intentarlo.\n\n" + err);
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
  if (!cambiosPropios.length) { alert("Todavía no hay cambios registrados para descargar."); return; }
  descargarCsv("cambios_de_componentes",
    ["Fecha", "Módulo (MC)", "Id Contenedor", "Componente", "Serial anterior", "Serial nuevo", "Descripción", "Estado"],
    cambiosPropios.map(c => [new Date(c.fecha).toLocaleDateString("es-ES"), c.m_control, c.id_contenedor || "", c.tipo_componente || "", c.serial_anterior || "", c.serial_nuevo || "", c.descripcion || "", c.estado]));
});

iniciar();
