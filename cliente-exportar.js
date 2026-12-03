// Exportar a CSV (se abre directo en Excel: separador «;» y tildes correctas).
function descargarCsv(nombreArchivo, cabeceras, filas) {
  const celda = v => {
    const t = v == null ? "" : String(v).replace(/\r?\n/g, " ");
    return /[";]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const csv = "﻿" + [cabeceras, ...filas].map(f => f.map(celda).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url; a.download = nombreArchivo + "_" + new Date().toISOString().slice(0, 10) + ".csv";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
