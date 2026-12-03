// =========================================================================
// Leer texto con la cámara (OCR) para el Id Contenedor: número o placa del contenedor.
// Usa Tesseract.js (se carga solo la primera vez que se pulsa el botón).
// Muestra los textos detectados para que el cliente toque el correcto; siempre se puede escribir a mano.
// =========================================================================
(function () {
  const btn = document.getElementById("ocr-btn"), archivo = document.getElementById("ocr-archivo");
  const zona = document.getElementById("ocr-zona"), estado = document.getElementById("ocr-estado");
  const fichas = document.getElementById("ocr-candidatos"), vista = document.getElementById("ocr-vista");
  const destino = document.getElementById("cambio-contenedor");
  if (!btn || !archivo) return;
  let worker = null;

  const cargarLibreria = () => new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    s.onload = res; s.onerror = () => rej(new Error("No se pudo cargar el lector de texto. Revisa tu conexión."));
    document.head.appendChild(s);
  });

  // Reduce la foto y la pasa a gris con más contraste: el OCR va más rápido y acierta más
  async function prepararImagen(file) {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const g = c.getContext("2d"); g.drawImage(img, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
    for (let i = 0; i < p.length; i += 4) {
      let v = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
      v = Math.max(0, Math.min(255, (v - 128) * 1.4 + 128));
      p[i] = p[i + 1] = p[i + 2] = v;
    }
    g.putImageData(d, 0, 0);
    vista.src = c.toDataURL("image/jpeg", 0.6); vista.hidden = false;
    URL.revokeObjectURL(url);
    return c;
  }

  const limpiar = t => String(t || "").toUpperCase().replace(/[^A-Z0-9\-\/.]/g, "").replace(/^[-./]+|[-./]+$/g, "");

  btn.addEventListener("click", () => { archivo.value = ""; archivo.click(); });
  archivo.addEventListener("change", async () => {
    const f = archivo.files && archivo.files[0]; if (!f) return;
    zona.hidden = false; fichas.innerHTML = ""; estado.textContent = "⏳ Leyendo el texto… (la primera vez tarda un poco más)";
    try {
      await cargarLibreria();
      const lienzo = await prepararImagen(f);
      if (!worker) {
        worker = await Tesseract.createWorker("eng");
        await worker.setParameters({ tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-/.", tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT });
      }
      const { data } = await worker.recognize(lienzo);
      const vistos = new Set(), cand = [];
      const add = (t, conf) => { t = limpiar(t); if (t.length >= 2 && !vistos.has(t)) { vistos.add(t); cand.push({ t, conf }); } };
      (data.lines || []).forEach(l => add(l.text, l.confidence));
      (data.words || []).forEach(w => add(w.text, w.confidence));
      cand.sort((a, b) => b.conf - a.conf);
      if (!cand.length) { estado.textContent = "No se pudo leer ningún texto. Prueba otra foto (más cerca, con buena luz y sin reflejos) o escríbelo a mano."; return; }
      estado.textContent = "Toca el texto correcto (o escríbelo a mano si no aparece):";
      fichas.innerHTML = cand.slice(0, 8).map(c => `<button type="button" class="btn-secundario btn-compacto ocr-ficha" data-t="${c.t}">${c.t}</button>`).join(" ");
    } catch (e) {
      estado.textContent = "❌ " + (e.message || e) + " Puedes escribir el número a mano.";
    }
  });
  fichas.addEventListener("click", e => {
    const b = e.target.closest(".ocr-ficha"); if (!b) return;
    destino.value = b.dataset.t; destino.dispatchEvent(new Event("input", { bubbles: true }));
    zona.hidden = true;
  });
  document.getElementById("ocr-cerrar").addEventListener("click", () => { zona.hidden = true; });
})();
