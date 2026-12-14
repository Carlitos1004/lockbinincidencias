// =========================================================================
// IDIOMAS (español / português de Portugal) — páginas del cliente y login
// Prioridad: elección manual (botón) > perfiles.idioma > idioma del navegador (pt → portugués).
// En HTML: data-i18n (texto), data-i18n-html (HTML), data-i18n-ph (placeholder),
//          data-i18n-title (title + aria-label), data-i18n-alt (alt).
// En <html>: data-i18n-titulo="clave" traduce el título de la pestaña.
// En JS: t("clave", {var: valor}). Al cambiar de idioma se emite el evento "lockbin:idioma".
// =========================================================================
const TEXTOS = {
  es: {
    "idioma.otro": "🌐 Português",
    "idioma.otro.title": "Ver la página en portugués",
    "pie": "Un producto de Formato Verde",
    "salir": "Cerrar sesión",
    "volver": "Volver al panel",
    // login
    "login.titulo": "LockBin — Iniciar sesión",
    "login.sub": "Inicia sesión para continuar",
    "login.email": "Correo",
    "login.email.ph": "tucorreo@ejemplo.com",
    "login.pass": "Contraseña",
    "login.entrar": "Entrar",
    "login.entrando": "Entrando...",
    "login.err.cred": "Correo o contraseña incorrectos.",
    "login.err.rol": "Tu cuenta no tiene un rol asignado todavía. Contacta al administrador.",
    "login.err.rolDesc": "Rol desconocido: {rol}",
    "login.visual.h": "Gestión de campo, LockBin",
    "login.visual.p": "Rutas, reportes y control de componentes.",
    // panel cliente
    "cli.titulo": "LockBin — Panel Cliente",
    "cli.bienvenido": "Bienvenido,",
    "cli.tarjeta.t": "Cambio de equipos y componentes",
    "cli.tarjeta.d": "Registra los cambios de componentes",
    // cambios
    "cam.titulo": "LockBin — Registro de cambios de componentes",
    "cam.h1": "Registro de cambios de componentes",
    "cam.bat.t": "Cambio de batería",
    "cam.bat.d": "Registra la batería retirada y la nueva",
    "cam.con.t": "Asociar contenedor",
    "cam.con.d": "Indica a qué contenedor pertenece un módulo (MC)",
    "cam.mc": "Escribe, elige o escanea el módulo (MC)",
    "cam.escanear": "Escanear con la cámara",
    "cam.cont.opc": "Id Contenedor (opcional): número o placa del contenedor",
    "cam.cont.obl": "Id Contenedor (obligatorio): número o placa del contenedor",
    "cam.cont.ph": "Escríbelo o léelo con la cámara",
    "cam.ocr.btn": "Leer el texto con la cámara",
    "cam.ocr.alt": "Foto leída",
    "cam.cerrar": "Cerrar",
    "cam.seriales": "Registra los números de serie de la batería retirada y de la nueva <small>(BA seguido de 7 números)</small>",
    "cam.retirado": "Componente retirado",
    "cam.nuevo": "Componente nuevo",
    "cam.serial.ph": "Serial, ej. BA2400203",
    "cam.qr": "Apunta la cámara al código QR de la etiqueta.",
    "cam.cancelar": "Cancelar",
    "cam.coment": "Comentarios",
    "cam.coment.ph": "Cuéntanos qué cambiaron y cuándo (ej: 'Cambiamos la batería el 20/9, no tenemos el serial a mano').",
    "cam.enviar.bat": "Enviar cambio",
    "cam.enviar.con": "Enviar contenedor",
    "cam.enviando": "Enviando...",
    "cam.exportar": "⬇️ Descargar todos mis cambios (Excel)",
    "cam.th.fecha": "Fecha",
    "cam.th.modulo": "Módulo",
    "cam.th.cont": "Id Contenedor",
    "cam.th.comp": "Componente",
    "cam.th.serial": "Serial anterior → nuevo",
    "cam.th.desc": "Descripción",
    "cam.th.estado": "Estado",
    "cam.cargando": "Cargando...",
    "cam.vacio": "Todavía no has reportado ningún cambio.",
    "cam.error": "Error: {msg}",
    "cam.pendiente": " (pendiente de instalar)",
    "cam.tipo.Batería": "Batería",
    "cam.tipo.Contenedor": "Contenedor",
    "cam.estado.Nueva": "🆕 Nueva",
    "cam.estado.Vista": "Vista",
    "cam.estado.Atendida": "✅ Atendida",
    "cam.estado.Aplicado en equipos": "✅ Aplicado en equipos",
    "cam.v.mc": "⚠️ Escribe, elige o escanea el módulo (MC).",
    "cam.v.mcFormato": "⚠️ El módulo debe empezar por MC (por ejemplo MC2401041).",
    "cam.v.mcNo": "⚠️ Ese MC no aparece entre tus equipos. Revisa que esté bien escrito.",
    "cam.v.serial": "⚠️ El serial del componente {cual} («{valor}») no es válido. Debe ser BA seguido de 7 números (por ejemplo BA2400203). Revisa que esté completo o escanéalo con la cámara.",
    "cam.v.cual.retirado": "retirado",
    "cam.v.cual.nuevo": "nuevo",
    "cam.v.cont": "⚠️ Escribe el Id Contenedor (número o placa) o léelo con la cámara.",
    "cam.v.algo": "⚠️ Cuéntanos al menos algo: un serial o una descripción del cambio.",
    "cam.ok.con": "✅ Contenedor registrado. Lo revisaremos y lo asociaremos.",
    "cam.ok.bat": "✅ Cambio reportado. Lo revisaremos y actualizaremos el sistema.",
    "cam.verificando": "Comprobando...",
    "cam.enviar.igual": "Enviar de todos modos",
    "cam.ver.ant.otro": "⚠️ La batería retirada {s} consta en el módulo {mc}, no en {mcSel}. ¿Seguro que la sacaste de este módulo?",
    "cam.ver.ant.no": "⚠️ No encontramos la batería retirada {s} en tus equipos. Revisa que esté bien escrita.",
    "cam.ver.nue.no": "⚠️ La batería nueva {s} no está en el material que te enviamos. Revisa que esté bien escrita.",
    "cam.ver.nue.otro": "⚠️ La batería nueva {s} ya consta instalada en el módulo {mc}.",
    "cam.ver.confirmar": "Si los datos son correctos, pulsa «Enviar de todos modos» y lo revisaremos nosotros. Si no, corrígelos y vuelve a pulsar el botón.",
    "cam.qr.noLib": "El lector de QR no se pudo cargar. Revisa tu conexión y recarga la página.",
    "cam.qr.noCam": "No se pudo acceder a la cámara. Permite el acceso a la cámara en el navegador y vuelve a intentarlo.",
    "cam.exp.vacio": "Todavía no hay cambios registrados para descargar.",
    "cam.exp.archivo": "cambios_de_componentes",
    "cam.exp.cab": ["Fecha", "Módulo (MC)", "Id Contenedor", "Componente", "Serial anterior", "Serial nuevo", "Descripción", "Estado"],
    // OCR
    "ocr.noLib": "No se pudo cargar el lector de texto. Revisa tu conexión.",
    "ocr.leyendo": "⏳ Leyendo el texto… (la primera vez tarda un poco más)",
    "ocr.nada": "No se pudo leer ningún texto. Prueba otra foto (más cerca, con buena luz y sin reflejos) o escríbelo a mano.",
    "ocr.toca": "Toca el texto correcto (o escríbelo a mano si no aparece):",
    "ocr.errorFin": " Puedes escribir el número a mano."
  },
  pt: {
    "idioma.otro": "🌐 Español",
    "idioma.otro.title": "Ver la página en español",
    "pie": "Um produto da Formato Verde",
    "salir": "Terminar sessão",
    "volver": "Voltar ao painel",
    "login.titulo": "LockBin — Iniciar sessão",
    "login.sub": "Inicie sessão para continuar",
    "login.email": "E-mail",
    "login.email.ph": "oseuemail@exemplo.com",
    "login.pass": "Palavra-passe",
    "login.entrar": "Entrar",
    "login.entrando": "A entrar...",
    "login.err.cred": "E-mail ou palavra-passe incorretos.",
    "login.err.rol": "A sua conta ainda não tem uma função atribuída. Contacte o administrador.",
    "login.err.rolDesc": "Função desconhecida: {rol}",
    "login.visual.h": "Gestão de campo, LockBin",
    "login.visual.p": "Rotas, relatórios e controlo de componentes.",
    "cli.titulo": "LockBin — Painel do Cliente",
    "cli.bienvenido": "Bem-vindo,",
    "cli.tarjeta.t": "Troca de equipamentos e componentes",
    "cli.tarjeta.d": "Registe as trocas de componentes",
    "cam.titulo": "LockBin — Registo de trocas de componentes",
    "cam.h1": "Registo de trocas de componentes",
    "cam.bat.t": "Troca de bateria",
    "cam.bat.d": "Registe a bateria retirada e a nova",
    "cam.con.t": "Associar contentor",
    "cam.con.d": "Indique a que contentor pertence um módulo (MC)",
    "cam.mc": "Escreva, escolha ou digitalize o módulo (MC)",
    "cam.escanear": "Digitalizar com a câmara",
    "cam.cont.opc": "Id do Contentor (opcional): número ou matrícula do contentor",
    "cam.cont.obl": "Id do Contentor (obrigatório): número ou matrícula do contentor",
    "cam.cont.ph": "Escreva-o ou leia-o com a câmara",
    "cam.ocr.btn": "Ler o texto com a câmara",
    "cam.ocr.alt": "Foto lida",
    "cam.cerrar": "Fechar",
    "cam.seriales": "Registe os números de série da bateria retirada e da nova <small>(BA seguido de 7 números)</small>",
    "cam.retirado": "Componente retirado",
    "cam.nuevo": "Componente novo",
    "cam.serial.ph": "Nº de série, ex. BA2400203",
    "cam.qr": "Aponte a câmara para o código QR da etiqueta.",
    "cam.cancelar": "Cancelar",
    "cam.coment": "Comentários",
    "cam.coment.ph": "Conte-nos o que foi trocado e quando (ex.: 'Trocámos a bateria a 20/9, não temos o número de série à mão').",
    "cam.enviar.bat": "Enviar troca",
    "cam.enviar.con": "Enviar contentor",
    "cam.enviando": "A enviar...",
    "cam.exportar": "⬇️ Descarregar todas as minhas trocas (Excel)",
    "cam.th.fecha": "Data",
    "cam.th.modulo": "Módulo",
    "cam.th.cont": "Id do Contentor",
    "cam.th.comp": "Componente",
    "cam.th.serial": "Nº de série anterior → novo",
    "cam.th.desc": "Descrição",
    "cam.th.estado": "Estado",
    "cam.cargando": "A carregar...",
    "cam.vacio": "Ainda não reportou nenhuma troca.",
    "cam.error": "Erro: {msg}",
    "cam.pendiente": " (por instalar)",
    "cam.tipo.Batería": "Bateria",
    "cam.tipo.Contenedor": "Contentor",
    "cam.estado.Nueva": "🆕 Nova",
    "cam.estado.Vista": "Vista",
    "cam.estado.Atendida": "✅ Atendida",
    "cam.estado.Aplicado en equipos": "✅ Aplicada nos equipamentos",
    "cam.v.mc": "⚠️ Escreva, escolha ou digitalize o módulo (MC).",
    "cam.v.mcFormato": "⚠️ O módulo deve começar por MC (por exemplo MC2401041).",
    "cam.v.mcNo": "⚠️ Esse MC não consta entre os seus equipamentos. Verifique se está bem escrito.",
    "cam.v.serial": "⚠️ O número de série do componente {cual} («{valor}») não é válido. Deve ser BA seguido de 7 números (por exemplo BA2400203). Verifique se está completo ou digitalize-o com a câmara.",
    "cam.v.cual.retirado": "retirado",
    "cam.v.cual.nuevo": "novo",
    "cam.v.cont": "⚠️ Escreva o Id do Contentor (número ou matrícula) ou leia-o com a câmara.",
    "cam.v.algo": "⚠️ Conte-nos pelo menos alguma coisa: um número de série ou uma descrição da troca.",
    "cam.ok.con": "✅ Contentor registado. Iremos revê-lo e associá-lo.",
    "cam.ok.bat": "✅ Troca reportada. Iremos revê-la e atualizar o sistema.",
    "cam.verificando": "A verificar...",
    "cam.enviar.igual": "Enviar mesmo assim",
    "cam.ver.ant.otro": "⚠️ A bateria retirada {s} consta no módulo {mc}, não no {mcSel}. Tem a certeza de que a retirou deste módulo?",
    "cam.ver.ant.no": "⚠️ Não encontrámos a bateria retirada {s} nos seus equipamentos. Verifique se está bem escrita.",
    "cam.ver.nue.no": "⚠️ A bateria nova {s} não está no material que lhe enviámos. Verifique se está bem escrita.",
    "cam.ver.nue.otro": "⚠️ A bateria nova {s} já consta instalada no módulo {mc}.",
    "cam.ver.confirmar": "Se os dados estiverem corretos, carregue em «Enviar mesmo assim» e nós iremos revê-los. Caso contrário, corrija-os e volte a carregar no botão.",
    "cam.qr.noLib": "Não foi possível carregar o leitor de QR. Verifique a sua ligação e volte a carregar a página.",
    "cam.qr.noCam": "Não foi possível aceder à câmara. Permita o acesso à câmara no navegador e tente novamente.",
    "cam.exp.vacio": "Ainda não há trocas registadas para descarregar.",
    "cam.exp.archivo": "trocas_de_componentes",
    "cam.exp.cab": ["Data", "Módulo (MC)", "Id do Contentor", "Componente", "Nº de série anterior", "Nº de série novo", "Descrição", "Estado"],
    "ocr.noLib": "Não foi possível carregar o leitor de texto. Verifique a sua ligação.",
    "ocr.leyendo": "⏳ A ler o texto… (à primeira vez demora um pouco mais)",
    "ocr.nada": "Não foi possível ler nenhum texto. Tente outra foto (mais perto, com boa luz e sem reflexos) ou escreva-o à mão.",
    "ocr.toca": "Toque no texto correto (ou escreva-o à mão se não aparecer):",
    "ocr.errorFin": " Pode escrever o número à mão."
  }
};

