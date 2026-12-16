// =========================================================================
// MONTAJE (rol «montador»): órdenes de montaje y líneas MC + nº de contenedor
// Tablas: ordenes_montaje, montaje_lineas (SQL 120). Validaciones: rpc montaje_validar.
// =========================================================================
const $ = id => document.getElementById(id);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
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
      <strong>${codigo(o.numero)}</strong> · ${esc(o.cliente)} <span class="mo-chip mo-${o.estado}">${o.estado}</span>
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
  $("o-titulo").innerHTML = `${codigo(o.numero)} · ${esc(o.cliente)} <span class="mo-chip mo-${o.estado}">${o.estado}</span>`;
  $("o-sub").textContent = `${fmtFecha(o.fecha)}${o.montador_nombre ? " · " + o.montador_nombre : ""}`;
  $("o-com-ver").textContent = o.comentario ? "💬 " + o.comentario : "";
  $("caja-anotar").hidden = !abierta;
  $("o-enviar").hidden = !abierta;
  msg("o-msg", abierta ? "" : (o.estado === "Enviada" ? "Enviada al manager. Ya no se puede editar." : o.estado === "Revisada" ? "Revisada por el manager." : "Toma la orden para empezar a anotar."), abierta ? "" : "ok");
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

// ---------------- Enviar ----------------
$("o-enviar").onclick = async () => {
  if (!lineas.length) { msg("o-msg", "Anota al menos un equipo antes de enviar.", "err"); return; }
  const conAviso = lineas.filter(l => l.aviso).length;
  if (!confirm(`Vas a enviar ${codigo(ordenActual.numero)} con ${lineas.length} equipo(s)${conAviso ? ` (${conAviso} con avisos)` : ""}.\nDespués ya no podrás editarla.\n\n¿Enviar?`)) return;
  const { error } = await supabaseClient.from("ordenes_montaje").update({ estado: "Enviada", enviada_en: new Date().toISOString() }).eq("id", ordenActual.id);
  if (error) { msg("o-msg", "No se pudo enviar: " + error.message, "err"); return; }
  ordenActual.estado = "Enviada"; detenerScanner(); pintarOrden();
};

// ---------------- Cámara (QR / códigos de barras) ----------------
function detenerScanner() {
  if (scanner) { const s = scanner; scanner = null; s.stop().then(() => s.clear()).catch(() => {}); }
  $("qr-zona").hidden = true;
}
function escanear(destinoId) {
  if (typeof Html5Qrcode === "undefined") { alert("No se cargó el lector de la cámara. Escribe el dato a mano."); return; }
  detenerScanner();
  $("qr-zona").hidden = false; $("qr-lector").innerHTML = "";
  $("qr-zona").scrollIntoView({ behavior: "smooth", block: "center" });
  scanner = new Html5Qrcode("qr-lector");
  scanner.start({ facingMode: "environment" }, { fps: 10, qrbox: 240 }, texto => {
    const el = $(destinoId);
    el.value = destinoId === "l-mc" ? limpiarMc(texto) : limpiarNum(texto);
    origenEscaneo = "escaneo";
    detenerScanner();
    if (destinoId === "l-mc") $("l-num").focus(); else $("l-nota").focus();
  }, () => {}).catch(err => { detenerScanner(); alert("No se pudo usar la cámara (revisa el permiso del navegador). Puedes escribir el dato a mano.\n\n" + err); });
}
$("cam-mc").onclick = () => escanear("l-mc");
// El número del contenedor es texto impreso: se hace una foto y se lee con OCR (Tesseract en el navegador)
let ocrWorker = null;
async function prepararImagen(archivo) {
  const url = URL.createObjectURL(archivo);
  const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
  const maximo = 1800, k = Math.min(1, maximo / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext("2d"); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  // escala de grises con algo de contraste: ayuda a leer números pintados o pegados en el contenedor
  const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) { let v = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; v = Math.max(0, Math.min(255, (v - 128) * 1.4 + 128)); p[i] = p[i + 1] = p[i + 2] = v; }
  g.putImageData(d, 0, 0);
  return c;
}
function candidatosNumero(texto) {
  const t = String(texto || "").replace(/[Oo]/g, "0").replace(/[lI|]/g, "1");
  const lista = [];
  (t.match(/\d{1,6}\s*[\/\-\\]\s*\d{2,4}/g) || []).forEach(x => lista.push(x.replace(/\s+/g, "").replace(/[\-\\]/g, "/")));
  if (!lista.length) (t.match(/\d{2,8}/g) || []).forEach(x => lista.push(x));
  return [...new Set(lista)].slice(0, 5);
}
$("cam-num").onclick = () => { detenerScanner(); $("ocr-file").value = ""; $("ocr-file").click(); };
$("ocr-file").addEventListener("change", async ev => {
  const archivo = ev.target.files && ev.target.files[0]; if (!archivo) return;
  const res = $("ocr-res"); res.hidden = false; res.className = "mo-msg"; res.textContent = "Leyendo el número…";
  if (typeof Tesseract === "undefined") { res.className = "mo-msg err"; res.textContent = "No se cargó el lector de texto. Escribe el número a mano."; return; }
  try {
    const canvas = await prepararImagen(archivo);
    if (!ocrWorker) {
      ocrWorker = await Tesseract.createWorker("eng");
      await ocrWorker.setParameters({ tessedit_char_whitelist: "0123456789/-\\ ", tessedit_pageseg_mode: "11" });
    }
    const { data } = await ocrWorker.recognize(canvas);
    const cand = candidatosNumero(data.text);
    if (!cand.length) { res.className = "mo-msg err"; res.textContent = "No pude leer ningún número. Acércate un poco, evita reflejos y repite la foto, o escríbelo a mano."; return; }
    $("l-num").value = cand[0]; origenEscaneo = "escaneo";
    res.className = "mo-msg ok";
    res.innerHTML = `Leído: <strong>${esc(cand[0])}</strong>. Revísalo antes de añadir.` +
      (cand.length > 1 ? `<br>Otras lecturas: ${cand.slice(1).map(c => `<button type="button" class="ocr-op" data-v="${esc(c)}">${esc(c)}</button>`).join("")}` : "");
    res.querySelectorAll(".ocr-op").forEach(b => b.onclick = () => { $("l-num").value = b.dataset.v; });
    $("l-num").focus();
  } catch (e) { res.className = "mo-msg err"; res.textContent = "No se pudo leer la foto: " + (e.message || e) + ". Escribe el número a mano."; }
});
$("qr-cancelar").onclick = detenerScanner;
