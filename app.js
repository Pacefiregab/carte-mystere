'use strict';
// Règle générale : titre, artiste et pochette ne quittent la variable `infos`
// (mémoire seulement) qu'au moment de la révélation, dans afficherReponse().

const $ = (id) => document.getElementById(id);
const audio = $('audio'), video = $('video');
const EDITIONS = { aaaa0067: { fichier: 'data/aaaa0067.json', max: 420 } };
const EDITION_SAISIE = 'aaaa0067'; // la saisie du numéro ne précise pas l'édition
// Pour l'écoute en entier seulement : l'extrait vient toujours de Deezer, sans compte.
const SERVICES = {
  deezer: { nom: 'Deezer', liste: 'cartes', lien: (id) => `https://www.deezer.com/track/${id}` },
  spotify: { nom: 'Spotify', liste: 'spotify', lien: (id) => `https://open.spotify.com/track/${id}` },
  youtube: { nom: 'YouTube Music', liste: 'youtube', lien: (id) => `https://music.youtube.com/watch?v=${id}` },
};
const DUREE_LIEN = 12 * 60 * 1000; // le lien d'un extrait expire après environ 15 min
const APPUI = 800;

class Probleme extends Error {
  constructor(message, { secours = false } = {}) { super(message); this.secours = secours; }
}

// ---------- Partie en cours, conservée si le navigateur recharge la page ----------
let partie = null; // { edition, carte, revelee, retour }
try { partie = JSON.parse(sessionStorage.getItem('partie')); } catch { /* stockage refusé */ }
function majPartie(v) {
  partie = v && { ...partie, ...v };
  try { sessionStorage.setItem('partie', JSON.stringify(partie)); } catch { /* idem */ }
}

let service = 'deezer'; // choix gardé d'une partie à l'autre
try { service = localStorage.getItem('service') ?? service; } catch { /* idem */ }
if (!Object.hasOwn(SERVICES, service)) service = 'deezer';
document.querySelectorAll('[name=service]').forEach((b) => {
  b.checked = b.value === service;
  b.onchange = () => { service = b.value; try { localStorage.setItem('service', service); } catch { /* idem */ } };
});

function montrer(vue) {
  for (const id of ['accueil', 'scan', 'saisie', 'ecoute']) $(id).hidden = id !== vue;
  $('reprendre').hidden = !partie;
  if (partie) $('reprendre').textContent = `Revenir à la carte ${partie.carte}`;
  scrollTo(0, 0);
}

// ---------- Données ----------
const donnees = {};
async function idDeezer(edition, carte) {
  if (!donnees[edition]) {
    let r;
    try { r = await fetch(EDITIONS[edition].fichier, { signal: AbortSignal.timeout?.(10000) }); } catch { throw new Probleme('Pas de connexion'); }
    if (!r.ok) throw new Probleme('Les données du jeu sont indisponibles');
    donnees[edition] = await r.json();
  }
  const id = donnees[edition].cartes[carte];
  if (!id) throw new Probleme('Extrait indisponible', { secours: true });
  return id;
}

// Les appels directs à Deezer sont bloqués (CORS) : on passe par JSONP.
function deezer(id) {
  return new Promise((ok, ko) => {
    const nom = 'dz' + Date.now() + Math.floor(Math.random() * 1e6), script = document.createElement('script');
    const fin = () => { clearTimeout(minuterie); script.remove(); window[nom] = () => {}; };
    const minuterie = setTimeout(() => { fin(); ko(new Probleme('Deezer ne répond pas')); }, 10000);
    window[nom] = (d) => {
      fin();
      if (!d.error) ok(d);
      else if (d.error.code === 800) ko(new Probleme('Extrait indisponible', { secours: true }));
      else ko(new Probleme('Deezer ne répond pas'));
    };
    script.onerror = () => { fin(); ko(new Probleme('Pas de connexion')); };
    script.src = `https://api.deezer.com/track/${id}?output=jsonp&callback=${nom}`;
    document.head.append(script);
  });
}