function idiomaActual() {
  try {
    const m = localStorage.getItem("lockbin_idioma"); if (m === "es" || m === "pt") return m;
    const p = localStorage.getItem("lockbin_idioma_perfil"); if (p === "es" || p === "pt") return p;
  } catch (e) {}
  return /^pt/i.test(navigator.language || "") ? "pt" : "es";
}
let IDIOMA = idiomaActual();
const localeFechas = () => IDIOMA === "pt" ? "pt-PT" : "es-ES";

function t(clave, vars) {
  let s = (TEXTOS[IDIOMA] && TEXTOS[IDIOMA][clave]);
  if (s === undefined) s = TEXTOS.es[clave];
  if (s === undefined) return clave;
  if (typeof s === "string" && vars) for (const k in vars) s = s.split("{" + k + "}").join(vars[k]);
  return s;
}

function traducirPagina() {
  document.documentElement.lang = IDIOMA;
  const tit = document.documentElement.dataset.i18nTitulo; if (tit) document.title = t(tit);
  document.querySelectorAll("[data-i18n]").forEach(e => { e.textContent = t(e.dataset.i18n); });
  document.querySelectorAll("[data-i18n-html]").forEach(e => { e.innerHTML = t(e.dataset.i18nHtml); });
  document.querySelectorAll("[data-i18n-ph]").forEach(e => { e.placeholder = t(e.dataset.i18nPh); });
  document.querySelectorAll("[data-i18n-title]").forEach(e => { const s = t(e.dataset.i18nTitle); e.title = s; e.setAttribute("aria-label", s); });
  document.querySelectorAll("[data-i18n-alt]").forEach(e => { e.alt = t(e.dataset.i18nAlt); });
  const b = document.getElementById("btn-idioma");
  if (b) { b.textContent = t("idioma.otro"); b.title = t("idioma.otro.title"); }
}

