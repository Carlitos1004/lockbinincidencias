// =========================================================================
// LOGIN — autentica con Supabase y redirige según el rol (perfiles.rol)
// =========================================================================

const form = document.getElementById("login-form");
const errorMsg = document.getElementById("error-msg");
const loginBtn = document.getElementById("login-btn");

// Si ya hay una sesión activa (por ejemplo, recargaste la página), redirige
// directo sin pedir login de nuevo.
(async () => {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (session) {
    await redirigirSegunRol(session.user.id);
  }
})();

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  ocultarError();
  loginBtn.disabled = true;
  loginBtn.textContent = t("login.entrando");

  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;

  const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });

  if (error) {
    mostrarError(t("login.err.cred"));
    loginBtn.disabled = false;
    loginBtn.textContent = t("login.entrar");
    return;
  }

  await redirigirSegunRol(data.user.id);
});

async function redirigirSegunRol(userId) {
  const { data: perfil, error } = await supabaseClient
    .from("perfiles")
    .select("rol, nombre")
    .eq("id", userId)
    .single();

  if (error || !perfil) {
    mostrarError(t("login.err.rol"));
    loginBtn.disabled = false;
    loginBtn.textContent = t("login.entrar");
    return;
  }

  // Guardamos el nombre para mostrarlo luego en el panel correspondiente
  sessionStorage.setItem("lockbin_nombre", perfil.nombre || "");

  if (perfil.rol === "manager") {
    window.location.href = "admin.html";
  } else if (perfil.rol === "operario") {
    window.location.href = "ruta.html";
  } else if (perfil.rol === "cliente") {
    window.location.href = "cliente.html";
  } else if (perfil.rol === "montador") {
    window.location.href = "montaje.html";
  } else {
    mostrarError(t("login.err.rolDesc", { rol: perfil.rol }));
    loginBtn.disabled = false;
    loginBtn.textContent = t("login.entrar");
  }
}

function mostrarError(texto) {
  errorMsg.textContent = texto;
  errorMsg.hidden = false;
}

function ocultarError() {
  errorMsg.hidden = true;
}