// ---------- Son ----------
// Court silence joué pendant un toucher : il autorise ensuite le démarrage automatique.
function silence() {
  const n = 800, b = new Uint8Array(44 + n), v = new DataView(b.buffer);
  const t = (o, s) => [...s].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
  t(0, 'RIFF'); v.setUint32(4, 36 + n, true); t(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true); v.setUint16(34, 8, true); t(36, 'data'); v.setUint32(40, n, true); b.fill(128, 44);
  return 'data:audio/wav;base64,' + btoa(String.fromCharCode(...b));
}
function autoriserSon() {
  audio.src = silence();
  audio.play().catch(() => { /* le bouton Écouter prendra le relais */ });
}
function ecranVerrouille() {
  if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Carte Mystère', artist: '', album: '' });
}

let infos = null;     // réponse de Deezer pour la carte en cours, jamais écrite dans la page avant la révélation
let lienObtenu = 0;   // heure à laquelle Deezer a donné le lien de l'extrait
let demande = 0;      // augmente à chaque changement : les réponses tardives sont ignorées
const extraitCharge = () => !!infos?.preview && audio.src === infos.preview; // celui de cette carte, pas de la précédente

function arreter() {
  demande++;
  clearInterval(minuteur);
  $('compte').hidden = true;
  audio.pause();
  fermerCamera();
}

async function charger() {
  const moi = ++demande;
  $('messageEcoute').textContent = 'Chargement…';
  $('reessayer').hidden = true; $('secours').hidden = true;
  try {
    const id = await idDeezer(partie.edition, partie.carte);
    const d = await deezer(id);
    if (moi !== demande) return false;
    infos = d; lienObtenu = Date.now();
    if (!d.preview) throw new Probleme('Extrait indisponible', { secours: true });
    $('messageEcoute').textContent = '';
    return true;
  } catch (e) {
    if (moi !== demande) return false;
    signaler(e);
    return false;
  } finally {
    if (moi === demande) rafraichir();
  }
}

function signaler(e) {
  const p = e instanceof Probleme ? e : new Probleme('L\'extrait ne peut pas être lu');
  $('messageEcoute').textContent = navigator.onLine === false ? 'Pas de connexion' : p.message;
  $('secours').hidden = !p.secours;
  $('reessayer').hidden = p.secours;
}

// Lance l'extrait à la position donnée, en redemandant un lien s'il manque ou s'il a expiré.
async function jouer(position = 0, neuf = false) {
  if (neuf || !infos?.preview || Date.now() - lienObtenu > DUREE_LIEN) {
    if (!await charger()) return;
  }
  const moi = demande;
  ecranVerrouille();
  if (audio.src !== infos.preview) audio.src = infos.preview;
  try {
    audio.currentTime = position;
    await audio.play();
    if (moi !== demande) return;
    $('ecouter').hidden = true;
    $('messageEcoute').textContent = '';
    $('reessayer').hidden = true;
  } catch (e) {
    if (moi !== demande || e.name === 'AbortError') return;
    if (e.name === 'NotAllowedError') $('ecouter').hidden = false;
    else if (!neuf) return jouer(position, true); // lien peut-être expiré : un seul nouvel essai
    else signaler(e);
  } finally {
    if (moi === demande) rafraichir();
  }
}

function rafraichir() {
  const joue = extraitCharge() && !audio.paused && !audio.ended;
  $('disque').classList.toggle('joue', joue);
  $('pause').textContent = joue ? 'Pause' : 'Reprendre';
  $('pause').disabled = !extraitCharge() || audio.ended;
  $('reecouter').disabled = !infos?.preview;
  $('entier').disabled = !infos;
  $('avecService').textContent = `avec ${SERVICES[service].nom}`;
  $('reveler').disabled = !infos;
  $('reveler').hidden = !!partie?.revelee;
  $('suivanteHaut').hidden = !partie?.retour;
  $('suivanteBas').hidden = !!partie?.retour;
}
for (const e of ['play', 'pause', 'ended', 'emptied']) audio.addEventListener(e, rafraichir);

$('ecouter').onclick = () => jouer();
$('reecouter').onclick = () => jouer();
$('reessayer').onclick = () => { autoriserSon(); jouer(0, true); };
$('pause').onclick = () => { if (audio.paused) jouer(audio.currentTime); else audio.pause(); };

