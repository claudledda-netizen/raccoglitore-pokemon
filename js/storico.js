// Andamento nel tempo: un punto al giorno con valore, fascia e numero di carte della collezione.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Storico = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MAX = 1500; // circa quattro anni di punti giornalieri
  const valido = (p) => p && typeof p.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.d) && [p.v, p.b, p.a, p.n].every((x) => typeof x === 'number' && isFinite(x) && x >= 0);
  const pulisci = (lista) => (Array.isArray(lista) ? lista.filter(valido).map((p) => ({ d: p.d, v: p.v, b: p.b, a: p.a, n: p.n })) : []);
  const giorno = (data) => { const d = data || new Date(), z = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()); };

  // Registra il punto di oggi: sostituisce quello dello stesso giorno. Restituisce la nuova lista,
  // oppure la stessa lista se non è cambiato nulla.
  function registra(lista, punto) {
    if (!valido(punto)) return lista;
    const ultimo = lista[lista.length - 1];
    if (ultimo && ultimo.d === punto.d) {
      if (ultimo.v === punto.v && ultimo.b === punto.b && ultimo.a === punto.a && ultimo.n === punto.n) return lista;
      return lista.slice(0, -1).concat([punto]);
    }
    const nuova = lista.filter((p) => p.d !== punto.d).concat([punto]).sort((x, y) => x.d.localeCompare(y.d));
    return nuova.slice(-MAX);
  }
  // Unisce i punti di una copia di sicurezza: aggiunge solo i giorni che mancano
  function unisci(lista, altri) {
    const presenti = new Set(lista.map((p) => p.d));
    const nuovi = pulisci(altri).filter((p) => !presenti.has(p.d));
    return { lista: lista.concat(nuovi).sort((x, y) => x.d.localeCompare(y.d)).slice(-MAX), aggiunti: nuovi.length };
  }
  // Punti degli ultimi "giorni" giorni (0 = tutti), contati dall'ultimo punto
  function periodo(lista, giorni) {
    if (!giorni || !lista.length) return lista;
    const fine = new Date(lista[lista.length - 1].d + 'T00:00:00Z').getTime();
    const da = fine - giorni * 86400000;
    return lista.filter((p) => new Date(p.d + 'T00:00:00Z').getTime() >= da);
  }
  return { pulisci, giorno, registra, unisci, periodo };
});
