// Interfaccia dell'app: scatto, riconoscimento, conferma con menu a tendina, collezione.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const el = (tag, props, kids) => {
    const n = document.createElement(tag);
    if (props) for (const k of Object.keys(props)) {
      if (k === 'class') n.className = props[k];
      else if (k === 'text') n.textContent = props[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), props[k]);
      else n.setAttribute(k, props[k]);
    }
    for (const c of kids || []) if (c) n.appendChild(c);
    return n;
  };

  const LINGUE = [['it', 'Italiano'], ['en', 'Inglese'], ['fr', 'Francese'], ['de', 'Tedesco'], ['es', 'Spagnolo'], ['pt', 'Portoghese'], ['ja', 'Giapponese'], ['xx', 'Altra lingua']];
  const VARIANTI = { normal: 'Normale', holo: 'Holo', reverse: 'Reverse holo', lenticular: 'Lenticolare', metal: 'Metallo' };
  const CONDIZIONI = [['M', 'Mint'], ['NM', 'Near Mint'], ['EX', 'Excellent'], ['GD', 'Good'], ['LP', 'Light Played'], ['PL', 'Played'], ['PO', 'Poor']];
  const nomeLingua = (c) => (LINGUE.find((l) => l[0] === c) || [c, c])[1];
  const nomeCondizione = (c) => (CONDIZIONI.find((l) => l[0] === c) || [c, c])[1];

  let IX = null;            // indice delle carte
  let corrente = null;      // carta in fase di conferma: {card, photoBlob, photoUrl, result}
  let ritornoRicerca = 'scansiona';
  const prefs = (() => { try { return JSON.parse(localStorage.getItem('prefs') || '{}'); } catch (e) { return {}; } })();
  const salvaPrefs = () => { try { localStorage.setItem('prefs', JSON.stringify(prefs)); } catch (e) { /* senza memoria locale si riparte dai valori predefiniti */ } };

  // regole di valutazione scelte dall'utente: coefficienti per condizione e cambio dollaro-euro
  Prices.setConfig({ coeff: prefs.coeff, cambio: prefs.cambio });

  // andamento nel tempo: un punto al giorno, tenuto nella memoria del browser
  let storico = (() => { try { return Storico.pulisci(JSON.parse(localStorage.getItem('storico') || '[]')); } catch (e) { return []; } })();
  const salvaStorico = () => { try { localStorage.setItem('storico', JSON.stringify(storico)); } catch (e) { /* senza memoria locale l'andamento non si conserva */ } };

  // ---------- viste ----------
  const VISTE = ['scansiona', 'lettura', 'conferma', 'ricerca', 'collezione', 'esporta'];
  function mostra(v) {
    for (const n of VISTE) $('vista-' + n).hidden = n !== v;
    for (const b of document.querySelectorAll('.navigazione button')) {
      const attiva = b.dataset.vista === (v === 'collezione' || v === 'esporta' ? v : 'scansiona');
      if (attiva) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
    window.scrollTo(0, 0);
    if (v === 'collezione') disegnaCollezione();
    if (v === 'esporta') disegnaEsporta();
  }
  let avvisoTimer = null;
  function avviso(testo, errore) {
    const a = $('avviso');
    a.textContent = testo; a.className = 'avviso' + (errore ? ' errore' : ''); a.hidden = false;
    clearTimeout(avvisoTimer);
    avvisoTimer = setTimeout(() => { a.hidden = true; }, errore ? 7000 : 3500);
  }

  // ---------- immagini ----------
  // ripiego: funzione che restituisce cosa mostrare se l'immagine ufficiale non si carica
  function immagineUfficiale(card, lang, qualita, ripiego) {
    // provo la lingua della carta, poi l'inglese, poi un segnaposto con il nome
    const prove = [];
    if (lang && card.langs.indexOf(lang) >= 0) prove.push(lang);
    if (prove.indexOf('en') < 0 && card.langs.indexOf('en') >= 0) prove.push('en');
    for (const l of card.langs) if (prove.indexOf(l) < 0) prove.push(l);
    const box = el('div', { class: 'ufficiale-dentro', style: 'display:contents' });
    const img = el('img', { alt: 'Immagine ufficiale di ' + Match.displayName(card, lang), loading: 'lazy' });
    let i = 0;
    const prossima = () => {
      if (i >= prove.length) {
        box.replaceChildren((ripiego && ripiego()) || el('div', { class: 'segnaposto', text: 'Immagine non disponibile' }));
        return;
      }
      img.src = Match.imageUrl(card, prove[i++], qualita || 'low');
    };
    img.addEventListener('error', prossima);
    box.appendChild(img);
    prossima();
    return box;
  }

  async function fileToImageData(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const MAX = 2200;
    const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return ctx.getImageData(0, 0, c.width, c.height);
  }
  function imageToBlob(img, maxH) {
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
    let out = c;
    if (img.height > maxH) {
      out = document.createElement('canvas');
      out.height = maxH; out.width = Math.round(img.width * maxH / img.height);
      const ctx = out.getContext('2d'); ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(c, 0, 0, out.width, out.height);
    }
    return new Promise((res) => out.toBlob(res, 'image/jpeg', 0.86));
  }

  // ---------- quotazioni ----------
  const rispostePrezzi = new Map(); // cardId -> Promise della scheda scaricata
  function scaricaPrezzi(cardId, forza) {
    if (forza || !rispostePrezzi.has(cardId)) {
      const p = Prices.fetchCard(cardId);
      p.catch(() => { if (rispostePrezzi.get(cardId) === p) rispostePrezzi.delete(cardId); });
      rispostePrezzi.set(cardId, p);
    }
    return rispostePrezzi.get(cardId);
  }
  function messaggioPrezzi(e) {
    if (!navigator.onLine) return 'Quotazione non disponibile: il telefono è senza rete.';
    if (e && e.status === 404) return 'Questa carta non è presente nella fonte dei prezzi.';
    return 'Quotazione non scaricata: ' + (e && e.message ? e.message : 'errore di rete') + '.';
  }
  const NOME_AFFID = { alta: 'affidabilità alta', media: 'affidabilità media', bassa: 'affidabilità bassa' };
  const pct = (k) => Math.round(k * 100) + '%';
  // Tre cartellini: fascia bassa, stima e fascia alta, in euro e già corrette per la condizione
  function bloccoQuotazione(pr, condizione) {
    const v = Prices.value({ prices: pr, condition: condizione, manualPrice: null });
    if (v.eur === null) return el('div', { class: 'quotazione' }, [el('p', { class: 'quotazione-stato', text: pr && pr.usd && !Prices.getConfig().cambio ? 'Per questa carta c\'è solo un prezzo in dollari e il cambio dollaro-euro non è impostato.' : 'Nessuna quotazione trovata per questa carta e variante.' })]);
    const st = v.stima;
    const cella = (nome, valore, fonte, cls) => el('div', { class: 'cella' + (cls ? ' ' + cls : '') }, [
      el('span', { class: 'cella-nome', text: nome }), el('span', { class: 'cella-valore', text: valore }), el('span', { class: 'cella-fonte', text: fonte })
    ]);
    const note = [];
    if (v.coeff !== 1) note.push('Stima per Near Mint ' + Prices.eur(st.stima) + ', portata al ' + pct(v.coeff) + ' per la condizione ' + nomeCondizione(condizione) + '.');
    if (st.origine === 'media') note.push('Mancano tendenza e medie recenti: la stima è la media Cardmarket.');
    if (st.origine === 'tcgplayer') note.push('Cardmarket non ha prezzi: la stima è il prezzo di mercato TCGplayer (' + Prices.usd(st.tcgUsd) + ') convertito in euro.');
    if (st.tcg === 'usato') note.push('La fascia tiene conto del prezzo di mercato TCGplayer: ' + Prices.usd(st.tcgUsd) + ', cioè ' + Prices.eur(st.tcgEur) + '.');
    if (st.tcg === 'lontano') note.push('Prezzo di mercato TCGplayer (' + Prices.usd(st.tcgUsd) + ') troppo lontano dalla stima: non usato.');
    if (st.tcg === 'senza-cambio') note.push('Cambio dollaro-euro non impostato: il prezzo TCGplayer non è usato.');
    if (pr.eur && pr.eur.min !== null && pr.eur.min !== undefined) note.push('Annuncio più basso su Cardmarket ' + Prices.eur(pr.eur.min) + '.');
    const quando = [pr.eur && pr.eur.aggiornato ? 'Cardmarket del ' + Prices.day(pr.eur.aggiornato) : '', st.tcg === 'usato' && pr.usd && pr.usd.aggiornato ? 'TCGplayer del ' + Prices.day(pr.usd.aggiornato) : ''].filter(Boolean).join(', ');
    if (quando) note.push('Prezzi ' + quando + '.');
    if (pr.nota) note.push(pr.nota);
    return el('div', { class: 'quotazione' }, [
      el('div', { class: 'quotazione-celle' }, [
        cella('Fascia bassa', Prices.eur(v.basso), 'da'),
        cella('Stima', Prices.eur(v.eur), NOME_AFFID[st.affid], 'cella-media'),
        cella('Fascia alta', Prices.eur(v.alto), 'a')
      ]),
      el('p', { class: 'quotazione-nota', text: note.join(' ') })
    ]);
  }
  function testoValore(item) {
    const v = Prices.value(item);
    if (v.eur === null) return 'Senza quotazione in euro: questa carta non entra nel valore della collezione finché non inserisci un prezzo a mano.';
    const q = item.qty || 1;
    const come = v.fonte === 'manuale' ? 'prezzo corretto a mano' : v.coeff === 1 ? 'stima' : 'stima ' + Prices.eur(v.base) + ' al ' + pct(v.coeff);
    return 'Valore usato: ' + Prices.eur(v.eur) + ' a carta (' + come + ')' + (q > 1 ? ', ' + Prices.eur(Prices.r2(v.eur * q)) + ' per ' + q + ' copie.' : '.');
  }
  // Quotazione nella schermata di conferma: si aggiorna quando cambiano carta, variante o edizione
  async function quotazioneConferma() {
    const box = $('conferma-quotazione');
    if (!corrente || !corrente.card) { box.replaceChildren(); return; }
    const card = corrente.card, variante = $('f-variante').value;
    const edizione = $('riga-edizione').hidden ? '' : $('f-edizione').value;
    corrente.prezzi = null;
    if (!variante) { box.replaceChildren(el('p', { class: 'quotazione-stato', text: 'Scegli la variante per vedere la quotazione.' })); return; }
    box.replaceChildren(el('p', { class: 'quotazione-stato', text: 'Cerco la quotazione' }));
    try {
      const json = await scaricaPrezzi(card.id);
      if (!corrente || corrente.card !== card || $('f-variante').value !== variante) return; // nel frattempo è cambiata la scelta
      corrente.prezzi = Prices.extract(json, variante, edizione);
      box.replaceChildren(bloccoQuotazione(corrente.prezzi, $('f-condizione').value));
    } catch (e) {
      if (corrente && corrente.card === card) box.replaceChildren(el('p', { class: 'quotazione-stato', text: messaggioPrezzi(e) + ' Puoi aggiungere la carta lo stesso e aggiornare la quotazione dopo.' }));
    }
  }
  // Scarica e salva la quotazione di una carta già in collezione
  async function aggiornaPrezziDi(item, forza) {
    const json = await scaricaPrezzi(item.cardId, forza);
    item.prices = Prices.extract(json, item.variant, item.edition);
    const attuale = await Store.get(item.id);
    if (!attuale) return null; // tolta nel frattempo
    attuale.prices = item.prices;
    await Store.put(attuale);
    return item.prices;
  }

  // ---------- menu a tendina ----------
  function riempi(select, voci, valore, segnaposto) {
    select.replaceChildren();
    if (segnaposto) select.appendChild(el('option', { value: '', text: segnaposto }));
    for (const [v, t] of voci) select.appendChild(el('option', { value: v, text: t }));
    select.value = valore != null && voci.some((x) => x[0] === valore) ? valore : (segnaposto ? '' : voci[0][0]);
  }
  function vociVariante(card) {
    const v = card.variants.filter((x) => x !== '1ed');
    const lista = v.length ? v : ['normal', 'holo', 'reverse'];
    return lista.map((x) => [x, VARIANTI[x] || x]);
  }
  const vociQuantita = () => Array.from({ length: 99 }, (_, i) => [String(i + 1), String(i + 1)]);

  // ---------- riconoscimento ----------
  async function elabora(file) {
    if (!file) return;
    if (!IX) { avviso('Sto ancora caricando l\'elenco delle carte. Riprova tra un momento.', true); return; }
    const url = URL.createObjectURL(file);
    $('lettura-foto').src = url;
    $('lettura-stato').textContent = 'Preparo la foto';
    mostra('lettura');
    try {
      const img = await fileToImageData(file);
      if (OcrEngine.state.phase !== 'pronto') $('lettura-stato').textContent = 'Scarico il lettore (solo la prima volta)';
      await OcrEngine.load();
      const r = await Recog.recognize(img, OcrEngine.read, IX, { onProgress: (t) => { $('lettura-stato').textContent = t; } });
      const blob = await imageToBlob(r.card, 900);
      apriConferma({ result: r, photoBlob: blob, card: r.list.length ? r.list[0].card : null });
    } catch (e) {
      console.error(e);
      avviso('Non sono riuscito a leggere la foto: ' + (e && e.message ? e.message : e), true);
      mostra('scansiona');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function apriConferma(stato) {
    if (corrente && corrente.photoUrl) URL.revokeObjectURL(corrente.photoUrl);
    corrente = stato;
    corrente.photoUrl = stato.photoBlob ? URL.createObjectURL(stato.photoBlob) : '';
    $('conferma-foto').src = corrente.photoUrl;
    $('confronto').hidden = false;
    $('conferma-foto').parentElement.hidden = !stato.photoBlob;
    const r = stato.result;
    if (!stato.card) {
      // nessuna carta trovata: si passa alla ricerca a mano tenendo la foto
      $('conferma-titolo').textContent = 'Non ho riconosciuto la carta';
      $('scheda').replaceChildren(el('p', { class: 'scheda-riga', text: 'Il nome o il numero non si leggono abbastanza bene. Puoi cercarla a mano: la foto resta allegata.' }));
      $('conferma-ufficiale').replaceChildren(el('div', { class: 'segnaposto', text: 'Nessuna carta trovata' }));
      $('candidati').replaceChildren();
      $('modulo').hidden = true;
      $('conferma-quotazione').replaceChildren();
      mostra('conferma');
      return;
    }
    $('modulo').hidden = false;
    $('conferma-titolo').textContent = r ? (r.sure ? 'È questa la tua carta?' : 'Controlla: non sono sicuro') : 'Completa i dati della carta';
    disegnaScheda();
    disegnaCandidati();
    mostra('conferma');
  }

  function linguaIniziale(card) {
    const r = corrente.result;
    const voce = r && r.list.find((x) => x.card === card);
    return (r && r.lang) || (voce && voce.lang && card.names[voce.lang] && voce.lang !== 'en' ? voce.lang : null) || prefs.lingua || 'it';
  }

  function disegnaScheda() {
    const card = corrente.card, r = corrente.result;
    const lang = corrente.lingua || linguaIniziale(card);
    corrente.lingua = lang;
    $('conferma-ufficiale').replaceChildren(immagineUfficiale(card, lang, 'high'));
    const voce = r && r.list.find((x) => x.card === card);
    const prove = voce ? el('p', { class: 'scheda-prove' + (r.sure && voce === r.list[0] ? '' : ' incerta'), text: 'Riconosciuta da: ' + voce.why.join(', ') }) : null;
    $('scheda').replaceChildren(...[
      el('p', { class: 'scheda-nome', text: Match.displayName(card, lang) }),
      el('p', { class: 'scheda-riga' }, [
        el('span', { class: 'scheda-numero', text: card.localId + (card.set.official ? '/' + card.set.official : '') }),
        document.createTextNode('  ' + Match.setName(card.set, 'it') + (card.rarity && card.rarity !== 'None' ? ', ' + card.rarity : ''))
      ]),
      prove
    ].filter(Boolean));
    riempi($('f-lingua'), LINGUE, lang);
    const vv = vociVariante(card);
    riempi($('f-variante'), vv, vv.length === 1 ? vv[0][0] : null, vv.length === 1 ? null : 'Scegli la variante');
    $('riga-edizione').hidden = card.variants.indexOf('1ed') < 0;
    $('f-edizione').value = 'illimitata';
    riempi($('f-condizione'), CONDIZIONI, prefs.condizione || 'NM');
    riempi($('f-quantita'), vociQuantita(), '1');
    quotazioneConferma();
  }

  function rigaCandidato(card, lang, scelto, onClick, extra) {
    const mini = el('div', { class: 'miniatura' }, [immagineUfficiale(card, lang, 'low')]);
    return el('button', { type: 'button', class: 'candidato', 'aria-pressed': scelto ? 'true' : 'false', onclick: onClick }, [
      mini,
      el('div', null, [
        el('strong', { text: Match.displayName(card, lang) }),
        el('span', { text: card.localId + (card.set.official ? '/' + card.set.official : '') + '  ' + Match.setName(card.set, 'it') + (extra ? '  ' + extra : '') })
      ])
    ]);
  }

  function disegnaCandidati() {
    const r = corrente.result, box = $('candidati');
    box.replaceChildren();
    if (!r || r.list.length < 2) return;
    // se sono sicuro mostro le alternative solo su richiesta
    const lista = r.list.slice(0, 6);
    const titolo = el('p', { text: r.sure ? 'Altre carte simili' : 'Quale di queste è la tua?' });
    const righe = lista.map((x) => rigaCandidato(x.card, corrente.lingua, x.card === corrente.card, () => {
      corrente.card = x.card; corrente.lingua = null; disegnaScheda(); disegnaCandidati();
    }));
    if (r.sure) {
      const apri = el('button', { type: 'button', class: 'pulsante pulsante-testo', text: 'Mostra carte simili', onclick: () => { box.replaceChildren(titolo, ...righe); } });
      box.appendChild(apri);
    } else {
      box.replaceChildren(titolo, ...righe);
    }
  }

  async function salvaCarta(ev) {
    ev.preventDefault();
    if (!corrente || !corrente.card) return;
    const c = corrente.card, lang = $('f-lingua').value;
    const voce = corrente.result && corrente.result.list.find((x) => x.card === c);
    const item = {
      cardId: c.id, setId: c.set.id, localId: c.localId,
      name: Match.displayName(c, lang), nameEn: c.names.en || '',
      setName: Match.setName(c.set, 'it'), setTotal: c.set.official || null, rarity: c.rarity || '',
      lang, variant: $('f-variante').value,
      edition: $('riga-edizione').hidden ? '' : $('f-edizione').value,
      condition: $('f-condizione').value, qty: parseInt($('f-quantita').value, 10) || 1,
      photo: corrente.photoBlob || null, addedAt: new Date().toISOString(),
      recog: corrente.result ? { sure: !!(corrente.result.sure && voce === corrente.result.list[0]), why: voce ? voce.why : ['scelta a mano'] } : { sure: false, why: ['scelta a mano'] },
      prices: corrente.prezzi || null, manualPrice: null
    };
    try {
      item.id = await Store.add(item);
    } catch (e) {
      console.error(e);
      avviso('Non sono riuscito a salvare la carta sul telefono: ' + (e && e.message ? e.message : e), true);
      return;
    }
    prefs.lingua = lang; prefs.condizione = item.condition; salvaPrefs();
    if (corrente.photoUrl) URL.revokeObjectURL(corrente.photoUrl);
    corrente = null;
    await aggiornaConto();
    avviso('Aggiunta alla collezione: ' + item.name);
    // se la quotazione non era ancora arrivata la recupero in sottofondo
    if (!item.prices) aggiornaPrezziDi(item, false).then(aggiornaConto).catch(() => {});
    mostra('scansiona');
  }

  // ---------- ricerca a mano ----------
  function apriRicerca(ritorno) {
    ritornoRicerca = ritorno;
    const sel = $('r-espansione');
    if (sel.options.length <= 1) {
      const sets = IX.sets.filter((s) => s.count > 0).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      for (const s of sets) {
        sel.appendChild(el('option', { value: s.id, text: Match.setName(s, 'it') + (s.abbr[0] ? ' (' + s.abbr[0] + ')' : '') + (s.date ? ', ' + s.date.slice(0, 4) : '') }));
      }
    }
    $('r-testo').value = ''; $('r-risultati').replaceChildren();
    mostra('ricerca');
  }
  function scegliDaRicerca(card) {
    apriConferma({ result: null, photoBlob: corrente ? corrente.photoBlob : null, card });
  }
  function ricercaEspansione() {
    const id = $('r-espansione').value, num = $('r-numero');
    num.replaceChildren(el('option', { value: '', text: id ? 'Scegli il numero' : 'Scegli prima l\'espansione' }));
    num.disabled = !id;
    if (!id) return;
    const cards = IX.cards.filter((c) => c.set.id === id).sort((a, b) => a.localId.localeCompare(b.localId, 'it', { numeric: true }));
    for (const c of cards) num.appendChild(el('option', { value: String(c.i), text: c.localId + '  ' + Match.displayName(c, prefs.lingua || 'it') }));
  }
  function ricercaTesto() {
    const q = $('r-testo').value.trim(), box = $('r-risultati');
    box.replaceChildren();
    if (q.length < 2) return;
    const res = Match.search(IX, q, 30);
    if (!res.length) { box.appendChild(el('p', { text: 'Nessuna carta con questo nome o numero.' })); return; }
    for (const c of res) box.appendChild(rigaCandidato(c, prefs.lingua || 'it', false, () => scegliDaRicerca(c)));
  }

  // ---------- collezione ----------
  const urlFoto = new Map();
  function fotoDi(item) {
    if (!item.photo) return '';
    if (!urlFoto.has(item.id)) urlFoto.set(item.id, URL.createObjectURL(item.photo));
    return urlFoto.get(item.id);
  }
  // Totali della collezione: valore e fascia (bassa e alta), ciascuno per quantità
  function totali(items) {
    let carte = 0, valore = 0, basso = 0, alto = 0, senza = 0, aMano = 0, incerte = 0;
    for (const it of items) {
      const q = it.qty || 1, v = Prices.value(it);
      carte += q;
      if (v.eur === null) { senza += q; continue; }
      valore += v.eur * q; basso += v.basso * q; alto += v.alto * q;
      if (v.fonte === 'manuale') aMano += q;
      else if (v.affid === 'bassa') incerte += q;
    }
    return { carte, valore: Prices.r2(valore), basso: Prices.r2(basso), alto: Prices.r2(alto), senza, aMano, incerte };
  }
  async function aggiornaConto() {
    const items = await Store.all();
    const t = totali(items);
    $('conto').textContent = t.carte === 0 ? '' : t.carte === 1 ? '1 carta' : t.carte + ' carte';
    $('conto-valore').textContent = t.carte && t.senza < t.carte ? Prices.eur(t.valore) : '';
    // punto di oggi dell'andamento, solo se c'è almeno una carta con un valore
    if (t.carte && t.senza < t.carte) {
      const nuova = Storico.registra(storico, { d: Storico.giorno(), v: t.valore, b: t.basso, a: t.alto, n: t.carte });
      if (nuova !== storico) { storico = nuova; salvaStorico(); }
    }
    return items;
  }

  const SIGLA_VARIANTE = { normal: 'Normale', holo: 'Holo', reverse: 'Reverse', lenticular: 'Lenticolare', metal: 'Metallo' };
  function ordina(items, criterio) {
    const tot = (it) => { const v = Prices.value(it); return v.eur === null ? null : v.eur * (it.qty || 1); };
    const perValore = (dir) => (a, b) => {
      const x = tot(a), y = tot(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;   // le carte senza quotazione vanno sempre in fondo
      if (y === null) return -1;
      return dir * (x - y);
    };
    const per = {
      recente: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
      nome: (a, b) => a.name.localeCompare(b.name, 'it') || String(a.localId).localeCompare(String(b.localId), 'it', { numeric: true }),
      espansione: (a, b) => (a.setName || '').localeCompare(b.setName || '', 'it') || String(a.localId).localeCompare(String(b.localId), 'it', { numeric: true }),
      'valore-alto': perValore(-1),
      'valore-basso': perValore(1)
    };
    return items.slice().sort(per[criterio] || per.recente);
  }

  // Sotto ogni carta della galleria: il valore usato e la fascia
  function prezziTasca(it, v) {
    if (v.eur === null) return el('span', { class: 'tasca-prezzo assente', text: 'senza quotazione' });
    const riga = (nome, valore, forte) => el('span', { class: 'tasca-riga' + (forte ? ' forte' : '') }, [el('span', { text: nome }), el('span', { text: valore })]);
    if (v.fonte === 'manuale') return el('span', { class: 'tasca-prezzi' }, [riga('A mano', Prices.eur(v.eur), true)]);
    return el('span', { class: 'tasca-prezzi' }, [
      riga('Stima', Prices.eur(v.eur), true),
      riga('Da', Prices.eur(v.basso)),
      riga('A', Prices.eur(v.alto))
    ]);
  }

  function disegnaGalleria(items) {
    const g = $('griglia');
    g.replaceChildren();
    for (const it of items) {
      // nella collezione si vede l'immagine ufficiale; la foto scattata fa da ripiego
      // (carta non più in elenco, immagine mancante, telefono senza rete) e resta nel dettaglio
      const foto = fotoDi(it);
      const card = IX ? IX.cards.find((c) => c.id === it.cardId) : null;
      const conFoto = () => foto ? el('img', { src: foto, alt: '' }) : null;
      const img = card ? immagineUfficiale(card, it.lang, 'low', conFoto) : (conFoto() || el('div', { class: 'segnaposto', text: it.name }));
      const v = Prices.value(it);
      g.appendChild(el('button', { type: 'button', class: 'tasca', 'aria-label': it.name + ', apri i dettagli', onclick: () => apriDettaglio(it.id) }, [
        img,
        el('span', { class: 'tasca-nome', text: it.name }),
        el('span', { class: 'tasca-info', text: it.localId + (it.setTotal ? '/' + it.setTotal : '') + (it.qty > 1 ? '  ×' + it.qty : '') }),
        prezziTasca(it, v)
      ]));
    }
  }

  function disegnaTabella(items, t) {
    const tab = $('tabella');
    const th = (testo, cls, criteri) => {
      const c = el('th', { scope: 'col', class: cls || '' });
      if (!criteri) { c.textContent = testo; return c; }
      // intestazioni ordinabili: un tocco ordina, un secondo tocco inverte dove ha senso
      const attivo = criteri.indexOf(prefs.ordine) >= 0;
      if (attivo) c.setAttribute('aria-sort', prefs.ordine === 'valore-alto' ? 'descending' : 'ascending');
      c.appendChild(el('button', { type: 'button', text: testo, onclick: () => {
        const i = criteri.indexOf(prefs.ordine);
        prefs.ordine = criteri[(i + 1) % criteri.length]; salvaPrefs(); disegnaCollezione();
      } }));
      return c;
    };
    const testa = el('thead', null, [el('tr', null, [
      th('Carta', '', ['nome']), th('Valore', '', ['valore-alto', 'valore-basso']), th('Q.tà'),
      th('A carta'), th('Da'), th('A'), th('Affidabilità', 'testo'), th('Variante', 'testo'), th('Lingua', 'testo'), th('Cond.', 'testo')
    ])]);
    const corpo = el('tbody');
    for (const it of items) {
      const pr = it.prices, v = Prices.value(it), q = it.qty || 1;
      const num = (testo, vuoto) => el('td', { class: vuoto ? 'assente' : '', text: testo });
      const valore = el('td', { class: v.eur === null ? 'assente' : 't-valore' });
      valore.appendChild(document.createTextNode(v.eur === null ? 'n.d.' : Prices.eur(Prices.r2(v.eur * q))));
      if (v.fonte === 'manuale') valore.appendChild(el('span', { class: 't-sotto', text: 'prezzo a mano' }));
      corpo.appendChild(el('tr', { onclick: () => apriDettaglio(it.id) }, [
        el('td', null, [
          el('button', { type: 'button', class: 't-nome', text: it.name, 'aria-label': it.name + ', apri i dettagli' }),
          el('span', { class: 't-sotto', text: it.localId + (it.setTotal ? '/' + it.setTotal : '') + ' ' + (it.setName || '') })
        ]),
        valore,
        el('td', { text: String(q) }),
        num(Prices.eur(v.eur), v.eur === null),
        num(Prices.eur(v.basso), v.eur === null),
        num(Prices.eur(v.alto), v.eur === null),
        el('td', { class: 'testo' + (v.fonte === 'stima' ? '' : ' assente'), text: v.fonte === 'stima' ? v.affid : v.fonte === 'manuale' ? 'a mano' : 'n.d.' }),
        el('td', { class: 'testo', text: (SIGLA_VARIANTE[it.variant] || it.variant || '') + (it.edition === 'prima' ? ', 1ª ed.' : '') }),
        el('td', { class: 'testo', text: (it.lang || '').toUpperCase() }),
        el('td', { class: 'testo', text: it.condition || '' })
      ]));
    }
    const piede = el('tfoot', null, [el('tr', null, [
      el('td', { text: 'Totale' }), el('td', { class: 't-valore', text: Prices.eur(t.valore) }), el('td', { text: String(t.carte) }),
      el('td'), el('td', { text: Prices.eur(t.basso) }), el('td', { text: Prices.eur(t.alto) }), el('td'), el('td'), el('td'), el('td')
    ])]);
    tab.replaceChildren(testa, corpo, piede);
  }

  async function disegnaCollezione() {
    const tutti = await aggiornaConto();
    const t = totali(tutti);
    const vuota = tutti.length === 0;
    $('collezione-vuota').hidden = !vuota;
    $('strumenti').hidden = vuota;
    $('riepilogo').hidden = vuota;
    const tabella = prefs.vista === 'tabella';
    $('griglia').hidden = vuota || tabella;
    $('tabella-box').hidden = vuota || !tabella;
    if (vuota) { $('griglia').replaceChildren(); $('tabella').replaceChildren(); return; }
    $('vista-galleria').setAttribute('aria-pressed', tabella ? 'false' : 'true');
    $('vista-tabella').setAttribute('aria-pressed', tabella ? 'true' : 'false');
    $('ordine').value = prefs.ordine || 'recente';
    // riepilogo
    $('totale').textContent = Prices.eur(t.valore);
    const note = [(t.carte === 1 ? '1 carta' : t.carte + ' carte') + '.'];
    if (t.senza < t.carte) note.push('Fascia da ' + Prices.eur(t.basso) + ' a ' + Prices.eur(t.alto) + '.');
    if (t.aMano) note.push(t.aMano === 1 ? '1 carta ha il prezzo corretto a mano.' : t.aMano + ' carte hanno il prezzo corretto a mano.');
    if (t.incerte) note.push(t.incerte === 1 ? '1 carta ha una stima poco affidabile.' : t.incerte + ' carte hanno una stima poco affidabile.');
    if (t.senza) note.push((t.senza === 1 ? '1 carta è senza quotazione e non è contata' : t.senza + ' carte sono senza quotazione e non sono contate') + '.');
    $('totale-nota').textContent = note.join(' ');
    disegnaRegole();
    disegnaAndamento();
    const items = ordina(tutti, prefs.ordine || 'recente');
    if (tabella) disegnaTabella(items, t); else disegnaGalleria(items);
  }

  // ---------- esporta ----------
  let excelPromise = null;
  function caricaExcel() {
    // la libreria per i file Excel si scarica solo quando serve
    if (root_ExcelJS()) return Promise.resolve(root_ExcelJS());
    if (!excelPromise) {
      excelPromise = new Promise((res, rej) => {
        const sc = document.createElement('script');
        sc.src = 'vendor/exceljs/exceljs.min.js';
        sc.onload = () => (root_ExcelJS() ? res(root_ExcelJS()) : rej(new Error('libreria Excel non valida')));
        sc.onerror = () => { excelPromise = null; rej(new Error(navigator.onLine ? 'libreria Excel non scaricata' : 'serve la rete per scaricare la libreria Excel la prima volta')); };
        document.head.appendChild(sc);
      });
    }
    return excelPromise;
  }
  function root_ExcelJS() { return window.ExcelJS || null; }
  const oggi = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()); };
  // Dentro l'app Android i file non si scaricano come nel browser: passano al telefono a pezzi
  const NATIVO = !!(window.AndroidApp && window.AndroidApp.inizia);
  async function versoAndroid(blob, nome, modo) {
    const id = window.AndroidApp.inizia(nome);
    if (!id) throw new Error('il telefono non ha accettato il file');
    const dati = new Uint8Array(await blob.arrayBuffer());
    const PASSO = 384 * 1024;
    for (let o = 0; o < dati.length; o += PASSO) {
      const pezzo = dati.subarray(o, o + PASSO);
      let bin = '';
      for (let i = 0; i < pezzo.length; i += 0x8000) bin += String.fromCharCode.apply(null, pezzo.subarray(i, i + 0x8000));
      if (!window.AndroidApp.aggiungi(id, btoa(bin))) throw new Error('scrittura del file non riuscita');
    }
    const esito = window.AndroidApp.concludi(id, blob.type || 'application/octet-stream', modo);
    if (esito !== 'ok') throw new Error(esito);
  }
  async function scarica(blob, nome) {
    if (NATIVO) return versoAndroid(blob, nome, 'salva');
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: nome });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function statoEsporta(testo, errore) { const e = $('esporta-stato'); e.textContent = testo; e.className = 'esporta-stato' + (errore ? ' errore' : ''); }
  async function disegnaEsporta() {
    const items = await aggiornaConto(), t = totali(items);
    const vuota = items.length === 0;
    $('esporta-riepilogo').textContent = vuota ? 'La collezione è vuota: non c\'è ancora niente da esportare.'
      : (t.carte === 1 ? '1 carta' : t.carte + ' carte') + ', valore ' + Prices.eur(t.valore) + (t.senza ? ', ' + t.senza + ' senza quotazione' : '') + '.';
    for (const id of ['esporta-excel', 'condividi-excel', 'salva-copia']) $(id).disabled = vuota;
    // la condivisione di file esiste solo su alcuni telefoni e browser
    let puo = false;
    try { puo = !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })] })); } catch (e) { puo = false; }
    $('condividi-excel').hidden = !(puo || NATIVO);
    statoEsporta('');
  }
  async function creaExcel() {
    const items = ordina(await Store.all(), prefs.ordine || 'recente');
    if (!items.length) throw new Error('la collezione è vuota');
    const ExcelJS = await caricaExcel();
    const r = await Esporta.toXlsxBlob(items, ExcelJS);
    return { blob: r.blob, totali: r.totali, nome: 'raccoglitore-' + oggi() + '.xlsx' };
  }
  async function esportaExcel(condividi) {
    statoEsporta('Preparo il file Excel');
    try {
      const f = await creaExcel();
      if (condividi && NATIVO) {
        await versoAndroid(f.blob, f.nome, 'condividi');
        statoEsporta('File Excel pronto da condividere: ' + f.nome);
      } else if (condividi) {
        try {
          await navigator.share({ files: [new File([f.blob], f.nome, { type: f.blob.type })], title: 'Raccoglitore' });
          statoEsporta('File Excel condiviso: ' + f.nome);
        } catch (e) {
          if (e && e.name === 'AbortError') { statoEsporta(''); return; }
          throw e;
        }
      } else {
        await scarica(f.blob, f.nome);
        statoEsporta('File Excel scaricato: ' + f.nome + ' (' + f.totali.righe + ' righe, valore ' + Prices.eur(f.totali.valore) + '). Lo trovi tra i download del telefono.');
      }
    } catch (e) {
      console.error(e);
      statoEsporta('File Excel non creato: ' + (e && e.message ? e.message : e) + '.', true);
    }
  }
  async function salvaCopia() {
    statoEsporta('Preparo la copia dei dati');
    try {
      const items = await Store.all();
      const blob = await Esporta.toBackupBlob(items, storico);
      await scarica(blob, 'raccoglitore-copia-' + oggi() + '.json');
      statoEsporta('Copia dei dati scaricata: ' + items.length + (items.length === 1 ? ' carta' : ' carte diverse') + ', ' + (blob.size / 1048576).toFixed(1).replace('.', ',') + ' MB. Conservala fuori dal telefono.');
    } catch (e) {
      console.error(e);
      statoEsporta('Copia dei dati non creata: ' + (e && e.message ? e.message : e) + '.', true);
    }
  }
  async function ripristinaCopia(file) {
    if (!file) return;
    statoEsporta('Leggo la copia dei dati');
    try {
      const r = await Esporta.readBackup(file, await Store.all());
      for (const it of r.nuove) await Store.add(it);
      // prima i giorni della copia, poi il punto di oggi ricalcolato
      const u = Storico.unisci(storico, r.storico); storico = u.lista; salvaStorico();
      await disegnaEsporta();
      const parti = [r.nuove.length === 1 ? '1 carta aggiunta' : r.nuove.length + ' carte aggiunte'];
      if (r.doppie) parti.push(r.doppie + ' già presenti e lasciate come sono');
      if (r.scartate) parti.push(r.scartate + ' scartate perché incomplete');
      statoEsporta('Ripristino completato: ' + parti.join(', ') + '.');
    } catch (e) {
      console.error(e);
      statoEsporta('Ripristino non riuscito: ' + (e && e.message ? e.message : e) + '.', true);
    }
  }

  let inDettaglio = null;
  async function apriDettaglio(id) {
    const it = await Store.get(id);
    if (!it) return;
    inDettaglio = it;
    const card = IX.cards.find((c) => c.id === it.cardId);
    // senza foto scattata si mostra l'immagine ufficiale; se manca anche quella, niente riquadro rotto
    const dFoto = $('d-foto');
    dFoto.style.visibility = '';
    dFoto.onerror = () => { dFoto.style.visibility = 'hidden'; };
    const srcFoto = fotoDi(it) || (card ? Match.imageUrl(card, card.langs.indexOf(it.lang) >= 0 ? it.lang : 'en', 'low') : '');
    if (srcFoto) dFoto.src = srcFoto; else { dFoto.removeAttribute('src'); dFoto.style.visibility = 'hidden'; }
    $('d-nome').textContent = it.name;
    $('d-info').textContent = it.localId + (it.setTotal ? '/' + it.setTotal : '') + '  ' + it.setName + (it.rarity && it.rarity !== 'None' ? ', ' + it.rarity : '');
    riempi($('d-lingua'), LINGUE, it.lang);
    const vv = card ? vociVariante(card) : Object.keys(VARIANTI).map((k) => [k, VARIANTI[k]]);
    if (!vv.some((x) => x[0] === it.variant) && it.variant) vv.push([it.variant, VARIANTI[it.variant] || it.variant]);
    riempi($('d-variante'), vv, it.variant);
    riempi($('d-condizione'), CONDIZIONI, it.condition);
    riempi($('d-quantita'), vociQuantita(), String(it.qty || 1));
    $('d-prezzo').value = typeof it.manualPrice === 'number' ? String(it.manualPrice).replace('.', ',') : '';
    disegnaQuotazioneDettaglio();
    $('dettaglio').showModal();
  }
  function disegnaQuotazioneDettaglio(stato) {
    const it = inDettaglio;
    if (!it) return;
    $('d-quotazione').replaceChildren(stato ? el('p', { class: 'quotazione-stato', text: stato }) : it.prices ? bloccoQuotazione(it.prices, $('d-condizione').value) : el('p', { class: 'quotazione-stato', text: 'Quotazione non ancora scaricata.' }));
    $('d-valore').textContent = testoValore(Object.assign({}, it, { condition: $('d-condizione').value, manualPrice: leggiPrezzoManuale(), qty: parseInt($('d-quantita').value, 10) || 1 }));
  }
  function leggiPrezzoManuale() {
    const t = $('d-prezzo').value.trim().replace(',', '.');
    if (t === '') return null;
    const n = Number(t);
    return isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }
  async function aggiornaDettaglio() {
    const it = inDettaglio;
    if (!it) return;
    // la quotazione segue la variante scelta ora nel menu; se è diversa da quella salvata
    // resta provvisoria finché non si salvano le modifiche
    const variante = $('d-variante').value;
    disegnaQuotazioneDettaglio('Cerco la quotazione');
    try {
      const json = await scaricaPrezzi(it.cardId, true);
      if (inDettaglio !== it) return;
      it.prices = Prices.extract(json, variante, it.edition);
      if (variante === it.variant) {
        const attuale = await Store.get(it.id);
        if (attuale) { attuale.prices = it.prices; await Store.put(attuale); }
      }
      if (inDettaglio === it) disegnaQuotazioneDettaglio();
    } catch (e) {
      if (inDettaglio === it) disegnaQuotazioneDettaglio(messaggioPrezzi(e));
    }
  }
  // ---------- andamento nel tempo ----------
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attr, kids) => { const n = document.createElementNS(SVGNS, tag); for (const k of Object.keys(attr || {})) n.setAttribute(k, attr[k]); for (const c of kids || []) n.appendChild(c); return n; };
  const dataBreve = (d) => { const x = new Date(d + 'T00:00:00'); return x.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: '2-digit' }); };
  function disegnaAndamento() {
    const box = $('andamento'), giorni = prefs.periodo === undefined ? 0 : prefs.periodo;
    for (const b of document.querySelectorAll('#andamento-periodo button')) b.setAttribute('aria-pressed', String(Number(b.dataset.giorni) === giorni));
    const punti = Storico.periodo(storico, giorni);
    const grafico = $('andamento-grafico'), lettura = $('andamento-lettura'), dati = $('andamento-dati');
    box.hidden = storico.length === 0;
    if (!storico.length) return;
    $('andamento-periodo').hidden = storico.length < 2;
    if (punti.length < 2) {
      grafico.replaceChildren(); dati.hidden = true;
      lettura.textContent = 'Primo valore registrato il ' + dataBreve(storico[0].d) + ': ' + Prices.eur(storico[0].v) + '. Il grafico compare dal secondo giorno in cui apri l\'app.';
      return;
    }
    const primo = punti[0], ultimo = punti[punti.length - 1];
    const riepilogo = (p) => dataBreve(p.d) + ': ' + Prices.eur(p.v) + ', fascia ' + Prices.eur(p.b) + ' – ' + Prices.eur(p.a) + ', ' + (p.n === 1 ? '1 carta' : p.n + ' carte');
    const diff = Prices.r2(ultimo.v - primo.v);
    const variazione = (diff > 0 ? 'Salita di ' : diff < 0 ? 'Discesa di ' : 'Nessuna variazione: ') + (diff === 0 ? '' : Prices.eur(Math.abs(diff)) + (primo.v > 0 ? ' (' + (diff > 0 ? '+' : '−') + Math.abs(Math.round(diff / primo.v * 1000) / 10).toLocaleString('it-IT') + '%)' : '')) + ' dal ' + dataBreve(primo.d) + (ultimo.n !== primo.n ? ', con ' + (primo.n === 1 ? '1 carta' : primo.n + ' carte') + ' allora e ' + ultimo.n + ' oggi.' : '.');
    lettura.textContent = variazione;
    // scala: il tempo in orizzontale, gli euro in verticale (non parte da zero: conta la variazione)
    const W = 320, H = 150, L = 6, R = 6, T = 12, B = 22;
    const t0 = Date.parse(primo.d), t1 = Date.parse(ultimo.d);
    let lo = Math.min.apply(null, punti.map((p) => p.b)), hi = Math.max.apply(null, punti.map((p) => p.a));
    if (hi - lo < 0.01) { lo = Math.max(0, lo - 1); hi = hi + 1; }
    const m = (hi - lo) * 0.08; lo = Math.max(0, lo - m); hi += m;
    const X = (p) => L + (Date.parse(p.d) - t0) / (t1 - t0) * (W - L - R);
    const Y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
    const pt = (x, y) => x.toFixed(1) + ',' + y.toFixed(1);
    const fascia = punti.map((p) => pt(X(p), Y(p.a))).concat(punti.slice().reverse().map((p) => pt(X(p), Y(p.b)))).join(' ');
    const linea = punti.map((p) => pt(X(p), Y(p.v))).join(' ');
    const cursore = svg('line', { class: 'g-cursore', y1: T, y2: H - B, x1: 0, x2: 0, visibility: 'hidden' });
    const punto = svg('circle', { class: 'g-punto', r: 4.5, cx: X(ultimo), cy: Y(ultimo.v) });
    const testo = (x, y, t, anchor, cls) => { const n = svg('text', { x, y, 'text-anchor': anchor, class: cls || 'g-testo' }); n.textContent = t; return n; };
    const g = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Andamento del valore della collezione. ' + variazione }, [
      svg('line', { class: 'g-griglia', x1: L, x2: W - R, y1: Y(hi - m), y2: Y(hi - m) }),
      svg('line', { class: 'g-griglia', x1: L, x2: W - R, y1: Y(lo + m), y2: Y(lo + m) }),
      svg('polygon', { class: 'g-fascia', points: fascia }),
      svg('polyline', { class: 'g-linea', points: linea }),
      cursore, punto,
      testo(L, Y(hi - m) - 3, Prices.eur(hi - m), 'start'), testo(L, Y(lo + m) - 3, Prices.eur(lo + m), 'start'),
      testo(L, H - 6, dataBreve(primo.d), 'start'), testo(W - R, H - 6, dataBreve(ultimo.d), 'end')
    ]);
    // toccando o passando sul grafico si legge il giorno più vicino
    const mostra = (ev) => {
      const r = g.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * W;
      let vicino = punti[0];
      for (const p of punti) if (Math.abs(X(p) - x) < Math.abs(X(vicino) - x)) vicino = p;
      cursore.setAttribute('x1', X(vicino)); cursore.setAttribute('x2', X(vicino)); cursore.setAttribute('visibility', 'visible');
      punto.setAttribute('cx', X(vicino)); punto.setAttribute('cy', Y(vicino.v));
      lettura.textContent = riepilogo(vicino);
    };
    const nascondi = () => { cursore.setAttribute('visibility', 'hidden'); punto.setAttribute('cx', X(ultimo)); punto.setAttribute('cy', Y(ultimo.v)); lettura.textContent = variazione; };
    g.addEventListener('pointerdown', mostra); g.addEventListener('pointermove', mostra);
    g.addEventListener('pointerleave', nascondi); g.addEventListener('pointercancel', nascondi);
    grafico.replaceChildren(g);
    // gli stessi dati in tabella, dal più recente
    dati.hidden = false;
    const righe = punti.slice().reverse().map((p) => el('tr', null, [el('td', { class: 'testo', text: dataBreve(p.d) }), el('td', { text: Prices.eur(p.v) }), el('td', { text: Prices.eur(p.b) }), el('td', { text: Prices.eur(p.a) }), el('td', { text: String(p.n) })]));
    $('andamento-tabella').replaceChildren(
      el('thead', null, [el('tr', null, ['Giorno', 'Valore', 'Da', 'A', 'Carte'].map((t, i) => el('th', { scope: 'col', class: i ? '' : 'testo', text: t })))]),
      el('tbody', null, righe));
  }

  // ---------- regole di valutazione ----------
  function applicaRegole() {
    Prices.setConfig({ coeff: prefs.coeff, cambio: prefs.cambio });
    salvaPrefs();
  }
  function disegnaRegole() {
    const cfg = Prices.getConfig(), box = $('regole-coeff');
    if (!box.children.length) {
      for (const [k, nome] of CONDIZIONI) {
        const inp = el('input', { type: 'number', id: 'coeff-' + k, min: '0', max: '150', step: '5', inputmode: 'numeric' });
        inp.addEventListener('change', () => {
          const n = Number(inp.value);
          if (inp.value.trim() === '' || !isFinite(n) || n < 0 || n > 150) { inp.value = String(Math.round(Prices.getConfig().coeff[k] * 100)); return; }
          prefs.coeff = Object.assign({}, Prices.getConfig().coeff, { [k]: Math.round(n) / 100 });
          applicaRegole(); disegnaCollezione();
        });
        box.appendChild(el('label', { class: 'regola' }, [el('span', { text: nome }), el('span', { class: 'regola-campo' }, [inp, el('span', { text: '%' })])]));
      }
    }
    for (const [k] of CONDIZIONI) { const inp = $('coeff-' + k); if (document.activeElement !== inp) inp.value = String(Math.round(cfg.coeff[k] * 100)); }
    const c = cfg.cambio, campo = $('regole-cambio');
    if (document.activeElement !== campo) campo.value = c ? String(c.tasso).replace('.', ',') : '';
    $('regole-cambio-nota').textContent = !c ? 'Cambio non ancora disponibile: il prezzo TCGplayer non entra nella fascia. Si scarica da solo quando c\'è rete, oppure scrivilo qui.'
      : c.manuale ? 'Impostato a mano. Svuota il campo per tornare al cambio scaricato in automatico.'
      : 'Scaricato da Frankfurter' + (c.data ? ', dato del ' + Prices.day(c.data) : '') + '. Scrivi un valore per fissarlo a mano.';
  }
  // Scarica il cambio dollaro-euro, al massimo una volta al giorno; non tocca un cambio messo a mano
  async function aggiornaCambio(forza) {
    const c = prefs.cambio;
    if (c && c.manuale) return;
    const oggiIso = new Date().toISOString().slice(0, 10);
    if (!forza && c && c.scaricato === oggiIso) return;
    try {
      const nuovo = await Prices.fetchRate();
      nuovo.scaricato = oggiIso;
      prefs.cambio = nuovo; applicaRegole();
      await aggiornaConto();
      if (!$('vista-collezione').hidden && !aggiornamentoInCorso) disegnaCollezione();
    } catch (e) { console.warn('Cambio dollaro-euro non scaricato', e); }
  }
  function cambioAMano() {
    const t = $('regole-cambio').value.trim().replace(',', '.');
    if (t === '') { prefs.cambio = null; applicaRegole(); disegnaCollezione(); aggiornaCambio(true); return; }
    const n = Number(t);
    if (!isFinite(n) || n <= 0.2 || n >= 5) { const c = Prices.getConfig().cambio; $('regole-cambio').value = c ? String(c.tasso).replace('.', ',') : ''; avviso('Cambio non valido: scrivi quanti euro vale un dollaro, per esempio 0,90.', true); return; }
    prefs.cambio = { tasso: n, data: new Date().toISOString().slice(0, 10), manuale: true };
    applicaRegole(); disegnaCollezione();
  }
  function ripristinaRegole() {
    delete prefs.coeff;
    if (prefs.cambio && prefs.cambio.manuale) prefs.cambio = null;
    applicaRegole(); disegnaCollezione(); aggiornaCambio(true);
    avviso('Regole di valutazione riportate ai valori predefiniti');
  }

  let aggiornamentoInCorso = false;
  async function aggiornaTutte() {
    if (aggiornamentoInCorso) return;
    aggiornamentoInCorso = true;
    const b = $('aggiorna-tutte'), stato = $('aggiorna-stato');
    b.disabled = true;
    aggiornaCambio(true);
    const items = await Store.all();
    let fatti = 0, falliti = 0, senza = 0;
    // tre richieste alla volta, per non sovraccaricare la fonte
    const coda = items.slice();
    const lavora = async () => {
      for (;;) {
        const it = coda.shift();
        if (!it) return;
        try { const pr = await aggiornaPrezziDi(it, true); if (pr && !pr.eur && !pr.usd) senza++; }
        catch (e) { falliti++; }
        fatti++;
        stato.textContent = 'Aggiorno le quotazioni: ' + fatti + ' di ' + items.length;
      }
    };
    await Promise.all([lavora(), lavora(), lavora()]);
    aggiornamentoInCorso = false; b.disabled = false;
    await disegnaCollezione();
    stato.textContent = falliti === items.length && items.length ? (navigator.onLine ? 'Nessuna quotazione scaricata: la fonte dei prezzi non risponde.' : 'Nessuna quotazione scaricata: il telefono è senza rete.')
      : 'Quotazioni aggiornate: ' + (items.length - falliti) + ' di ' + items.length + (falliti ? ', ' + falliti + ' non riuscite' : '') + (senza ? ', ' + senza + ' senza prezzo nella fonte' : '') + '.';
  }
  async function chiudiDettaglio() {
    const d = $('dettaglio');
    if (d.returnValue === 'salva' && inDettaglio) {
      const it = inDettaglio;
      const card = IX.cards.find((c) => c.id === it.cardId);
      it.lang = $('d-lingua').value;
      if (card) it.name = Match.displayName(card, it.lang);
      const varianteNuova = $('d-variante').value;
      const cambiata = !it.prices || it.prices.variante !== varianteNuova;
      it.variant = varianteNuova;
      it.condition = $('d-condizione').value;
      it.qty = parseInt($('d-quantita').value, 10) || 1;
      it.manualPrice = leggiPrezzoManuale();
      await Store.put(it);
      avviso('Modifiche salvate');
      // variante diversa: la quotazione salvata non vale più, la riallineo
      if (cambiata) { try { await aggiornaPrezziDi(it, false); } catch (e) { /* resta quella vecchia, si può aggiornare a mano */ } }
    }
    d.returnValue = '';
    inDettaglio = null;
    disegnaCollezione();
  }
  async function eliminaCorrente() {
    if (!inDettaglio) return;
    const b = $('d-elimina');
    // conferma in due tocchi, senza finestre del browser
    if (b.dataset.conferma !== '1') {
      b.dataset.conferma = '1'; b.textContent = 'Tocca di nuovo per togliere la carta';
      setTimeout(() => { b.dataset.conferma = ''; b.textContent = 'Togli dalla collezione'; }, 4000);
      return;
    }
    b.dataset.conferma = ''; b.textContent = 'Togli dalla collezione';
    const nome = inDettaglio.name;
    await Store.remove(inDettaglio.id);
    if (urlFoto.has(inDettaglio.id)) { URL.revokeObjectURL(urlFoto.get(inDettaglio.id)); urlFoto.delete(inDettaglio.id); }
    inDettaglio = null;
    $('dettaglio').close('chiudi');
    avviso('Tolta dalla collezione: ' + nome);
  }

  // ---------- avvio ----------
  function statoLettore(s) {
    const box = $('lettore');
    if (s.phase === 'pronto' || s.phase === 'fermo') { box.hidden = true; return; }
    box.hidden = false;
    if (s.phase === 'errore') { $('lettore-testo').textContent = 'Il lettore non si è caricato (' + s.error + '). Controlla la connessione e riapri l\'app.'; return; }
    const mb = (n) => (n / 1048576).toFixed(0);
    $('lettore-testo').textContent = s.phase === 'avvio' ? 'Avvio il lettore delle carte' : 'Scarico il lettore delle carte, solo la prima volta (circa 28 MB in tutto): ' + Math.round(100 * s.loaded / Math.max(1, s.total)) + '%';
    $('lettore-barra').style.width = Math.min(100, Math.round(100 * s.loaded / Math.max(1, s.total))) + '%';
  }

  async function avvio() {
    for (const b of document.querySelectorAll('.navigazione button')) b.addEventListener('click', () => mostra(b.dataset.vista));
    for (const id of ['input-fotocamera', 'input-galleria']) {
      $(id).addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; elabora(f); });
    }
    $('modulo').addEventListener('submit', salvaCarta);
    $('annulla').addEventListener('click', () => { corrente = null; mostra('scansiona'); });
    $('altra-carta').addEventListener('click', () => apriRicerca('conferma'));
    $('apri-ricerca').addEventListener('click', () => { corrente = null; if (IX) apriRicerca('scansiona'); });
    $('r-indietro').addEventListener('click', () => mostra(ritornoRicerca === 'conferma' && corrente ? 'conferma' : 'scansiona'));
    $('r-espansione').addEventListener('change', ricercaEspansione);
    $('r-numero').addEventListener('change', (e) => { const c = IX.cards[parseInt(e.target.value, 10)]; if (c) scegliDaRicerca(c); });
    let t = null;
    $('r-testo').addEventListener('input', () => { clearTimeout(t); t = setTimeout(ricercaTesto, 250); });
    $('modulo-ricerca').addEventListener('submit', (e) => { e.preventDefault(); ricercaTesto(); });
    $('f-lingua').addEventListener('change', (e) => {
      if (!corrente || !corrente.card) return;
      corrente.lingua = e.target.value;
      $('conferma-ufficiale').replaceChildren(immagineUfficiale(corrente.card, corrente.lingua, 'high'));
      document.querySelector('.scheda-nome').textContent = Match.displayName(corrente.card, corrente.lingua);
    });
    $('vai-scansiona').addEventListener('click', () => mostra('scansiona'));
    $('dettaglio').addEventListener('close', chiudiDettaglio);
    $('d-elimina').addEventListener('click', eliminaCorrente);
    $('d-aggiorna').addEventListener('click', aggiornaDettaglio);
    $('aggiorna-tutte').addEventListener('click', aggiornaTutte);
    $('regole-cambio').addEventListener('change', cambioAMano);
    $('regole-ripristina').addEventListener('click', ripristinaRegole);
    for (const b of document.querySelectorAll('#andamento-periodo button')) b.addEventListener('click', () => { prefs.periodo = Number(b.dataset.giorni); salvaPrefs(); disegnaAndamento(); });
    $('esporta-excel').addEventListener('click', () => esportaExcel(false));
    $('condividi-excel').addEventListener('click', () => esportaExcel(true));
    $('salva-copia').addEventListener('click', salvaCopia);
    $('input-copia').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; ripristinaCopia(f); });
    $('vista-galleria').addEventListener('click', () => { prefs.vista = 'galleria'; salvaPrefs(); disegnaCollezione(); });
    $('vista-tabella').addEventListener('click', () => { prefs.vista = 'tabella'; salvaPrefs(); disegnaCollezione(); });
    $('ordine').addEventListener('change', (e) => { prefs.ordine = e.target.value; salvaPrefs(); disegnaCollezione(); });
    for (const id of ['d-prezzo', 'd-quantita', 'd-condizione']) $(id).addEventListener('input', () => disegnaQuotazioneDettaglio());
    $('f-condizione').addEventListener('change', quotazioneConferma);
    $('f-variante').addEventListener('change', quotazioneConferma);
    $('f-edizione').addEventListener('change', quotazioneConferma);
    OcrEngine.onState(statoLettore);

    aggiornaConto().catch((e) => { console.error(e); avviso('La memoria del telefono non è accessibile: le carte non verranno salvate.', true); });
    try {
      const raw = await (await fetch('data/cards.json')).json();
      IX = Match.build(raw);
    } catch (e) {
      console.error(e);
      avviso('Non sono riuscito a caricare l\'elenco delle carte. Controlla la connessione e riapri l\'app.', true);
      return;
    }
    aggiornaCambio(false);
    // il lettore si scarica in sottofondo così la prima foto non deve aspettare
    OcrEngine.load().catch(() => {});
  }

  // memoria per l'uso senza rete (solo su indirizzo sicuro; nell'app Android i file sono già dentro l'app)
  if (!(window.AndroidApp && window.AndroidApp.inizia) && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service worker non registrato', e));
  }

  // Tasto indietro del telefono (app Android): chiude il dettaglio o torna alla schermata di scatto.
  // Restituisce false quando non c'è più niente da chiudere, e allora l'app esce.
  function indietro() {
    if ($('dettaglio').open) { $('dettaglio').close('chiudi'); return true; }
    if (!$('vista-ricerca').hidden) { mostra(ritornoRicerca === 'conferma' && corrente ? 'conferma' : 'scansiona'); return true; }
    if (!$('vista-lettura').hidden) return true; // lettura in corso: resto qui
    if ($('vista-scansiona').hidden) { if (!$('vista-conferma').hidden) corrente = null; mostra('scansiona'); return true; }
    return false;
  }

  window.App = { get index() { return IX; }, indietro };
  avvio();
})();
