// Quotazioni: scarica i prezzi da TCGdex (Cardmarket in EUR, TCGplayer in USD), sceglie quelli della variante
// posseduta e ne ricava la stima del valore.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Prices = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const API = 'https://api.tcgdex.net/v2/';
  const LANGS = ['en', 'it', 'fr', 'de', 'es', 'pt'];

  const num = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : null);

  // Scarica la scheda della carta. I prezzi non dipendono dalla lingua: provo l'inglese e,
  // se la carta non esiste in inglese, le altre lingue.
  async function fetchCard(cardId, fetchFn) {
    const f = fetchFn || fetch;
    let last = null;
    for (const lang of LANGS) {
      const res = await f(API + lang + '/cards/' + encodeURIComponent(cardId));
      if (res.ok) return res.json();
      last = res.status;
      if (res.status !== 404) break;
    }
    const e = new Error(last === 404 ? 'carta non presente nella fonte dei prezzi' : 'la fonte dei prezzi ha risposto ' + last);
    e.status = last;
    throw e;
  }

  // Sceglie i prezzi della variante (normal, holo, reverse) e dell'edizione ('prima' o altro).
  // Restituisce { eur: {min, media, tendenza, media7, media30, aggiornato, nota}, usd: {min, media, max, mercato, aggiornato, tipo}, scaricato }
  function extract(json, variant, edition) {
    const prima = edition === 'prima';
    const haPrima = (v) => (v.stamp || []).indexOf('1st-edition') >= 0;
    const conPrezzi = (v) => v.pricing && (v.pricing.cardmarket || v.pricing.tcgplayer);
    const vds = (json.variants_detailed || []).filter(conPrezzi);
    let pr = json.pricing || {};
    let nota = '';
    // la fonte può avere prezzi separati per variante e per prima edizione
    const vd = vds.find((v) => v.type === variant && haPrima(v) === prima) || (prima ? null : vds.find((v) => v.type === variant && !haPrima(v)));
    if (vd) pr = vd.pricing;
    else if (prima) nota = 'La fonte non ha un prezzo separato per la prima edizione: questo è quello dell\'edizione illimitata.';

    let eur = null;
    const cm = pr.cardmarket;
    if (cm) {
      // nei dati Cardmarket i campi "-holo" sono i prezzi della versione reverse holo
      const base = { min: num(cm.low), media: num(cm.avg), tendenza: num(cm.trend), media7: num(cm.avg7), media30: num(cm.avg30) };
      const rev = { min: num(cm['low-holo']), media: num(cm['avg-holo']), tendenza: num(cm['trend-holo']), media7: num(cm['avg7-holo']), media30: num(cm['avg30-holo']) };
      const pieno = (o) => o.min !== null || o.media !== null || o.tendenza !== null;
      let scelta = base;
      if (variant === 'reverse') {
        if (pieno(rev)) scelta = rev;
        else if (pieno(base)) nota = nota || 'Cardmarket non ha un prezzo per la versione reverse: questo è quello della versione normale.';
      } else if (!pieno(base) && pieno(rev)) scelta = rev;
      if (pieno(scelta)) {
        // se manca la media uso la tendenza, e lo dichiaro
        if (scelta.media === null && scelta.tendenza !== null) { scelta = Object.assign({}, scelta, { media: scelta.tendenza }); nota = nota || 'Media non disponibile: è indicato il prezzo di tendenza.'; }
        eur = Object.assign({ aggiornato: cm.updated || null }, scelta);
      }
    }

    let usd = null;
    const tp = pr.tcgplayer;
    if (tp) {
      const tipi = Object.keys(tp).filter((k) => tp[k] && typeof tp[k] === 'object');
      const ordine = { normal: ['normal', 'unlimited'], holo: ['holofoil', 'unlimited-holofoil'], reverse: ['reverse-holofoil'] }[variant] || [];
      const cerca = prima ? ['1st-edition-' + (variant === 'holo' ? 'holofoil' : 'normal'), '1st-edition-holofoil', '1st-edition'].concat(ordine) : ordine;
      let tipo = cerca.find((k) => tipi.indexOf(k) >= 0);
      if (!tipo && tipi.length === 1) tipo = tipi[0];
      if (tipo) {
        const t = tp[tipo];
        usd = { min: num(t.lowPrice), media: num(t.midPrice), max: num(t.highPrice), mercato: num(t.marketPrice), aggiornato: tp.updated || null, tipo };
        if (usd.min === null && usd.media === null && usd.max === null) usd = null;
      }
    }
    return { eur, usd, nota, variante: variant, edizione: edition || '', scaricato: new Date().toISOString() };
  }

  // ---------- valutazione ----------
  // Coefficienti per condizione: sono stime modificabili dall'utente, non dati di mercato.
  const COEFF_PREDEFINITI = { M: 1, NM: 1, EX: 0.8, GD: 0.65, LP: 0.5, PL: 0.35, PO: 0.2 };
  // cambio: { tasso: euro per un dollaro, data, manuale } oppure null se non ancora noto
  let config = { coeff: Object.assign({}, COEFF_PREDEFINITI), cambio: null };
  function setConfig(c) {
    const coeff = Object.assign({}, COEFF_PREDEFINITI);
    if (c && c.coeff) for (const k of Object.keys(COEFF_PREDEFINITI)) { const v = c.coeff[k]; if (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 2) coeff[k] = v; }
    const cb = c && c.cambio && typeof c.cambio.tasso === 'number' && c.cambio.tasso > 0.2 && c.cambio.tasso < 5 ? c.cambio : null;
    config = { coeff, cambio: cb };
  }
  const getConfig = () => config;
  const r2 = (x) => Math.round(x * 100 + 1e-9) / 100;

  // Tasso di cambio dollaro-euro da Frankfurter (tassi di riferimento delle banche centrali)
  async function fetchRate(fetchFn) {
    const res = await (fetchFn || fetch)('https://api.frankfurter.dev/v2/rate/usd/eur');
    if (!res.ok) throw new Error('il servizio del cambio ha risposto ' + res.status);
    const d = await res.json();
    const tasso = d && typeof d.rate === 'number' ? d.rate : null;
    if (!(tasso > 0.2 && tasso < 5)) throw new Error('tasso di cambio non valido');
    return { tasso, data: typeof d.date === 'string' ? d.date : new Date().toISOString().slice(0, 10), manuale: false };
  }

  // Stima per una carta Near Mint a partire dai prezzi salvati.
  // Stima: valore centrale tra tendenza, media a 7 giorni e media a 30 giorni di Cardmarket
  // (con due valori la loro media, con uno quel valore). Una vendita anomala sposta la media
  // semplice ma non il valore centrale.
  // Fascia: dal più basso al più alto di quei valori, allargata al prezzo di mercato TCGplayer
  // convertito in euro quando non è troppo lontano dalla stima (tra un terzo e il triplo).
  // Affidabilità: quanto i valori Cardmarket concordano tra loro.
  function estimate(pr) {
    if (!pr) return null;
    const e = pr.eur || {}, u = pr.usd || {};
    let vals = [e.tendenza, e.media7, e.media30].map(num).filter((v) => v !== null);
    let origine = 'cardmarket';
    if (!vals.length && num(e.media) !== null) { vals = [num(e.media)]; origine = 'media'; }
    const tasso = config.cambio ? config.cambio.tasso : null;
    const tcgUsd = num(u.mercato);
    const tcgEur = tcgUsd !== null && tasso ? tcgUsd * tasso : null;
    if (!vals.length) {
      if (tcgEur === null) return null;
      const v = r2(tcgEur);
      return { stima: v, basso: v, alto: v, affid: 'bassa', n: 0, origine: 'tcgplayer', tcgUsd, tcgEur: v, tcg: 'unico' };
    }
    vals.sort((a, b) => a - b);
    const n = vals.length;
    const stima = n === 3 ? vals[1] : n === 2 ? (vals[0] + vals[1]) / 2 : vals[0];
    let basso = vals[0], alto = vals[n - 1];
    const scarto = (alto - basso) / stima;
    const affid = origine === 'media' ? 'bassa' : n === 3 && scarto <= 0.25 ? 'alta' : n >= 2 && scarto <= 0.6 ? 'media' : 'bassa';
    // tcg: 'usato', 'lontano' (scartato perché troppo diverso), 'senza-cambio', oppure null se manca
    let tcg = null;
    if (tcgUsd !== null) {
      if (tcgEur === null) tcg = 'senza-cambio';
      else if (tcgEur > stima * 3 || tcgEur < stima / 3) tcg = 'lontano';
      else { tcg = 'usato'; basso = Math.min(basso, tcgEur); alto = Math.max(alto, tcgEur); }
    }
    return { stima: r2(stima), basso: r2(basso), alto: r2(alto), affid, n, origine, tcgUsd, tcgEur: tcgEur === null ? null : r2(tcgEur), tcg };
  }

  // Valore unitario in EUR usato per i totali: il prezzo corretto a mano, altrimenti la stima
  // moltiplicata per il coefficiente della condizione. Anche la fascia segue il coefficiente.
  function value(item) {
    if (typeof item.manualPrice === 'number' && item.manualPrice >= 0) return { eur: item.manualPrice, basso: item.manualPrice, alto: item.manualPrice, fonte: 'manuale' };
    const s = estimate(item.prices);
    if (!s) return { eur: null, basso: null, alto: null, fonte: null };
    const k = Object.prototype.hasOwnProperty.call(config.coeff, item.condition) ? config.coeff[item.condition] : 1;
    return { eur: r2(s.stima * k), basso: r2(s.basso * k), alto: r2(s.alto * k), fonte: 'stima', coeff: k, base: s.stima, affid: s.affid, stima: s };
  }

  const fEUR = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
  const fUSD = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' });
  const eur = (v) => (v === null || v === undefined ? 'n.d.' : fEUR.format(v));
  const usd = (v) => (v === null || v === undefined ? 'n.d.' : fUSD.format(v));
  const day = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('it-IT'); };

  return { fetchCard, extract, estimate, value, setConfig, getConfig, fetchRate, COEFF_PREDEFINITI, r2, eur, usd, day };
});
