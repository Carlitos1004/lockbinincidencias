// =========================================================================
// MONTAJE (rol «montador»): órdenes de montaje y líneas MC + nº de contenedor
// Tablas: ordenes_montaje, montaje_lineas (SQL 120). Validaciones: rpc montaje_validar.
// =========================================================================
const $ = id => document.getElementById(id);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const etiq = e => e === "Abierta" ? "Abierta" : "Cerrada";   // Enviada / Revisada se muestran como «Cerrada»
const claseEst = e => e === "Abierta" ? "Abierta" : "Revisada";
const codigo = n => "MON-" + String(n).padStart(3, "0");
const fmtFecha = f => f ? new Date(f + (String(f).length <= 10 ? "T00:00:00" : "")).toLocaleDateString("es-ES") : "";
const fmtHora = f => new Date(f).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });

let yo = { id: null, nombre: "" };
let ordenActual = null, lineas = [];
let scanner = null, origenEscaneo = "manual";

function msg(id, texto, tipo) { const el = $(id); el.textContent = texto || ""; el.className = "mo-msg" + (tipo ? " " + tipo : ""); }

(async () => {
  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) return;
  const { data: perfil } = await supabaseClient.from("perfiles").select("nombre").eq("id", user.id).maybeSingle();
  yo = { id: user.id, nombre: (perfil && perfil.nombre) || user.email };
  cargarOrdenes();
})();

// ---------------- Lista ----------------
async function cargarOrdenes() {
  const cont = $("lista-ordenes"), libresCont = $("lista-libres");
  const { data, error } = await supabaseClient.from("ordenes_montaje").select("*").order("creado_en", { ascending: false });
  if (error) { cont.innerHTML = `<p class="mo-msg err">No se pudieron cargar: ${esc(error.message)} (¿Corriste los SQL 120 y 121?)</p>`; return; }
  const mias = data.filter(o => o.asignado_a === yo.id), libres = data.filter(o => !o.asignado_a && o.estado === "Abierta");
  const { data: ls } = await supabaseClient.from("montaje_lineas").select("orden_id").in("orden_id", mias.map(o => o.id));
  const n = {}; (ls || []).forEach(l => { n[l.orden_id] = (n[l.orden_id] || 0) + 1; });
  const tarjeta = (o, extra) => `<button type="button" class="mo-orden" data-id="${o.id}">
      <strong>${codigo(o.numero)}</strong> · ${esc(o.cliente)} <span class="mo-chip mo-${claseEst(o.estado)}">${etiq(o.estado)}</span>
      <small>${fmtFecha(o.fecha)}${extra}</small></button>`;
  cont.innerHTML = mias.length ? mias.map(o => tarjeta(o, ` · ${n[o.id] || 0} equipos`)).join("") : `<p class="mo-vacio">No tienes órdenes asignadas.</p>`;
  $("h-libres").hidden = !libres.length;
  libresCont.innerHTML = libres.map(o => tarjeta(o, " · sin asignar")).join("");
  document.querySelectorAll(".mo-orden").forEach(b => b.onclick = () => abrirOrden(b.dataset.id));
}

$("o-tomar").onclick = async () => {
  if (!confirm(`¿Tomar ${codigo(ordenActual.numero)} (${ordenActual.cliente})? Quedará asignada a ti.`)) return;
  const { data, error } = await supabaseClient.from("ordenes_montaje").update({ asignado_a: yo.id, montador_nombre: yo.nombre }).eq("id", ordenActual.id).select().maybeSingle();
  if (error || !data) { msg("o-msg", "No se pudo tomar la orden (quizá ya la tomó otro montador)." + (error ? " " + error.message : ""), "err"); return; }
  ordenActual = data; pintarOrden();
};

// ---------------- Detalle ----------------
async function abrirOrden(id) {
  const { data: o, error } = await supabaseClient.from("ordenes_montaje").select("*").eq("id", id).single();
  if (error) { alert("No se pudo abrir: " + error.message); return; }
  ordenActual = o;
  $("vista-lista").hidden = true; $("vista-orden").hidden = false;
  window.scrollTo(0, 0);
  await cargarLineas();
  pintarOrden();
}