// ---------- Carte ----------
function ouvrirCarte(edition, carte) {
  arreter();
  infos = null;
  majPartie({ edition, carte, revelee: false, retour: false });
  afficherCarte();
  jouer();
}
function afficherCarte() {
  $('carte').textContent = `Carte ${partie.carte}`;
  $('messageEcoute').textContent = '';
  $('reponse').replaceChildren();
  $('disque').hidden = false;
  $('ecouter').hidden = true; $('reessayer').hidden = true; $('secours').hidden = true;
  montrer('ecoute');
  rafraichir();
  $('carte').focus({ preventScroll: true });
}
function afficherReponse() {
  const image = document.createElement('img'), titre = document.createElement('strong'), artiste = document.createElement('span');
  image.alt = '';
  image.src = infos.album?.cover_big ?? '';
  image.onerror = () => image.remove();
  titre.textContent = infos.title;
  artiste.textContent = [...new Set((infos.contributors ?? [infos.artist]).map((a) => a.name))].join(', ');
  $('reponse').replaceChildren(image, titre, artiste);
  $('disque').hidden = true;
}

// Révéler : appui long au doigt, à la souris ou au clavier.
const reveler = $('reveler');
let appui;
function debutAppui() {
  if (reveler.disabled || appui) return;
  reveler.classList.add('appui');
  appui = setTimeout(() => {
    finAppui();
    if (!infos) return;
    majPartie({ revelee: true });
    afficherReponse();
    rafraichir();
    $('carte').focus({ preventScroll: true });
    scrollTo(0, 0);
  }, APPUI);
}
function finAppui() { clearTimeout(appui); appui = null; reveler.classList.remove('appui'); }
reveler.addEventListener('pointerdown', (e) => { if (e.button === 0) debutAppui(); });
for (const e of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) reveler.addEventListener(e, finAppui);
reveler.addEventListener('contextmenu', (e) => e.preventDefault());
reveler.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  if (!e.repeat) debutAppui();
});
reveler.addEventListener('keyup', finAppui);

// ---------- Écouter en entier ----------
let minuteur;
$('entier').onclick = () => {
  audio.pause();
  const direct = partie.revelee, s = SERVICES[service], id = donnees[partie.edition][s.liste][partie.carte];
  const onglet = window.open(`ouvrir.html?service=${service}&id=${id}${direct ? '&direct' : ''}`, '_blank');
  if (onglet) { majPartie({ retour: true }); rafraichir(); scrollTo(0, 0); return; }
  // Onglet bloqué : compte à rebours ici, puis un bouton à toucher.
  let reste = direct ? 0 : 5;
  const bouton = $('ouvrirService');
  bouton.textContent = `Ouvrir ${s.nom}`;
  const afficher = () => {
    $('secondes').textContent = reste || '';
    $('secondes').hidden = reste === 0;
    bouton.hidden = reste > 0;
    if (reste === 0) { clearInterval(minuteur); bouton.focus(); }
  };
  bouton.href = s.lien(id);
  $('compte').hidden = false;
  $('annulerCompte').focus();
  clearInterval(minuteur);
  if (reste) minuteur = setInterval(() => { reste--; afficher(); }, 1000);
  afficher();
};
$('ouvrirService').onclick = () => { $('compte').hidden = true; majPartie({ retour: true }); rafraichir(); };
$('annulerCompte').onclick = () => { clearInterval(minuteur); $('compte').hidden = true; $('entier').focus(); };

// ---------- Scan ----------
let flux = null, session = 0, attenteCamera;
function fermerCamera() {
  session++;
  clearTimeout(attenteCamera);
  flux?.getTracks().forEach((p) => p.stop());
  flux = null; video.srcObject = null;
}

function analyser(texte) {
  const m = texte.trim().match(/^(?:https?:\/\/)?(?:www\.)?hitstergame\.com\/([a-z-]+)\/([a-z0-9]+)\/(\d{5})\/?$/i);
  if (!m) return { erreur: 'Ce n\'est pas une carte Hitster' };
  const edition = m[2].toLowerCase(), carte = Number(m[3]);
  if (!Object.hasOwn(EDITIONS, edition)) return { erreur: 'Cette édition n\'est pas encore prise en charge' };
  if (carte < 1 || carte > EDITIONS[edition].max) return { erreur: 'Ce numéro n\'existe pas' };
  return { edition, carte };
}