function ponerIdioma(l, manual) {
  if (l !== "es" && l !== "pt") return;
  if (manual) { try { localStorage.setItem("lockbin_idioma", l); } catch (e) {} }
  if (l === IDIOMA) return;
  IDIOMA = l;
  traducirPagina();
  document.dispatchEvent(new CustomEvent("lockbin:idioma", { detail: l }));
}

function crearBotonIdioma() {
  if (document.getElementById("btn-idioma")) return;
  const b = document.createElement("button");
  b.type = "button"; b.id = "btn-idioma"; b.className = "btn-secundario btn-compacto";
  b.addEventListener("click", () => ponerIdioma(IDIOMA === "es" ? "pt" : "es", true));
  const cab = document.querySelector(".panel-header"), salir = document.getElementById("logout-btn");
  if (cab && salir) { b.style.marginRight = "10px"; salir.parentNode.insertBefore(b, salir); }
  else { b.style.cssText = "position:fixed;top:12px;right:12px;z-index:50;"; document.body.appendChild(b); }
}

// Idioma guardado en el perfil (columna opcional perfiles.idioma). Si la columna no existe, se ignora.
async function cargarIdiomaPerfil() {
  try {
    if (typeof supabaseClient === "undefined") return;
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) return;
    const { data, error } = await supabaseClient.from("perfiles").select("idioma").eq("id", user.id).single();
    if (error || !data || (data.idioma !== "es" && data.idioma !== "pt")) return;
    localStorage.setItem("lockbin_idioma_perfil", data.idioma);
    if (!localStorage.getItem("lockbin_idioma")) ponerIdioma(data.idioma, false);
  } catch (e) {}
}

crearBotonIdioma();
traducirPagina();
document.addEventListener("DOMContentLoaded", () => { crearBotonIdioma(); traducirPagina(); });   // por si el script carga antes de que termine el HTML (p. ej. el pie)
cargarIdiomaPerfil();
