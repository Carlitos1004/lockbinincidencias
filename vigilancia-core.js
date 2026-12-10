// =========================================================================
// VIGILANCIA DE BATERÍAS — reglas (sin DOM ni Supabase; sirve en el servidor y en el navegador)
// Entrada: lecturas de batería de UN equipo [{fecha, valor}] (cualquier frecuencia).
// Se trabaja con la mediana de cada día. La referencia es el "nivel normal" de esa misma batería
// (así vale igual para una celda de 3,6 V que para un pack de 7,2 V), y se avisa por caídas respecto a él.
// Reglas calibradas con UN caso real (MC2601698, PKCELL 7,2 V): estable de mayo a septiembre,
// bajada lenta desde mediados de octubre, caída acelerada desde el 19/11 y muerte el 9/12.
// Los umbrales están aquí arriba para poder afinarlos cuando haya más casos.
// =========================================================================
const VIG = {
  minPuntos: 5,            // menos días con lectura que esto = "sin datos"
  diasBaseAntiguedad: 30,  // la línea base usa lecturas de hace más de 30 días…
  minPuntosBase: 14,       // …si hay al menos 14 días; si no, los primeros 14 días con lectura
  vigilarRel: 0.014, vigilarMinV: 0.06, vigilarDias: 3,   // 3 días seguidos ≥1,4 % (mín. 0,06 V) por debajo de lo normal
  alarmaRel: 0.035, alarmaMinV: 0.15, alarmaDias: 2,      // 2 días seguidos ≥3,5 % (mín. 0,15 V) por debajo
  caida7Rel: 0.021, caida7MinV: 0.10, caida7Dias: 2,      // o caída ≥2,1 % (mín. 0,10 V) en 7 días, 2 días seguidos
  sinLecturaDias: 3        // sin ninguna lectura en 3 días
};

const vigMediana = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), k = Math.floor(s.length / 2); return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const vigDia = f => new Date(f).toISOString().slice(0, 10);
const vigRest = (d, n) => new Date(new Date(d + "T00:00:00Z").getTime() - n * 86400000).toISOString().slice(0, 10);
const vigRedondea = (v, d = 2) => v == null ? null : Math.round(v * 10 ** d) / 10 ** d;

// Mediana por día, ordenado: [{dia, valor}]
function vigDiario(lecturas) {
  const por = {};
  (lecturas || []).forEach(l => { const v = Number(l.valor); if (l.fecha && Number.isFinite(v) && v > 0) (por[vigDia(l.fecha)] = por[vigDia(l.fecha)] || []).push(v); });
  return Object.keys(por).sort().map(dia => ({ dia, valor: vigMediana(por[dia]) }));
}

// Devuelve { estado, motivo, base, ultimo, ultimaLectura, caida }
//   estado: "ok" | "vigilar" | "alarma" | "sin_lectura" | "sin_datos"
function vigEvaluar(lecturas, ahora = new Date()) {
  const d = vigDiario(lecturas);
  const r = { estado: "sin_datos", motivo: "", base: null, ultimo: null, ultimaLectura: null, caida: null };
  if (!d.length) { r.motivo = "Sin lecturas todavía"; return r; }
  const ult = d[d.length - 1];
  r.ultimo = vigRedondea(ult.valor); r.ultimaLectura = ult.dia;
  const diasSin = Math.floor((new Date(vigDia(ahora) + "T00:00:00Z") - new Date(ult.dia + "T00:00:00Z")) / 86400000);
  if (diasSin > VIG.sinLecturaDias) { r.estado = "sin_lectura"; r.motivo = `Sin lecturas desde hace ${diasSin} días (última: ${ult.dia})`; }
  if (d.length < VIG.minPuntos) { if (r.estado !== "sin_lectura") r.motivo = `Pocas lecturas (${d.length} días)`; return r; }

  const viejos = d.filter(x => x.dia <= vigRest(ult.dia, VIG.diasBaseAntiguedad));
  let base;
  if (viejos.length >= VIG.minPuntosBase) base = vigMediana(viejos.map(x => x.valor));
  else if (d.length >= VIG.minPuntosBase) base = vigMediana(d.slice(0, VIG.minPuntosBase).map(x => x.valor));
  else { if (r.estado !== "sin_lectura") r.motivo = `Faltan ${VIG.minPuntosBase - d.length} días de lecturas para fijar su nivel normal`; return r; }
  r.base = vigRedondea(base);
  r.caida = vigRedondea(base - ult.valor);
  if (r.estado === "sin_lectura") return r;

  const margen = (rel, min) => Math.max(base * rel, min);
  const ultimos = n => d.slice(-n).map(x => x.valor);
  const todosPor = (n, umbral) => d.length >= n && ultimos(n).every(v => v <= base - umbral);
  const pct = x => (100 * x / base).toFixed(1).replace(".", ",");
  const num = x => x.toFixed(2).replace(".", ",");

  if (todosPor(VIG.alarmaDias, margen(VIG.alarmaRel, VIG.alarmaMinV))) {
    r.estado = "alarma"; r.motivo = `Está ${num(r.caida)} V (${pct(r.caida)} %) por debajo de su nivel normal (${num(base)} V)`; return r;
  }
  // Caída rápida: cada una de las últimas lecturas es ≥ umbral más baja que la de 7 días antes
  const umb7 = margen(VIG.caida7Rel, VIG.caida7MinV);
  const ant = x => d.filter(y => y.dia <= vigRest(x.dia, 7)).pop();
  const ultN = d.slice(-VIG.caida7Dias);
  if (ultN.length === VIG.caida7Dias && ultN.every(x => { const a = ant(x); return a && a.valor - x.valor >= umb7; })) {
    const a = ant(ult); r.estado = "alarma"; r.motivo = `Cae ${num(a.valor - ult.valor)} V en 7 días (de ${num(a.valor)} a ${num(ult.valor)} V)`; return r;
  }
  if (todosPor(VIG.vigilarDias, margen(VIG.vigilarRel, VIG.vigilarMinV))) {
    r.estado = "vigilar"; r.motivo = `Bajando: ${num(r.caida)} V (${pct(r.caida)} %) por debajo de su nivel normal (${num(base)} V) ${VIG.vigilarDias} días seguidos`; return r;
  }
  r.estado = "ok"; r.motivo = ""; return r;
}

if (typeof module !== "undefined") module.exports = { VIG, vigDiario, vigEvaluar, vigMediana };