function pintarOrden() {
  const o = ordenActual, mia = o.asignado_a === yo.id, abierta = o.estado === "Abierta" && mia;
  $("o-tomar").hidden = !(o.estado === "Abierta" && !o.asignado_a);
  $("o-titulo").innerHTML = `${codigo(o.numero)} · ${esc(o.cliente)} <span class="mo-chip mo-${claseEst(o.estado)}">${etiq(o.estado)}</span> <span class="mo-chip" id="o-contador" style="background:#eef1ee;color:#333;"></span>`;
  $("o-sub").textContent = `${fmtFecha(o.fecha)}${o.montador_nombre ? " · " + o.montador_nombre : ""}`;
  $("o-com-ver").textContent = o.comentario ? "💬 " + o.comentario : "";
  $("caja-anotar").hidden = !abierta;
  msg("o-msg", abierta ? "" : (o.estado === "Abierta" ? "Toma la orden para empezar a anotar." : "Orden cerrada por el manager. Ya no se puede editar."), abierta ? "" : "ok");
  pintarLineas();
  if (abierta) $("l-mc").focus();
}

async function cargarLineas() {
  const { data, error } = await supabaseClient.from("montaje_lineas").select("*").eq("orden_id", ordenActual.id).order("creado_en", { ascending: false });
  if (error) { msg("l-msg", "No se pudieron cargar las líneas: " + error.message, "err"); lineas = []; return; }
  lineas = data || [];
}

function pintarLineas() {
  const abierta = ordenActual.estado === "Abierta";
  $("l-cuenta").textContent = lineas.length;
  if ($("o-contador")) $("o-contador").textContent = `${lineas.length} equipo${lineas.length === 1 ? "" : "s"}`;
  $("l-lista").innerHTML = lineas.length ? lineas.map(l => `<div class="mo-linea">
      <div><strong>${esc(l.m_control)}</strong> → Contenedor <strong>${esc(l.numero_contenedor)}</strong>
        <small style="color:#777;"> ${fmtHora(l.creado_en)}${l.nota ? " · " + esc(l.nota) : ""}</small>
        ${l.aviso ? `<span class="mo-aviso">⚠️ ${esc(l.aviso)}</span>` : ""}</div>
      ${abierta ? `<button type="button" class="mo-quitar" data-id="${l.id}">Quitar</button>` : ""}</div>`).join("")
    : `<p class="mo-vacio">Aún no has anotado ningún equipo.</p>`;
  $("l-lista").querySelectorAll(".mo-quitar").forEach(b => b.onclick = async () => {
    const l = lineas.find(x => x.id === b.dataset.id);
    if (!confirm(`¿Quitar ${l.m_control} (contenedor ${l.numero_contenedor})?`)) return;
    const { error } = await supabaseClient.from("montaje_lineas").delete().eq("id", l.id);
    if (error) { msg("l-msg", "No se pudo quitar: " + error.message, "err"); return; }
    await cargarLineas(); pintarLineas();
  });
}

$("btn-volver").onclick = e => { e.preventDefault(); detenerScanner(); $("vista-orden").hidden = true; $("vista-lista").hidden = false; ordenActual = null; cargarOrdenes(); };

// ---------------- Anotar una línea ----------------
const limpiarMc = t => { const m = String(t || "").toUpperCase().match(/MC\d{4,12}/); return m ? m[0] : String(t || "").toUpperCase().replace(/\s+/g, ""); };
const limpiarNum = t => String(t || "").trim().toUpperCase();

async function anadirLinea() {
  if (!ordenActual || ordenActual.estado !== "Abierta") return;
  const mc = limpiarMc($("l-mc").value), num = limpiarNum($("l-num").value), nota = $("l-nota").value.trim();
  $("l-mc").value = mc;
  if (!/^MC\d{4,12}$/.test(mc)) { msg("l-msg", "Escribe o escanea un MC válido (MC + números).", "err"); $("l-mc").focus(); return; }
  if (!num) { msg("l-msg", "Escribe el número del contenedor.", "err"); $("l-num").focus(); return; }
  const btn = $("l-anadir"); btn.disabled = true; msg("l-msg", "Comprobando…");
  try {
    const { data: v, error: eV } = await supabaseClient.rpc("montaje_validar", { p_mc: mc, p_cliente: ordenActual.cliente, p_numero: num, p_orden: ordenActual.id });
    if (eV) throw eV;
    // «No existe en Equipos» y «figura con otro cliente» se dicen igual: el MC no existe para este cliente
    const normCli = t => String(t || "").trim().toUpperCase();
    const noExiste = v && (v.existe === false || (v.cliente_mc && normCli(v.cliente_mc) !== normCli(ordenActual.cliente)));
    const avisos = ((v && v.avisos) || []).filter(a => !/no existe en Equipos|figura con el cliente/.test(a));
    if (noExiste) avisos.unshift(`El MC ${mc} no existe para ${ordenActual.cliente}.`);
    if (avisos.length) {
      if (!confirm((noExiste && avisos.length === 1 ? "" : "⚠️ ") + avisos.join("\n⚠️ ") + "\n\n¿Anotarlo de todos modos?")) { btn.disabled = false; msg("l-msg", ""); return; }
    }
    const { error } = await supabaseClient.from("montaje_lineas").insert({
      orden_id: ordenActual.id, m_control: mc, numero_contenedor: num, nota: nota || null, aviso: avisos.length ? avisos.join(" · ") : null, origen: origenEscaneo
    });
    if (error) throw error;
    $("l-mc").value = ""; $("l-num").value = ""; $("l-nota").value = ""; origenEscaneo = "manual";
    await cargarLineas(); pintarLineas();
    msg("l-msg", `✅ ${mc} → contenedor ${num}`, "ok");
    $("l-mc").focus();
  } catch (e) { msg("l-msg", "No se pudo anotar: " + (e.message || e), "err"); }
  btn.disabled = false;
}
$("l-anadir").onclick = anadirLinea;
["l-mc", "l-num", "l-nota"].forEach(id => $(id).addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  if (id === "l-mc" && $("l-mc").value.trim() && !$("l-num").value.trim()) $("l-num").focus(); else anadirLinea();
}));
$("l-mc").addEventListener("blur", () => { if ($("l-mc").value) $("l-mc").value = limpiarMc($("l-mc").value); });