async function lecteurQr() {
  if ('BarcodeDetector' in window) {
    try {
      if ((await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
        const d = new BarcodeDetector({ formats: ['qr_code'] });
        return async () => (await d.detect(video))[0]?.rawValue;
      }
    } catch { /* on passe à jsQR */ }
  }
  const toile = document.createElement('canvas'), c = toile.getContext('2d', { willReadFrequently: true });
  return async () => {
    const r = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
    toile.width = Math.round(video.videoWidth * r); toile.height = Math.round(video.videoHeight * r);
    c.drawImage(video, 0, 0, toile.width, toile.height);
    const image = c.getImageData(0, 0, toile.width, toile.height);
    return jsQR(image.data, image.width, image.height)?.data;
  };
}

const MESSAGES_CAMERA = {
  NotAllowedError: 'La caméra est refusée. Touche l\'icône à gauche de l\'adresse, puis Autorisations, et autorise l\'appareil photo. Vérifie aussi que ton téléphone l\'autorise pour le navigateur. Sinon, saisis le numéro.',
  NotFoundError: 'Aucune caméra disponible. Saisis le numéro.',
  NotReadableError: 'La caméra est déjà utilisée par une autre appli. Ferme-la et réessaie, ou saisis le numéro.',
  SecurityError: 'Ce navigateur bloque la caméra sur cette page. Ouvre-la en https:// dans Chrome ou Safari, ou saisis le numéro.',
};

async function scanner() {
  arreter();
  autoriserSon();
  const moi = session;
  $('messageScan').textContent = 'Ouverture de la caméra…';
  $('relancer').hidden = true;
  montrer('scan');
  // Le navigateur peut ne jamais répondre, sans erreur : on propose alors de recommencer.
  attenteCamera = setTimeout(() => {
    $('messageScan').textContent = 'La caméra tarde à s\'ouvrir. Accepte la demande d\'autorisation si elle s\'affiche, sinon réessaie.';
    $('relancer').hidden = false;
  }, 5000);
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'SecurityError');
    const nouveau = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (moi !== session) { nouveau.getTracks().forEach((p) => p.stop()); return; }
    flux = nouveau; video.srcObject = flux;
    await video.play();
    if (moi !== session) return;
    clearTimeout(attenteCamera);
    $('messageScan').textContent = '';
    $('relancer').hidden = true;
    const lire = await lecteurQr();
    while (moi === session) {
      const texte = video.videoWidth ? await lire() : null;
      if (moi !== session) return;
      if (texte) {
        const r = analyser(texte);
        if (!r.erreur) return ouvrirCarte(r.edition, r.carte);
        if ($('messageScan').textContent !== r.erreur) $('messageScan').textContent = r.erreur;
      }
      await new Promise((ok) => setTimeout(ok, 120));
    }
  } catch (e) {
    if (moi !== session) return;
    fermerCamera();
    saisir(MESSAGES_CAMERA[e.name] ?? `La caméra ne s'ouvre pas (${e.name}). Saisis le numéro.`);
  }
}

// ---------- Saisie du numéro ----------
function saisir(message = '') {
  arreter();
  $('messageSaisie').textContent = message;
  $('numero').value = '';
  montrer('saisie');
  $('numero').focus();
}
$('formulaire').onsubmit = (e) => {
  e.preventDefault();
  const texte = $('numero').value.trim(), carte = Number(texte);
  if (!/^\d+$/.test(texte) || carte < 1 || carte > EDITIONS[EDITION_SAISIE].max) {
    $('messageSaisie').textContent = 'Ce numéro n\'existe pas';
    $('numero').select();
    return;
  }
  $('numero').blur();
  autoriserSon();
  ouvrirCarte(EDITION_SAISIE, carte);
};

// ---------- Navigation ----------
const actions = { scanner, saisir: () => saisir(), reprendre,
  accueil: () => { arreter(); montrer('accueil'); } }; // la carte en cours est gardée
document.querySelectorAll('[data-action]').forEach((b) => { b.onclick = () => actions[b.dataset.action](); });

document.addEventListener('visibilitychange', () => {
  // Sans flux, la demande d'autorisation est en cours : elle peut masquer la page un instant.
  if (document.hidden && flux) { arreter(); montrer('accueil'); }
});

// Même carte, toujours cachée ou déjà révélée, après un rechargement ou un passage par l'accueil.
// Le son attend un toucher.
async function reprendre() {
  afficherCarte();
  const ok = infos?.preview ? true : await charger();
  if (infos && partie.revelee) afficherReponse();
  if (ok && !extraitCharge()) $('ecouter').hidden = !!partie.retour;
}
if (partie && Object.hasOwn(EDITIONS, partie.edition) && partie.carte) reprendre();
else idDeezer(EDITION_SAISIE, 1).catch(() => { /* redemandé à la première carte */ });