// ---------------- Cámara (QR / códigos de barras) ----------------
let qrs = null;   // lector qr-scanner (iPhone/iPad)
const ES_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function detenerScanner() {
  if (qrs) { try { qrs.stop(); qrs.destroy(); } catch (e) {} qrs = null; }
  $("qr-video").hidden = true;
  if (scanner) { const s = scanner; scanner = null; s.stop().then(() => s.clear()).catch(() => {}); }
  $("qr-zona").hidden = true; $("qr-aviso").textContent = "";
}
function aplicarLectura(destinoId, texto) {
  const el = $(destinoId);
  el.value = destinoId === "l-mc" ? limpiarMc(texto) : limpiarNum(texto);
  origenEscaneo = "escaneo";
  detenerScanner();
  if (destinoId === "l-mc") $("l-num").focus(); else $("l-nota").focus();
}
function escanearIOS(destinoId) {
  detenerScanner();
  $("qr-zona").hidden = false; $("qr-lector").innerHTML = ""; $("qr-aviso").textContent = "";
  $("qr-zona").scrollIntoView({ behavior: "smooth", block: "center" });
  const video = $("qr-video"); video.hidden = false;
  qrs = new QrScanner(video, r => aplicarLectura(destinoId, r.data || r), {
    preferredCamera: "environment", maxScansPerSecond: 25, returnDetailedScanResult: true, highlightScanRegion: true, highlightCodeOutline: true
  });
  qrs.start().catch(err => {
    video.hidden = true; try { qrs.destroy(); } catch (e) {} qrs = null;
    $("qr-aviso").textContent = "No se pudo abrir la cámara (" + (err && err.message ? err.message : err) + "). Escribe el MC a mano.";
  });
}
function escanear(destinoId) {
  if (ES_IOS && typeof QrScanner !== "undefined") { escanearIOS(destinoId); return; }
  if (typeof Html5Qrcode === "undefined") { alert("No se cargó el lector de la cámara. Escribe el dato a mano."); return; }
  detenerScanner();
  $("qr-zona").hidden = false; $("qr-lector").innerHTML = "";
  $("qr-zona").scrollIntoView({ behavior: "smooth", block: "center" });
  // Android y el resto: configuración de siempre. iPhone/iPad: ajustada (solo QR, más resolución, más encuadre).
  const esIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const F = typeof Html5QrcodeSupportedFormats !== "undefined" ? Html5QrcodeSupportedFormats : null;
  scanner = (esIOS && F) ? new Html5Qrcode("qr-lector", { formatsToSupport: [F.QR_CODE], verbose: false }) : new Html5Qrcode("qr-lector");
  const s = scanner;
  const opciones = esIOS
    ? { fps: 15, disableFlip: true, qrbox: (w, h) => ({ width: Math.floor(w * 0.9), height: Math.floor(h * 0.7) }),
        videoConstraints: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } } }
    : { fps: 10, qrbox: 240 };
  s.start({ facingMode: "environment" }, opciones,
    texto => aplicarLectura(destinoId, texto), () => {})
    .catch(err => {
      // la cámara no se pudo abrir: se escribe a mano
      scanner = null; $("qr-lector").innerHTML = "";
      $("qr-aviso").textContent = "No se pudo abrir la cámara (" + (err && err.message ? err.message : err) + "). Escribe el MC a mano.";
    });
}
$("cam-mc").onclick = () => escanear("l-mc");
$("qr-cancelar").onclick = detenerScanner;
