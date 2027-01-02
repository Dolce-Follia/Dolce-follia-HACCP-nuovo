let state = {
  operator: "Cristian",
  operators: [...DEFAULT_OPERATORS],
  materials: [],
  recipes: [],
  batches: [],
  auditLogs: [],
  archivedLots: [],
  barcodeMap: {},
  lastLotSeqByDate: {},
  ingredientAliases: {},
  paperSheetsImportV39: false,
  dosesImportV42: false,
  updatedAt: new Date().toISOString()
};

let activeCloudRowId = "main";
let currentRecipeRows = [];
let scanTargetContext = null;
let codeReader = null;
let activeStream = null;
let lastCloudError = "";
let pendingPhotoDataUrl = "";
let pendingLinkMatId = "";
let pendingLinkEan = "";
let currentTourStep = 0;
let ddtParsedItems = [];
let isSavingProduction = false;
let toastTimer = null;
let lastArchivedLotUndo = null;
let isImportingDdt = false;
const APP_VERSION = "v44";

/* ================= LOGIN SUPABASE (aggiunto 25/12/2026) =================
   Nessuna registrazione dall'app: gli utenti li crea Cristian dalla
   dashboard Supabase (Authentication > Users). La sessione resta salvata
   sul telefono e si rinnova da sola con il refresh token. */
const AUTH_SESSION_KEY = "df_haccp_session_v1";
let authSession = null;
try { authSession = JSON.parse(localStorage.getItem(AUTH_SESSION_KEY) || "null"); } catch (e) { authSession = null; }

function saveAuthSession(session) {
  authSession = session || null;
  if (authSession) localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(authSession));
  else localStorage.removeItem(AUTH_SESSION_KEY);
  updateLogoutButton();
}

function normalizeAuthSession(data) {
  if (!data || !data.access_token) return null;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || "",
    expires_at: data.expires_at || (Math.floor(Date.now() / 1000) + (data.expires_in || 3600)),
    email: (data.user && data.user.email) || ""
  };
}

async function authRequest(path, body, useToken) {
  const headers = { "apikey": SUPABASE_ANON_KEY, "Content-Type": "application/json" };
  if (useToken && authSession && authSession.access_token) {
    headers["Authorization"] = `Bearer ${authSession.access_token}`;
  }
  const res = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    method: "POST",
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
  if (!res.ok) {
    const msg = data.error_description || data.msg || data.message || data.error || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = data.error_code || data.code || data.error || "";
    throw err;
  }
  return data;
}

let authRefreshPromise = null;
async function getValidAccessToken() {
  // Un'altra scheda puo' aver rinnovato la sessione: rileggi sempre
  // localStorage, cosi' non riusiamo un refresh token gia' ruotato
  // (Supabase puo' trattarlo come riuso e revocare la sessione).
  try {
    const stored = JSON.parse(localStorage.getItem(AUTH_SESSION_KEY) || "null");
    if (stored && stored.access_token) authSession = stored;
  } catch (e) {}
  if (!authSession || !authSession.access_token) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (authSession.expires_at && authSession.expires_at > nowSec + 60) {
    return authSession.access_token;
  }
  if (!authSession.refresh_token) { saveAuthSession(null); return null; }
  // Rinnovo singolo: chiamate simultanee condividono la stessa richiesta,
  // mai due refresh con lo stesso token.
  if (authRefreshPromise) return authRefreshPromise;
  const refreshToken = authSession.refresh_token;
  const email = authSession.email || "";
  authRefreshPromise = (async () => {
    try {
      const data = await authRequest("token?grant_type=refresh_token", {
        refresh_token: refreshToken
      });
      const renewed = normalizeAuthSession(data);
      if (!renewed) throw new Error("Sessione non rinnovata");
      if (!renewed.email) renewed.email = email;
      saveAuthSession(renewed);
      return renewed.access_token;
    } catch (err) {
      // Solo un rifiuto vero di Supabase cancella la sessione.
      // Un errore di rete momentaneo NON deve buttare fuori l'utente.
      const rejected = err && (err.status === 400 || err.status === 401 || err.status === 403);
      if (rejected) saveAuthSession(null);
      return null;
    } finally {
      authRefreshPromise = null;
    }
  })();
  return authRefreshPromise;
}

function ensureLoginOverlay() {
  let overlay = document.getElementById("loginOverlay");
  if (overlay) return overlay;
  overlay = document.createElement("div");
  overlay.id = "loginOverlay";
  overlay.style.cssText = "position:fixed;inset:0;z-index:9999;background:linear-gradient(160deg,#0f172a,#1e293b);display:flex;align-items:center;justify-content:center;padding:20px;";
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:18px;padding:26px 22px;width:100%;max-width:380px;box-shadow:0 20px 50px rgba(0,0,0,.45);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="font-size:34px;text-align:center;">🔐</div>
      <h2 style="margin:8px 0 4px;text-align:center;font-size:20px;color:#0f172a;">Dolce Follia HACCP</h2>
      <p style="margin:0 0 18px;text-align:center;color:#64748b;font-size:14px;">Accedi con l'email e la password del laboratorio</p>
      <label style="display:block;font-size:13px;font-weight:700;color:#334155;margin-bottom:5px;">Email</label>
      <input id="loginEmail" type="email" autocomplete="username" inputmode="email" placeholder="nome@esempio.it"
        style="width:100%;box-sizing:border-box;padding:13px;border:1.5px solid #cbd5e1;border-radius:10px;font-size:16px;margin-bottom:13px;">
      <label style="display:block;font-size:13px;font-weight:700;color:#334155;margin-bottom:5px;">Password</label>
      <input id="loginPassword" type="password" autocomplete="current-password" placeholder="La tua password"
        style="width:100%;box-sizing:border-box;padding:13px;border:1.5px solid #cbd5e1;border-radius:10px;font-size:16px;margin-bottom:8px;">
      <div id="loginError" style="display:none;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;border-radius:9px;padding:10px;font-size:13px;margin:8px 0;"></div>
      <button id="loginButton" type="button"
        style="width:100%;padding:15px;border:0;border-radius:11px;background:#b45309;color:#fff;font-size:17px;font-weight:800;margin-top:8px;">Accedi</button>
      <p style="margin:14px 0 0;text-align:center;color:#94a3b8;font-size:12px;">Accesso riservato alla squadra del laboratorio.<br>Password dimenticata? Chiedi a Cristian.</p>
    </div>`;
  document.body.appendChild(overlay);
  const doLogin = async () => {
    const email = document.getElementById("loginEmail").value.trim().toLowerCase();
    const password = document.getElementById("loginPassword").value;
    const errBox = document.getElementById("loginError");
    const btn = document.getElementById("loginButton");
    errBox.style.display = "none";
    if (!email || !password) {
      errBox.textContent = "Scrivi email e password.";
      errBox.style.display = "block";
      return;
    }
    btn.disabled = true;
    btn.textContent = "Accesso in corso...";
    try {
      const data = await authRequest("token?grant_type=password", { email, password });
      const session = normalizeAuthSession(data);
      if (!session) throw new Error("Risposta di accesso non valida");
      saveAuthSession(session);
      hideLoginOverlay();
      await loadStateFromCloud();
      renderAll();
      showToast("✅ Accesso riuscito");
    } catch (err) {
      console.error("Login:", err);
      const raw = String(err.message || err);
      if (/invalid|credentials|grant/i.test(raw)) {
        errBox.textContent = "Email o password non corretti. Controlla e riprova.";
      } else if (/not confirmed/i.test(raw)) {
        errBox.textContent = "Email non ancora confermata: chiedi a Cristian.";
      } else if (/rate|too many/i.test(raw)) {
        errBox.textContent = "Troppi tentativi: aspetta qualche minuto e riprova.";
      } else if (/failed to fetch|network|load failed/i.test(raw)) {
        errBox.textContent = "Connessione assente: controlla Wi-Fi o dati e riprova.";
      } else {
        errBox.textContent = "Accesso non riuscito. Riprova tra poco.";
      }
      errBox.style.display = "block";
    } finally {
      btn.disabled = false;
      btn.textContent = "Accedi";
    }
  };
  overlay.querySelector("#loginButton").addEventListener("click", doLogin);
  overlay.querySelector("#loginPassword").addEventListener("keydown", (e) => {
    if (e.key === "Enter") doLogin();
  });
  return overlay;
}

function showLoginOverlay(message) {
  const overlay = ensureLoginOverlay();
  overlay.style.display = "flex";
  if (message) {
    const errBox = document.getElementById("loginError");
    errBox.textContent = message;
    errBox.style.display = "block";
  }
  const emailInput = document.getElementById("loginEmail");
  if (emailInput && authSession && authSession.email) emailInput.value = authSession.email;
}

function hideLoginOverlay() {
  const overlay = document.getElementById("loginOverlay");
  if (overlay) overlay.style.display = "none";
}

function updateLogoutButton() {
  const btn = document.getElementById("logoutButton");
  if (btn) btn.style.display = authSession ? "" : "none";
}

function ensureLogoutButton() {
  if (document.getElementById("logoutButton")) { updateLogoutButton(); return; }
  const badge = document.getElementById("currentOpBadge");
  if (!badge || !badge.parentElement) return;
  const btn = document.createElement("button");
  btn.id = "logoutButton";
  btn.type = "button";
  btn.className = "btn btn-sm header-action header-action-logout";
  btn.textContent = "Esci";
  btn.title = "Esci dall'app";
  btn.addEventListener("click", async () => {
    const pendingLogout = typeof getPendingInfo === "function" ? getPendingInfo() : null;
    if (!confirm(pendingLogout
      ? `Hai ${pendingLogout.count} modifiche non ancora sincronizzate: restano sul telefono e partiranno al prossimo accesso. Vuoi uscire lo stesso?`
      : "Vuoi uscire dall'app? Per rientrare serviranno email e password.")) return;
    try { await authRequest("logout", null, true); } catch (e) {}
    saveAuthSession(null);
    showLoginOverlay();
  });
  badge.parentElement.appendChild(btn);
  updateLogoutButton();
}
/* ================= FINE LOGIN SUPABASE ================= */

const TOUR_STEPS = [
  {
    badge: "Passo 1 di 6 • Operatore & Ricetta",
    title: "1. Scegli chi sei e il dolce da produrre",
    desc: "Tocca il tuo nome (Cristian, Hansser o Michele), poi scegli la ricetta dal menu (es. Pan di Spagna Bianco) oppure premi 'Nuova Ricetta al Volo'.",
    mockup: `<div style="background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:10px;">
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <span style="flex:1;text-align:center;padding:6px;border-radius:8px;border:2px solid #b45309;background:#fef3c7;font-weight:700;font-size:12px;">👨‍🍳 Cristian</span>
        <span style="flex:1;text-align:center;padding:6px;border-radius:8px;border:1px solid #cbd5e1;font-size:12px;">Hansser</span>
        <span style="flex:1;text-align:center;padding:6px;border-radius:8px;border:1px solid #cbd5e1;font-size:12px;">Michele</span>
      </div>
      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px;font-size:12px;font-weight:700;">🍰 PAN DI SPAGNA BIANCO</div>
      <div style="margin-top:6px;font-size:12px;color:#0369a1;font-family:monospace;font-weight:700;">Lotto Finale: 161226-01</div>
    </div>`
  },
  {
    badge: "Passo 2 di 6 • Multi-Lotto & Marche",
    title: "2. Scegli Lotto e Marca dal menu verde",
    desc: "Se in laboratorio ci sono 2 sacchi con lotti diversi o due marche diverse (es. Molino Pasini e Caputo), scegli dal menu verde quale lotto usi oggi.",
    mockup: `<div style="background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:10px;">
      <div style="font-weight:700;font-size:13px;">Farina Tipo "00" Torta <span style="background:#dcfce7;color:#166534;font-size:10px;padding:2px 6px;border-radius:6px;">2 Lotti / Marche</span></div>
      <div style="margin-top:6px;background:#f0fdf4;border:1.5px solid #15803d;border-radius:6px;padding:6px 8px;font-size:11px;font-weight:700;color:#14532d;">
        ▼ Lotto: 310727 — Molino Pasini (Scad. 31/07/2027)
      </div>
    </div>`
  },
  {
    badge: "Passo 3 di 6 • Carico DDT da Foto",
    title: "3. Carica un'intera Bolla/DDT con una Foto",
    desc: "In 'Lotti Ingresso', scatta una foto alla bolla del fornitore: l'app legge fornitore, prodotti, lotti e scadenze e li carica tutti insieme!",
    mockup: `<div style="background:#f0f9ff;border:1.5px solid #0369a1;border-radius:10px;padding:10px;text-align:center;">
      <div style="font-size:24px;">📄📸</div>
      <div style="font-weight:700;font-size:12px;color:#075985;margin-top:4px;">DDT Agrovo / Saima / Pasini</div>
      <div style="font-size:11px;color:#0c4a6e;margin-top:2px;">Estrazione automatica multi-riga in 1 clic</div>
    </div>`
  },
  {
    badge: "Passo 4 di 6 • Semilavorati Interni",
    title: "4. Richiama Crema, Frolla o Pan di Spagna",
    desc: "Quando farcisci una torta o prepari pasticcini, premi '+ Semilavorato Interno' per collegare il lotto della crema o base prodotta in precedenza.",
    mockup: `<div style="background:#f5f3ff;border-left:4px solid #6d28d9;border-radius:10px;padding:10px;">
      <div style="font-weight:700;font-size:12px;color:#5b21b6;">🍰 CREMA PASTICCERA [SEMILAVORATO]</div>
      <div style="font-size:11px;font-family:monospace;color:#0369a1;margin-top:4px;">Lotto Interno: 161226-01 (Prod. 16/12/2026)</div>
    </div>`
  },
  {
    badge: "Passo 5 di 6 • PDF 1 Pagina & Etichette",
    title: "5. Scarica il PDF A4 o Stampa l'Etichetta",
    desc: "Premi 'Registra & Scarica File PDF' per avere subito la scheda HACCP pulita su 1 pagina (pronta per WhatsApp) oppure stampa l'etichetta 62×29 mm.",
    mockup: `<div style="background:#fff;border:1px solid #374151;border-radius:8px;padding:10px;display:flex;justify-content:space-between;align-items:center;">
      <div style="font-size:11px;"><strong>SCHEDA RINTRACCIABILITÀ</strong><br/>1 Pagina A4 • Tabella Pulita</div>
      <div style="background:#f1f5f9;border:1px solid #111827;padding:4px 8px;font-weight:900;font-size:14px;">161226-01</div>
    </div>`
  },
  {
    badge: "Passo 6 di 6 • Report Mensili & Annuali",
    title: "6. Report Mensili & Annuali per ASL e Sede",
    desc: "Nella scheda 'Registro ASL' puoi scaricare in qualsiasi momento il riepilogo PDF di tutto il mese o dell'intero anno, oppure l'archivio Excel.",
    mockup: `<div style="background:#f0f9ff;border:1px solid #0369a1;border-radius:10px;padding:10px;text-align:center;">
      <div style="font-weight:700;font-size:12px;color:#075985;">📄 Report Mensile PDF • 📚 Report Annuale PDF</div>
      <div style="font-size:11px;color:#0c4a6e;margin-top:4px;">Sincronizzato su tutti i dispositivi del laboratorio</div>
    </div>`
  }
];

function getLocalTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDateIT(isoDate) {
  if (!isoDate) return "";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}


function cleanDisplayText(value, fallback = "-") {
  const cleaned = String(value ?? "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\bundefined\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || fallback;
}

function parseExpiryDate(value) {
  const raw = cleanDisplayText(value, "");
  if (!raw || raw === "-") return null;
  let m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = raw.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
  if (m) {
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    return new Date(year, Number(m[2]) - 1, Number(m[1]));
  }
  m = raw.match(/^(\d{1,2})[\/.\-](\d{4})$/);
  if (m) return new Date(Number(m[2]), Number(m[1]), 0);
  return null;
}

function expiryStatus(exp, lot) {
  const cleanLot = cleanDisplayText(lot, "");
  if (!cleanLot || cleanLot.toUpperCase() === "DA SCANSIONARE") {
    return { level: "warning", label: "⚠️ Lotto da scansionare", days: null };
  }
  const date = parseExpiryDate(exp);
  if (!date || isNaN(date)) {
    return { level: "warning", label: "⚠️ Senza scadenza", days: null };
  }
  const today = new Date();
  today.setHours(0,0,0,0);
  date.setHours(0,0,0,0);
  const days = Math.round((date - today) / 86400000);
  if (days < 0) return { level: "expired", label: `🔴 SCADUTO il ${String(date.getDate()).padStart(2,"0")}/${String(date.getMonth()+1).padStart(2,"0")}/${date.getFullYear()}`, days };
  if (days <= 7) return { level: "warning", label: days === 0 ? "🟡 Scade oggi" : `🟡 Scade tra ${days} giorni`, days };
  return { level: "ok", label: "🟢 Scadenza ok", days };
}

function isSuspiciousMaterialName(name) {
  const clean = cleanDisplayText(name, "");
  if (clean.length < 3) return true;
  const letters = (clean.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;
  if (letters < 3) return true;
  if (/^[:;,.°=\[\](){}<>|\\\/+\-*#@!?\d\s]+$/.test(clean)) return true;
  return false;
}

function showToast(message, undoLabel = "", undoFn = null) {
  const toast = document.getElementById("appToast");
  if (!toast) { alert(message); return; }
  clearTimeout(toastTimer);
  toast.innerHTML = `<span>${escapeHtml(message)}</span>` + (undoLabel ? `<button type="button" id="toastUndoBtn">${escapeHtml(undoLabel)}</button>` : "");
  toast.classList.remove("hidden");
  if (undoLabel && undoFn) {
    document.getElementById("toastUndoBtn").onclick = async () => {
      toast.classList.add("hidden");
      await undoFn();
    };
  }
  toastTimer = setTimeout(() => toast.classList.add("hidden"), undoLabel ? 9000 : 4500);
}

function goToOperator() {
  switchTab("tab-prod");
  setTimeout(() => document.getElementById("operatorCard")?.scrollIntoView({ behavior:"smooth", block:"start" }), 50);
}

function getRecentRecipeIds() {
  try { return JSON.parse(localStorage.getItem("df_recent_recipes") || "[]"); } catch(e) { return []; }
}

function rememberRecentRecipe(recId) {
  if (!recId) return;
  const recent = [recId, ...getRecentRecipeIds().filter(id => id !== recId)].slice(0,5);
  localStorage.setItem("df_recent_recipes", JSON.stringify(recent));
  renderDashboard();
}

function selectRecipeById(recId) {
  const sel = document.getElementById("recipeSelect");
  const search = document.getElementById("recipeSearchInput");
  if (search) search.value = "";
  renderRecipeSelect();
  sel.value = recId;
  loadRecipeIngredients();
  sel.scrollIntoView({ behavior:"smooth", block:"center" });
}


/* ================= MIGLIORIE v29 (27/12/2026) ================= */
/* Header compatto: logo/titolo sopra, azioni uniformi sotto.
   La struttura HTML resta quella esistente; qui aggiungiamo solo
   classi e l'etichetta "Ricarica", senza cambiare le funzioni. */
function ensureHeaderLayout() {
  const header = document.querySelector("header");
  if (!header) return;
  header.classList.add("app-header");

  const brand = header.querySelector(".header-logo-wrap");
  if (brand) {
    brand.classList.add("header-brand");
    const titleWrap = brand.querySelector("h1")?.parentElement;
    if (titleWrap) titleWrap.classList.add("header-title-wrap");
  }

  const operator = document.getElementById("currentOpBadge");
  const actions = operator?.parentElement;
  if (!actions) return;
  actions.classList.add("header-actions");
  actions.removeAttribute("style");

  actions.querySelectorAll("button").forEach((button) => {
    button.classList.add("header-action");
    button.removeAttribute("style");
    const action = button.getAttribute("onclick") || "";
    if (action.includes("openVideoTour")) button.classList.add("header-action-guide");
    if (action.includes("forceRefreshApp")) {
      button.classList.add("header-action-refresh");
      button.textContent = "🔄 Ricarica";
      button.setAttribute("aria-label", "Ricarica e sincronizza il cloud");
    }
    if (button.id === "currentOpBadge") button.classList.add("header-action-operator");
  });

  // Le azioni devono stare sotto logo e titolo, mai in colonna a destra.
  if (brand && actions.previousElementSibling !== brand) header.appendChild(actions);
}

function ensureVersionBadge() {
  if (document.getElementById("appVersionBadge")) return;
  const badge = document.createElement("span");
  badge.id = "appVersionBadge";
  badge.className = "app-version-badge";
  badge.textContent = APP_VERSION;
  badge.title = "Versione app " + APP_VERSION;
  const cloud = document.getElementById("cloudSyncBadge");
  if (cloud && cloud.parentElement) cloud.parentElement.appendChild(badge);
  else document.querySelector("header")?.appendChild(badge);
}


/* ================= ALIAS NOMI INGREDIENTI (v38, 29/12/2026) =================
   Problema vero: in ricetta "Zucchero semolato", sul DDT Saima
   "ZUCCHERO RAFFINATO WEIBZUCKER R10" lotto D764600. Erano due materie
   prime diverse, quindi il lotto nuovo non usciva nella tendina.
   Soluzione: nome canonico unico + alias. I lotti di tutti i nomi
   equivalenti sono scegliibili dalla riga ricetta, e i nuovi DDT
   entrano nella materia prima canonica gia' esistente.
   La mappa e' modificabile dall'app (Lotti Ingresso > Alias nomi)
   e salvata in state.ingredientAliases (cloud + offline). */
const DEFAULT_INGREDIENT_ALIASES = {
  "ZUCCHERO SEMOLATO": {
    canonical: "Zucchero semolato",
    aliases: ["Zucchero raffinato", "Zucchero fino", "Zucchero bianco",
      "ZUCCHERO RAFFINATO WEIBZUCKER R10", "WEIBZUCKER", "RAFFINADE",
      "Zucchero semolato fine", "Granulated sugar"]
  },
  "ZUCCHERO A VELO": {
    canonical: "Zucchero a velo",
    aliases: ["Zucchero impalpabile", "Zucchero a velo vanigliato"]
  },
  "FARINA 00": {
    canonical: "Farina 00",
    aliases: ["Farina tipo 00", "Farina di grano tenero 00", "Farina 00 per dolci"]
  },
  "UOVA FRESCHE": {
    canonical: "Uova fresche",
    aliases: ["Uova", "Uovo fresco", "Uova intere fresche"]
  },
  "LIEVITO DI BIRRA FRESCO": {
    canonical: "Lievito di birra fresco",
    aliases: ["Lievito fresco", "Lievito di birra in cubetti"]
  },
  "SALE FINO": {
    canonical: "Sale fino",
    aliases: ["Sale fino iodato", "Sale da cucina fino"]
  }
};
function normalizeAliasKey(value) {
  return cleanDisplayText(value, "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toUpperCase().replace(/[^A-Z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}
function getIngredientAliasMap() {
  if (!state.ingredientAliases || typeof state.ingredientAliases !== "object") state.ingredientAliases = {};
  Object.entries(DEFAULT_INGREDIENT_ALIASES).forEach(([key, def]) => {
    const cur = state.ingredientAliases[key];
    if (!cur) { state.ingredientAliases[key] = JSON.parse(JSON.stringify(def)); return; }
    cur.canonical = cur.canonical || def.canonical;
    cur.aliases = Array.from(new Set([...(def.aliases || []), ...(cur.aliases || [])]));
  });
  return state.ingredientAliases;
}
/* Nome canonico se il nome e' un alias noto (anche dentro un nome DDT
   lungo, es. "ZUCCHERO RAFFINATO WEIBZUCKER R10"), altrimenti null. */
function canonicalIngredientName(name) {
  const key = normalizeAliasKey(name);
  if (!key) return null;
  const map = getIngredientAliasMap();
  let best = null;
  Object.values(map).forEach(group => {
    [group.canonical, ...(group.aliases || [])].forEach(alias => {
      const ak = normalizeAliasKey(alias);
      if (!ak) return;
      const exact = key === ak;
      const inside = (" " + key + " ").includes(" " + ak + " ");
      if ((exact || inside) && (!best || ak.length > best.len)) {
        best = { canonical: group.canonical, len: ak.length };
      }
    });
  });
  return best ? best.canonical : null;
}
function ingredientAliasGroupKey(name) {
  const canonical = canonicalIngredientName(name);
  return canonical ? normalizeAliasKey(canonical) : normalizeAliasKey(name);
}
function sameIngredientName(a, b) {
  if (!a || !b) return false;
  return ingredientAliasGroupKey(a) === ingredientAliasGroupKey(b);
}
function aliasesForIngredient(name) {
  const canonical = canonicalIngredientName(name);
  if (!canonical) return [];
  const group = getIngredientAliasMap()[normalizeAliasKey(canonical)];
  return group ? [group.canonical, ...(group.aliases || [])] : [canonical];
}
function rememberIngredientAlias(canonical, aliasName) {
  const alias = cleanDisplayText(aliasName, "");
  if (!canonical || !alias || sameIngredientName(canonical, alias) &&
      normalizeAliasKey(canonical) === normalizeAliasKey(alias)) return;
  const map = getIngredientAliasMap();
  const key = normalizeAliasKey(canonical);
  if (!map[key]) map[key] = { canonical, aliases: [] };
  if (!map[key].aliases.some(a => normalizeAliasKey(a) === normalizeAliasKey(alias))) {
    map[key].aliases.push(alias);
  }
}
/* Materia prima esistente per nome ricetta/DDT, anche con nome diverso. */
function findMaterialByIngredientName(name, materials) {
  const list = materials || state.materials || [];
  return list.find(m => normalizeAliasKey(m.name) === normalizeAliasKey(name))
      || list.find(m => sameIngredientName(m.name, name))
      || null;
}
/* Tutti i lotti attivi dei nomi equivalenti, con provenienza. */
function collectAliasLots(material) {
  if (!material) return [];
  const out = [];
  (state.materials || []).forEach(mat => {
    if (mat.id !== material.id && !sameIngredientName(mat.name, material.name)) return;
    normalizeMaterialStructure(mat);
    (mat.lots || []).forEach(l => out.push({
      ...l, _matId: mat.id, _matName: mat.name,
      brand: l.brand || mat.brand || "-", code: l.code || mat.code || "-"
    }));
  });
  return out;
}
function ingredientSearchMatches(material, query) {
  const q = normalizeAliasKey(query);
  if (!q) return true;
  const hay = [material.name, material.brand, material.code,
    canonicalIngredientName(material.name) || "",
    ...aliasesForIngredient(material.name),
    ...((material.lots || []).flatMap(l => [l.lot, l.brand, l.code, l.originalName || ""]))
  ].map(normalizeAliasKey).join(" | ");
  if (hay.includes(q)) return true;
  const qCanonical = canonicalIngredientName(query);
  return !!(qCanonical && sameIngredientName(material.name, qCanonical));
}
/* Modifica alias dal telefono: Lotti Ingresso > bottone Alias nomi. */
async function editIngredientAliases(matId) {
  const mat = state.materials.find(m => m.id === matId);
  if (!mat) return;
  const canonical = canonicalIngredientName(mat.name) || cleanDisplayText(mat.name);
  const current = aliasesForIngredient(mat.name)
    .filter(a => normalizeAliasKey(a) !== normalizeAliasKey(canonical));
  const answer = prompt(
    `Alias per "${canonical}"\n\nScrivi gli altri nomi dello stesso ingrediente, separati da virgola.\nEsempio: zucchero raffinato, zucchero fino, WEIBZUCKER\n\nLascia vuoto per cancellare gli alias aggiunti da te.`,
    current.join(", "));
  if (answer === null) return;
  const map = getIngredientAliasMap();
  const key = normalizeAliasKey(canonical);
  map[key] = { canonical, aliases: answer.split(",").map(x => x.trim()).filter(Boolean) };
  if (normalizeAliasKey(mat.name) !== key) rememberIngredientAlias(canonical, mat.name);
  addAuditLog("Alias nomi ingrediente", `${canonical}: ${map[key].aliases.join(", ") || "nessun alias"}`);
  await saveStateToCloud();
  renderMaterialsTable();
  loadRecipeIngredients();
  showToast(`Alias salvati per ${canonical}.`);
}

function normalizeKey(value) {
  return cleanDisplayText(value, "").toUpperCase().replace(/\s+/g, " ").trim();
}

/* Fornitori che sul DDT non stampano la scadenza (va presa dall'etichetta) */
const SUPPLIERS_WITHOUT_EXPIRY = ["AGROVO"];
function supplierHasNoExpiryOnDdt(supplier) {
  const key = normalizeKey(supplier);
  return SUPPLIERS_WITHOUT_EXPIRY.some(name => key.includes(name));
}
function isDdtRowComplete(item, supplier) {
  if (!item || !(item.name || "").trim() || !(item.lot || "").trim()) return false;
  if ((item.exp || "").trim()) return true;
  return supplierHasNoExpiryOnDdt(item.brand || supplier);
}
function findDdtDuplicate(item, supplier, materials) {
  const lot = normalizeKey(item && item.lot);
  if (!lot) return null;
  const code = normalizeKey(item && item.code);
  const brand = normalizeKey((item && item.brand) || supplier);
  for (const mat of (materials || [])) {
    const lots = Array.isArray(mat.lots) && mat.lots.length ? mat.lots
      : [{ lot: mat.lot, brand: mat.brand, code: mat.code, exp: mat.exp }];
    for (const l of lots) {
      if (normalizeKey(l.lot) !== lot) continue;
      const sameBrand = !brand || brand === "-" || normalizeKey(l.brand || mat.brand) === brand;
      const lotCode = normalizeKey(l.code || mat.code);
      const sameCode = code && code !== "-" && lotCode && lotCode !== "-" ? lotCode === code : true;
      if (sameBrand && sameCode) return { materialName: mat.name, lot: l.lot, brand: l.brand || mat.brand, code: l.code || mat.code };
    }
  }
  return null;
}
function sortLotsFifo(lots) {
  const rank = (l) => {
    const st = expiryStatus(l.exp, l.lot);
    if (st.level === "expired") return 2;
    return parseExpiryDate(l.exp) ? 0 : 1;
  };
  return [...(lots || [])].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    const da = parseExpiryDate(a.exp), db = parseExpiryDate(b.exp);
    if (da && db) return da - db;
    return 0;
  });
}
function recommendedFifoLotId(lots) {
  const sorted = sortLotsFifo(lots);
  const first = sorted.find(l => expiryStatus(l.exp, l.lot).level !== "expired");
  return first ? first.lotId : "";
}
function searchLotReverse(query, batches, materials) {
  const q = normalizeKey(query);
  if (!q) return { productions: [], warehouse: [] };
  const productions = (batches || []).filter(b =>
    normalizeKey(b.finalLot).includes(q) ||
    (b.ingredients || []).some(i => normalizeKey(i.lot).includes(q))
  ).map(b => ({
    product: b.recipeName, date: b.prodDate, operator: b.operator, finalLot: b.finalLot,
    matchedLots: (b.ingredients || []).filter(i => normalizeKey(i.lot).includes(q))
      .map(i => ({ name: i.name, lot: i.lot, brand: i.brand, code: i.code, exp: i.exp }))
  }));
  const warehouse = [];
  (materials || []).forEach(mat => {
    const lots = Array.isArray(mat.lots) && mat.lots.length ? mat.lots
      : [{ lot: mat.lot, brand: mat.brand, code: mat.code, exp: mat.exp }];
    lots.forEach(l => {
      if (normalizeKey(l.lot).includes(q)) {
        warehouse.push({ name: mat.name, lot: l.lot, brand: l.brand || mat.brand, code: l.code || mat.code, exp: l.exp });
      }
    });
  });
  return { productions, warehouse };
}
function buildMonthlyCsv(monthVal, batches) {
  const header = ["Data_Produzione","Lotto_Finale","Prodotto","Quantita","Scadenza_Prodotto","Operatore","Materia_Prima","Marca_Fornitore","Codice","Lotto_Ingresso","Scadenza_Ingresso"];
  const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [header.join(";")];
  (batches || []).filter(b => (b.prodDate || "").startsWith(monthVal)).forEach(b => {
    const ings = (b.ingredients && b.ingredients.length) ? b.ingredients : [{}];
    ings.forEach(i => lines.push([
      formatDateIT(b.prodDate), b.finalLot, b.recipeName, b.qty || "",
      b.expDate ? formatDateIT(b.expDate) : "", b.operator,
      i.name || "", i.brand || "", i.code || "", i.lot || "", i.exp || ""
    ].map(esc).join(";")));
  });
  return lines.join("\n");
}
function exportMonthlyCSV() {
  const monthVal = document.getElementById("reportMonthInput")?.value || getLocalTodayISO().slice(0, 7);
  const matching = (state.batches || []).filter(b => (b.prodDate || "").startsWith(monthVal));
  if (!matching.length) { alert(`Nessuna produzione trovata per il mese ${monthVal}.`); return; }
  const blob = new Blob(["\uFEFF" + buildMonthlyCsv(monthVal, state.batches)], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `Registro_Mensile_DolceFollia_${monthVal}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function ensureMonthlyCsvButton() {
  if (document.getElementById("monthlyCsvBtn")) return;
  const pdfBtn = Array.from(document.querySelectorAll("button"))
    .find(b => (b.getAttribute("onclick") || "").includes("generatePeriodReportPDF('month')"));
  if (!pdfBtn || !pdfBtn.parentElement) return;
  const btn = document.createElement("button");
  btn.id = "monthlyCsvBtn";
  btn.className = "btn btn-success";
  btn.style.cssText = "width:100%; margin-bottom:8px; font-size:14px; min-height:48px;";
  btn.textContent = "📊 Scarica Registro del Mese (.CSV / Excel)";
  btn.onclick = exportMonthlyCSV;
  pdfBtn.parentElement.after(btn);
}
function ensureDdtRawToggle() {
  const pre = document.getElementById("ddtRawOcrText");
  if (!pre || document.getElementById("ddtRawToggleBtn")) return;
  const details = pre.closest("details");
  const summary = details ? details.querySelector("summary") : null;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "ddtRawToggleBtn";
  btn.className = "btn btn-outline ddt-raw-toggle";
  btn.textContent = "🔍 Mostra testo letto dal documento";
  pre.classList.add("hidden");
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    const open = pre.classList.toggle("hidden") === false;
    btn.textContent = open ? "🔍 Nascondi testo letto dal documento" : "🔍 Mostra testo letto dal documento";
    if (open && !pre.textContent.trim()) pre.textContent = "(nessun testo letto)";
  });
  if (details) { details.replaceWith(btn); btn.after(pre); }
  else pre.before(btn);
}
function updateDdtField(idx, field, value) {
  if (ddtParsedItems[idx]) ddtParsedItems[idx][field] = value;
  renderDdtReviewRows();
}

function countWarehouseAlerts() {
  let expired = 0, warning = 0, suspicious = 0, expiring7 = 0, expiring30 = 0;
  (state.materials || []).forEach(mat => {
    if (isSuspiciousMaterialName(mat.name)) suspicious++;
    normalizeMaterialStructure(mat);
    if (!mat.lots.length) warning++;
    mat.lots.forEach(l => {
      const st = expiryStatus(l.exp, l.lot);
      if (st.level === "expired") expired++;
      else if (st.days !== null && st.days <= 7) expiring7++;
      else if (st.days !== null && st.days <= 30) expiring30++;
      else if (st.level === "warning") warning++;
    });
  });
  return { expired, warning, suspicious, expiring7, expiring30 };
}

function renderDashboard() {
  const hello = document.getElementById("dashboardHello");
  if (!hello) return;
  const today = getLocalTodayISO();
  const todayCount = (state.batches || []).filter(b => b.prodDate === today).length;
  hello.textContent = `Ciao, ${state.operator || "operatore"}`;
  document.getElementById("dashboardSub").textContent = `${todayCount} produzioni registrate oggi • ${state.recipes?.length || 0} ricette • ${state.materials?.length || 0} materie prime`;
  const alerts = countWarehouseAlerts();
  const box = document.getElementById("dashboardAlerts");
  const parts = [];
  if (alerts.expired) parts.push(`<button class="dashboard-alert expired" onclick="switchTab('tab-lotti')">🔴 ${alerts.expired} lotti scaduti in magazzino — tocca per controllare</button>`);
  if (alerts.expiring7) parts.push(`<button class="dashboard-alert warning" onclick="switchTab('tab-lotti')">🟠 ${alerts.expiring7} lotti in scadenza entro 7 giorni — usali per primi</button>`);
  if (alerts.expiring30) parts.push(`<button class="dashboard-alert warning" onclick="switchTab('tab-lotti')">🟡 ${alerts.expiring30} lotti in scadenza entro 30 giorni</button>`);
  if (alerts.warning) parts.push(`<button class="dashboard-alert warning" onclick="switchTab('tab-lotti')">🟡 ${alerts.warning} lotti senza scadenza o da scansionare</button>`);
  if (alerts.suspicious) parts.push(`<button class="dashboard-alert warning" onclick="switchTab('tab-lotti')">🧹 ${alerts.suspicious} voci da correggere perché il nome non è chiaro</button>`);
  if (!parts.length) parts.push(`<div class="dashboard-alert ok">🟢 Nessun avviso importante in magazzino</div>`);
  box.innerHTML = parts.join("");
  // v43: avvisi magazzino in fondo alla pagina Produzione, parte superiore pulita.
  // L'avviso sul singolo lotto resta sulla riga ingrediente quando si usa quel lotto.
  const tabProd = document.getElementById("tab-prod");
  if (tabProd && !document.getElementById("warehouseAlertsCard")) {
    const wrap = document.createElement("div");
    wrap.id = "warehouseAlertsCard";
    wrap.className = "card";
    wrap.innerHTML = '<div class="card-title">Controllo magazzino</div>';
    wrap.appendChild(box);
    tabProd.appendChild(wrap);
  }
  const recent = getRecentRecipeIds().map(id => state.recipes.find(r => r.id === id)).filter(Boolean).slice(0,5);
  const recentBox = document.getElementById("recentRecipesBox");
  recentBox.innerHTML = recent.length ? `<div class="recent-title">Ultime ricette usate</div><div class="recent-recipes">${recent.map(r => `<button class="btn recent-recipe-btn" onclick="selectRecipeById('${r.id}')">${escapeHtml(cleanDisplayText(r.name))}</button>`).join("")}</div>` : "";
}

function renderProductionSummary() {
  const box = document.getElementById("productionSummary");
  if (!box) return;
  const recId = document.getElementById("recipeSelect")?.value;
  const rec = state.recipes.find(r => r.id === recId);
  const prodDate = document.getElementById("prodDate")?.value || getLocalTodayISO();
  const finalLot = document.getElementById("finalLotInput")?.value || "-";
  const expired = currentRecipeRows.filter(r => expiryStatus(r.exp, r.lot).level === "expired");
  const warnings = currentRecipeRows.filter(r => expiryStatus(r.exp, r.lot).level === "warning");
  box.innerHTML = `
    <div><strong>Prodotto:</strong> ${escapeHtml(cleanDisplayText(rec?.name, "Nessuna ricetta selezionata"))}</div>
    <div><strong>Operatore:</strong> ${escapeHtml(state.operator || "-")} • <strong>Data:</strong> ${formatDateIT(prodDate)}</div>
    <div><strong>Lotto finale:</strong> <span class="summary-lot">${escapeHtml(finalLot)}</span></div>
    <div><strong>Ingredienti:</strong> ${currentRecipeRows.length}${expired.length ? ` • <span style="color:#b91c1c;font-weight:900;">${expired.length} scaduti</span>` : ""}${warnings.length ? ` • <span style="color:#92400e;font-weight:900;">${warnings.length} da controllare</span>` : ""}</div>`;
}

function tryNextLogoFallback(imgEl) {
  const idx = parseInt(imgEl.dataset.logoIdx || "0", 10) + 1;
  if (idx < LOGO_CANDIDATES.length) {
    imgEl.dataset.logoIdx = String(idx);
    imgEl.src = LOGO_CANDIDATES[idx];
  } else {
    imgEl.style.display = "none";
  }
}

function initLogos() {
  const img = document.getElementById("appHeaderLogo");
  if (img) {
    img.dataset.logoIdx = "0";
    img.src = LOGO_CANDIDATES[0];
  }
}

function injectQuickRecipeUI() {
  const sel = document.getElementById("recipeSelect");
  if (!sel || document.getElementById("quickRecipeToolbar")) return;
  const bar = document.createElement("div");
  bar.id = "quickRecipeToolbar";
  bar.style.cssText = "display:flex; gap:6px; flex-wrap:wrap; margin-top:-4px; margin-bottom:10px;";
  bar.innerHTML = `
    <button type="button" class="btn btn-purple btn-sm" onclick="createRecipeOnTheFly()" style="flex:1; min-width:165px;">
      ✨ Nuova Ricetta al Volo
    </button>
    <button type="button" class="btn btn-outline btn-sm" onclick="clearCurrentRecipeRows()" style="flex:0 0 auto;">
      🧹 Svuota Foglio
    </button>
  `;
  sel.insertAdjacentElement("afterend", bar);
}

async function createRecipeOnTheFly() {
  const name = prompt("Nome della nuova ricetta composta (es. Pasticcini Crema e Amarena, Crostata alla Frutta):");
  if (name === null) return;
  const cleanName = name.trim();
  if (!cleanName) {
    alert("Inserisci un nome valido per la ricetta.");
    return;
  }

  let rec = state.recipes.find(r => r.name.toLowerCase() === cleanName.toLowerCase());
  if (!rec) {
    rec = {
      id: "r_" + Date.now(),
      name: cleanName,
      materialIds: []
    };
    state.recipes.push(rec);
    addAuditLog("Nuova Ricetta al Volo", `Creata "${cleanName}" direttamente in Produzione`);
    await saveStateToCloud();
  }

  renderRecipeSelect();
  document.getElementById("recipeSelect").value = rec.id;
  currentRecipeRows = (rec.materialIds || []).map(id => buildRowFromMaterialId(id)).filter(Boolean);
  renderProdIngredients();
  alert(`✅ Ricetta "${cleanName}" selezionata!\n\nOra usa "+ Semilavorato Interno" (per richiamare Frolla, Crema, Pan di Spagna già prodotti) e "+ Ingrediente" per completarla, poi premi "Salva Composizione" per memorizzarla.`);
}

function clearCurrentRecipeRows() {
  if (!currentRecipeRows.length) return;
  if (!confirm("Svuotare gli ingredienti attualmente caricati in questo foglio di lavoro?")) return;
  currentRecipeRows = [];
  renderProdIngredients();
}

function normalizeMaterialStructure(mat) {
  if (!Array.isArray(mat.lots)) {
    mat.lots = [];
    if (mat.lot && mat.lot !== "DA SCANSIONARE") {
      mat.lots.push({
        lotId: "lot_" + Math.random().toString(36).slice(2, 8),
        lot: mat.lot,
        brand: mat.brand || "-",
        code: mat.code || "-",
        exp: mat.exp || "-",
        photo: mat.photo || "",
        addedAt: new Date().toISOString()
      });
    }
  } else {
    mat.lots.forEach(l => {
      if (!l.brand) l.brand = mat.brand || "-";
      if (!l.code) l.code = mat.code || "-";
    });
  }
  syncPrimaryMaterialFields(mat);
  return mat;
}

function syncPrimaryMaterialFields(mat) {
  if (mat.lots && mat.lots.length > 0) {
    const latest = mat.lots[mat.lots.length - 1];
    mat.lot = latest.lot;
    mat.brand = latest.brand || mat.brand || "-";
    mat.code = latest.code || mat.code || "-";
    mat.exp = latest.exp || "-";
    if (latest.photo) mat.photo = latest.photo;
  } else {
    mat.lot = "DA SCANSIONARE";
    mat.exp = "-";
  }
}

function addAuditLog(action, details) {
  if (!Array.isArray(state.auditLogs)) state.auditLogs = [];
  state.auditLogs.unshift({
    id: "log_" + Date.now() + "_" + Math.random().toString(36).slice(2, 5),
    timestamp: new Date().toISOString(),
    operator: state.operator || "Cristian",
    action,
    details
  });
  if (state.auditLogs.length > 350) state.auditLogs.length = 350;
}

function setCloudBadge(mode, text) {
  const el = document.getElementById("cloudSyncBadge");
  if (!el) return;
  el.className = "sync-pill " + (mode || "");
  el.textContent = text;
}

function showLastCloudError() {
  if (lastCloudError) {
    alert("Dettaglio sincronizzazione Cloud:\n" + lastCloudError);
  } else {
    alert(`✅ Sincronizzazione Cloud attiva (Riga: ${activeCloudRowId})! Tutti gli operatori vedono gli stessi dati in tempo reale.`);
  }
}


/* ================= FOGLI CARTACEI 31/12/2026 (v39) =================
   Cristian ha fotografato 8 Schede Lavorazione cartacee (6 torte
   semifreddo del 09/12/2026, Panettone Classico 08/12/2026,
   Panettone Gocce di Cioccolato 19/11/2026) e ha confermato le
   letture il 31/12/2026: si aggiungono ricette e schede con i
   lotti scritti sui fogli, quantita' e scadenza vuote, firma
   Cristian. Importazione una sola volta (flag nello stato) e
   senza doppioni: ricette/materie riconosciute per nome, schede
   per id fisso o ricetta+lotto finale+data. Se una ricetta o una
   materia esiste gia', si riusa e si aggiungono solo gli
   ingredienti/lotti mancanti. */
let paperImportPendingSave = false;
const PAPER_SHEETS_V39 = [
  { id:"semifreddo-oreo", name:"Semifreddo Oreo (anche trancetto)", prodDate:"2026-12-09", finalLot:"091226", ingredients:[
    ["Panna","Debic","10HGWP9"],["Formaggio","Debic","23012027"],["Zucchero","Diamant","L0764700"],
    ["Colla di pesce","Bloom 170","66385"],["Pasta Oreo","Nordpol","U7A41501"],
    ["Biscotto Oreo","Originale","OPAG153421"],["Pasta frolla","Burro","021226"],["Grassa","IRCA","26300046"]] },
  { id:"semifreddo-sette-veli", name:"Semifreddo Sette Veli", prodDate:"2026-12-09", finalLot:"091226", ingredients:[
    ["Panna","Debic","10HGWP9"],["Formaggio","Debic","23012027"],["Colla di pesce","Bloom 170","66385"],
    ["Zucchero","Diamant","L0764700"],["Cioccolato fondente","Chocovic","2610572548"],
    ["Nutella","IRCA","26I3F00241162"],["Pasta nocciola","Elenka","L260707"],
    ["Liquore Rhum","Valbruna","L0019826"],["Grassa","IRCA","26300046"],["Nutella nocciola","GLF","26235"]] },
  { id:"semifreddo-kinder-bueno", name:"Semifreddo Kinder Bueno", prodDate:"2026-12-09", finalLot:"091226", ingredients:[
    ["Panna","Debic","10HGWP9"],["Formaggio","Debic","23012027"],["Colla di pesce","Bloom 170","66385"],
    ["Zucchero","Diamant","L0764700"],["Pasta nocciola","Elenka","L260707"],
    ["Nutella nocciola","GLF","26235"],["Nutella","IRCA","26I3F00241162"]] },
  { id:"cheesecake-limone", name:"Cheesecake Limone", prodDate:"2026-12-09", finalLot:"091226", ingredients:[
    ["Panna","Debic","10HGWP9"],["Formaggio","Debic","23012027"],["Colla di pesce","Bloom 170","66385"],
    ["Zucchero","Diamant","L0764700"],["Pasta frolla","Burro","021226"],
    ["Polpa limone","Boiron","N225035AA"],["Pasta limone","Elenka","L260102"]] },
  { id:"panettone-classico", name:"Panettone Classico", prodDate:"2026-12-08", finalLot:"081226", ingredients:[
    ["Goldenmix","Braims","10095114"],["Naturvis","Braims","10103851"],
    ["Farina panettone","Passini","17072026"],["Burro","Corman","L26296"],
    ["Zucchero","Diamant","L0764700"],["Tuorli","Aia","L05442196"],
    ["Aroma panettone","Modearome","L231870"],["Aroma vaniglina","","L230675"],
    ["Canditi","Cesarin","26161"],["Uvetta","",""],["Granella di zucchero","Pinin Pero","2025"]] },
  { id:"panettone-gocce-cioccolato", name:"Panettone Gocce di Cioccolato", prodDate:"2026-11-19", finalLot:"191126", ingredients:[
    ["Goldenmix","Braims","10095114"],["Naturvis","Braims","10103851"],
    ["Farina panettone","Passini","17072026"],["Burro","Corman","L26296"],
    ["Zucchero","Diamant","L0764700"],["Tuorli","Aia","L05442196"],
    ["Gocce di cioccolato","Callebaut","2531853072"],
    ["Aroma panettone","Modearome","L231870"],["Aroma vaniglina","","L230675"]] },
  { id:"semifreddo-limone", name:"Semifreddo Limone", prodDate:"2026-12-09", finalLot:"091226", ingredients:[
    ["Panna","Debic","10HGWP9"],["Formaggio","Debic","23012027"],["Colla di pesce","Bloom 170","66385"],
    ["Zucchero","Diamant","L0764700"],["Pasta frolla","Burro","021226"],
    ["Pasta limone","Elenka","L260102"],["Pan di Spagna","","081226"],
    ["Liquore limone","Ruffini","A26052026"],["Glassa limone","Cover","26P074"]] },
  { id:"semifreddo-cocco-nutella", name:"Semifreddo Cocco e Nutella", prodDate:"2026-12-09", finalLot:"091226", ingredients:[
    ["Panna","Debic","10HGWP9"],["Formaggio","Debic","23012027"],["Colla di pesce","Bloom 170","66385"],
    ["Zucchero","Diamant","L0764700"],["Nutella","IRCA","26I3F00241162"],
    ["Pasta cocco","La Preferita","L507408"],["Farina di cocco","Genova","26051"],
    ["Pasta frolla","Burro","021226"],["Pan di Spagna","Tronchetto","091226"],
    ["Liquore cocco","Ruffini","A17032025"]] }
];

function paperSlug(value) {
  return normalizeAliasKey(value).toLowerCase().replace(/\s+/g, "-");
}

function importPaperSheetsV39() {
  if (state.paperSheetsImportV39) return 0;
  if (!Array.isArray(state.materials)) state.materials = [];
  if (!Array.isArray(state.recipes)) state.recipes = [];
  if (!Array.isArray(state.batches)) state.batches = [];
  let added = 0;

  PAPER_SHEETS_V39.forEach(sheet => {
    const rows = sheet.ingredients.map(([name, brand, lot]) => {
      // "Zucchero" del foglio = zucchero semolato del magazzino (alias v38);
      // prova anche il nome senza "di" (Colla di pesce / Colla pesce).
      const lookupNames = [name, name.replace(/\s+di\s+/i, " ")];
      if (normalizeAliasKey(name) === "ZUCCHERO") lookupNames.unshift("Zucchero semolato");
      let mat = null;
      for (const candidate of lookupNames) {
        mat = findMaterialByIngredientName(candidate);
        if (mat) break;
      }
      if (!mat) {
        const matName = normalizeAliasKey(name) === "ZUCCHERO" ? "Zucchero semolato" : name;
        mat = normalizeMaterialStructure({
          id: "mat_paper_" + paperSlug(matName), name: matName,
          brand: brand || "-", code: "-", lot: "DA SCANSIONARE", exp: "-", lots: []
        });
        state.materials.push(mat);
        added++;
      }
      normalizeMaterialStructure(mat);
      let lotId = "";
      if (lot) {
        const existingLot = (mat.lots || []).find(l => normalizeKey(l.lot) === normalizeKey(lot));
        if (existingLot) {
          lotId = existingLot.lotId || "";
        } else {
          lotId = "lot_paper_" + paperSlug(name) + "_" + paperSlug(lot);
          const lotObj = { lotId, lot, brand: brand || "-", code: "-", exp: "-",
            photo: "", addedAt: sheet.prodDate + "T11:00:00.000Z" };
          // In testa se ci sono lotti piu' recenti: il lotto del foglio
          // resta nello storico senza diventare quello principale.
          if (mat.lots.length) mat.lots.unshift(lotObj); else mat.lots.push(lotObj);
          syncPrimaryMaterialFields(mat);
          added++;
        }
      }
      return { isSemi: false, matId: mat.id, name, brand: brand || "-", code: "-",
        lot: lot || "-", exp: "-",
        selectedLotId: lotId ? (mat.id + "|" + lotId) : "", sourceMaterialName: name };
    });

    let rec = state.recipes.find(r => normalizeAliasKey(r.name) === normalizeAliasKey(sheet.name));
    if (!rec) {
      rec = { id: "r_paper_" + sheet.id, name: sheet.name, materialIds: [] };
      state.recipes.push(rec);
      added++;
    }
    if (!Array.isArray(rec.materialIds)) rec.materialIds = [];
    rows.forEach(row => {
      if (!rec.materialIds.includes(row.matId)) { rec.materialIds.push(row.matId); added++; }
    });

    const batchId = "batch_paper_" + sheet.id;
    const existingBatch = state.batches.find(b => b.id === batchId ||
      (b.finalLot === sheet.finalLot && b.prodDate === sheet.prodDate &&
       normalizeAliasKey(b.recipeName) === normalizeAliasKey(sheet.name)));
    if (!existingBatch) {
      state.batches.push({
        id: batchId, recipeId: rec.id, recipeName: sheet.name,
        prodDate: sheet.prodDate, finalLot: sheet.finalLot, qty: "", expDate: "",
        operator: "Cristian", createdAt: sheet.prodDate + "T11:00:00.000Z",
        ingredients: rows
      });
      added++;
    }
  });

  state.batches.sort((a, b) =>
    String(b.createdAt || b.prodDate || "").localeCompare(String(a.createdAt || a.prodDate || "")));
  state.paperSheetsImportV39 = true;
  if (added > 0) {
    paperImportPendingSave = true;
    if (!Array.isArray(state.auditLogs)) state.auditLogs = [];
    if (!state.auditLogs.some(l => l.id === "log_paper_sheets_v39")) {
      state.auditLogs.unshift({
        id: "log_paper_sheets_v39", timestamp: new Date().toISOString(),
        operator: "Cristian", action: "Importazione fogli cartacei",
        details: "Aggiunte 8 ricette e 8 schede dai fogli fotografati il 31/12/2026 (semifreddi 091226, panettoni 081226 e 191126), senza scadenza"
      });
    }
  }
  return added;
}


/* ================= DOSI RICETTE v42 (02/01/2027) =================
   Dosi trascritte dai fogli ricette del laboratorio (2 PDF + foto Pizza),
   confermate da Cristian. Importate una sola volta: collegate alle ricette
   esistenti per nome; le ricette mancanti vengono create. Le dosi si vedono
   in Produzione sopra gli ingredienti e dal pulsante Dosi in Ricette. */
const RECIPE_DOSES_V42 = [{"name": "Base mousse frutta", "category": "Torte e semifreddi", "rows": [{"d": "1 lt", "i": "panna"}, {"d": "50 gr", "i": "top-mousse"}, {"d": "250gr", "i": "zucchero"}, {"d": "150 gr", "i": "formaggio morbido (philadelphia)"}, {"d": "100 gr", "i": "crema"}, {"d": "12 gr", "i": "fogli di gelatina"}]}, {"name": "Base x mousse tuorli", "category": "Torte e semifreddi", "rows": [{"d": "1lt", "i": "tuorli"}, {"d": "1lt", "i": "panna fresca"}, {"d": "1lt", "i": "latte"}, {"d": "800 gr", "i": "zucchero"}, {"d": "6 gr", "i": "acido x crema"}, {"d": "12 gr", "i": "colla di pesce"}, {"d": "", "i": "Vaniglia"}]}, {"name": "Canasta", "category": "Torte e semifreddi", "rows": [{"d": "3 kg", "i": "farina americana"}, {"d": "2 kg", "i": "farina italiana"}, {"d": "200 gr", "i": "zucchero"}, {"d": "100 gr", "i": "glucosio"}, {"d": "100 gr", "i": "sale"}, {"d": "500 gr", "i": "margarina"}, {"d": "300 gr", "i": "panna fresca"}, {"d": "150 gr", "i": "lievito"}, {"d": "100 gr", "i": "olio di semi"}, {"d": "50 gr", "i": "miglioratore"}]}, {"name": "Caprese", "category": "Torte e semifreddi", "rows": [{"d": "1.500 gr", "i": "uova"}, {"d": "1.400 gr", "i": "zucchero"}, {"d": "1.400 gr", "i": "burro fresco"}, {"d": "800 gr", "i": "cioccolato fondente 1°"}, {"d": "900 gr", "i": "mandorle tostate"}, {"d": "300 gr", "i": "cacao"}, {"d": "3 tapino", "i": "strega 40"}, {"d": "", "i": "Vaniglia"}, {"d": "200gm", "i": "panna fresca (a mano)"}]}, {"name": "Cheesecake a forno", "category": "Torte e semifreddi", "rows": [{"d": "2 kg", "i": "Philadelphia"}, {"d": "400 gr", "i": "panna fresco"}, {"d": "400 gr", "i": "zucchero"}, {"d": "8", "i": "uova"}, {"d": "4", "i": "tuorli e succo di limone"}, {"d": "", "i": "Vaniglia"}]}, {"name": "Cheesecake alla ricotta e mirtilli semifrerdo(fragoline)", "category": "Torte e semifreddi", "rows": [{"d": "", "i": "Base disco di biscotti"}, {"d": "400 gr", "i": "mascarpone"}, {"d": "1,200 kg", "i": "ricotta fresca"}, {"d": "400 gr", "i": "yogurt greco o magro"}, {"d": "", "i": "X la grassa"}, {"d": "250 gr", "i": "burro fresco"}, {"d": "25 gr", "i": "colla di pesce"}, {"d": "800 gr", "i": "mirtilli o fragolina"}, {"d": "120gr", "i": "zucchero semolato"}, {"d": "", "i": "Succo di limone"}]}, {"name": "Mousse al cioccolato bianco", "category": "Torte e semifreddi", "rows": [{"d": "1lt", "i": "panna fresca"}, {"d": "2,200 kg", "i": "cioccolato bianco 1°"}, {"d": "500 gr", "i": "bese x mousse"}, {"d": "2 lt", "i": "panna fresca (Montare)"}, {"d": "10 gr", "i": "colla di pesce"}]}, {"name": "Mousse cioccolato al latte", "category": "Torte e semifreddi", "rows": [{"d": "1 lt", "i": "panna fresca"}, {"d": "2 kg", "i": "cioccolato al latte"}, {"d": "500 gr", "i": "base x mousse"}, {"d": "2 lt", "i": "panna lucida (Montare)"}, {"d": "10 gr", "i": "colla di pesce"}]}, {"name": "Mousse cioccolato bianco", "category": "Torte e semifreddi", "rows": [{"d": "500 gr", "i": "panna"}, {"d": "1,100 kg", "i": "cioccolato bianco 1°"}, {"d": "250 gr", "i": "base Giulia"}, {"d": "2 lt", "i": "panna (a parte montare pochissimo)"}]}, {"name": "Mousse cioccolato fondente", "category": "Torte e semifreddi", "rows": [{"d": "500 gr", "i": "panna"}, {"d": "100 gr", "i": "miele"}, {"d": "1 kg", "i": "cioccolato fondente"}, {"d": "250 gr", "i": "cioccolato Caffarel"}, {"d": "1 lt", "i": "panna (a parte montare)"}, {"d": "150 gr", "i": "base"}]}, {"name": "Mousse cioccolato fondente", "category": "Torte e semifreddi", "rows": [{"d": "1lt", "i": "panna fresca"}, {"d": "1,800 gr", "i": "cioccolato fondente 1°"}, {"d": "500 gr", "i": "bese x mousse"}, {"d": "2 lt", "i": "manna fresca"}]}, {"name": "Panna cotta", "category": "Torte e semifreddi", "rows": [{"d": "1 lt", "i": "panna fresca"}, {"d": "150 gr", "i": "zucchero"}, {"d": "3 foglio", "i": "colla di pesce"}, {"d": "", "i": "Vaniglia"}]}, {"name": "Red velvet", "category": "Torte e semifreddi", "rows": [{"d": "1,100 kg", "i": "burro fresco"}, {"d": "1,600 kg", "i": "zucchero"}, {"d": "4 cucchiaini", "i": "cacao"}, {"d": "1,650 kg", "i": "farina"}, {"d": "Un pizzico", "i": "sale"}, {"d": "4 bustine", "i": "vaniglia"}, {"d": "4 cucchiaini", "i": "bicarbonato"}, {"d": "4 cucchiaini", "i": "aceto bianco"}, {"d": "12", "i": "uova"}, {"d": "1,250", "i": "latte con un limone"}, {"d": "1,500 lt", "i": "panna fresca (X il ripieno)"}, {"d": "1 kg", "i": "mascarpone"}, {"d": "1 kg", "i": "Philadelphia"}, {"d": "500 gr", "i": "zucchero"}]}, {"name": "Sacher", "category": "Torte e semifreddi", "rows": [{"d": "Kg 1,400", "i": "burro fresco"}, {"d": "Gr 800", "i": "zucchero"}, {"d": "", "i": "Vaniglia e caffè liofilizzato"}, {"d": "1,200 lt", "i": "tuorli"}, {"d": "800 gr", "i": "uova intere"}, {"d": "2 kg", "i": "cioccolato 1° sciogliere 350gr di burro con i cioccolato"}, {"d": "Kg 1,400", "i": "polvere di mandorle"}, {"d": "750 gr", "i": "farina x frolle"}, {"d": "60 gr", "i": "lievito in polvere"}, {"d": "", "i": "Montare a parte"}, {"d": "1,8 lt", "i": "albume"}, {"d": "800 gr", "i": "zucchero"}]}, {"name": "Testa di moro", "category": "Torte e semifreddi", "rows": [{"d": "30", "i": "uova divise"}, {"d": "510 gr", "i": "zucchero"}, {"d": "630 gr", "i": "farina"}, {"d": "", "i": "Succo di limone o aceto"}]}, {"name": "Tiramisù", "category": "Torte e semifreddi", "rows": [{"d": "5 lt", "i": "panna fresca"}, {"d": "1 kg", "i": "zucchero"}, {"d": "1 lt", "i": "tuorli pastorizzati"}, {"d": "6oo gr", "i": "zucchero"}, {"d": "5 kg", "i": "mascarpone"}, {"d": "50 gr", "i": "colla di pesce"}, {"d": "", "i": "Pasta tiramisù"}, {"d": "", "i": "Pasta zabaine"}]}, {"name": "Tiramisù", "category": "Torte e semifreddi", "rows": [{"d": "2,500 lt", "i": "panna montata"}, {"d": "150 gr", "i": "top-mousse"}, {"d": "500 gr", "i": "zucchero"}, {"d": "200 gr", "i": "base per mousse"}, {"d": "400 gr", "i": "bianco d'uovo"}, {"d": "300 gr", "i": "zucchero"}, {"d": "800 gr", "i": "tuorli"}, {"d": "600 gr", "i": "zucchero"}, {"d": "2,500 gr", "i": "mascarpone"}, {"d": "30 gr", "i": "gelatina a fogli"}]}, {"name": "Torta fette al latte", "category": "Torte e semifreddi", "rows": [{"d": "800 gr", "i": "farina 00"}, {"d": "150 gr", "i": "cacao amaro"}, {"d": "25", "i": "uova"}, {"d": "550 gr", "i": "zucchero semolato"}, {"d": "", "i": "Lievito"}, {"d": "", "i": "Aromi vaniglia"}, {"d": "un pizzico", "i": "sale"}]}, {"name": "Torta pan di stelle", "category": "Torte e semifreddi", "rows": [{"d": "", "i": "Base biscotti pan di stelle"}, {"d": "4 lt", "i": "panna fresca"}, {"d": "600 gr", "i": "zucchero"}, {"d": "1,200 lt", "i": "latte"}, {"d": "Un poco", "i": "caffè"}, {"d": "12 gr", "i": "colla di pesce"}]}, {"name": "Frolla deliziose", "category": "Impasti e basi", "rows": [{"d": "600 gr", "i": "farina di nocciole"}, {"d": "5 kg", "i": "zucchero"}, {"d": "6 kg", "i": "margarina"}, {"d": "1 kg", "i": "fecola"}, {"d": "3 lt", "i": "uova (2 lt tuorli e 1 lt intere)"}, {"d": "1 cucchiaio", "i": "cannella"}, {"d": "", "i": "Vaniglia"}, {"d": "11 kg", "i": "farina"}]}, {"name": "Frolla per frolle", "category": "Impasti e basi", "rows": [{"d": "1,700 kg", "i": "strutto"}, {"d": "500 gr", "i": "zucchero a velo"}, {"d": "500 gr", "i": "fecola"}, {"d": "250 gr", "i": "burro"}, {"d": "1,400 kg", "i": "zucchero semolato"}, {"d": "1,700 lt", "i": "uova\\rosse"}, {"d": "25 gr", "i": "sale"}, {"d": "5 kg", "i": "farina"}, {"d": "", "i": "Ammoniaca"}]}, {"name": "Frolla x deliziose", "category": "Impasti e basi", "rows": [{"d": "6 kg", "i": "margarina"}, {"d": "4,400 kg", "i": "zucchero"}, {"d": "50 gr", "i": "sale"}, {"d": "20 gr", "i": "ammoniaca"}, {"d": "2,600 lt", "i": "tuorli"}, {"d": "1 kg", "i": "fecola"}, {"d": "600 gr", "i": "farina di nocciole"}, {"d": "11 kg", "i": "farina x frolle"}, {"d": "", "i": "Aromi vaniglia cannella limone e arancio"}]}, {"name": "Montata sulle carte", "category": "Impasti e basi", "rows": [{"d": "30", "i": "uova divise"}, {"d": "350 gr", "i": "zucchero"}, {"d": "500 gr", "i": "farina"}, {"d": "un po", "i": "aceto (nei albumi)"}]}, {"name": "Pan di spagna a cioccolato", "category": "Impasti e basi", "rows": [{"d": "110", "i": "uova"}, {"d": "3,200 kg", "i": "zucchero"}, {"d": "1,100kg", "i": "b+s"}, {"d": "2.500 kg", "i": "farina divella"}, {"d": "200 gr", "i": "cacao"}, {"d": "un po", "i": "Aromi vaniglia e un po di lievitor"}]}, {"name": "Pan di spagna bianco", "category": "Impasti e basi", "rows": [{"d": "110", "i": "uova intere piu 10 tuorli"}, {"d": "3,200 gr", "i": "zucchero"}, {"d": "1,100 kg", "i": "b+s"}, {"d": "3,200 kg", "i": "farina divella"}, {"d": "", "i": "Aromi vaniglia lievito"}, {"d": "100 gr", "i": "acqua"}]}, {"name": "Pasta al burro x 10 kg", "category": "Impasti e basi", "rows": [{"d": "5,500 kg", "i": "burro fresco"}, {"d": "2 kg", "i": "zucchero semolato"}, {"d": "2,400 kg", "i": "zucchero a velo"}, {"d": "2 lt", "i": "tuorli"}, {"d": "q.b.", "i": "sale"}, {"d": "20 gr", "i": "lievito in polvere"}, {"d": "800 gr", "i": "uova intere"}, {"d": "10 kg", "i": "farina x frolle"}]}, {"name": "Pasta brisè(pasta frolla rustica", "category": "Impasti e basi", "rows": [{"d": "1 kg", "i": "farina x frolle"}, {"d": "80 gr", "i": "zucchero"}, {"d": "30 gr", "i": "sale"}, {"d": "500 gr", "i": "strutto e poco burro"}, {"d": "8", "i": "uova(tuorli e intere)circa 300gr"}, {"d": "5 gr", "i": "ammoniaca"}, {"d": "", "i": "Pepe"}, {"d": "50 gr", "i": "formaggio"}, {"d": "", "i": "Noce moscata"}]}, {"name": "Pasta frolla", "category": "Impasti e basi", "rows": [{"d": "400 gr", "i": "zucchero"}, {"d": "500 gr", "i": "burro margarina"}, {"d": "4", "i": "uova — o rosse"}, {"d": "", "i": "Aromi"}, {"d": "1 kg", "i": "farina \"00\""}]}, {"name": "Pasta frolla al cioccolato", "category": "Impasti e basi", "rows": [{"d": "1,800 kg", "i": "burro fresco"}, {"d": "24", "i": "tuorli"}, {"d": "1,200 kg", "i": "zucchero"}, {"d": "300 gr", "i": "cacao"}, {"d": "3 kg", "i": "farina x frolle"}, {"d": "", "i": "Aromi vaniglia limone e arancio"}]}, {"name": "Pasta frolla x pastiera", "category": "Impasti e basi", "rows": [{"d": "1,500 kg", "i": "strutto"}, {"d": "500 gr", "i": "burro fresco"}, {"d": "2 kg", "i": "zucchero"}, {"d": "40 gr", "i": "sale"}, {"d": "6 gr", "i": "ammoniaca"}, {"d": "20", "i": "uova intere"}, {"d": "10", "i": "tuorli"}, {"d": "5 kg", "i": "farina x frolle"}, {"d": "", "i": "Aromi vaniglia limone arancio"}]}, {"name": "Tronchetto al cioccolato", "category": "Impasti e basi", "rows": [{"d": "100", "i": "uova freddissime"}, {"d": "3,100 kg", "i": "zucchero"}, {"d": "300 gr", "i": "zucchero invertito"}, {"d": "1,500 kg", "i": "b+s"}, {"d": "1,900", "i": "farina divella"}, {"d": "700 gr", "i": "cacao"}, {"d": "Un poco", "i": "glucosio"}, {"d": "", "i": "Aromi vaniglia"}]}, {"name": "Tronchetto bianco", "category": "Impasti e basi", "rows": [{"d": "100", "i": "uova freddissime"}, {"d": "1 kg", "i": "zucchero"}, {"d": "1 kg", "i": "farina"}, {"d": "400 gr", "i": "b+s"}, {"d": "80 gr", "i": "sverto"}, {"d": "", "i": "Aromi vaniglia"}]}, {"name": "Cioccolato x crema x 6 lt", "category": "Creme, glasse e basi dolci", "rows": [{"d": "6 lt", "i": "acqua"}, {"d": "2,400 kg", "i": "zucchero"}, {"d": "200 gr", "i": "glucosio"}, {"d": "2,100 kg", "i": "cacao"}, {"d": "6 gr", "i": "polvere x crema"}, {"d": "1,500 kg", "i": "regina"}, {"d": "q.b", "i": "olio"}]}, {"name": "Cioccolato x profitterol e crema", "category": "Creme, glasse e basi dolci", "rows": [{"d": "6 kg", "i": "cacao"}, {"d": "11 kg", "i": "zucchero"}, {"d": "100 gr", "i": "acido sorbico"}, {"d": "1,300 kg", "i": "destrosio o glucosio"}, {"d": "10,700 lt", "i": "acqua calda"}, {"d": "1,500 lt", "i": "olio"}, {"d": "400 gr", "i": "pasta nocciola"}, {"d": "5 lt", "i": "panna fresca"}, {"d": "", "i": "Vaniglia Alla fine"}, {"d": "1,500 kg", "i": "cioccolato fondente 1°"}, {"d": "7,500 kg", "i": "cioccolato caffarel"}, {"d": "250 gr", "i": "burro di cacao"}]}, {"name": "Crema a burro", "category": "Creme, glasse e basi dolci", "rows": [{"d": "2,700 kg", "i": "zucchero"}, {"d": "300 gr", "i": "glucosio"}, {"d": "600 gr", "i": "acqua"}, {"d": "10", "i": "uova"}, {"d": "10", "i": "tuorli"}, {"d": "100 gr", "i": "zucchero a velo"}, {"d": "1 cucchiaio", "i": "vaniglia"}, {"d": "3 kg", "i": "margarina"}, {"d": "500 gr", "i": "burro"}, {"d": "", "i": "Maraschino rum"}]}, {"name": "Crema al burro", "category": "Creme, glasse e basi dolci", "rows": [{"d": "3 kg", "i": "zucchero"}, {"d": "600 gr", "i": "acqua"}, {"d": "10", "i": "uova intere"}, {"d": "10", "i": "tuorli"}, {"d": "100 gr", "i": "zucchero a velo"}, {"d": "", "i": "Vaniglia"}, {"d": "3 kg", "i": "margarina"}, {"d": "500 gr", "i": "burro"}]}, {"name": "Crema bavarese", "category": "Creme, glasse e basi dolci", "rows": [{"d": "1 lt", "i": "latte"}, {"d": "250 gr", "i": "tuorli"}, {"d": "300 gr", "i": "zucchero"}, {"d": "32 gr", "i": "colla di pesce"}, {"d": "1 lt", "i": "panna montata"}, {"d": "", "i": "Vaca di vaniglia"}]}, {"name": "Crema pasticcera", "category": "Creme, glasse e basi dolci", "rows": [{"d": "9 kg", "i": "zucchero"}, {"d": "3 kg", "i": "farina"}, {"d": "40 gr", "i": "acido x crema"}, {"d": "60 gr", "i": "sale"}, {"d": "4 lt", "i": "tuorli"}, {"d": "27 lt", "i": "latte"}, {"d": "", "i": "Vaniglia e liquore"}, {"d": "40? / 50", "i": "acido (a mano)"}, {"d": "1.500 / 1.875", "i": "sobrawa [?] (a mano)"}]}, {"name": "Crema pasticcera x 30lt", "category": "Creme, glasse e basi dolci", "rows": [{"d": "9 kg", "i": "zucchero"}, {"d": "60 gr", "i": "sale"}, {"d": "40 gr", "i": "acido x crema"}, {"d": "2,200 kg", "i": "farina divella"}, {"d": "2,100 kg", "i": "sobrana"}, {"d": "3 lt", "i": "tuorli"}, {"d": "240 gr", "i": "burro fresco"}, {"d": "200 gr", "i": "liquore strega e maraschino"}, {"d": "28 lt", "i": "latte"}, {"d": "2 lt", "i": "acqua"}]}, {"name": "Glassa per torte", "category": "Creme, glasse e basi dolci", "rows": [{"d": "1 kg", "i": "zucchero a velo"}, {"d": "60 ml", "i": "acqua"}, {"d": "10 gr", "i": "colla di pesce"}, {"d": "140 gr", "i": "glucosio"}, {"d": "32 gr", "i": "burro"}]}, {"name": "Grassa bianca", "category": "Creme, glasse e basi dolci", "rows": [{"d": "1 lt", "i": "acqua"}, {"d": "2 kg", "i": "zucchero semolato"}, {"d": "2 kg", "i": "glucosio"}, {"d": "1.300 gr", "i": "latte"}, {"d": "120 gr", "i": "colla di pesce"}, {"d": "2 kg", "i": "cioccolato bianco 1°"}]}, {"name": "Grassa bianca ok", "category": "Creme, glasse e basi dolci", "rows": [{"d": "1 lt", "i": "panna fresca"}, {"d": "1.600 gr", "i": "cioccolato bianco di 1°"}, {"d": "200 gr", "i": "glucosio"}, {"d": "45 gr", "i": "colla di pesce"}]}, {"name": "Marzapane", "category": "Creme, glasse e basi dolci", "rows": [{"d": "2,100 kg", "i": "zucchero fondente"}, {"d": "2,100 kg", "i": "mandorle in polvere"}, {"d": "700 gr", "i": "liquore"}]}, {"name": "Pasta di mandorle", "category": "Creme, glasse e basi dolci", "rows": [{"d": "10 kg", "i": "mandorle pelate dolci"}, {"d": "1 kg", "i": "mandorle pelate amare"}, {"d": "12 kg", "i": "zucchero"}, {"d": "1,500lt", "i": "acqua"}, {"d": "", "i": "Scorza di limone"}]}, {"name": "Pasta reale bese", "category": "Creme, glasse e basi dolci", "rows": [{"d": "1 kg", "i": "marzapane"}, {"d": "300 gr", "i": "naspro"}]}, {"name": "Babà", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1 kg", "i": "farina americana"}, {"d": "400 gr", "i": "margarina"}, {"d": "20 gr", "i": "sale"}, {"d": "80 gr", "i": "zucchero"}, {"d": "40 gr", "i": "lievito di birra"}]}, {"name": "Brioche x 10kg", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "Kg 1,500", "i": "zucchero"}, {"d": "Kg 1,500", "i": "strutto"}, {"d": "200 gr", "i": "sale"}, {"d": "120 gr", "i": "miglioratore"}, {"d": "1 lt", "i": "latte"}, {"d": "20", "i": "uova intere"}, {"d": "20", "i": "tuorli"}, {"d": "200 gr", "i": "tuorli pastorizzati"}, {"d": "400 gr", "i": "lievito di birra"}, {"d": "Kg 5", "i": "farina italiana"}, {"d": "Kg 5", "i": "farina americana"}, {"d": "", "i": "Aromi vaniglia limone"}]}, {"name": "Brioche x 50", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "Kg 7,500", "i": "zucchero"}, {"d": "Kg 7,500", "i": "strutto"}, {"d": "1 Kg", "i": "sale"}, {"d": "6 gm", "i": "miglioratore"}, {"d": "5 LT", "i": "latte"}, {"d": "100", "i": "uova"}, {"d": "100", "i": "tuorli"}, {"d": "25 Kg", "i": "farina italiana"}, {"d": "25 Kg", "i": "farina americana"}, {"d": "1 Kg", "i": "lievita birra"}, {"d": "", "i": "aromi"}]}, {"name": "Cornettino integrali", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "2 kg", "i": "farina americana"}, {"d": "2 kg", "i": "farina italiana"}, {"d": "80 gr", "i": "sale"}, {"d": "60 gr", "i": "cacao"}, {"d": "5", "i": "uova intere e 4 tuorli"}, {"d": "800 gr", "i": "margarina"}, {"d": "150 gr", "i": "zucchero"}, {"d": "", "i": "Colore caramello un pò di latte"}, {"d": "30 gr", "i": "miglioratore"}, {"d": "", "i": "E panna fresca"}]}, {"name": "Cornettino rustico", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "4,800 kg", "i": "farina americana"}, {"d": "1,200 kg", "i": "farina italiana"}, {"d": "1,500 lt", "i": "panna fresca"}, {"d": "1 lt", "i": "uova"}, {"d": "600 gr", "i": "acqua"}, {"d": "300 gr", "i": "zucchero"}, {"d": "150 gr", "i": "sale"}, {"d": "300 gr", "i": "lievito di birra"}, {"d": "350 gr", "i": "margarina"}, {"d": "200 gr", "i": "latte"}, {"d": "X le 300 gr", "i": "burro a sfoglia x ogni 1 kg"}]}, {"name": "Cornetto x 9 kg", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "800 gr", "i": "zucchero"}, {"d": "200 gr", "i": "miglioratore"}, {"d": "180 gr", "i": "sale"}, {"d": "300 gr", "i": "miele"}, {"d": "300 gr", "i": "burro fresco"}, {"d": "400 gr", "i": "margarina"}, {"d": "600 gr", "i": "panna fresca"}, {"d": "18", "i": "uova"}, {"d": "7", "i": "tuorli"}, {"d": "3,500 lt", "i": "acqua"}, {"d": "9 kg", "i": "farina american / ITALIANA (correzione a mano)"}, {"d": "300 gr", "i": "margarina per 1kg di pasta"}, {"d": "gm 280", "i": "lievito"}]}, {"name": "Meringa x decorazione con ovosil", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1 Lt", "i": "acqua"}, {"d": "120 gr", "i": "ovosil"}, {"d": "2 kg", "i": "zucchero"}]}, {"name": "Panettone x 4", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "", "i": "PRE IMPASTO"}, {"d": "9.600 Kg", "i": "GOLDEN MIX"}, {"d": "2.400 g", "i": "NATURVI-5"}, {"d": "2.400 g", "i": "FARINA X PANETTONE"}, {"d": "3.600 litri", "i": "ACQUA"}, {"d": "1,6 litri/kg", "i": "TUORLI"}, {"d": "4 Kg", "i": "BURRO FRESCO"}, {"d": "32 g", "i": "LIEVITO BIRRA"}, {"d": "", "i": "IMPASTO"}, {"d": "6,4 Kg", "i": "GOLDEN MIX"}, {"d": "1.6 litri/kg", "i": "ACQUA"}, {"d": "3.2 Kg", "i": "ZUCCHERO"}, {"d": "2.400 kg litri", "i": "TUORLI"}, {"d": "4 Kg", "i": "BURRO FRESCO"}, {"d": "400 g", "i": "AROMA PANETTONE"}, {"d": "400 g", "i": "AROMA VANIGLIA"}]}, {"name": "Pasta sfoglia", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1 kg", "i": "farina italiana"}, {"d": "3 kg", "i": "farina americana"}, {"d": "400 gr", "i": "strutto"}, {"d": "80 gr", "i": "sale"}, {"d": "2 lt circa", "i": "acqua"}, {"d": "4 kg", "i": "burro a sfoglia"}]}, {"name": "Pasta sfoglia", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1 kg", "i": "farina \"0\""}, {"d": "1 kg", "i": "farina \"00\""}, {"d": "200 gr", "i": "sugna"}, {"d": "40 gr", "i": "sale"}, {"d": "1,800 kg", "i": "burro"}]}, {"name": "Pizza", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "", "i": "Criscito"}, {"d": "Kg 5", "i": "farina italiana"}, {"d": "1 kg", "i": "pasta acida"}, {"d": "20 gr", "i": "lievito di birra"}, {"d": "", "i": "Impasto"}, {"d": "1 kg", "i": "zucchero"}, {"d": "600 gr", "i": "miglioratore"}, {"d": "600 gr", "i": "sale"}, {"d": "Kg 1,500", "i": "strutto"}, {"d": "Kg 12", "i": "farina italiana"}, {"d": "Kg 8", "i": "farina americana"}, {"d": "500 gr", "i": "lievito di birra"}, {"d": "3 lt", "i": "latte"}, {"d": "8", "i": "uova"}]}, {"name": "Savoiardi", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1,500 lt", "i": "uova"}, {"d": "600 gr", "i": "farina"}, {"d": "700 gr", "i": "zucchero"}, {"d": "300 gr", "i": "b+s"}, {"d": "50 gr", "i": "svelto"}]}, {"name": "Sfogliata per 8 litri", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1,800 kg", "i": "semola rimacinata"}, {"d": "600 gr", "i": "farina"}, {"d": "7 kg", "i": "ricotta"}, {"d": "3 kg", "i": "zucchero"}, {"d": "8 lt", "i": "acqua"}, {"d": "Q.B.", "i": "Uova intere"}, {"d": "", "i": "Limone grattugiato"}, {"d": "", "i": "Vaniglia"}, {"d": "", "i": "Cannella"}, {"d": "160 g", "i": "SALE"}]}, {"name": "Sfogliate 12 lt", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "2,700", "i": "semola"}, {"d": "900gr", "i": "farina"}, {"d": "12 lt", "i": "acqua"}, {"d": "12 kg", "i": "ricotto"}, {"d": "4,800", "i": "zucchero"}, {"d": "q.b", "i": "uova"}, {"d": "", "i": "Aromi cannella vaniglia limone arancio"}]}, {"name": "Sfogliate x 16 kg", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "3,600 kg", "i": "semola"}, {"d": "1,200 kg", "i": "farina"}, {"d": "16 kg", "i": "ricotta"}, {"d": "6,400 kg", "i": "zucchero"}, {"d": "16 lt", "i": "acqua"}, {"d": "q.b.", "i": "Uova intere"}, {"d": "", "i": "Aromi limone arancio cannella vaniglia"}]}, {"name": "Zeppola Cotta", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1 litro", "i": "Aqua"}, {"d": "800g", "i": "Farina"}, {"d": "50g", "i": "Burro"}, {"d": "20g", "i": "Sale"}, {"d": "", "i": "Arancia Grattugiata"}]}, {"name": "Zeppola cotta", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1 lt", "i": "acqua"}, {"d": "15 gr", "i": "sale"}, {"d": "30 gr", "i": "zucchero"}, {"d": "650 gr", "i": "farina x frolla"}, {"d": "", "i": "Aromi vaniglia"}, {"d": "un poco", "i": "strega 40"}, {"d": "", "i": "Arancia e limone"}]}, {"name": "Zeppola di san Giuseppe", "category": "Lievitati e pasta sfoglia", "rows": [{"d": "1 lt", "i": "acqua"}, {"d": "20 gr", "i": "sale"}, {"d": "300 gr", "i": "burro fresco"}, {"d": "1 kg", "i": "farina italiana"}, {"d": "Circa 22", "i": "uova"}]}, {"name": "[G]rassa al cioccolato a specchio", "category": "Biscotteria e tradizione", "rows": [{"d": "2.100 lt", "i": "panna"}, {"d": "2,450 lt", "i": "acqua"}, {"d": "3,150 kg", "i": "zucchero"}, {"d": "1,100 kg", "i": "cacao"}, {"d": "120 gr", "i": "colla di pesce"}]}, {"name": "Acqua e zucchero", "category": "Biscotteria e tradizione", "rows": [{"d": "5 lt", "i": "acqua"}, {"d": "2 kg", "i": "zucchero"}, {"d": "", "i": "Pasta arancio vaniglia"}, {"d": "", "i": "Limone caramello"}]}, {"name": "Base x musse", "category": "Biscotteria e tradizione", "rows": [{"d": "1 lt", "i": "panna fresca"}, {"d": "150 gr", "i": "zucchero"}, {"d": "250 gr", "i": "base x mousse"}, {"d": "15 gr", "i": "colla di pesce"}]}, {"name": "Bigné", "category": "Biscotteria e tradizione", "rows": [{"d": "1 lt", "i": "acqua"}, {"d": "600 gr", "i": "burro fresco"}, {"d": "800 gr", "i": "farina italiana"}, {"d": "Circa 22", "i": "uova"}]}, {"name": "Biscotteria al cioccolato", "category": "Biscotteria e tradizione", "rows": [{"d": "900 gr", "i": "burro fresco"}, {"d": "800 gr", "i": "zucchero a velo"}, {"d": "10", "i": "uova"}, {"d": "10", "i": "tuorli"}, {"d": "10 gr", "i": "sale"}, {"d": "1,200 kg", "i": "farina x frolle"}, {"d": "200 gr", "i": "cacao"}, {"d": "2", "i": "cucchiaini di caffè liofilii fato vaniglia arancio limone"}]}, {"name": "Caffè", "category": "Biscotteria e tradizione", "rows": [{"d": "6,500 lt", "i": "acqua"}, {"d": "3,500 kg", "i": "zucchero"}, {"d": "250 gr", "i": "caffè liofilizzato"}, {"d": "2 lt", "i": "caffè 70°"}]}, {"name": "CANNOLI SICILIANI", "category": "Biscotteria e tradizione", "rows": [{"d": "5,200 kg", "i": "Farina 00"}, {"d": "980 GR", "i": "BURRO FRESCO"}, {"d": "520 GR", "i": "ZUCCHERO"}, {"d": "195 GR", "i": "CACAO AMARO"}, {"d": "780 GR", "i": "MARSALA"}, {"d": "780 GR", "i": "ACETO BIANCO"}, {"d": "26", "i": "UOVA INTERE"}, {"d": "190 GR", "i": "SALE"}, {"d": "UN PIZZICO", "i": "CANNELLA"}]}, {"name": "Cantucci", "category": "Biscotteria e tradizione", "rows": [{"d": "2 kg", "i": "farina x frolle"}, {"d": "900 gr", "i": "burro fresco"}, {"d": "1.400 gr", "i": "zucchero"}, {"d": "700 gr", "i": "uova"}, {"d": "700 gr", "i": "mandorle tostate scure"}, {"d": "700 gr", "i": "mandorle tostate bianche"}, {"d": "200 gr", "i": "farina di nocciola"}, {"d": "4 cucchiaino", "i": "cannella in polvere"}, {"d": "2 cucchiaino", "i": "ammoniaca"}, {"d": "2 cucchiaino", "i": "lievito in polvere"}, {"d": "2 tapino", "i": "liquore secco"}]}, {"name": "Castagnaccio x 5 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "5 kg", "i": "castagna"}, {"d": "200 gr", "i": "cacao"}, {"d": "2,500 kg", "i": "crema di marroni"}, {"d": "600 gr", "i": "pinoli"}, {"d": "300 gr", "i": "cedro"}, {"d": "200 gr", "i": "noccioline"}, {"d": "400 gr", "i": "sambuca e anice"}, {"d": "500 gr", "i": "zucchero"}, {"d": "200 gr", "i": "nutella"}, {"d": "1,400 kg", "i": "cioccolato fondente 1°"}, {"d": "", "i": "Aromi cannella"}, {"d": "", "i": "Vaniglia caffe liofilizzato"}]}, {"name": "Chiacchiere x 10 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "500 gr", "i": "zucchero a velo"}, {"d": "500 gr", "i": "zucchero semolato"}, {"d": "1 kg", "i": "strutto"}, {"d": "500 gr", "i": "burro fresco"}, {"d": "25", "i": "tuorli"}, {"d": "45", "i": "uova intere"}, {"d": "150 gr", "i": "sale"}, {"d": "100 gr", "i": "ammoniaca"}, {"d": "250 gr", "i": "aceto"}, {"d": "10 kg", "i": "farina x frolle"}, {"d": "750 cl", "i": "prosecco"}]}, {"name": "Cioccolato", "category": "Biscotteria e tradizione", "rows": [{"d": "2 lt", "i": "acqua"}, {"d": "1 kg", "i": "zucchero"}, {"d": "100 gr", "i": "cacao"}, {"d": "250 gr", "i": "liquore cioccolato"}]}, {"name": "Cocco", "category": "Biscotteria e tradizione", "rows": [{"d": "1 kg", "i": "farina di cocco"}, {"d": "800 gr", "i": "zucchero"}, {"d": "1 lt", "i": "albume"}, {"d": "400 gr", "i": "latte"}, {"d": "Un po", "i": "glucosio"}]}, {"name": "Cotogna x 5kg", "category": "Biscotteria e tradizione", "rows": [{"d": "Kg 5", "i": "cotogna"}, {"d": "40 gr", "i": "cannella in polvere"}, {"d": "30 gr", "i": "pisto"}, {"d": "1.400 kg", "i": "cubetti d'arancio"}, {"d": "1 kg", "i": "cetro e frutta"}, {"d": "400 gr", "i": "fichi e marmellata di fichi"}, {"d": "", "i": "Mandorle e nocciola"}, {"d": "100 gr", "i": "pasta d'arancio"}, {"d": "", "i": "Liquore maraschino e arancio"}]}, {"name": "Delizie", "category": "Biscotteria e tradizione", "rows": [{"d": "500gr", "i": "farina 00"}, {"d": "300 gr", "i": "fecola"}, {"d": "30", "i": "uova a temperatura ambient"}, {"d": "800 gr", "i": "zucchero semolato"}, {"d": "", "i": "--- versione scritta a mano in rosso ---"}, {"d": "Kg 1", "i": "uova intere"}, {"d": "500g", "i": "tuorli"}, {"d": "500g", "i": "zucchero"}, {"d": "300g", "i": "farina 00"}, {"d": "200g", "i": "fecola"}]}, {"name": "Delizie", "category": "Biscotteria e tradizione", "rows": [{"d": "1 lt", "i": "uova freddissime"}, {"d": "Kg 1,100", "i": "africano mix"}]}, {"name": "Fragola", "category": "Biscotteria e tradizione", "rows": [{"d": "1,500 lt", "i": "latte da bollire"}, {"d": "3 lt", "i": "acqua"}, {"d": "4 kg", "i": "zucchero"}, {"d": "2 lt", "i": "liquore fragola 40°"}, {"d": "", "i": "Aroma fragola"}]}, {"name": "Limone", "category": "Biscotteria e tradizione", "rows": [{"d": "8 lt", "i": "acqua"}, {"d": "3,700 kg", "i": "zucchero"}, {"d": "2 lt", "i": "liquore limone 70°"}, {"d": "", "i": "Aroma liquore"}]}, {"name": "MOSTACCIOLI ARANCIA", "category": "Biscotteria e tradizione", "rows": [{"d": "Kg 2.500", "i": "Zucchero"}, {"d": "1 Kg", "i": "MIELE"}, {"d": "1 Kg", "i": "Cioccolato Bianco 1"}, {"d": "20 gm", "i": "CANELLA"}, {"d": "30 gm", "i": "PISTO"}, {"d": "20 gm", "i": "AMMONIACA"}, {"d": "500 gm", "i": "PASTA ARANCIA"}, {"d": "400 gm", "i": "FARINA MANDORLA"}, {"d": "500 gm", "i": "FECOLA"}, {"d": "5 Kg", "i": "FARINA 00"}, {"d": "", "i": "AROMA ARANCIA / PASTA ARANCIA"}, {"d": "1 LT", "i": "ACQUA"}]}, {"name": "MOSTACCIOLI ARANCIA 5 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2,500 Kg", "i": "Zucchero"}, {"d": "1 kg", "i": "MIELE"}, {"d": "20 gm", "i": "CANNELLA"}, {"d": "20 gm", "i": "AMMONIACA"}, {"d": "30 gm", "i": "PISTO"}, {"d": "500 gm", "i": "PASTA ARANCIA"}, {"d": "500 gm", "i": "FARINA MANDORLE"}, {"d": "30 gm", "i": "FECOLA"}, {"d": "5 Kg", "i": "FARINA 00"}, {"d": "", "i": "Aromi ARANCIA / AROMA ARANCIA"}, {"d": "1 LT", "i": "ACQUA"}]}, {"name": "MOSTACCIOLI CLASSICO 5 Kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2,500 kg", "i": "Zucchero"}, {"d": "1 kg", "i": "MIELE"}, {"d": "1 kg", "i": "Cioccolata Fondente 1°"}, {"d": "400 gm", "i": "CACAO"}, {"d": "30 gm", "i": "CANNELLA"}, {"d": "40 gm", "i": "AMMONIACA"}, {"d": "50 gm", "i": "PASTO"}, {"d": "100 gm", "i": "PASTA ARANCIO"}, {"d": "500 gm", "i": "FARINA MANDORLE"}, {"d": "30 gm", "i": "LIEVITO in POLVERE"}, {"d": "5 Kg", "i": "FARINA 00"}, {"d": "2 LT", "i": "ACQUA"}]}, {"name": "MOSTACCIOLI RHUM", "category": "Biscotteria e tradizione", "rows": [{"d": "2,500 kg", "i": "Zucchero"}, {"d": "1 kg", "i": "MIELE"}, {"d": "1 kg", "i": "Cioccolato F. 1"}, {"d": "100 gm", "i": "CACAO"}, {"d": "20 gm", "i": "CANNELLA"}, {"d": "20 gm", "i": "PISTO"}, {"d": "20 gm", "i": "AMMONIACA"}, {"d": "30 gm", "i": "LIEVITO POLVERE"}, {"d": "500 gm", "i": "FARINA MANDORLE"}, {"d": "300 gm", "i": "FECOLA"}, {"d": "5 kg", "i": "FARINA 00"}, {"d": "LT 1,800", "i": "ACQUA"}, {"d": "", "i": "AROMI RHUM / PASTA ARANCIO"}]}, {"name": "Mostaccioli x 5 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2,500 kg", "i": "zucchero"}, {"d": "1 kg", "i": "miele"}, {"d": "100 gr", "i": "cacao"}, {"d": "1 kg", "i": "cioccolato fondente 1°"}, {"d": "30 gr", "i": "cannella"}, {"d": "40 gr", "i": "ammoniaca"}, {"d": "50 gr", "i": "pisto"}, {"d": "50 gr", "i": "pasta arancio"}, {"d": "400 gr", "i": "margarina"}, {"d": "500 gr", "i": "farina di mandorle"}, {"d": "5 kg", "i": "farina 00"}, {"d": "2 lt", "i": "acqua"}]}, {"name": "MOSTACCIOLI X 7.5g", "category": "Biscotteria e tradizione", "rows": [{"d": "3.750 kg", "i": "Zucchero"}, {"d": "1.5 Kg", "i": "MIELE"}, {"d": "150 g", "i": "CACAO"}, {"d": "1.500 kg", "i": "CIOCCOLATO FONDENTE"}, {"d": "45 g", "i": "CANNELLA"}, {"d": "60 g", "i": "AMMONIACA"}, {"d": "75 g", "i": "PISTO"}, {"d": "75 g", "i": "PASTA ARANCIA"}, {"d": "600 g", "i": "MARGARINA"}, {"d": "750 g", "i": "FARINA MANDORLE"}, {"d": "7.500 kg", "i": "FARINA \"00\""}]}, {"name": "Mostacciolo imbottito", "category": "Biscotteria e tradizione", "rows": [{"d": "2,500 kg", "i": "farina"}, {"d": "625 gr", "i": "miele"}, {"d": "1,500 kg", "i": "zucchero"}, {"d": "2 gr", "i": "pisto"}, {"d": "7 g", "i": "cannella in polvere"}, {"d": "350 gr", "i": "crema all'arancia"}, {"d": "625 gr", "i": "cioccolata pura"}, {"d": "750 gr", "i": "acqua calda"}, {"d": "", "i": "Cannella liquida"}]}, {"name": "Pasta calzoncelli [?] kg", "category": "Biscotteria e tradizione", "rows": [{"d": "400 gr", "i": "zucchero"}, {"d": "600 gr", "i": "strutto"}, {"d": "100 gr", "i": "sale"}, {"d": "15 gr", "i": "ammoniaca"}, {"d": "5", "i": "tuorli"}, {"d": "2-3", "i": "uova intere"}, {"d": "1,500 lt", "i": "prosecco"}, {"d": "500 gr", "i": "aceto"}, {"d": "", "i": "Colore giallo"}, {"d": "5 kg", "i": "farina x frolle"}]}, {"name": "Pasta calzoncelli x 12 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "900 gr", "i": "zucchero"}, {"d": "2,160 kg", "i": "strutto"}, {"d": "240 gr", "i": "sale"}, {"d": "40 gr", "i": "ammoniaca"}, {"d": "300 gr", "i": "burro fresco"}, {"d": "12", "i": "tuorli"}, {"d": "6", "i": "uova intere"}, {"d": "3,600 lt", "i": "prosecco"}, {"d": "1 lt", "i": "aceto"}, {"d": "12 kg", "i": "farina x frolle"}]}, {"name": "Pasta frolle x pasticcino", "category": "Biscotteria e tradizione", "rows": [{"d": "1,500 kg", "i": "burro fresco"}, {"d": "1,100 kg", "i": "zucchero"}, {"d": "50 gr", "i": "Sali"}, {"d": "20 gr", "i": "ammoniaca"}, {"d": "3 cucchiaino", "i": "lievito in polvere"}, {"d": "600 gr", "i": "uova intere"}, {"d": "300 gr", "i": "tuorli"}, {"d": "2,700 kg", "i": "farina x frolle"}, {"d": "300 gr", "i": "fecola"}, {"d": "", "i": "Aromi limone vaniglia arancio"}]}, {"name": "Pasticceria da Tè", "category": "Biscotteria e tradizione", "rows": [{"d": "2,500 kg", "i": "pasta di mandorle"}, {"d": "1 kg", "i": "zucchero"}, {"d": "2,500 kg", "i": "margarina burro"}, {"d": "30", "i": "uova intere"}, {"d": "3,300 kg", "i": "farina \"00\""}, {"d": "", "i": "Aromi"}]}, {"name": "Pastiera di grano", "category": "Biscotteria e tradizione", "rows": [{"d": "3 kg", "i": "ricotto"}, {"d": "1.200 kg", "i": "cubetti di arancio"}, {"d": "3.600 kg", "i": "grano cotto con burro e latte"}, {"d": "14", "i": "rosse"}, {"d": "25", "i": "uova intere"}, {"d": "450 gr", "i": "crema"}, {"d": "2.500 kg", "i": "zucchero"}, {"d": "", "i": "Vaniglia cannella 6 gocce di fior d'arancio x kg"}, {"d": "", "i": "ricotta di mucca 700gr +300gr di pecora (X la ricotta 1kg)"}, {"d": "800gr", "i": "zucchero (X ogni kg ricotta)"}]}, {"name": "Pastiera di riso", "category": "Biscotteria e tradizione", "rows": [{"d": "2 kg", "i": "riso cotto"}, {"d": "3,600 kg", "i": "ricotta"}, {"d": "2,800 kg", "i": "zucchero"}, {"d": "", "i": "Aromi cannella limone sale"}, {"d": "q.b", "i": "Uova"}, {"d": "Lt 1", "i": "latte"}]}, {"name": "Pesca x 4", "category": "Biscotteria e tradizione", "rows": [{"d": "800 gr", "i": "burro fresco"}, {"d": "1,600 kg", "i": "zucchero"}, {"d": "16", "i": "uova"}, {"d": "4 kg", "i": "farina x frolle"}, {"d": "1Lt", "i": "lette"}, {"d": "", "i": "Aromi vaniglia limone arancio"}, {"d": "200 gr", "i": "lievito in polvere"}]}, {"name": "Ripieni x 2kg", "category": "Biscotteria e tradizione", "rows": [{"d": "1 kg", "i": "farina americana"}, {"d": "1 kg", "i": "farina italiana"}, {"d": "700 gr", "i": "burro e strutto"}, {"d": "50 gr", "i": "sale"}, {"d": "40 gr", "i": "miglioratore"}, {"d": "10", "i": "uova"}, {"d": "1 lt", "i": "latte"}]}, {"name": "Roccocò x 10 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "5 kg", "i": "miele"}, {"d": "200 gr", "i": "bucce o crema d'arancio"}, {"d": "5 kg", "i": "zucchero"}, {"d": "1kg", "i": "cubetti arancio"}, {"d": "80 gr", "i": "lievito in polvere"}, {"d": "4 kg", "i": "mandorle"}, {"d": "60 gr", "i": "ammoniaca"}, {"d": "50 gr", "i": "cannella"}, {"d": "800 gr", "i": "margarina"}, {"d": "800 gr", "i": "acqua"}, {"d": "10 kg", "i": "farina x frolle"}, {"d": "1 kg", "i": "farina di mandorle"}]}, {"name": "Roccocò x 5 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2,500 kg", "i": "miele"}, {"d": "100 gr", "i": "bucce o crema di arancio"}, {"d": "2,500 kg", "i": "zucchero"}, {"d": "500 gr", "i": "cubetti d'arancio"}, {"d": "2 kg", "i": "mandorle tostate"}, {"d": "40 gr", "i": "lievito in polvere"}, {"d": "30 gr", "i": "ammoniaca"}, {"d": "30 gr", "i": "cannella in polvere"}, {"d": "400 gr", "i": "margarina"}, {"d": "400 gr", "i": "acqua"}, {"d": "5 kg", "i": "farina x frolle"}, {"d": "500 gr", "i": "farina di mandorle"}]}, {"name": "Rum", "category": "Biscotteria e tradizione", "rows": [{"d": "5 lt", "i": "acqua"}, {"d": "5,400 kg", "i": "zucchero"}, {"d": "4 lt", "i": "rum 70°"}]}, {"name": "Scorzetta", "category": "Biscotteria e tradizione", "rows": [{"d": "1,800 kg", "i": "granella di noccioline"}, {"d": "1 lt", "i": "albume"}, {"d": "2 kg", "i": "zucchero"}, {"d": "", "i": "Aromi vaniglia cannella"}]}, {"name": "Struffoli x 10 kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2,400 kg", "i": "burro fresco"}, {"d": "1 kg", "i": "zucchero a velo"}, {"d": "180 gr", "i": "sale"}, {"d": "180 gr", "i": "lievito in polvere"}, {"d": "1,200 lt", "i": "latte"}, {"d": "56", "i": "tuorli"}, {"d": "10 kg", "i": "farina italiana"}, {"d": "40", "i": "UOVA INTERE"}]}, {"name": "Struffoli x 5kg", "category": "Biscotteria e tradizione", "rows": [{"d": "1,200 kg", "i": "burro fresco"}, {"d": "500 gr", "i": "zucchero a velo"}, {"d": "28", "i": "tuorli"}, {"d": "600 gr", "i": "latte"}, {"d": "90 gr", "i": "sale"}, {"d": "90 gr", "i": "lievito in polvere"}, {"d": "5 kg", "i": "farina italiana"}, {"d": "20", "i": "UOVA INTERE"}]}, {"name": "Susamiele", "category": "Biscotteria e tradizione", "rows": [{"d": "1 kg", "i": "miele"}, {"d": "300 gr", "i": "zucchero"}, {"d": "100 gr", "i": "caramello"}, {"d": "10 gr", "i": "cannella polvere"}, {"d": "4 gr", "i": "ammoniaca"}, {"d": "4 gr", "i": "lievito in polvere"}, {"d": "700 gr", "i": "mandorle tostate"}, {"d": "20 gr", "i": "pasta arancio"}, {"d": "150 gr", "i": "margarina"}, {"d": "200 gr", "i": "acqua"}, {"d": "1,200 kg", "i": "farina"}]}, {"name": "Susamiele al cioccolato", "category": "Biscotteria e tradizione", "rows": [{"d": "4 kg", "i": "miele"}, {"d": "1 kg", "i": "zucchero"}, {"d": "50 gr", "i": "caffe liofilizzato"}, {"d": "100 gr", "i": "cioccolata fondente 1°"}, {"d": "60 gr", "i": "cannella"}, {"d": "3 kg", "i": "mandorle tostate"}, {"d": "q.b.", "i": "Vaniglia"}, {"d": "500 gr", "i": "margarina"}, {"d": "500 gr", "i": "farina di mandorle"}]}, {"name": "Susamiele x 1,500kg", "category": "Biscotteria e tradizione", "rows": [{"d": "1 kg", "i": "miele"}, {"d": "300gr", "i": "zucchero"}, {"d": "100gr", "i": "caramello"}, {"d": "10 gr", "i": "cannella in polvere"}, {"d": "4 gr", "i": "ammoniaca"}, {"d": "4 gr", "i": "lievito in polvere"}, {"d": "700 gr", "i": "mandorle tostate"}, {"d": "20 gr", "i": "pasta arancio"}, {"d": "150 gr", "i": "margarina"}, {"d": "1,200", "i": "farina x frolle"}, {"d": "300 gr", "i": "farina di mandorle"}]}, {"name": "Susamiele x 5kg", "category": "Biscotteria e tradizione", "rows": [{"d": "5 kg", "i": "miele"}, {"d": "1,500 kg", "i": "zucchero"}, {"d": "500 gr", "i": "caramello"}, {"d": "30 gr", "i": "cannella"}, {"d": "20 gr", "i": "ammoniaca"}, {"d": "3Kg (a penna, sopra 600gr cancellato)", "i": "mandorle tostate"}, {"d": "200 gr", "i": "margarina"}, {"d": "30 gr", "i": "bucce o crema di arancio e pasta arancio"}, {"d": "5 kg", "i": "farina x frolle"}, {"d": "500 gr", "i": "farina di mandorle"}]}, {"name": "Torrone al latte x5kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2 kg", "i": "cioccolato puro latte"}, {"d": "1,250 kg", "i": "copertura latte"}, {"d": "1,250 kg", "i": "pasta al latte (morellina e ciococream 50%)"}, {"d": "250 gr", "i": "pasta nocciola"}, {"d": "1 kg", "i": "frutta secca"}]}, {"name": "Torrone bianco x5kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2 kg", "i": "cioccolato bianco puro"}, {"d": "1,250 kg", "i": "surrogato bianco"}, {"d": "1,500 kg", "i": "pasta bianca"}, {"d": "250 gr", "i": "olio arachidi"}, {"d": "1 kg", "i": "frutta secca"}]}, {"name": "Torrone fondente x5kg", "category": "Biscotteria e tradizione", "rows": [{"d": "2,250 kg", "i": "cioccolato puro"}, {"d": "750 gr", "i": "surrogato"}, {"d": "1,500 kg", "i": "pasta cacao Caffarel"}, {"d": "1 kg", "i": "frutta secca"}]}, {"name": "Vaniglia", "category": "Biscotteria e tradizione", "rows": [{"d": "5,500 lt", "i": "acqua"}, {"d": "2,750 kg", "i": "zucchero"}, {"d": "1 lt", "i": "vaniglia 70°"}, {"d": "", "i": "Caramello"}]}, {"name": "Liquore arancio", "category": "Bagne e liquori", "rows": [{"d": "3 lt", "i": "acqua"}, {"d": "1.800 gr", "i": "zucchero"}, {"d": "500 gr", "i": "liquore arancio 70°"}, {"d": "", "i": "Pasta arancio"}]}, {"name": "Liquore caffè", "category": "Bagne e liquori", "rows": [{"d": "6.500 lt", "i": "acqua"}, {"d": "3.500 kg", "i": "zucchero"}, {"d": "250 gr", "i": "caffè liofilizzato"}, {"d": "1 fiasco", "i": "caffè 70°"}]}, {"name": "Liquore cioccolato", "category": "Bagne e liquori", "rows": [{"d": "2 lt", "i": "acqua"}, {"d": "1 kg", "i": "zucchero"}, {"d": "100 gr", "i": "cacao"}, {"d": "250 gr", "i": "liquore vaniglia 70°"}]}, {"name": "Liquore fragola", "category": "Bagne e liquori", "rows": [{"d": "1.500 lt", "i": "latte"}, {"d": "3 lt", "i": "acqua"}, {"d": "4 kg", "i": "zucchero"}, {"d": "1 fiasco", "i": "fragola 70° / pasta a fragola"}]}, {"name": "Liquore Strega x torte", "category": "Bagne e liquori", "rows": [{"d": "13 lt", "i": "acqua"}, {"d": "5.300 gr", "i": "zucchero"}, {"d": "1 lt", "i": "strega 70°"}, {"d": "", "i": "Strega 40"}, {"d": "250 gr", "i": "cubano 70°"}, {"d": "250 gr", "i": "maraschino 70°"}, {"d": "250 gr", "i": "vaniglia 70°"}, {"d": "", "i": "Arancio"}]}, {"name": "Maraschino", "category": "Bagne e liquori", "rows": [{"d": "6 lt", "i": "acqua"}, {"d": "3,500 kg", "i": "zucchero"}, {"d": "2 lt", "i": "maraschino"}]}, {"name": "Strega forte", "category": "Bagne e liquori", "rows": [{"d": "4,500 lt", "i": "acqua"}, {"d": "3 kg", "i": "zucchero"}, {"d": "2 lt", "i": "strega 70°"}]}];

function normalizeRecipeDoseName(name) {
  return String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\([^)]*\)/g, " ").replace(/\bx\s*[\d.,]+\s*(kg|gr|g|lt|l|pz)?\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ").trim();
}
function importRecipeDosesV42() {
  if (state.dosesImportV42) return 0;
  let linked = 0, created = 0;
  const byNorm = new Map();
  (state.recipes || []).forEach(r => { const k = normalizeRecipeDoseName(r.name); if (k && !byNorm.has(k)) byNorm.set(k, r); });
  RECIPE_DOSES_V42.forEach(entry => {
    const key = normalizeRecipeDoseName(entry.name);
    let rec = byNorm.get(key);
    if (!rec) {
      rec = { id: "r_dosi_" + key.replace(/\s+/g, "_"), name: entry.name, materialIds: [] };
      state.recipes.push(rec); byNorm.set(key, rec); created++;
      // collega materie prime esistenti per nome ingrediente (solo corrispondenze chiare)
      entry.rows.forEach(row => {
        const ing = normalizeRecipeDoseName(row.i);
        if (!ing || ing.length < 4) return;
        const mat = (state.materials || []).find(m => {
          const mn = normalizeRecipeDoseName(m.name);
          return mn === ing || mn.startsWith(ing + " ") || ing.startsWith(mn + " ");
        });
        if (mat && !rec.materialIds.includes(mat.id)) rec.materialIds.push(mat.id);
      });
    }
    rec.doses = entry.rows;
    rec.doseCategory = entry.category;
    linked++;
  });
  state.dosesImportV42 = true;
  if (typeof addAuditLog === "function") addAuditLog("Dosi ricette", `Importate dosi per ${linked} ricette dai fogli del laboratorio (${created} ricette create)`);
  return linked;
}
function dosesPanelHtml(rec) {
  if (!rec || !Array.isArray(rec.doses) || !rec.doses.length) return "";
  const rows = rec.doses.map(x => {
    const dose = (x.d || "").trim(), ing = (x.i || "").trim();
    if (!dose && ing) return `<div style="font-weight:800; margin-top:8px;">${escapeHtml(ing)}</div>`;
    return `<div style="font-size:19px; line-height:1.45;"><strong>${escapeHtml(dose)}</strong> di ${escapeHtml(ing)}</div>`;
  }).join("");
  return `<div style="border:2px solid #92400e; background:#fffbeb; border-radius:12px; padding:12px; margin-bottom:12px;">
    <div style="font-weight:800; font-size:17px; margin-bottom:6px;">📖 Dosi ricetta — ${escapeHtml(cleanDisplayText(rec.name))}</div>${rows}</div>`;
}
function showRecipeDoses(recId) {
  const rec = (state.recipes || []).find(r => r.id === recId);
  if (!rec || !Array.isArray(rec.doses)) return;
  let overlay = document.getElementById("recipeDosesOverlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "recipeDosesOverlay";
    overlay.style.cssText = "position:fixed; inset:0; background:rgba(0,0,0,.55); z-index:9999; overflow:auto; padding:16px;";
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = `<div style="background:#fff; border-radius:14px; padding:16px; max-width:560px; margin:24px auto;">
    ${dosesPanelHtml(rec)}
    <button class="btn btn-primary" style="width:100%; font-size:17px; padding:12px;" onclick="document.getElementById('recipeDosesOverlay').remove()">Chiudi</button></div>`;
}

function ensureBaselineCatalog() {
  const existingMatIds = new Set((state.materials || []).map(m => m.id));
  DEFAULT_MATERIALS.forEach(defMat => {
    if (!existingMatIds.has(defMat.id)) {
      state.materials.push(normalizeMaterialStructure(JSON.parse(JSON.stringify(defMat))));
    }
  });
  state.materials.forEach(m => normalizeMaterialStructure(m));

  const existingRecIds = new Set((state.recipes || []).map(r => r.id));
  DEFAULT_RECIPES.forEach(defRec => {
    if (!existingRecIds.has(defRec.id)) {
      state.recipes.push(JSON.parse(JSON.stringify(defRec)));
    }
  });

  if (!Array.isArray(state.batches)) state.batches = [];
  if (!Array.isArray(state.auditLogs)) state.auditLogs = [];
  if (!Array.isArray(state.archivedLots)) state.archivedLots = [];
  if (!state.barcodeMap || typeof state.barcodeMap !== "object") state.barcodeMap = {};
  if (!state.lastLotSeqByDate || typeof state.lastLotSeqByDate !== "object") state.lastLotSeqByDate = {};
  getIngredientAliasMap();
  importPaperSheetsV39();
  importRecipeDosesV42();
}

/* ================= OFFLINE (27/12/2026) =================
   Schema cloud reale: UNA riga haccp_sync (id "main") con TUTTO lo
   stato in JSON. Quindi la "coda" offline e' uno snapshot locale
   completo + contatore modifiche: alla riconnessione scarichiamo
   lo stato cloud, lo fondiamo con quello locale (unione per id di
   produzioni/materie/ricette/lotti archiviati/log, cosi' due
   telefoni offline non si cancellano le aggiunte) e ricarichiamo.
   Limite onesto: le cancellazioni fatte offline possono ricomparire
   se un altro telefono aveva ancora quel dato (unione, non
   tombstone); le modifiche allo stesso record: vince il telefono
   che sincronizza per ultimo su quel record. */
const CACHE_KEY = "df_haccp_cache_v1";
const PENDING_KEY = "df_haccp_pending_v1";
let syncPendingPromise = null;

let localStorageFullWarned = false;
function slimStateForLocalCache() {
  /* Copia leggera per il telefono/computer: senza foto Base64
     (restano nel cloud). Chiave photo rimossa, non svuotata,
     cosi' al merge offline la foto del cloud non si perde. */
  const slim = JSON.parse(JSON.stringify(state));
  (slim.materials || []).forEach(mat => {
    delete mat.photo;
    (mat.lots || []).forEach(lot => { delete lot.photo; });
  });
  return slim;
}
function persistLocalState() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(slimStateForLocalCache()));
  } catch (e) {
    console.warn("Salvataggio locale fallito:", e);
    if (!localStorageFullWarned && typeof showToast === "function") {
      localStorageFullWarned = true;
      showToast("⚠️ Memoria del telefono piena: la copia offline non si aggiorna. Avvisa Cristian.");
    }
  }
}

function loadCachedState() {
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    if (!cached) return false;
    const parsed = JSON.parse(cached);
    if (!parsed || typeof parsed !== "object") return false;
    state = {
      operator: localStorage.getItem("df_local_operator") || parsed.operator || "Cristian",
      operators: parsed.operators || [...DEFAULT_OPERATORS],
      materials: parsed.materials || [],
      recipes: parsed.recipes || [],
      batches: parsed.history || parsed.batches || [],
      auditLogs: parsed.auditLog || parsed.auditLogs || [],
      archivedLots: parsed.archivedLots || [],
      barcodeMap: parsed.barcodeMap || {},
      lastLotSeqByDate: parsed.lastLotSeqByDate || {},
      ingredientAliases: parsed.ingredientAliases || {},
      paperSheetsImportV39: !!parsed.paperSheetsImportV39,
      dosesImportV42: !!parsed.dosesImportV42,
      updatedAt: parsed.updatedAt || new Date().toISOString()
    };
    ensureBaselineCatalog();
    return true;
  } catch (e) { return false; }
}

function getPendingInfo() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY) || "null");
    if (p && p.count > 0) return p;
  } catch (e) {}
  return null;
}

function updateOfflineBanner() {
  let banner = document.getElementById("offlineBanner");
  const pending = getPendingInfo();
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  if (!pending && !offline) {
    if (banner) banner.remove();
    return;
  }
  if (!banner) {
    banner = document.createElement("button");
    banner.id = "offlineBanner";
    banner.type = "button";
    banner.className = "offline-banner";
    banner.title = "Tocca per riprovare la sincronizzazione";
    banner.addEventListener("click", () => { syncPendingChanges(); });
    document.body.appendChild(banner);
  }
  const n = pending ? pending.count : 0;
  banner.textContent = offline
    ? `📴 Offline — ${n} ${n === 1 ? "modifica" : "modifiche"} in attesa di sincronizzazione`
    : `⏳ ${n} ${n === 1 ? "modifica" : "modifiche"} da sincronizzare — tocca per inviare`;
}

function markPendingChange() {
  const prev = getPendingInfo();
  const info = {
    count: (prev ? prev.count : 0) + 1,
    since: prev ? prev.since : new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(info)); } catch (e) {}
  persistLocalState();
  setCloudBadge("offline", `📴 Offline (${info.count} in attesa)`);
  updateOfflineBanner();
  return info;
}

function clearPendingChanges() {
  try { localStorage.removeItem(PENDING_KEY); } catch (e) {}
  updateOfflineBanner();
}

function mergeById(localArr, cloudArr, keyFn) {
  const map = new Map();
  (cloudArr || []).forEach(item => { if (item) map.set(keyFn(item), item); });
  (localArr || []).forEach(item => { if (item) map.set(keyFn(item), item); });
  return Array.from(map.values());
}

function mergeMaterialLots(localMat, cloudMat) {
  if (typeof normalizeMaterialStructure === "function") {
    normalizeMaterialStructure(localMat);
    normalizeMaterialStructure(cloudMat);
  }
  const clean = v => (!v || v === "-") ? "" : v;
  const lotKey = l => [l.lot || "", clean(l.brand), clean(l.code)].join("|").toUpperCase();
  const merged = { ...cloudMat, ...localMat };
  if (!merged.photo && cloudMat.photo) merged.photo = cloudMat.photo;
  const lots = mergeById(localMat.lots || [], cloudMat.lots || [], lotKey);
  lots.forEach(lot => {
    if (!lot.photo) {
      const cloudLot = (cloudMat.lots || []).find(l => lotKey(l) === lotKey(lot));
      if (cloudLot && cloudLot.photo) lot.photo = cloudLot.photo;
    }
  });
  if (lots.length) merged.lots = lots;
  return merged;
}

function mergeStates(local, cloudData) {
  const cloud = {
    operators: cloudData.operators || [],
    materials: cloudData.materials || [],
    recipes: cloudData.recipes || [],
    batches: cloudData.history || cloudData.batches || [],
    auditLogs: cloudData.auditLog || cloudData.auditLogs || [],
    archivedLots: cloudData.archivedLots || [],
    barcodeMap: cloudData.barcodeMap || {},
    lastLotSeqByDate: cloudData.lastLotSeqByDate || {},
    ingredientAliases: cloudData.ingredientAliases || {},
    paperSheetsImportV39: !!cloudData.paperSheetsImportV39,
        dosesImportV42: !!cloudData.dosesImportV42,
    dosesImportV42: !!cloudData.dosesImportV42
  };
  const materialsMap = new Map();
  cloud.materials.forEach(m => { if (m && m.id) materialsMap.set(m.id, m); });
  (local.materials || []).forEach(m => {
    if (!m || !m.id) return;
    materialsMap.set(m.id, materialsMap.has(m.id) ? mergeMaterialLots(m, materialsMap.get(m.id)) : m);
  });
  const batchKey = b => b.id || `${b.finalLot}|${b.prodDate}|${b.recipeName}`;
  const batches = mergeById(local.batches, cloud.batches, batchKey)
    .sort((a, b) => String(b.createdAt || b.prodDate || "").localeCompare(String(a.createdAt || a.prodDate || "")));
  const lastLotSeqByDate = { ...cloud.lastLotSeqByDate };
  Object.entries(local.lastLotSeqByDate || {}).forEach(([k, v]) => {
    lastLotSeqByDate[k] = Math.max(lastLotSeqByDate[k] || 0, v || 0);
  });
  return {
    operator: local.operator || "Cristian",
    operators: Array.from(new Set([...(cloud.operators || []), ...(local.operators || [])])),
    materials: Array.from(materialsMap.values()),
    recipes: mergeById(local.recipes, cloud.recipes, r => r.id || r.name),
    batches,
    auditLogs: mergeById(local.auditLogs, cloud.auditLogs, l => l.id || (l.timestamp + l.action))
      .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || ""))).slice(0, 350),
    archivedLots: mergeById(local.archivedLots, cloud.archivedLots,
      a => a.id || `${a.materialId || a.materialName || ""}|${a.lot || ""}`),
    barcodeMap: { ...cloud.barcodeMap, ...(local.barcodeMap || {}) },
    ingredientAliases: (() => {
      const merged = JSON.parse(JSON.stringify(cloud.ingredientAliases || {}));
      Object.entries(local.ingredientAliases || {}).forEach(([k, v]) => {
        if (!merged[k]) merged[k] = v;
        else merged[k].aliases = Array.from(new Set([...(merged[k].aliases || []), ...(v.aliases || [])]));
      });
      return merged;
    })(),
    lastLotSeqByDate,
    paperSheetsImportV39: !!(local.paperSheetsImportV39 || cloud.paperSheetsImportV39),
    dosesImportV42: !!(local.dosesImportV42 || cloud.dosesImportV42),
    updatedAt: new Date().toISOString()
  };
}

async function fetchCloudRow(accessToken) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/haccp_sync?select=id,data,updated_at&order=updated_at.desc&limit=5`,
    {
      method: "GET",
      cache: "no-store",
      headers: {
        "apikey": SUPABASE_ANON_KEY,
        "Authorization": `Bearer ${accessToken}`,
        "Cache-Control": "no-cache",
        "Pragma": "no-cache"
      }
    }
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const rows = await res.json();
  return (rows || []).find(r => r && r.data && Object.keys(r.data).length > 0) || null;
}

async function pushStateToCloud(accessToken, stateToPush) {
  const payloadData = { ...stateToPush, history: stateToPush.batches, auditLog: stateToPush.auditLogs };
  const res = await fetch(`${SUPABASE_URL}/rest/v1/haccp_sync`, {
    method: "POST",
    headers: {
      "apikey": SUPABASE_ANON_KEY,
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "Prefer": "resolution=merge-duplicates,return=minimal"
    },
    body: JSON.stringify({ id: activeCloudRowId, data: payloadData, updated_at: stateToPush.updatedAt })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
}

/* Invia la coda offline: scarica il cloud, fonde, ricarica.
   La coda si svuota SOLO dopo la conferma del cloud. */
async function syncPendingChanges(options = {}) {
  const pending = getPendingInfo();
  if (!pending) { updateOfflineBanner(); return true; }
  if (syncPendingPromise) return syncPendingPromise;
  syncPendingPromise = (async () => {
    const accessToken = await getValidAccessToken();
    if (!accessToken) {
      // Sessione salvata ma rete assente/token da rinnovare: la coda
      // resta sul telefono, niente login forzato e niente perdite.
      syncPendingPromise = null;
      updateOfflineBanner();
      return false;
    }
    setCloudBadge("syncing", "☁️ Sincronizzo...");
    try {
      const row = await fetchCloudRow(accessToken);
      if (row) {
        activeCloudRowId = row.id || activeCloudRowId;
        state = mergeStates(state, row.data);
        ensureBaselineCatalog();
      }
      state.updatedAt = new Date().toISOString();
      await pushStateToCloud(accessToken, state);
      persistLocalState();
      clearPendingChanges();
      lastCloudError = "";
      setCloudBadge("", "☁️ Cloud Attivo");
      if (!options.silent) showToast(`✅ Sincronizzato: ${pending.count} ${pending.count === 1 ? "modifica inviata" : "modifiche inviate"} al cloud.`);
      return true;
    } catch (err) {
      lastCloudError = err.message || String(err);
      if (/HTTP 401|HTTP 403/.test(lastCloudError)) {
        saveAuthSession(null);
        showLoginOverlay("Sessione scaduta: accedi di nuovo. Le modifiche in attesa restano sul telefono e partiranno dopo l'accesso.");
      }
      setCloudBadge("offline", `📴 Offline (${pending.count} in attesa)`);
      updateOfflineBanner();
      return false;
    } finally {
      syncPendingPromise = null;
    }
  })();
  return syncPendingPromise;
}

async function loadStateFromCloud() {
  // Con modifiche in attesa NON si scarica sopra lo stato locale:
  // prima si sincronizza (merge), altrimenti si resta in locale.
  if (getPendingInfo()) {
    const synced = await syncPendingChanges({ silent: true });
    if (!synced) {
      loadCachedState();
      updateOfflineBanner();
      return false;
    }
  }
  const accessToken = await getValidAccessToken();
  if (!accessToken) {
    if (authSession) {
      // Sessione salvata ma token non rinnovabile senza rete:
      // si entra offline con gli ultimi dati, niente login forzato.
      loadCachedState();
      setCloudBadge("offline", "📴 Offline (dati sul telefono)");
      updateOfflineBanner();
      return false;
    }
    setCloudBadge("offline", "🔐 Accedi");
    showLoginOverlay();
    return false;
  }
  setCloudBadge("syncing", "☁️ Sincronizzo...");
  try {
    const validRow = await fetchCloudRow(accessToken);
    if (validRow) {
      activeCloudRowId = validRow.id || "main";
      const cloudData = validRow.data;
      const savedOp = localStorage.getItem("df_local_operator") || cloudData.operator || "Cristian";
      state = {
        operator: savedOp,
        operators: cloudData.operators || [...DEFAULT_OPERATORS],
        materials: cloudData.materials || [],
        recipes: cloudData.recipes || [],
        batches: cloudData.history || cloudData.batches || [],
        auditLogs: cloudData.auditLog || cloudData.auditLogs || [],
        archivedLots: cloudData.archivedLots || [],
        barcodeMap: cloudData.barcodeMap || {},
        lastLotSeqByDate: cloudData.lastLotSeqByDate || {},
        ingredientAliases: cloudData.ingredientAliases || {},
        paperSheetsImportV39: !!cloudData.paperSheetsImportV39,
        dosesImportV42: !!cloudData.dosesImportV42,
        updatedAt: validRow.updated_at || new Date().toISOString()
      };
      ensureBaselineCatalog();
      persistLocalState();
      if (paperImportPendingSave) {
        paperImportPendingSave = false;
        await saveStateToCloud();
        showToast("✅ Aggiunte le 8 ricette e le 8 schede dai fogli cartacei.");
      }
      lastCloudError = "";
      setCloudBadge("", "☁️ Cloud Attivo");
      updateOfflineBanner();
      return true;
    }
    activeCloudRowId = typeof CLOUD_ROW_ID !== "undefined" ? CLOUD_ROW_ID : "main";
    ensureBaselineCatalog();
    await saveStateToCloud(true);
    return true;
  } catch (err) {
    lastCloudError = err.message || String(err);
    if (/HTTP 401|HTTP 403/.test(lastCloudError)) {
      saveAuthSession(null);
      setCloudBadge("offline", "🔐 Accedi");
      showLoginOverlay("Sessione scaduta o accesso non autorizzato. Accedi di nuovo.");
      return false;
    }
    loadCachedState();
    setCloudBadge("offline", "📴 Offline (dati sul telefono)");
    updateOfflineBanner();
    return false;
  }
}

async function saveStateToCloud(isInitial = false) {
  state.updatedAt = new Date().toISOString();
  persistLocalState();
  // Offline dichiarato dal telefono: in coda subito, senza attese.
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    markPendingChange();
    return false;
  }
  // Se c'e' gia' una coda, si passa dal merge per non sovrascrivere
  // il lavoro degli altri telefoni.
  if (getPendingInfo()) {
    markPendingChange();
    return syncPendingChanges({ silent: true });
  }
  const accessToken = await getValidAccessToken();
  if (!accessToken) {
    markPendingChange();
    if (authSession) {
      // Token scaduto senza rete: resta dentro, modifica in coda.
      setCloudBadge("offline", "📴 Offline (in attesa)");
      return false;
    }
    setCloudBadge("offline", "🔐 Accedi per salvare");
    showLoginOverlay("Accedi per salvare i dati nel cloud. La modifica resta in attesa sul telefono.");
    return false;
  }
  setCloudBadge("syncing", "☁️ Salvataggio...");
  try {
    await pushStateToCloud(accessToken, state);
    lastCloudError = "";
    setCloudBadge("", isInitial ? "☁️ Cloud Attivo" : "☁️ Salvato nel Cloud");
    updateOfflineBanner();
    return true;
  } catch (err) {
    lastCloudError = err.message || String(err);
    markPendingChange();
    if (/HTTP 401|HTTP 403/.test(lastCloudError)) {
      saveAuthSession(null);
      setCloudBadge("offline", "🔐 Accedi");
      showLoginOverlay("Sessione scaduta o accesso non autorizzato. Accedi di nuovo: le modifiche restano in attesa sul telefono.");
    }
    return false;
  }
}

async function forceRefreshApp() {
  if (getPendingInfo()) {
    const synced = await syncPendingChanges();
    renderAll();
    if (!synced) showToast("📴 Ancora offline: modifiche in attesa sul telefono, niente è andato perso.");
    return;
  }
  const ok = await loadStateFromCloud();
  renderAll();
  showToast(ok ? "✅ Dati aggiornati dal Cloud!" : "📴 Offline: stai usando i dati salvati sul telefono.");
}

/* Ritorno della rete: sincronizza da solo. Controllo periodico
   ogni 30 secondi se resta qualcosa in coda (l'evento "online"
   su iPhone non sempre scatta subito). */
function setupOfflineSync() {
  window.addEventListener("online", () => { updateOfflineBanner(); syncPendingChanges(); });
  window.addEventListener("offline", () => { updateOfflineBanner(); });
  setInterval(() => { if (getPendingInfo()) syncPendingChanges({ silent: true }); }, 30000);
  updateOfflineBanner();
}

/* Service worker: permette di APRIRE l'app senza Internet
   (pagina e file dalla cache del telefono, rete per prima quando
   c'e'). Va caricato anche il file sw.js su GitHub, stessa cartella. */
function registerOfflineShell() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
/* ================= FINE OFFLINE ================= */

function switchTab(tabId, btnEl, updateHash = true) {
  ["tab-prod", "tab-lotti", "tab-ricette", "tab-storico"].forEach(id => {
    document.getElementById(id).classList.add("hidden");
  });
  document.getElementById(tabId).classList.remove("hidden");
  const tabOrder = ["tab-prod", "tab-lotti", "tab-ricette", "tab-storico"];
  document.querySelectorAll("nav button").forEach((b, idx) => {
    b.classList.toggle("active", btnEl ? b === btnEl : tabOrder[idx] === tabId);
  });
  if (updateHash && location.hash !== "#" + tabId) history.pushState({ tabId }, "", "#" + tabId);
  window.scrollTo({ top: 0, behavior: "auto" });

  if (tabId === "tab-lotti") {
    renderMaterialsTable();
    renderArchivedLots();
  }
  if (tabId === "tab-ricette") {
    renderRecipeCheckboxes();
    renderRecipesList();
  }
  if (tabId === "tab-storico") {
    initReportSelectors();
    renderHistory();
    renderAuditLogs();
  }
}

function renderOperators() {
  const grid = document.getElementById("operatorGrid");
  grid.innerHTML = "";
  state.operators.forEach(op => {
    const btn = document.createElement("button");
    btn.className = "op-btn" + (state.operator === op ? " active" : "");
    btn.textContent = "👨‍🍳 " + op;
    btn.onclick = () => {
      state.operator = op;
      localStorage.setItem("df_local_operator", op);
      document.getElementById("currentOpBadge").textContent = "👨‍🍳 " + op;
      renderOperators();
      renderDashboard();
      renderProductionSummary();
    };
    grid.appendChild(btn);
  });
  document.getElementById("currentOpBadge").textContent = "👨‍🍳 " + state.operator;
}

function renderRecipeSelect() {
  const sel = document.getElementById("recipeSelect");
  const prevVal = sel.value;
  const q = (document.getElementById("recipeSearchInput")?.value || "").toLowerCase().trim();
  sel.innerHTML = "";
  const allSorted = [...state.recipes].sort((a, b) => cleanDisplayText(a.name).localeCompare(cleanDisplayText(b.name), "it"));
  const recentIds = getRecentRecipeIds();
  const sorted = allSorted
    .filter(r => !q || cleanDisplayText(r.name).toLowerCase().includes(q))
    .sort((a,b) => {
      const ai = recentIds.indexOf(a.id), bi = recentIds.indexOf(b.id);
      if (!q && ai !== -1 && bi !== -1) return ai - bi;
      if (!q && ai !== -1) return -1;
      if (!q && bi !== -1) return 1;
      return cleanDisplayText(a.name).localeCompare(cleanDisplayText(b.name), "it");
    });
  if (!sorted.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Nessuna ricetta trovata";
    sel.appendChild(opt);
  }
  sorted.forEach(r => {
    const opt = document.createElement("option");
    opt.value = r.id;
    opt.textContent = (recentIds.includes(r.id) ? "⭐ " : "") + cleanDisplayText(r.name);
    sel.appendChild(opt);
  });
  if (prevVal && sorted.some(r => r.id === prevVal)) sel.value = prevVal;
  document.getElementById("topRecipeCount").textContent = q ? `${sorted.length} di ${allSorted.length}` : allSorted.length;
  /* Ricerca con un solo risultato (es. scrivi "Pizza" e resta 1 ricetta):
     la tendina mostra già quel nome, ma senza un tocco non parte il
     "change" che carica gli ingredienti e il foglio restava vuoto.
     Se il risultato è uno solo, carichiamo subito i suoi ingredienti. */
  if (q && sorted.length === 1 && sel.value === sorted[0].id && prevVal !== sorted[0].id) {
    loadRecipeIngredients();
  }
}

function startNewProductionForm() {
  document.getElementById("prodDate").value = getLocalTodayISO();
  document.getElementById("prodQty").value = "";
  document.getElementById("prodExp").value = "";
  updateAutoLot();
  loadRecipeIngredients();
}

function getNextSeqForDate(dateStr) {
  let maxSeq = state.lastLotSeqByDate[dateStr] || 0;
  const [y, m, d] = dateStr.split("-");
  const prefix = `${d}${m}${y.slice(2)}-`;
  (state.batches || []).forEach(b => {
    if (b.finalLot && b.finalLot.startsWith(prefix)) {
      const n = parseInt(b.finalLot.slice(prefix.length), 10);
      if (!isNaN(n) && n > maxSeq) maxSeq = n;
    }
  });
  return maxSeq + 1;
}

function updateAutoLot() {
  const dateStr = document.getElementById("prodDate").value || getLocalTodayISO();
  const [y, m, d] = dateStr.split("-");
  const base = `${d}${m}${y.slice(2)}`;
  const seq = getNextSeqForDate(dateStr);
  document.getElementById("finalLotInput").value = `${base}-${String(seq).padStart(2, "0")}`;
  renderProductionSummary();
}

function generateUniqueLot() {
  const dateStr = document.getElementById("prodDate").value || getLocalTodayISO();
  const [y, m, d] = dateStr.split("-");
  const base = `${d}${m}${y.slice(2)}`;
  const currentVal = document.getElementById("finalLotInput").value.trim();
  let nextSeq = getNextSeqForDate(dateStr);
  const match = currentVal.match(/-(\d+)$/);
  if (match) nextSeq = Math.max(nextSeq, parseInt(match[1], 10) + 1);
  document.getElementById("finalLotInput").value = `${base}-${String(nextSeq).padStart(2, "0")}`;
  renderProductionSummary();
}

function buildRowFromMaterialId(id) {
  if (id && id.startsWith("semi_rec:")) {
    const semiRecId = id.slice(9);
    const semiRec = state.recipes.find(r => r.id === semiRecId);
    const matchingBatches = (state.batches || []).filter(b =>
      b.recipeId === semiRecId || (semiRec && (b.recipeName || "").toLowerCase() === semiRec.name.toLowerCase())
    );
    const latestBatch = matchingBatches[0];
    if (latestBatch) {
      return {
        isSemi: true,
        semiRecId: semiRec ? semiRec.id : semiRecId,
        semiBatchId: latestBatch.id,
        matId: id,
        name: latestBatch.recipeName,
        brand: "Produzione Interna (" + (latestBatch.operator || "Lab") + ")",
        code: "SEMILAVORATO",
        lot: latestBatch.finalLot,
        exp: latestBatch.expDate ? formatDateIT(latestBatch.expDate) : "-"
      };
    } else if (semiRec) {
      return {
        isSemi: true,
        semiRecId: semiRec.id,
        semiBatchId: "",
        matId: id,
        name: semiRec.name,
        brand: "Semilavorato Interno (Nessun lotto registrato)",
        code: "SEMILAVORATO",
        lot: "DA SCANSIONARE",
        exp: "-"
      };
    }
  }

  if (id && id.startsWith("semi:")) {
    const batchId = id.slice(5);
    const b = state.batches.find(x => x.id === batchId);
    if (b) {
      return {
        isSemi: true,
        semiRecId: b.recipeId || "",
        semiBatchId: b.id,
        matId: id,
        name: b.recipeName,
        brand: "Produzione Interna (" + (b.operator || "Lab") + ")",
        code: "SEMILAVORATO",
        lot: b.finalLot,
        exp: b.expDate ? formatDateIT(b.expDate) : "-"
      };
    }
  }

  const mat = state.materials.find(m => m.id === id);
  if (!mat) return null;
  normalizeMaterialStructure(mat);
  const sortedLots = sortLotsFifo(collectAliasLots(mat));
  const latestLotObj = sortedLots.find(l => expiryStatus(l.exp, l.lot).level !== "expired") || sortedLots[0] || null;
  return {
    isSemi: false,
    matId: mat.id,
    name: mat.name,
    brand: latestLotObj ? (latestLotObj.brand || mat.brand || "-") : (mat.brand || "-"),
    code: latestLotObj ? (latestLotObj.code || mat.code || "-") : (mat.code || "-"),
    lot: latestLotObj ? latestLotObj.lot : (mat.lot || "DA SCANSIONARE"),
    exp: latestLotObj ? (latestLotObj.exp || "-") : (mat.exp || "-"),
    selectedLotId: latestLotObj ? (latestLotObj._matId + "|" + latestLotObj.lotId) : "",
    sourceMaterialName: latestLotObj ? latestLotObj._matName : mat.name
  };
}

function loadRecipeIngredients() {
  const recId = document.getElementById("recipeSelect").value;
  const rec = state.recipes.find(r => r.id === recId);
  if (!rec) {
    currentRecipeRows = [];
    renderProdIngredients();
    return;
  }
  currentRecipeRows = (rec.materialIds || [])
    .map(id => buildRowFromMaterialId(id))
    .filter(Boolean);
  renderProdIngredients();
}

function renderProdIngredients() {
  const container = document.getElementById("prodIngredientsList");
  const _doseRec = (state.recipes || []).find(r => r.id === document.getElementById("recipeSelect")?.value);
  const _dosesHtml = dosesPanelHtml(_doseRec);
  if (!currentRecipeRows.length) {
    renderProductionSummary();
    container.innerHTML = _dosesHtml + `<p style="color:var(--muted); font-size:14px;">Foglio vuoto. Tocca <strong>+ Semilavorato Interno</strong> (per Crema, Frolla, Pan di Spagna già prodotti) oppure <strong>+ Ingrediente</strong> per aggiungere materie prime.</p>`;
    return;
  }
  container.innerHTML = _dosesHtml + currentRecipeRows.map((row, idx) => {
    const isMissing = !row.lot || row.lot === "DA SCANSIONARE";
    const status = expiryStatus(row.exp, row.lot);
    const mat = !row.isSemi ? state.materials.find(m => m.id === row.matId) : null;
    const activeLots = mat ? collectAliasLots(mat) : [];

    let multiLotHtml = "";
    if (!row.isSemi && activeLots.length >= 1 && (activeLots.length > 1 || activeLots.some(l => l._matId !== row.matId))) {
      const fifoLots = sortLotsFifo(activeLots);
      const recommendedId = recommendedFifoLotId(activeLots);
      const options = fifoLots.map(l => {
        const sel = l.lot === row.lot && (l.brand || "-") === (row.brand || "-") ? "selected" : "";
        const rec = l.lotId === recommendedId ? "⭐ Consigliato (scade prima) • " : "";
        const aliasNote = l._matId !== row.matId ? ` • come ${escapeHtml(cleanDisplayText(l._matName))}` : "";
        return `<option value="${escapeHtml(l._matId + "|" + l.lotId)}" ${sel}>${rec}${expiryStatus(l.exp, l.lot).label} • Lotto: ${escapeHtml(l.lot)} — ${escapeHtml(l.brand || mat.brand || "-")} (Scad. ${escapeHtml(l.exp || "-")})${aliasNote}</option>`;
      }).join("");
      multiLotHtml = `
        <div style="margin-top:6px;">
          <label style="font-size:11px; color:#15803d; margin-bottom:2px;">📦 Scegli quale lotto / marca usare oggi (${activeLots.length} attivi):</label>
          <select style="margin-bottom:4px; padding:7px 8px; font-size:12px; border-color:#15803d; background:#f0fdf4; font-weight:700;" onchange="selectActiveLotForRow(${idx}, this.value)">
            ${options}
          </select>
        </div>
      `;
    }

    let semiMultiBatchHtml = "";
    if (row.isSemi) {
      const matchingSemiBatches = (state.batches || []).filter(b =>
        (row.semiRecId && b.recipeId === row.semiRecId) ||
        (b.recipeName || "").toLowerCase() === (row.name || "").toLowerCase()
      );
      if (matchingSemiBatches.length > 1) {
        const semiOpts = matchingSemiBatches.slice(0, 20).map(b => {
          const sel = b.finalLot === row.lot ? "selected" : "";
          return `<option value="${escapeHtml(b.id)}" ${sel}>Lotto Interno: ${escapeHtml(b.finalLot)} — Prod. ${formatDateIT(b.prodDate)} (${escapeHtml(b.operator || "Lab")})</option>`;
        }).join("");
        semiMultiBatchHtml = `
          <div style="margin-top:6px;">
            <label style="font-size:11px; color:#5b21b6; margin-bottom:2px;">🍰 Scegli quale lotto di semilavorato usare (${matchingSemiBatches.length} prodotti):</label>
            <select style="margin-bottom:4px; padding:7px 8px; font-size:12px; border-color:#6d28d9; background:#f5f3ff; font-weight:700; color:#4c1d95;" onchange="selectSemiBatchForRow(${idx}, this.value)">
              ${semiOpts}
            </select>
          </div>
        `;
      }
    }

    return `
      <div class="ing-item ${row.isSemi ? "semi-item" : ""} status-${status.level}">
        <div class="ing-header">
          <div>
            <span class="ing-name">${escapeHtml(cleanDisplayText(row.name))}</span>
            ${row.isSemi ? `<span class="semi-badge">SEMILAVORATO INTERNO</span>` : ""}
            ${activeLots.length > 1 ? `<span class="multi-lot-badge">${activeLots.length} Lotti / Marche</span>` : ""}
          </div>
          <button class="btn btn-danger btn-sm" onclick="removeProdRow(${idx})" title="Rimuovi dalla scheda">✕ Rimuovi</button>
        </div>
        <div class="ing-meta">
          Marca/Fornitore: <strong>${escapeHtml(cleanDisplayText(row.brand))}</strong> • Cod: <span style="font-family:monospace;">${escapeHtml(cleanDisplayText(row.code))}</span> • Scad: <strong>${escapeHtml(cleanDisplayText(row.exp))}</strong>
        </div>
        <div><span class="status-badge ${status.level}">${status.label}</span></div>
        ${status.level === "expired" ? `<div class="row-alert expired">🔴 Attenzione: questo lotto risulta scaduto. Cambia lotto oppure, se registri lo stesso, l'app ti chiederà una conferma esplicita.</div>` : ""}
        ${status.level === "warning" ? `<div class="row-alert warning">🟡 Da controllare: lotto o scadenza non completi.</div>` : ""}
        ${multiLotHtml}
        ${semiMultiBatchHtml}
        <div style="margin-top:6px;">
          <span class="lot-pill ${isMissing ? "lot-missing" : ""}">Lotto: ${escapeHtml(row.lot || "DA SCANSIONARE")}</span>
        </div>
        <div class="scan-bar">
          ${!row.isSemi ? `<button class="btn btn-primary btn-sm" onclick="openScanner('row', ${idx})">📷 Scansiona Barcode</button>` : ""}
          <button class="btn btn-outline btn-sm" onclick="editRowLotManual(${idx})">✏️ Modifica Lotto</button>
        </div>
      </div>
    `;
  }).join("");
  renderProductionSummary();
}

function selectSemiBatchForRow(idx, batchId) {
  const row = currentRecipeRows[idx];
  if (!row) return;
  const b = state.batches.find(x => x.id === batchId);
  if (b) {
    row.semiBatchId = b.id;
    row.semiRecId = b.recipeId || row.semiRecId;
    row.lot = b.finalLot;
    row.brand = "Produzione Interna (" + (b.operator || "Lab") + ")";
    row.exp = b.expDate ? formatDateIT(b.expDate) : "-";
    renderProdIngredients();
  }
}

function selectActiveLotForRow(idx, lotId) {
  const row = currentRecipeRows[idx];
  if (!row) return;
  const mat = state.materials.find(m => m.id === row.matId);
  if (!mat) return;
  const chosen = collectAliasLots(mat).find(l =>
    (l._matId + "|" + l.lotId) === lotId || l.lotId === lotId);
  if (chosen) {
    row.lot = chosen.lot;
    row.brand = chosen.brand || mat.brand || "-";
    row.code = chosen.code || mat.code || "-";
    row.exp = chosen.exp || "-";
    row.selectedLotId = chosen._matId + "|" + chosen.lotId;
    row.sourceMaterialName = chosen._matName;
    renderProdIngredients();
  }
}

function removeProdRow(idx) {
  const row = currentRecipeRows[idx];
  if (!row) return;
  if (!confirm(`Rimuovere "${cleanDisplayText(row.name)}" da questa scheda?`)) return;
  currentRecipeRows.splice(idx, 1);
  renderProdIngredients();
  showToast("Ingrediente rimosso dalla scheda.");
}

function editRowLotManual(idx) {
  const row = currentRecipeRows[idx];
  if (!row) return;
  let modal = document.getElementById("easyLotModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "easyLotModal";
    modal.style.cssText = "position:fixed;inset:0;z-index:9990;background:rgba(15,23,42,.6);display:flex;align-items:flex-end;justify-content:center;padding:12px;";
    modal.innerHTML =
      '<div style="background:#fff;border-radius:18px;padding:20px 18px;width:100%;max-width:460px;box-shadow:0 20px 45px rgba(0,0,0,.35);">' +
      '<h3 id="easyLotTitle" style="margin:0 0 14px;font-size:18px;color:#0f172a;"></h3>' +
      '<label style="display:block;font-weight:700;font-size:14px;margin-bottom:4px;">Numero di lotto</label>' +
      '<input id="easyLotValue" type="text" placeholder="Es. L26319" style="width:100%;margin-bottom:12px;font-size:16px;min-height:50px;" />' +
      '<label style="display:block;font-weight:700;font-size:14px;margin-bottom:4px;">Data di scadenza (facoltativa)</label>' +
      '<input id="easyLotExp" type="date" style="width:100%;margin-bottom:8px;font-size:16px;min-height:50px;" />' +
      '<div id="easyLotErr" style="display:none;color:#b91c1c;background:#fef2f2;padding:10px;border-radius:10px;font-size:14px;margin-bottom:10px;"></div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px;">' +
      '<button type="button" id="easyLotCancel" class="btn btn-outline" style="min-height:50px;">Annulla</button>' +
      '<button type="button" id="easyLotSave" class="btn" style="background:#b45309;color:#fff;border:0;min-height:50px;">Salva lotto</button>' +
      '</div></div>';
    document.body.appendChild(modal);
  }
  document.getElementById("easyLotTitle").textContent = "Modifica lotto: " + cleanDisplayText(row.name, "");
  const lotInput = document.getElementById("easyLotValue");
  const expInput = document.getElementById("easyLotExp");
  const errBox = document.getElementById("easyLotErr");
  lotInput.value = (!row.lot || row.lot === "DA SCANSIONARE") ? "" : row.lot;
  const parsedExp = parseExpiryDate(row.exp);
  expInput.value = parsedExp
    ? parsedExp.getFullYear() + "-" + String(parsedExp.getMonth() + 1).padStart(2, "0") + "-" + String(parsedExp.getDate()).padStart(2, "0")
    : "";
  errBox.style.display = "none";
  modal.style.display = "flex";
  setTimeout(() => lotInput.focus(), 50);
  document.getElementById("easyLotCancel").onclick = () => { modal.style.display = "none"; };
  document.getElementById("easyLotSave").onclick = async () => {
    const cleanLot = lotInput.value.trim();
    if (!cleanLot) {
      errBox.textContent = "Scrivi prima il numero di lotto.";
      errBox.style.display = "block";
      return;
    }
    row.lot = cleanLot;
    if (expInput.value) row.exp = formatDateIT(expInput.value);
    if (!row.isSemi && row.matId) {
      const mat = state.materials.find(m => m.id === row.matId);
      if (mat) {
        normalizeMaterialStructure(mat);
        const existing = mat.lots.find(l => l.lot.toLowerCase() === cleanLot.toLowerCase() && (l.brand || "-") === (row.brand || "-"));
        if (existing) {
          if (row.exp && row.exp !== "-") existing.exp = row.exp;
        } else {
          mat.lots.push({
            lotId: "lot_" + Date.now(),
            lot: cleanLot,
            brand: row.brand || mat.brand || "-",
            code: row.code || mat.code || "-",
            exp: row.exp || "-",
            photo: "",
            addedAt: new Date().toISOString()
          });
        }
        syncPrimaryMaterialFields(mat);
        addAuditLog("Aggiornamento Lotto", mat.name + ": lotto " + cleanLot);
        await saveStateToCloud();
      }
    }
    modal.style.display = "none";
    renderProdIngredients();
    showToast("✅ Lotto aggiornato");
  };
}

async function saveCurrentRecipeChanges() {
  const recId = document.getElementById("recipeSelect").value;
  const rec = state.recipes.find(r => r.id === recId);
  if (!rec) return;
  rec.materialIds = currentRecipeRows.map(r => {
    if (r.isSemi) {
      if (r.semiRecId) return `semi_rec:${r.semiRecId}`;
      const matchedRec = state.recipes.find(x => x.name.toLowerCase() === (r.name || "").toLowerCase());
      if (matchedRec) return `semi_rec:${matchedRec.id}`;
      return `semi:${r.semiBatchId}`;
    }
    return r.matId;
  });
  addAuditLog("Modifica Ricetta", `Aggiornata composizione di "${rec.name}"`);
  await saveStateToCloud();
  alert(`✅ Ricetta "${rec.name}" salvata nel Cloud! La prossima volta richiamerà automaticamente i lotti più recenti dei semilavorati e ingredienti collegati.`);
}

function openAddIngModal() {
  document.getElementById("filterQuickAddMat").value = "";
  filterQuickAddSelect();
  document.getElementById("quickNewMatName").value = "";
  document.getElementById("quickNewMatBrand").value = "";
  document.getElementById("quickNewMatLot").value = "";
  document.getElementById("addIngModal").classList.remove("hidden");
}

function closeAddIngModal() {
  document.getElementById("addIngModal").classList.add("hidden");
}

function filterQuickAddSelect() {
  const q = (document.getElementById("filterQuickAddMat").value || "").toLowerCase().trim();
  const sel = document.getElementById("quickAddMatSelect");
  sel.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Scegli materia prima...";
  placeholder.selected = true;
  sel.appendChild(placeholder);
  const sorted = [...state.materials]
    .filter(m => !isSuspiciousMaterialName(m.name))
    .filter(m => ingredientSearchMatches(m, q))
    .sort((a, b) => cleanDisplayText(a.name).localeCompare(cleanDisplayText(b.name), "it"));
  sorted.forEach(m => {
    const opt = document.createElement("option");
    opt.value = m.id;
    const st = expiryStatus(m.exp, m.lot);
    opt.textContent = `${st.label} • ${cleanDisplayText(m.name)} (${cleanDisplayText(m.brand)}) — Lotto: ${cleanDisplayText(m.lot)}`;
    sel.appendChild(opt);
  });
}

function confirmAddExistingIng() {
  const matId = document.getElementById("quickAddMatSelect").value;
  if (!matId) { alert("Scegli prima una materia prima dall'elenco."); return; }
  const row = buildRowFromMaterialId(matId);
  if (row) {
    currentRecipeRows.push(row);
    renderProdIngredients();
  }
  closeAddIngModal();
}

async function confirmAddNewIng() {
  const name = document.getElementById("quickNewMatName").value.trim();
  if (!name) {
    alert("Inserisci il nome del nuovo ingrediente.");
    return;
  }
  const brand = document.getElementById("quickNewMatBrand").value.trim() || "-";
  const lot = document.getElementById("quickNewMatLot").value.trim() || "DA SCANSIONARE";
  const existingAliasMat = findMaterialByIngredientName(name);
  if (existingAliasMat) {
    currentRecipeRows.push(buildRowFromMaterialId(existingAliasMat.id));
    renderProdIngredients();
    closeAddIngModal();
    showToast(`"${name}" e' gia' in magazzino come ${existingAliasMat.name}: uso i suoi lotti.`);
    return;
  }
  const newMat = normalizeMaterialStructure({
    id: "m_custom_" + Date.now(),
    name: canonicalIngredientName(name) || name,
    brand,
    code: "-",
    lot,
    exp: "-",
    photo: ""
  });
  state.materials.push(newMat);
  currentRecipeRows.push(buildRowFromMaterialId(newMat.id));
  addAuditLog("Nuova Materia Prima", `${name} (Lotto: ${lot})`);
  await saveStateToCloud();
  renderProdIngredients();
  closeAddIngModal();
}

function openSemiModal() {
  document.getElementById("searchSemiInput").value = "";
  document.getElementById("manualSemiName").value = "";
  document.getElementById("manualSemiLot").value = "";
  renderSemiList();
  document.getElementById("semiModal").classList.remove("hidden");
}

function closeSemiModal() {
  document.getElementById("semiModal").classList.add("hidden");
}

function renderSemiList() {
  const q = (document.getElementById("searchSemiInput").value || "").toLowerCase().trim();
  const container = document.getElementById("semiListContainer");
  const filtered = (state.batches || []).filter(b =>
    !q || (b.recipeName || "").toLowerCase().includes(q) || (b.finalLot || "").toLowerCase().includes(q) || (b.prodDate || "").includes(q)
  );
  if (!filtered.length) {
    container.innerHTML = `<p style="font-size:12px; color:var(--muted);">Nessun semilavorato registrato nello storico. Inseriscilo manualmente qui sotto.</p>`;
    return;
  }
  container.innerHTML = filtered.slice(0, 100).map(b => `
    <div style="border:1px solid #ddd6fe; background:#f5f3ff; border-radius:8px; padding:8px; margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; gap:8px;">
      <div>
        <div style="font-weight:700; font-size:13px; color:#5b21b6;">${escapeHtml(b.recipeName)}</div>
        <div style="font-size:11px; color:var(--muted);">Lotto: <strong style="font-family:monospace; color:#0369a1;">${escapeHtml(b.finalLot)}</strong> • Prod. ${formatDateIT(b.prodDate)} • Op: ${escapeHtml(b.operator || "Lab")}</div>
      </div>
      <button class="btn btn-purple btn-sm" onclick="selectSemiBatch('${b.id}')">+ Usa</button>
    </div>
  `).join("");
}

function selectSemiBatch(batchId) {
  const row = buildRowFromMaterialId("semi:" + batchId);
  if (row) {
    currentRecipeRows.push(row);
    renderProdIngredients();
  }
  closeSemiModal();
}

function confirmManualSemi() {
  const name = document.getElementById("manualSemiName").value.trim();
  const lot = document.getElementById("manualSemiLot").value.trim();
  if (!name || !lot) {
    alert("Inserisci sia il nome del semilavorato sia il suo lotto.");
    return;
  }
  currentRecipeRows.push({
    isSemi: true,
    semiRecId: "",
    semiBatchId: "manual_" + Date.now(),
    matId: "semi_manual_" + Date.now(),
    name,
    brand: "Semilavorato Interno",
    code: "SEMILAVORATO",
    lot,
    exp: "-"
  });
  renderProdIngredients();
  closeSemiModal();
}

function quickPhotoAndCatalog() {
  document.getElementById("matPhoto").click();
}

function previewPhoto(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const maxW = 700;
      const scale = Math.min(1, maxW / img.width);
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      pendingPhotoDataUrl = canvas.toDataURL("image/jpeg", 0.72);
      const prev = document.getElementById("matPhotoPreview");
      prev.src = pendingPhotoDataUrl;
      prev.style.display = "block";
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function saveMaterialLot() {
  const name = document.getElementById("matName").value.trim();
  const brand = document.getElementById("matBrand").value.trim() || "-";
  const code = document.getElementById("matCode").value.trim() || "-";
  const lot = document.getElementById("matLot").value.trim();
  const expRaw = document.getElementById("matExp").value.trim();
  const exp = expRaw ? formatDateIT(expRaw) : "-";

  if (!name || !lot) {
    alert("Inserisci almeno il Nome Prodotto e il Lotto.");
    return;
  }
  if (isSuspiciousMaterialName(name)) {
    alert("Il nome prodotto non è chiaro. Controllalo prima di salvare, così non finisce dati sporchi in magazzino.");
    return;
  }
  if (expiryStatus(exp, lot).level === "expired" && !confirm(`Attenzione: la scadenza ${exp} è già passata. Vuoi salvare lo stesso questo lotto?`)) return;

  let mat = findMaterialByIngredientName(name);
  if (!mat) {
    mat = normalizeMaterialStructure({
      id: "m_" + Date.now(),
      name: canonicalIngredientName(name) || name,
      brand,
      code,
      lot,
      exp,
      photo: pendingPhotoDataUrl || ""
    });
    state.materials.push(mat);
  } else {
    normalizeMaterialStructure(mat);
    const dup = mat.lots.find(l => l.lot.toLowerCase() === lot.toLowerCase() && (l.brand || "-").toLowerCase() === brand.toLowerCase());
    if (dup) {
      dup.exp = exp !== "-" ? exp : dup.exp;
      dup.code = code !== "-" ? code : dup.code;
      if (pendingPhotoDataUrl) dup.photo = pendingPhotoDataUrl;
    } else {
      mat.lots.push({
        lotId: "lot_" + Date.now() + "_" + Math.random().toString(36).slice(2, 5),
        lot,
        brand,
        code,
        exp,
        photo: pendingPhotoDataUrl || "",
        addedAt: new Date().toISOString()
      });
    }
    syncPrimaryMaterialFields(mat);
  }

  if (code && code !== "-") {
    state.barcodeMap[code] = mat.id;
  }

  addAuditLog("Carico Lotto Magazzino", `${name} (${brand}) — Lotto ${lot}`);
  await saveStateToCloud();

  document.getElementById("matName").value = "";
  document.getElementById("matBrand").value = "";
  document.getElementById("matCode").value = "";
  document.getElementById("matLot").value = "";
  document.getElementById("matExp").value = "";
  document.getElementById("matPhoto").value = "";
  document.getElementById("matPhotoPreview").style.display = "none";
  pendingPhotoDataUrl = "";

  renderMaterialsTable();
  loadRecipeIngredients();
  alert(`✅ Lotto "${lot}" (${brand}) salvato in magazzino!`);
}

function prefillAddLotToMaterial(matId) {
  const mat = state.materials.find(m => m.id === matId);
  if (!mat) return;
  document.getElementById("matName").value = mat.name;
  document.getElementById("matBrand").value = mat.brand && mat.brand !== "-" ? mat.brand : "";
  document.getElementById("matCode").value = mat.code && mat.code !== "-" ? mat.code : "";
  document.getElementById("matLot").value = "";
  document.getElementById("matExp").value = "";
  document.getElementById("materialFormCard").scrollIntoView({ behavior: "smooth" });
  document.getElementById("matLot").focus();
}

async function archiveSingleLot(matId, lotId) {
  const mat = state.materials.find(m => m.id === matId);
  if (!mat || !Array.isArray(mat.lots)) return;
  const idx = mat.lots.findIndex(l => l.lotId === lotId);
  if (idx === -1) return;
  const lotToArchive = mat.lots[idx];
  if (!confirm(`Segnare come esaurito il lotto ${lotToArchive.lot} di "${cleanDisplayText(mat.name)}"?`)) return;
  const [removed] = mat.lots.splice(idx, 1);
  const archived = {
    ...removed,
    materialName: mat.name,
    materialId: mat.id,
    archivedAt: new Date().toISOString(),
    archivedBy: state.operator
  };
  state.archivedLots.unshift(archived);
  lastArchivedLotUndo = { matId: mat.id, removed, archived };
  syncPrimaryMaterialFields(mat);
  addAuditLog("Archiviazione Lotto Esaurito", `${mat.name} — Lotto ${removed.lot}`);
  await saveStateToCloud();
  renderMaterialsTable();
  renderArchivedLots();
  renderDashboard();
  loadRecipeIngredients();
  showToast(`Lotto ${removed.lot} segnato come esaurito.`, "Annulla", async () => {
    if (!lastArchivedLotUndo) return;
    const targetMat = state.materials.find(m => m.id === lastArchivedLotUndo.matId);
    if (!targetMat) return;
    targetMat.lots.push(lastArchivedLotUndo.removed);
    state.archivedLots = state.archivedLots.filter(a => !(a.materialId === archived.materialId && a.lotId === archived.lotId && a.archivedAt === archived.archivedAt));
    syncPrimaryMaterialFields(targetMat);
    addAuditLog("Annullamento Esaurito", `${targetMat.name} — Lotto ${removed.lot} ripristinato`);
    lastArchivedLotUndo = null;
    await saveStateToCloud();
    renderMaterialsTable();
    renderArchivedLots();
    renderDashboard();
    loadRecipeIngredients();
    showToast("Lotto ripristinato in magazzino.");
  });
}

function renderMaterialsTable() {
  const q = (document.getElementById("searchMatInput")?.value || "").toLowerCase().trim();
  const list = document.getElementById("materialsList");
  if (!list) return;
  const sorted = [...state.materials]
    .filter(m => {
      if (!q) return true;
      const inLots = (m.lots || []).some(l =>
        cleanDisplayText(l.lot,"").toLowerCase().includes(q) ||
        cleanDisplayText(l.brand,"").toLowerCase().includes(q) ||
        cleanDisplayText(l.code,"").toLowerCase().includes(q)
      );
      return ingredientSearchMatches(m, q) || inLots;
    })
    .sort((a, b) => {
      const as = isSuspiciousMaterialName(a.name), bs = isSuspiciousMaterialName(b.name);
      if (as !== bs) return as ? 1 : -1;
      return cleanDisplayText(a.name).localeCompare(cleanDisplayText(b.name), "it");
    });

  document.getElementById("matCountBadge").textContent = sorted.length;
  const alerts = countWarehouseAlerts();
  const alertsBox = document.getElementById("materialsAlerts");
  if (alertsBox) {
    alertsBox.innerHTML = (alerts.expired || alerts.warning || alerts.suspicious)
      ? `<div class="row-alert ${alerts.expired ? "expired" : "warning"}">${alerts.expired ? `🔴 ${alerts.expired} lotti scaduti. ` : ""}${alerts.warning ? `🟡 ${alerts.warning} lotti senza scadenza o da scansionare. ` : ""}${alerts.suspicious ? `🧹 ${alerts.suspicious} voci con nome da correggere, messe in fondo all'elenco.` : ""}</div>`
      : `<div class="row-alert" style="background:#dcfce7;color:#14532d;border:1px solid #86efac;">🟢 Nessun avviso importante in magazzino.</div>`;
  }
  if (!sorted.length) {
    list.innerHTML = `<p style="color:var(--muted);">Nessun prodotto trovato.</p>`;
    return;
  }
  list.innerHTML = sorted.map(m => {
    normalizeMaterialStructure(m);
    const suspicious = isSuspiciousMaterialName(m.name);
    const lotsHtml = m.lots.length
      ? [...m.lots].sort((a,b) => {
          const da = parseExpiryDate(a.exp), db = parseExpiryDate(b.exp);
          if (da && db) return da - db;
          if (da) return -1;
          if (db) return 1;
          return 0;
        }).map(l => {
          const st = expiryStatus(l.exp, l.lot);
          return `
          <div class="material-lot status-${st.level}">
            <div class="material-lot-line">
              <span class="lot-pill">${escapeHtml(cleanDisplayText(l.lot))}</span>
              <strong>${escapeHtml(cleanDisplayText(l.brand || m.brand))}</strong>
              <span>Scad: <strong>${escapeHtml(cleanDisplayText(l.exp))}</strong></span>
              <span class="status-badge ${st.level}">${st.label}</span>
            </div>
            <button class="btn btn-danger btn-sm" onclick="archiveSingleLot('${m.id}', '${l.lotId}')">🗑️ Segna esaurito</button>
          </div>`;
        }).join("")
      : `<div class="material-lot status-warning"><span class="status-badge warning">⚠️ DA SCANSIONARE</span><div>Aggiungi lotto e scadenza appena possibile.</div></div>`;

    return `
      <article class="material-card ${suspicious ? "suspicious" : ""}">
        <div class="material-name">${escapeHtml(cleanDisplayText(m.name, "Nome da correggere"))}</div>
        <div class="material-meta">${suspicious ? "🧹 Nome da correggere • " : ""}Marca/Fornitore: <strong>${escapeHtml(cleanDisplayText(m.brand))}</strong> • Codice: <span style="font-family:monospace;">${escapeHtml(cleanDisplayText(m.code))}</span>${m.pack ? ` • ${escapeHtml(cleanDisplayText(m.pack))}` : ""}</div>
        ${lotsHtml}
        <div class="material-actions">
          <button class="btn btn-outline" onclick="prefillAddLotToMaterial('${m.id}')">➕ Aggiungi lotto / marca</button>
          <button class="btn btn-outline" onclick="editIngredientAliases('${m.id}')">🔗 Alias nomi${canonicalIngredientName(m.name) && normalizeAliasKey(canonicalIngredientName(m.name)) !== normalizeAliasKey(m.name) ? " (= " + escapeHtml(canonicalIngredientName(m.name)) + ")" : ""}</button>
        </div>
      </article>`;
  }).join("");
}

function renderArchivedLots() {
  const list = document.getElementById("archivedLotsList");
  const archived = state.archivedLots || [];
  document.getElementById("archivedLotsCount").textContent = `${archived.length} archiviati`;
  if (!archived.length) {
    list.innerHTML = `<p style="font-size:12px; color:var(--muted); margin:0;">Nessun lotto esaurito archiviato finora.</p>`;
    return;
  }
  list.innerHTML = archived.slice(0, 60).map(a => `
    <div style="font-size:11px; padding:5px 0; border-bottom:1px solid var(--border); display:flex; justify-content:space-between; gap:8px;">
      <span><strong>${escapeHtml(a.materialName)}</strong> (${escapeHtml(a.brand || "-")}) — <span class="lot-pill lot-archived">${escapeHtml(a.lot)}</span></span>
      <span style="color:var(--muted);">Esaurito il ${formatDateIT((a.archivedAt || "").slice(0, 10))}</span>
    </div>
  `).join("");
}

function openDdtScanner() {
  const input = document.getElementById("ddtPhotoInput");
  // Foto oppure PDF del fornitore (es. Agrovo lo manda in PDF):
  // senza capture, l'iPhone lascia scegliere anche dai File.
  input.setAttribute("accept", "image/*,application/pdf");
  input.removeAttribute("capture");
  input.click();
}

async function extractPdfText(file) {
  if (!window.pdfjsLib) {
    await new Promise((resolve, reject) => {
      const sc = document.createElement("script");
      sc.src = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js";
      sc.onload = resolve;
      sc.onerror = () => reject(new Error("Libreria PDF non caricata (serve internet)"));
      document.head.appendChild(sc);
    });
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
  }
  const data = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data }).promise;
  const lines = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const rows = new Map();
    for (const item of content.items) {
      const y = Math.round(item.transform[5]);
      const key = [...rows.keys()].find(k => Math.abs(k - y) <= 2);
      const rowKey = key !== undefined ? key : y;
      if (!rows.has(rowKey)) rows.set(rowKey, []);
      rows.get(rowKey).push({ x: item.transform[4], str: item.str });
    }
    [...rows.entries()]
      .sort((a, b) => b[0] - a[0])
      .forEach(([, parts]) => {
        lines.push(parts.sort((a, b) => a.x - b.x).map(part => part.str).join(" "));
      });
  }
  return lines.join("\n");
}

function closeDdtModal() {
  document.getElementById("ddtModal").classList.add("hidden");
}

function preprocessDdtImage(dataUrl) {
  // Ingrandisce e rende la foto in bianco/nero contrastato: l'OCR
  // legge molto meglio le colonne piccole del DDT.
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 2600;
        const scale = Math.min(maxSide / img.width, maxSide / img.height, 2);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imageData.data;
        for (let i = 0; i < d.length; i += 4) {
          let gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          gray = Math.max(0, Math.min(255, (gray - 128) * 1.35 + 128));
          d[i] = d[i + 1] = d[i + 2] = gray;
        }
        ctx.putImageData(imageData, 0, 0);
        resolve(canvas.toDataURL("image/png"));
      } catch (e) { resolve(dataUrl); }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function processDdtPhoto(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  document.getElementById("ddtModal").classList.remove("hidden");
  document.getElementById("ddtProgressBox").classList.remove("hidden");
  document.getElementById("ddtReviewSection").classList.add("hidden");

  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name || "")) {
    try {
      const text = await extractPdfText(file);
      document.getElementById("ddtRawOcrText").textContent = text;
      parseDdtText(text);
    } catch (err) {
      document.getElementById("ddtRawOcrText").textContent = "Errore lettura PDF: " + err.message;
      ddtParsedItems = [{ name: "", brand: "", code: "", lot: "", exp: "" }];
      renderDdtReviewRows();
    }
    document.getElementById("ddtProgressBox").classList.add("hidden");
    document.getElementById("ddtReviewSection").classList.remove("hidden");
    input.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = async e => {
    document.getElementById("ddtPreviewThumb").src = e.target.result;
    try {
      const worker = await Tesseract.createWorker("ita");
      await worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
      const preparedImage = await preprocessDdtImage(e.target.result);
      const ret = await worker.recognize(preparedImage);
      await worker.terminate();
      const text = ret.data.text || "";
      document.getElementById("ddtRawOcrText").textContent = text;
      parseDdtText(text);
    } catch (err) {
      document.getElementById("ddtRawOcrText").textContent = "Errore lettura OCR: " + err.message;
      ddtParsedItems = [{ name: "", brand: "", code: "", lot: "", exp: "" }];
      renderDdtReviewRows();
    }
    document.getElementById("ddtProgressBox").classList.add("hidden");
    document.getElementById("ddtReviewSection").classList.remove("hidden");
  };
  reader.readAsDataURL(file);
  input.value = "";
}

function parseDdtText(text) {
  /* Lettore DDT riscritto il 25/12/2026 sul DDT Saima vero di Cristian.
     Prende SOLO: nome prodotto, fornitore, codice, lotto, scadenza.
     Sul DDT Saima le colonne sono: COD. ARTICOLO | LOTTO E SCADENZA |
     DESCRIZIONE | UM | QUANTITA' | PREZZO... quindi il lotto è il
     codice subito prima della descrizione, senza la parola "Lotto",
     e prezzi/quantità vanno tagliati via. */
  const allLines = text.split("\n").map(l => l.trim()).filter(Boolean);
  let detectedSupplier = "";
  const knownSuppliers = ["APICELLA", "SAIMA", "AGROVO", "PASINI", "IRCA", "FABBRI", "CESARIN", "ELENKA", "PURATOS", "GIUSO", "CORMAN", "BOIRON", "CHIAROLLA", "MAZZONI"];
  for (const line of allLines.slice(0, 15)) {
    const up = line.toUpperCase();
    const found = knownSuppliers.find(s => up.includes(s));
    if (found) { detectedSupplier = found; break; }
  }
  if (!detectedSupplier) {
    const companyM = text.match(/\b(AGROVO|SAIMA)\s+(ALIMENTARI|S\.?P\.?A\.?)/i);
    if (companyM) detectedSupplier = companyM[1].toUpperCase();
    else if (/APICELLA/i.test(text)) detectedSupplier = "APICELLA";
  }
  document.getElementById("ddtSupplierInput").value = detectedSupplier;

  let startIdx = allLines.findIndex(l =>
    /COD\.?\s*ARTICOLO|DESCRIZIONE\s+ARTICOLO|LOTTO\s+E\s+SCADENZA/i.test(l)
  );
  if (startIdx === -1) startIdx = 0; else startIdx += 1;

  let endIdx = allLines.findIndex((l, idx) =>
    idx > startIdx && /INFORMAZIONI PER IL CLIENTE|TOTALE\s+(IMPONIBILE|DOCUMENTO)|CAUSALE|TRASPORTO E CARICO|FIRMA DESTINATARIO/i.test(l)
  );
  if (endIdx === -1) endIdx = allLines.length;

  const normExp = raw => {
    if (!raw) return "";
    const m = String(raw).replace(/\./g, "/").replace(/-/g, "/")
      .match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
    if (!m) return "";
    const dd = m[1].padStart(2, "0"), mm = m[2].padStart(2, "0");
    if (Number(dd) < 1 || Number(dd) > 31 || Number(mm) < 1 || Number(mm) > 12) return "";
    if (!m[3]) return `${dd}/${mm}`;
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${dd}/${mm}/${y}`;
  };

  const isLotToken = t =>
    /^[A-Z0-9][A-Z0-9\-\/]{2,19}$/i.test(t) && /\d/.test(t) && !/^\d+[.,]\d+$/.test(t);
  const isCodeWord = t => /^[A-Z][A-Z\.]{1,14}$/i.test(t);
  const isCodeSuffix = t => /^([A-Z]\d{1,4}|\d{2,4})$/i.test(t);
  const isDescStart = t => /[A-Za-zÀ-ÿ]{3,}/.test(t || "");

  const cleanProductName = tokens => {
    let toks = tokens.slice();
    // Taglia le colonne finali: UM + quantità (es. "CT 1 x 1 34,689")
    for (let i = 0; i < toks.length - 2; i++) {
      if (/^(CT|KG|LT|CF)$/i.test(toks[i]) &&
          /^\d+([.,]\d+)?$/.test(toks[i + 1]) &&
          (/^[x×]$/i.test(toks[i + 2]) || /^\d+[.,]\d{2,3}$/.test(toks[i + 2]))) {
        toks = toks.slice(0, i);
        break;
      }
    }
    // Via prezzi decimali e numeri isolati in coda
    while (toks.length && /^(\d+[.,]\d{2,3}|\d+|[x×]|[%€$|]+)$/.test(toks[toks.length - 1])) {
      // ma "DA KG 10" / "PZ 50" fanno parte del nome: fermati se prima c'è KG/PZ/GR/LT
      const prev = toks[toks.length - 2] || "";
      if (/^(KG|PZ|GR|LT|ML|CM|MM)$/i.test(prev)) break;
      toks.pop();
    }
    return toks.join(" ")
      .replace(/[|_]{1,}/g, " ")
      .replace(/^[^A-Za-zÀ-ÿ0-9]+/, "")
      .replace(/[\s\-–—:;]+$/, "")
      .replace(/\s{2,}/g, " ")
      .trim()
      .slice(0, 80);
  };

  /* Righe intestazione/cliente da scartare sempre (prova vera
     27/12/2026: il generico aveva preso "415 A FI GIOVANNI pn ,"
     con lotto tipo P.IVA). Un lotto di 11 cifre, o con S/O al posto
     di 5/0 lungo 10-11, senza "Lotto:" vicino è una P.IVA, non un lotto.
     I lotti Saima puri di 10 cifre restano validi. */
  const isHeaderLine = s =>
    /GIOVANNI|ADINOLFI|DOLCE\s*FOLLIA|P\.?\s?IVA|COD\.?\s?FISC|DESTINATARIO|INTESTAT/i.test(s || "");
  const isPivaLikeLot = lot =>
    /^\d{11}$/.test(lot || "") ||
    ((lot || "").length >= 10 && /^[0-9]*[SO][0-9]{8,}$/i.test(lot || ""));

  const extracted = [];
  const seen = new Set();

  for (const rawLine of allLines.slice(startIdx, endIdx)) {
    // Separa "LOTTO-11/07/27" attaccati e toglie il # dei deteriorabili
    const line = rawLine
      .replace(/^#\s*/, "")
      .replace(/(\S)\s*[-–—]\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/g, "$1 $2");
    if (/^(COD\.|DESCRIZIONE|LOTTO E SCADENZA)/i.test(line)) continue;
    if (isHeaderLine(line)) continue;

    const dateMatch = line.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\b/);
    const exp = normExp(dateMatch ? dateMatch[1] : "");

    let tokens = line.split(/\s+/).filter(Boolean)
      .filter(t => !(dateMatch && t === dateMatch[1]));

    // Cerca la sequenza CODICE + LOTTO + DESCRIZIONE nella riga.
    // Codice in due pezzi: "TEDESCO 002 33026 BABA'..."
    // Codice in un pezzo:  "KOM1725 1002387415 LIEVITO..."
    let found = null;
    for (let i = 0; i < tokens.length - 2 && !found; i++) {
      if (isCodeWord(tokens[i]) && isCodeSuffix(tokens[i + 1]) &&
          isLotToken(tokens[i + 2]) && (isDescStart(tokens[i + 3]) || isDescStart(tokens[i + 4]))) {
        found = {
          code: `${tokens[i]} ${tokens[i + 1]}`.toUpperCase(),
          lot: tokens[i + 2].toUpperCase(),
          nameTokens: tokens.slice(i + 3)
        };
      } else if (/^[A-Z]{2,}\d{2,}$/i.test(tokens[i]) &&
                 isLotToken(tokens[i + 1]) && (isDescStart(tokens[i + 2]) || isDescStart(tokens[i + 3]))) {
        found = {
          code: tokens[i].toUpperCase(),
          lot: tokens[i + 1].toUpperCase(),
          nameTokens: tokens.slice(i + 2)
        };
      }
    }

    if (!found) {
      // Ripiego generico per altri fornitori: "LOTTO: xxx SCAD: gg/mm/aaaa"
      const lotM = line.match(/(?:LOTTO|LOT\.?|BATCH|PARTITA)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/\.]{2,19})/i);
      if (!lotM) continue;
      const name = cleanProductName(
        line.replace(lotM[0], "").replace(dateMatch ? dateMatch[0] : "", "")
          .split(/\s+/).filter(Boolean)
      );
      if (!name || name.length < 3) continue;
      found = { code: "", lot: lotM[1].toUpperCase(), nameTokens: name.split(" ") };
    }

    const name = cleanProductName(found.nameTokens);
    if (!name || name.length < 3) continue;
    if (isHeaderLine(name)) continue;
    if (isPivaLikeLot(found.lot) && !/LOTTO\s*:/i.test(line)) continue;
    const key = `${found.code}|${found.lot}`;
    if (seen.has(key)) continue;
    seen.add(key);
    extracted.push({
      name,
      brand: detectedSupplier,
      code: found.code,
      lot: found.lot,
      exp
    });
  }

  /* Profilo APICELLA & ZITO (dalla foto fattura/DDT n.807 del
     27/12/2026 mandata da Cristian): CODICE (es. BAS/GIRASALTOI) |
     DESCRIZIONE | U.M. | Q.TA' | PREZZO... e sotto la descrizione,
     in piccolo: "Cod. Lotto: <lotto>   Scad. <gg/mm/aa>".
     Nel PDF lotto/scadenza possono stare in fondo alla stessa riga.
     Le righe non alimentari non hanno lotto/scadenza: restano gialle.
     Apicella la scadenza la stampa, quindi se manca è da controllare. */
  /* Rilevamento robusto (prova vera 27/12/2026): sulla foto il nome
     Apicella non è stato letto e il profilo non è scattato. Scatta
     anche dai segnali di struttura: più codici XXX/YYY (barra letta
     anche ' \ |) e/o "Cod. Lotto:" con "Scad", purché il fornitore
     rilevato non sia un altro (Saima/Agrovo restano loro). */
  const apCodeSignals = (text.match(/\b[A-Za-z]{2,4}\s*[\/\\|']\s*[A-Za-z0-9]{3,10}\b/g) || []).length;
  const apLotSignals = (text.match(/(?:Cod\.?\s*)?Lotto\s*:/gi) || []).length;
  const apScadSignals = (text.match(/\bScad\.?\b/gi) || []).length;
  const looksApicella = (!detectedSupplier || detectedSupplier === "APICELLA") &&
    (detectedSupplier === "APICELLA" || /APICELLA\s*(&|E)\s*ZITO/i.test(text) ||
     apCodeSignals >= 2 ||
     (apCodeSignals >= 1 && apLotSignals >= 1) ||
     (apLotSignals >= 2 && apScadSignals >= 1));
  if (looksApicella) {
    const apicella = [];
    const seenAp = new Set();
    const parseLotExp = s => {
      let lot = "", exp = "";
      const scadM = s.match(/Scad\.?\s*:?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i);
      if (scadM) exp = normExp(scadM[1]);
      const lotM = s.match(/(?:Cod\.?\s*)?Lotto\s*:?\s*([A-Z0-9][A-Z0-9\-\/]*)/i);
      if (lotM) {
        lot = lotM[1].replace(/[\/\-]+$/, "").toUpperCase();
        // "Cod. Lotto: 30/11/2026 Scad." (vuota): il lotto è una data,
        // non è la scadenza, va tenuto come lotto.
      }
      return { lot, exp };
    };
    for (let li = 0; li < allLines.length; li++) {
      const lineAp = allLines[li].replace(/^#\s*/, "").trim();
      if (isHeaderLine(lineAp)) continue;
      /* Codice con barra: l'OCR foto la legge anche ' \ | (prova vera:
         "i BAR'QUARTARA QUARTI SC. ...") e può precederlo spazzatura.
         Si cerca il codice ovunque a inizio riga e si normalizza in
         BAR/QUARTARA, togliendolo dal nome. */
      const codeM = lineAp.match(/(?:^|[^A-Za-z0-9])([A-Za-z]{2,4})\s*[\/\\|']\s*([A-Za-z0-9]{3,10})\b/);
      if (!codeM) continue;
      const code = `${codeM[1]}/${codeM[2]}`.toUpperCase();
      let rest = lineAp.slice(codeM.index + codeM[0].length).trim();
      // Se codice e descrizione erano attaccati, rest può iniziare
      // con la coda della prima parola: la teniamo, si corregge in revisione.
      let { lot, exp } = parseLotExp(rest);
      rest = rest
        .replace(/(?:Cod\.?\s*)?Lotto\s*:?\s*[A-Z0-9][A-Z0-9\-\/]*/i, "")
        .replace(/Scad\.?\s*:?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})?/i, "")
        .trim();
      // Lotto/scandenza sulla riga piccola sotto la descrizione
      const nextAp = (allLines[li + 1] || "").trim();
      if (!lot && /(?:Cod\.?\s*)?Lotto\b/i.test(nextAp) && !isHeaderLine(nextAp)) {
        const below = parseLotExp(nextAp);
        lot = below.lot;
        if (!exp) exp = below.exp;
        li++;
      }
      // Taglia U.M. + quantità + prezzi in coda
      rest = rest.replace(/\s+(PZ|CF|KG|CT|LT|GR|ML)\s+\d+[.,]\d+\s+\d+[.,]\d+.*$/i, "").trim();
      rest = rest.replace(/\s+\d+[.,]\d{2,}.*$/, "").trim();
      const name = rest.replace(/[|_]+/g, " ").replace(/\s{2,}/g, " ")
        .replace(/^[^A-Za-zÀ-ÿ0-9]+/, "").replace(/[\s,;:]+$/, "").trim().slice(0, 80);
      if (!name || name.length < 3) continue;
      if (/^(CODICE|DESCRIZIONE|TOTALE|BANCA|TRASPORTO)/i.test(name)) continue;
      if (isHeaderLine(name)) continue;
      if (isPivaLikeLot(lot)) lot = "";
      const key = `${code}|${lot}`;
      if (seenAp.has(key)) continue;
      seenAp.add(key);
      apicella.push({ name, brand: "APICELLA", code, lot, exp });
    }
    if (apicella.length) {
      ddtParsedItems = apicella;
      document.getElementById("ddtSupplierInput").value = "APICELLA";
      renderDdtReviewRows();
      return;
    }
  }

  /* Profilo AGROVO (dal PDF vero mandato da Cristian il 25/12/2026):
     ARTICOLO (codice YF...) | DESCRIZIONE con "Lotto: xxx" in fondo
     o sulla riga sotto | UM | QUANTITA' | PREZZO.
     Sul documento Agrovo la scadenza NON è stampata: resta gialla
     da compilare dall'etichetta, non va inventata. */
  if (detectedSupplier === "AGROVO" || /\bYF\d{6}/.test(text)) {
    const agrovo = [];
    const bodyA = allLines;
    for (let li = 0; li < bodyA.length; li++) {
      const lineA = bodyA[li];
      const codeM = lineA.match(/\b(YF[0-9A-Z]+(?:\.[0-9A-Z]+)*)\b/i);
      if (!codeM) continue;
      let rest = lineA.slice(lineA.indexOf(codeM[1]) + codeM[1].length).trim();
      // Lotto in fondo alla descrizione o sulla riga sotto
      let lotA = "";
      const lotM = rest.match(/Lotto:\s*([A-Z0-9\-\/]+)/i);
      if (lotM) {
        lotA = lotM[1].toUpperCase();
        rest = rest.replace(lotM[0], "").trim();
      } else {
        const nextA = (bodyA[li + 1] || "").trim();
        const nextLotM = nextA.match(/^Lotto:\s*([A-Z0-9\-\/]+)$/i);
        if (nextLotM) { lotA = nextLotM[1].toUpperCase(); li++; }
      }
      // Taglia UM + quantità + prezzo in coda
      rest = rest.replace(/\s+(CT|PZ|LT|KG|CF)\s+\d+,\d+.*$/i, "").trim();
      rest = rest.replace(/\s+\d+,\d+\s+\d+,\d+.*$/, "").trim();
      // Descrizione ripetuta due volte (succede su Agrovo): tienine una
      const half = Math.floor(rest.length / 2);
      if (rest.length > 10 && rest.slice(0, half).trim() === rest.slice(half).trim()) {
        rest = rest.slice(0, half).trim();
      }
      const nameA = cleanProductName(rest.split(/\s+/).filter(Boolean));
      if (!nameA || nameA.length < 3) continue;
      if (/CONTRIBUTO CONAI/i.test(nameA)) continue;
      agrovo.push({
        name: nameA,
        brand: "AGROVO",
        code: codeM[1].toUpperCase(),
        lot: lotA,
        exp: ""
      });
    }
    if (agrovo.length) {
      ddtParsedItems = agrovo;
      document.getElementById("ddtSupplierInput").value = "AGROVO";
      renderDdtReviewRows();
      return;
    }
  }

  /* Altri fornitori, strutture diverse: lettore generico per riga,
     indipendente dall'ordine delle colonne. Cerca nella riga data,
     lotto (vicino alla data o dopo la parola LOTTO), codice (EAN o
     parola+numero) e tiene come nome solo le parole rimaste, senza
     quantità, prezzi e unità di misura. Si usa solo se il lettore
     principale (formato Saima) trova poche righe complete. */
  const completeCount = rows => rows.filter(r => r.name && r.lot && r.exp).length;
  const rowsScore = rows => completeCount(rows) * 2 + rows.filter(r => r.code).length;
  {
    const generic = [];
    const genericSeen = new Set();
    const body = allLines.slice(startIdx, endIdx);
    for (let li = 0; li < body.length; li++) {
      let line = body[li].replace(/^#\s*/, "");
      // Lotto/scandenza sulla riga sotto il prodotto: uniscile
      const next = body[li + 1] || "";
      if (!/\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}/.test(line) &&
          /(LOTTO|LOT\.?|SCAD)/i.test(next)) {
        line = line + " " + next;
        li++;
      }
      if (/^(COD\.|DESCRIZIONE|LOTTO E SCADENZA|TOTALE|INFORMAZIONI)/i.test(line)) continue;
      if (isHeaderLine(line)) continue;
      const dateM = line.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\b/);
      const expG = normExp(dateM ? dateM[1] : "");
      let tokens = line.split(/\s+/).filter(Boolean)
        .filter(t => !(dateM && t === dateM[1]));

      // Lotto: dopo la parola LOTTO, oppure token prima della data
      let lot = "";
      const lotLabelIdx = tokens.findIndex(t => /^(LOTTO|LOT\.?|BATCH|PARTITA)[:\-]?$/i.test(t));
      if (lotLabelIdx >= 0 && tokens[lotLabelIdx + 1]) {
        lot = tokens[lotLabelIdx + 1].replace(/^[:\-]/, "").toUpperCase();
        tokens.splice(lotLabelIdx, 2);
      } else if (dateM) {
        const beforeDate = line.slice(0, line.indexOf(dateM[1])).trim().split(/\s+/);
        const cand = (beforeDate[beforeDate.length - 1] || "").replace(/[-–—]$/, "");
        const cand2 = (beforeDate[beforeDate.length - 2] || "");
        const lotCand = isLotToken(cand) ? cand : (isLotToken(cand2) ? cand2 : "");
        if (lotCand && /\d/.test(lotCand) && !/^(KG|PZ|GR|LT|CT|CF)$/i.test(lotCand)) {
          lot = lotCand.toUpperCase();
          tokens = tokens.filter(t => t !== lotCand);
        }
      }
      if (!lot) {
        // Token tipo L26319 / ABC12345 in mezzo alla riga
        const cand = tokens.find(t => /^[A-Z]{1,3}\d{4,}[A-Z0-9]*$/i.test(t));
        if (cand) { lot = cand.toUpperCase(); tokens = tokens.filter(t => t !== cand); }
      }
      if (!lot) continue;
      if (isPivaLikeLot(lot) && lotLabelIdx < 0) continue;

      // Codice: EAN, oppure dopo COD/CODICE, oppure parola+numero all'inizio
      let code = "";
      const ean = tokens.find(t => /^\d{8,13}$/.test(t));
      const codIdx = tokens.findIndex(t => /^(COD\.?|CODICE|ART\.?)[:\-]?$/i.test(t));
      if (ean) { code = ean; tokens = tokens.filter(t => t !== ean); }
      else if (codIdx >= 0 && tokens[codIdx + 1]) {
        code = tokens[codIdx + 1].toUpperCase();
        tokens.splice(codIdx, 2);
      } else if (tokens.length > 2 && isCodeWord(tokens[0]) && isCodeSuffix(tokens[1])) {
        code = `${tokens[0]} ${tokens[1]}`.toUpperCase();
        tokens = tokens.slice(2);
      }

      // Nome: solo parole, senza UM/quantità/prezzi/etichette
      const nameTokens = [];
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (/^(SCAD\.?|SCADENZA|EXP\.?|Q\.?TA|QUANTITA|PREZZO|IMPORTO|SCONTO|UM|COLLI)[:\-]?$/i.test(t)) {
          if (/^(Q\.?TA|QUANTITA|PREZZO|IMPORTO|SCONTO|COLLI)/i.test(t)) break;
          continue;
        }
        if (/^(CT|KG|LT|CF)$/i.test(t) && /^\d/.test(tokens[i + 1] || "") &&
            (/^[x×]$/i.test(tokens[i + 2] || "") || /^\d+[.,]\d{2,3}$/.test(tokens[i + 2] || ""))) break;
        if (/^\d+[.,]\d{2,3}$/.test(t)) continue;      // prezzo
        if (/^[|€$%]+$/.test(t)) continue;
        nameTokens.push(t);
      }
      const name = cleanProductName(nameTokens);
      if (!name || name.length < 3 || !/[A-Za-zÀ-ÿ]{3,}/.test(name)) continue;
      if (isHeaderLine(name)) continue;
      const key = `${code}|${lot}`;
      if (genericSeen.has(key)) continue;
      genericSeen.add(key);
      generic.push({ name, brand: detectedSupplier, code, lot, exp: expG });
    }
    if (rowsScore(generic) > rowsScore(extracted)) {
      extracted.length = 0;
      extracted.push(...generic);
    }
  }

  ddtParsedItems = extracted.length ? extracted
    : [{ name: "", brand: detectedSupplier, code: "", lot: "", exp: "" }];
  renderDdtReviewRows();
}

function renderDdtReviewRows() {
  ensureDdtRawToggle();
  const supplier = document.getElementById("ddtSupplierInput")?.value.trim() || "";
  const completeRows = ddtParsedItems.filter(it => isDdtRowComplete(it, supplier)).length;
  const incompleteRows = ddtParsedItems.length - completeRows;
  const dupCount = ddtParsedItems.filter(it => findDdtDuplicate(it, supplier, state.materials)).length;
  document.getElementById("ddtItemsCount").textContent =
    `${ddtParsedItems.length} · ${completeRows} complete` +
    (incompleteRows ? ` · ⚠️ ${incompleteRows} da controllare (campi gialli)` : " · ✅ tutte complete") +
    (dupCount ? ` · 🔁 ${dupCount} già in magazzino` : "");
  const container = document.getElementById("ddtItemsContainer");
  container.innerHTML = ddtParsedItems.map((item, idx) => {
    const dup = findDdtDuplicate(item, supplier, state.materials);
    const noExpSupplier = supplierHasNoExpiryOnDdt(item.brand || supplier);
    return `
    <div class="ddt-row-card">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
        <strong style="font-size:12px; color:#0369a1;">Riga #${idx + 1}</strong>
        <button class="btn btn-danger btn-sm" style="padding:2px 6px; font-size:10px;" onclick="removeDdtRow(${idx})">✕ Rimuovi</button>
      </div>
      ${dup ? `<div class="ddt-duplicate-alert">🔁 Già in magazzino: ${escapeHtml(cleanDisplayText(dup.materialName))} — lotto ${escapeHtml(cleanDisplayText(dup.lot))}. Se confermi, questa riga non verrà caricata due volte.</div>` : ""}
      <input type="text" placeholder="Nome Prodotto *" style="${item.name ? "" : "border:2px solid #f59e0b;background:#fffbeb;"}" value="${escapeHtml(item.name)}" onchange="updateDdtField(${idx},'name',this.value)" />
      ${canonicalIngredientName(item.name) && normalizeAliasKey(canonicalIngredientName(item.name)) !== normalizeAliasKey(item.name) ? `<div style="font-size:11px;color:#166534;margin-top:2px;">🔗 In magazzino come <strong>${escapeHtml(canonicalIngredientName(item.name))}</strong> (stesso ingrediente, nome diverso sul DDT)</div>` : ""}
      <div class="row-2">
        <input type="text" placeholder="Fornitore" value="${escapeHtml(item.brand)}" onchange="updateDdtField(${idx},'brand',this.value)" />
        <input type="text" placeholder="Codice" value="${escapeHtml(item.code)}" style="font-family:monospace;" onchange="updateDdtField(${idx},'code',this.value)" />
      </div>
      <div class="row-2">
        <input type="text" placeholder="Lotto *" value="${escapeHtml(item.lot)}" style="font-family:monospace; font-weight:700; background:${item.lot ? "#f0fdf4" : "#fffbeb"};${item.lot ? "" : "border:2px solid #f59e0b;"}" onchange="updateDdtField(${idx},'lot',this.value)" />
        <input type="text" placeholder="${noExpSupplier ? "Scadenza da etichetta" : "Scadenza (es. 31/12/2027)"}" style="${item.exp ? "" : "border:2px solid #f59e0b;background:#fffbeb;"}" value="${escapeHtml(item.exp)}" onchange="updateDdtField(${idx},'exp',this.value)" />
      </div>
      ${noExpSupplier && !item.exp ? `<div style="font-size:11px; color:#92400e; margin-top:2px;">Questo fornitore non stampa la scadenza sul DDT: compilala dall'etichetta quando puoi.</div>` : ""}
    </div>`;
  }).join("");
}

function addEmptyDdtRow() {
  const sup = document.getElementById("ddtSupplierInput").value.trim();
  ddtParsedItems.push({ name: "", brand: sup, code: "", lot: "", exp: "" });
  renderDdtReviewRows();
}

function removeDdtRow(idx) {
  ddtParsedItems.splice(idx, 1);
  renderDdtReviewRows();
}

async function confirmImportDdtItems() {
  if (isImportingDdt) { showToast("Caricamento già in corso, aspetta un attimo."); return; }
  const importBtn = Array.from(document.querySelectorAll("button"))
    .find(b => (b.getAttribute("onclick") || "").includes("confirmImportDdtItems"));
  const oldBtnText = importBtn ? importBtn.textContent : "";
  isImportingDdt = true;
  if (importBtn) { importBtn.disabled = true; importBtn.textContent = "⏳ Salvataggio..."; }
  try {
    await confirmImportDdtItemsInner();
  } finally {
    isImportingDdt = false;
    if (importBtn) { importBtn.disabled = false; importBtn.textContent = oldBtnText; }
  }
}

async function confirmImportDdtItemsInner() {
  const defaultSup = document.getElementById("ddtSupplierInput").value.trim() || "-";
  const incomplete = ddtParsedItems.filter(it =>
    !(it.name || "").trim() || !(it.lot || "").trim());
  if (incomplete.length && !confirm(
    `⚠️ ${incomplete.length} righe senza nome o senza lotto NON verranno caricate.\n` +
    `Vuoi caricare solo le altre, oppure annullare e correggere i campi gialli?`)) {
    return;
  }
  const duplicates = ddtParsedItems
    .map(it => ({ item: it, dup: findDdtDuplicate(it, defaultSup, state.materials) }))
    .filter(x => x.dup && (x.item.name || "").trim() && (x.item.lot || "").trim());
  if (duplicates.length && !confirm(
    `🔁 ${duplicates.length} righe risultano già in magazzino (stesso fornitore, codice e lotto):\n` +
    duplicates.map(x => `• ${x.item.name} — lotto ${x.item.lot}`).join("\n") +
    `\n\nCarico solo le altre righe, senza doppioni?`)) {
    return;
  }
  let importedCount = 0;
  let skippedDuplicates = 0;

  ddtParsedItems.forEach(item => {
    const name = (item.name || "").trim();
    const lot = (item.lot || "").trim();
    if (!name || !lot || isSuspiciousMaterialName(name)) return;
    const brand = (item.brand || "").trim() || defaultSup;
    const code = (item.code || "").trim() || "-";
    const exp = (item.exp || "").trim() || "-";
    if (findDdtDuplicate(item, defaultSup, state.materials)) { skippedDuplicates++; return; }

    const canonicalName = canonicalIngredientName(name);
    let mat = findMaterialByIngredientName(name);
    if (canonicalName) rememberIngredientAlias(canonicalName, name);
    if (!mat) {
      mat = normalizeMaterialStructure({
        id: "m_ddt_" + Date.now() + "_" + importedCount,
        name: canonicalName || name,
        brand,
        code,
        lot,
        exp,
        photo: ""
      });
      state.materials.push(mat);
    } else {
      normalizeMaterialStructure(mat);
      if (mat.lots.some(l => cleanDisplayText(l.lot,"").toLowerCase() === lot.toLowerCase() && cleanDisplayText(l.brand).toLowerCase() === brand.toLowerCase())) { skippedDuplicates++; return; }
      mat.lots.push({
        lotId: "lot_" + Date.now() + "_" + importedCount,
        lot,
        brand,
        code,
        exp,
        originalName: name,
        photo: "",
        addedAt: new Date().toISOString()
      });
      syncPrimaryMaterialFields(mat);
    }
    importedCount++;
  });

  if (!importedCount) {
    alert(skippedDuplicates
      ? "Tutte le righe erano già in magazzino: nessun doppione caricato."
      : "Compila almeno un prodotto con Nome e Lotto valido prima di confermare.");
    if (skippedDuplicates) closeDdtModal();
    return;
  }

  addAuditLog("Importazione DDT", `Caricati ${importedCount} lotti da fornitore ${defaultSup}`);
  await saveStateToCloud();
  renderMaterialsTable();
  loadRecipeIngredients();
  closeDdtModal();
  alert(`✅ Caricati ${importedCount} prodotti e lotti nel magazzino attivo!` +
    (skippedDuplicates ? `\n🔁 ${skippedDuplicates} righe già presenti non caricate due volte.` : ""));
}

function parseBarcodeGS1(raw) {
  const clean = String(raw || "").trim();
  const gs1Lot = clean.match(/\(10\)([^\(\)]+)/) || clean.match(/^01\d{14}(?:17\d{6})?10([A-Z0-9\-]+)/i);
  const gs1Exp = clean.match(/\(17\)(\d{6})/) || clean.match(/01\d{14}17(\d{6})/);
  let expFormatted = "";
  if (gs1Exp && gs1Exp[1]) {
    const s = gs1Exp[1];
    expFormatted = `${s.slice(4, 6)}/${s.slice(2, 4)}/20${s.slice(0, 2)}`;
  }
  return {
    code: clean,
    extractedLot: gs1Lot ? gs1Lot[1].trim() : "",
    extractedExp: expFormatted
  };
}

async function openScanner(target, rowIndex = null) {
  scanTargetContext = { target, rowIndex };
  document.getElementById("cameraModal").classList.remove("hidden");
  document.getElementById("scanStatus").textContent = "Avvio fotocamera posteriore...";
  try {
    const hints = new Map(); hints.set(ZXing.DecodeHintType.TRY_HARDER, true); codeReader = new ZXing.BrowserMultiFormatReader(hints);
    const devices = await codeReader.listVideoInputDevices();
    const backCam = devices.find(d => /back|rear|environment/i.test(d.label)) || devices[devices.length - 1];
    const deviceId = backCam ? backCam.deviceId : undefined;
    document.getElementById("scanStatus").textContent = "Inquadra il codice a barre nella linea rossa...";
    codeReader.decodeFromVideoDevice(deviceId, "cameraVideo", (result, err) => {
      if (result) {
        const text = result.getText();
        closeScanner();
        handleScannedBarcode(text);
      }
    });
  } catch (err) {
    document.getElementById("scanStatus").textContent = "Fotocamera diretta non disponibile: usa il pulsante 'Scatta Foto' qui sotto.";
  }
}

function closeScanner() {
  if (codeReader) {
    try { codeReader.reset(); } catch (e) {}
  }
  document.getElementById("cameraModal").classList.add("hidden");
}

function decodeBarcodeFromPhoto(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = async () => {
    try {
      const hints = new Map(); hints.set(ZXing.DecodeHintType.TRY_HARDER, true); const reader = new ZXing.BrowserMultiFormatReader(hints);
      const res = await reader.decodeFromImageElement(img);
      closeScanner();
      handleScannedBarcode(res.getText());
    } catch (e) {
      try {
        const worker = await Tesseract.createWorker("ita");
        const ret = await worker.recognize(url);
        await worker.terminate();
        const t = ret.data.text || "";
        const lotM = t.match(/(?:LOTTO|LOT\.?|BATCH|L\.|L\s*[:\-])\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/\.]{2,19})/i);
        const expM = t.match(/(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4})/);
        closeScanner();
        if (scanTargetContext && scanTargetContext.target === "magazzino") {
          if (lotM) document.getElementById("matLot").value = lotM[1];
          if (expM) { const d = parseExpiryDate(expM[1].replace(/\./g,"/")); if (d) document.getElementById("matExp").value = d.toISOString().slice(0,10); }
          alert("📷 Codice non leggibile, ma ho letto l'etichetta: controlla lotto e scadenza inseriti, manca solo il nome se vuoto.");
        } else if (scanTargetContext && scanTargetContext.target === "row") {
          const row = currentRecipeRows[scanTargetContext.rowIndex];
          if (row) { if (lotM) row.lot = lotM[1]; if (expM) row.exp = expM[1].replace(/\./g,"/"); renderProdIngredients(); }
          alert("📷 Codice non leggibile, ma ho letto l'etichetta: lotto e scadenza inseriti nella riga, controllali.");
        }
      } catch (e2) {
        alert("⚠️ Né codice né etichetta leggibili nella foto. Riprova più vicino e con più luce.");
      }
    }
    URL.revokeObjectURL(url);
  };
  img.src = url;
  input.value = "";
}

async function handleScannedBarcode(rawCode) {
  const parsed = parseBarcodeGS1(rawCode);
  if (scanTargetContext && scanTargetContext.target === "magazzino") {
    document.getElementById("matCode").value = parsed.code;
    const known = state.materials.find(m => m.id === (state.barcodeMap || {})[parsed.code]) || state.materials.find(m => cleanDisplayText(m.code) === parsed.code);
    if (known) {
      document.getElementById("matName").value = cleanDisplayText(known.name);
      document.getElementById("matBrand").value = cleanDisplayText(known.brand, "");
    }
    if (parsed.extractedLot) document.getElementById("matLot").value = parsed.extractedLot;
    if (parsed.extractedExp) document.getElementById("matExp").value = parsed.extractedExp;
    return;
  }

  if (scanTargetContext && scanTargetContext.target === "row") {
    const idx = scanTargetContext.rowIndex;
    const row = currentRecipeRows[idx];
    if (!row) return;
    if (parsed.extractedLot) {
      row.lot = parsed.extractedLot;
      if (parsed.extractedExp) row.exp = parsed.extractedExp;
      row.code = parsed.code;
      renderProdIngredients();
      return;
    }
    pendingLinkMatId = row.matId;
    pendingLinkEan = parsed.code;
    document.getElementById("scannedEanDisplay").textContent = parsed.code;
    document.getElementById("linkMatName").value = row.name;
    document.getElementById("linkRealLot").value = row.lot !== "DA SCANSIONARE" ? row.lot : "";
    const parsedExp = parseExpiryDate(row.exp);
    document.getElementById("linkRealExp").value = parsedExp ? `${parsedExp.getFullYear()}-${String(parsedExp.getMonth()+1).padStart(2,"0")}-${String(parsedExp.getDate()).padStart(2,"0")}` : "";
    document.getElementById("linkBarcodeModal").classList.remove("hidden");
  }
}

function closeLinkBarcodeModal() {
  document.getElementById("linkBarcodeModal").classList.add("hidden");
}

async function confirmLinkBarcodeLot() {
  const realLot = document.getElementById("linkRealLot").value.trim();
  const realExpRaw = document.getElementById("linkRealExp").value.trim();
  const realExp = realExpRaw ? formatDateIT(realExpRaw) : "-";
  if (!realLot) {
    alert("Inserisci il Lotto Effettivo reale.");
    return;
  }
  const mat = state.materials.find(m => m.id === pendingLinkMatId);
  if (mat) {
    normalizeMaterialStructure(mat);
    mat.code = pendingLinkEan;
    mat.lots.push({
      lotId: "lot_" + Date.now(),
      lot: realLot,
      brand: mat.brand || "-",
      code: pendingLinkEan,
      exp: realExp,
      photo: "",
      addedAt: new Date().toISOString()
    });
    syncPrimaryMaterialFields(mat);
    state.barcodeMap[pendingLinkEan] = mat.id;
  }
  currentRecipeRows.forEach(r => {
    if (r.matId === pendingLinkMatId) {
      r.code = pendingLinkEan;
      r.lot = realLot;
      r.exp = realExp;
    }
  });
  addAuditLog("Collegamento Barcode", `${mat ? mat.name : pendingLinkEan} → Lotto ${realLot}`);
  await saveStateToCloud();
  renderProdIngredients();
  closeLinkBarcodeModal();
}

function renderRecipeCheckboxes() {
  const q = (document.getElementById("filterRecipeMatInput").value || "").toLowerCase().trim();
  const box = document.getElementById("recipeBuilderCheckboxes");
  const sortedRecs = [...state.recipes].sort((a, b) => a.name.localeCompare(b.name, "it"));
  const sortedMats = [...state.materials].filter(m => !isSuspiciousMaterialName(m.name)).sort((a, b) => cleanDisplayText(a.name).localeCompare(cleanDisplayText(b.name), "it"));

  const items = [
    ...sortedRecs.map(r => {
      const latestB = (state.batches || []).find(b => b.recipeId === r.id || (b.recipeName || "").toLowerCase() === r.name.toLowerCase());
      const lotInfo = latestB ? ` — Ultimo lotto: ${latestB.finalLot}` : "";
      return { id: `semi_rec:${r.id}`, label: `🍰 [SEMILAVORATO] ${r.name}${lotInfo}`, isSemi: true };
    }),
    ...sortedMats.map(m => ({ id: m.id, label: `${cleanDisplayText(m.name)} (${cleanDisplayText(m.brand)})`, isSemi: false }))
  ].filter(it => !q || it.label.toLowerCase().includes(q));

  box.innerHTML = items.map(it => `
    <label style="display:flex; align-items:center; gap:8px; padding:5px 4px; border-bottom:1px solid #f1f5f9; font-weight:600; color:${it.isSemi ? "#5b21b6" : "var(--text)"}; cursor:pointer;">
      <input type="checkbox" value="${escapeHtml(it.id)}" style="width:18px; height:18px; margin:0;" />
      <span>${escapeHtml(it.label)}</span>
    </label>
  `).join("");
}

async function createNewRecipe() {
  const name = document.getElementById("newRecipeName").value.trim();
  if (!name) {
    alert("Inserisci il nome della nuova ricetta.");
    return;
  }
  const checked = Array.from(document.querySelectorAll("#recipeBuilderCheckboxes input:checked")).map(cb => cb.value);
  if (!checked.length) {
    alert("Seleziona almeno un ingrediente.");
    return;
  }
  const newRec = {
    id: "r_" + Date.now(),
    name,
    materialIds: checked
  };
  state.recipes.push(newRec);
  addAuditLog("Nuova Ricetta", `Creata ricetta "${name}" (${checked.length} ingredienti)`);
  await saveStateToCloud();
  document.getElementById("newRecipeName").value = "";
  renderRecipeSelect();
  renderRecipesList();
  alert(`✅ Ricetta "${name}" creata!`);
}

async function deleteRecipe(recId) {
  const rec = state.recipes.find(r => r.id === recId);
  if (!rec) return;
  if (!confirm(`Eliminare la ricetta "${rec.name}"?`)) return;
  state.recipes = state.recipes.filter(r => r.id !== recId);
  addAuditLog("Eliminazione Ricetta", `Eliminata "${rec.name}"`);
  await saveStateToCloud();
  renderRecipeSelect();
  renderRecipesList();
}

function renderRecipesList() {
  const list = document.getElementById("recipesList");
  const q = (document.getElementById("searchRecipeInput")?.value || "").toLowerCase().trim();
  const allSorted = [...state.recipes].sort((a, b) => cleanDisplayText(a.name).localeCompare(cleanDisplayText(b.name), "it"));
  const sorted = allSorted.filter(r => !q || cleanDisplayText(r.name).toLowerCase().includes(q));
  document.getElementById("recipeCountBadge").textContent = q ? `${sorted.length} di ${allSorted.length}` : allSorted.length;
  if (!sorted.length) { list.innerHTML = `<p style="color:var(--muted);">Nessuna ricetta trovata.</p>`; return; }
  list.innerHTML = sorted.map(r => `
    <div style="border:1px solid var(--border); border-radius:10px; padding:10px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center; gap:8px;">
      <div>
        <div style="font-weight:700; font-size:15px;">${escapeHtml(cleanDisplayText(r.name))}</div>
        <div style="font-size:11px; color:var(--muted);">${(r.materialIds || []).length} ingredienti collegati</div>
      </div>
      <div style="display:flex; gap:6px;">
        ${(r.doses && r.doses.length) ? `<button class="btn btn-outline btn-sm" onclick="showRecipeDoses('${r.id}')">📖 Dosi</button>` : ""}
        <button class="btn btn-primary btn-sm" onclick="useRecipeFromTab('${r.id}')">Usa →</button>
        <button class="btn btn-danger btn-sm" onclick="deleteRecipe('${r.id}')">🗑️ Elimina</button>
      </div>
    </div>
  `).join("");
}

function useRecipeFromTab(recId) {
  /* Se in Produzione c'è una ricerca attiva (es. "Pizza"), la tendina è
     filtrata e la ricetta scelta qui potrebbe non esserci: puliamo la
     ricerca e ricarichiamo l'elenco completo prima di selezionarla. */
  const search = document.getElementById("recipeSearchInput");
  if (search) search.value = "";
  renderRecipeSelect();
  document.getElementById("recipeSelect").value = recId;
  loadRecipeIngredients();
  switchTab("tab-prod", document.querySelector("nav button"));
}


function validateProductionBeforeSave() {
  const recId = document.getElementById("recipeSelect").value;
  const rec = state.recipes.find(r => r.id === recId);
  const finalLot = document.getElementById("finalLotInput").value.trim();
  if (!rec || !finalLot) {
    alert("Seleziona una ricetta e verifica il Lotto Finale.");
    return false;
  }
  if (!currentRecipeRows.length) {
    alert("Aggiungi almeno un ingrediente o semilavorato prima di registrare.");
    return false;
  }
  const expired = currentRecipeRows.filter(r => expiryStatus(r.exp, r.lot).level === "expired");
  if (expired.length) {
    const list = expired.map(r => `• ${cleanDisplayText(r.name)} — lotto ${cleanDisplayText(r.lot)}, scaduto il ${cleanDisplayText(r.exp)}`).join("\n");
    if (!confirm(`🔴 ATTENZIONE: ${expired.length} ingredienti risultano scaduti:\n\n${list}\n\nVuoi registrare lo stesso questa produzione? La conferma verrà scritta nel registro attività.`)) return false;
    addAuditLog("Conferma lotto scaduto", `${rec.name} — Lotto finale ${finalLot}: confermati ${expired.length} ingredienti scaduti (${expired.map(r => cleanDisplayText(r.name)).join(", ")})`);
  }
  const warnings = currentRecipeRows.filter(r => expiryStatus(r.exp, r.lot).level === "warning");
  if (warnings.length) {
    const list = warnings.map(r => `• ${cleanDisplayText(r.name)} — ${expiryStatus(r.exp, r.lot).label}`).join("\n");
    if (!confirm(`🟡 Da controllare:\n\n${list}\n\nVuoi registrare lo stesso?`)) return false;
  }
  const recentIdentical = (state.batches || []).find(b =>
    b.finalLot === finalLot &&
    (b.recipeId === rec.id || cleanDisplayText(b.recipeName).toLowerCase() === cleanDisplayText(rec.name).toLowerCase()) &&
    (b.operator || "") === (state.operator || "") &&
    b.createdAt && (Date.now() - new Date(b.createdAt).getTime()) < 10 * 60 * 1000);
  if (recentIdentical && !confirm(
    `⚠️ Hai già registrato "${cleanDisplayText(rec.name)}" con lotto finale ${finalLot} pochi minuti fa.\n\nÈ un doppione? Premi Annulla per non registrare di nuovo, OK solo se vuoi aggiornare quella registrazione.`)) return false;
  const sameLotOtherProduct = (state.batches || []).find(b => b.finalLot === finalLot && b.recipeId !== rec.id && cleanDisplayText(b.recipeName).toLowerCase() !== cleanDisplayText(rec.name).toLowerCase());
  if (sameLotOtherProduct) {
    if (!confirm(`⚠️ Il lotto finale ${finalLot} è già usato per "${cleanDisplayText(sameLotOtherProduct.recipeName)}".\n\nUsare lo stesso lotto per due prodotti diversi crea confusione nei controlli. Vuoi continuare lo stesso?`)) return false;
    addAuditLog("Conferma lotto finale duplicato", `${finalLot} usato anche per ${sameLotOtherProduct.recipeName} e ${rec.name}`);
  }
  return true;
}

async function withProductionSaveLock(buttonText, fn) {
  if (isSavingProduction) {
    showToast("Salvataggio già in corso, aspetta un attimo.");
    return null;
  }
  isSavingProduction = true;
  const buttons = Array.from(document.querySelectorAll("[data-save-action]"));
  const oldTexts = buttons.map(b => b.textContent);
  buttons.forEach(b => { b.disabled = true; b.textContent = "⏳ Salvataggio..."; });
  try {
    return await fn();
  } finally {
    isSavingProduction = false;
    buttons.forEach((b, i) => { b.disabled = false; b.textContent = oldTexts[i]; });
    renderProductionSummary();
    renderDashboard();
  }
}

function collectCurrentBatchObject() {
  const recId = document.getElementById("recipeSelect").value;
  const rec = state.recipes.find(r => r.id === recId);
  const prodDate = document.getElementById("prodDate").value || getLocalTodayISO();
  const finalLot = document.getElementById("finalLotInput").value.trim();
  const qty = document.getElementById("prodQty").value.trim();
  const expDate = document.getElementById("prodExp").value || "";

  if (!rec || !finalLot) {
    alert("Seleziona una ricetta e verifica il Lotto Finale.");
    return null;
  }

  return {
    id: "batch_" + Date.now(),
    recipeId: rec.id,
    recipeName: rec.name,
    prodDate,
    finalLot,
    qty,
    expDate,
    operator: state.operator,
    createdAt: new Date().toISOString(),
    ingredients: JSON.parse(JSON.stringify(currentRecipeRows))
  };
}

function getOrCreateBatchNoDuplicate(batch) {
  const existing = (state.batches || []).find(b =>
    b.finalLot === batch.finalLot &&
    b.prodDate === batch.prodDate &&
    (b.recipeId === batch.recipeId || b.recipeName === batch.recipeName)
  );
  if (existing) {
    existing.qty = batch.qty || existing.qty;
    existing.expDate = batch.expDate || existing.expDate;
    existing.operator = batch.operator;
    existing.ingredients = batch.ingredients;
    return { batch: existing, isNew: false };
  }

  state.batches.unshift(batch);
  const match = batch.finalLot.match(/-(\d+)$/);
  if (match) {
    const num = parseInt(match[1], 10);
    state.lastLotSeqByDate[batch.prodDate] = Math.max(state.lastLotSeqByDate[batch.prodDate] || 0, num);
  }
  addAuditLog("Registrazione Produzione", `${batch.recipeName} — Lotto ${batch.finalLot} (${batch.ingredients.length} ingr.)`);
  rememberRecentRecipe(batch.recipeId);
  return { batch, isNew: true };
}

function buildHaccpSheetHTML(batch) {
  /* Scheda identica al modulo cartaceo "Scheda Lavorazione" del Piano
     di Autocontrollo Dolce Follia (richiesta di Cristian 27/12/2026,
     dal modello della vecchia app Tracciabilità Lotti Pasticceria).
     Date modulistica dal modulo vero: emissione 26/03/2018,
     revisione 00 del 06/03/18. */
  const rows = batch.ingredients || [];
  const totalSlots = Math.max(15, rows.length);
  const density = rows.length > 22 ? "df-xcompact" : (rows.length > 16 ? "df-compact" : "");

  let tableRowsHtml = "";
  for (let i = 0; i < totalSlots; i++) {
    const ing = rows[i];
    const mergedCells = i === 0 ? `
      <td rowspan="${totalSlots}" class="df-merged-cell">${escapeHtml(batch.qty || "")}</td>
      <td rowspan="${totalSlots}" class="df-merged-cell">${batch.expDate ? formatDateIT(batch.expDate) : ""}</td>
      <td rowspan="${totalSlots}" class="df-final-lot-hero">
        <span class="df-final-lot-number">${escapeHtml(batch.finalLot)}</span>
      </td>
    ` : "";

    if (ing) {
      tableRowsHtml += `
        <tr>
          <td class="df-ing-name">${escapeHtml(cleanDisplayText(ing.name))}</td>
          <td class="df-ing-brand">${escapeHtml(cleanDisplayText(ing.brand))}</td>
          <td class="df-ing-lot">${escapeHtml(ing.lot || "")}</td>
          ${mergedCells}
        </tr>
      `;
    } else {
      tableRowsHtml += `
        <tr class="df-empty-row">
          <td></td><td></td><td></td>
          ${mergedCells}
        </tr>
      `;
    }
  }

  return `
    <div class="df-sheet ${density}">
      <div class="df-head">
        <div class="df-brand">
          <div class="df-brand-name">DOLCE FOLLIA</div>
          <div class="df-brand-sub">di Adinolfi Giovanni</div>
          <div class="df-brand-sub">Via Posidonia 129/131 - Salerno</div>
        </div>
        <div class="df-modulistica">
          <div>Modulistica registrazione</div>
          <div>Data di emissione: 26/03/2018 · numero Pagina: 1</div>
          <div>N° Revisione: 00 del 06/03/18 · n° edizione 00</div>
        </div>
      </div>

      <div class="df-band df-band-main">PIANO DI AUTOCONTROLLO</div>
      <div class="df-band df-band-sub"><u>Scheda Lavorazione</u></div>

      <div class="df-prod-line">
        <span><strong>Prodotto:</strong> ${escapeHtml(cleanDisplayText(batch.recipeName))}</span>
        <span><strong>Lavorazione del giorno:</strong> ${formatDateIT(batch.prodDate)}</span>
      </div>

      <table class="df-paper-table">
        <colgroup>
          <!-- Larghezze colonne stampa: Prodotto | Marca | lotto | qt.prod. | data scadenza | lotto finale.
               Scadenza allargata 11%->14% (27/12/2026 sera: in stampa la scritta usciva tagliata). -->
          <col style="width:33%"><col style="width:17%"><col style="width:16%">
          <col style="width:9%"><col style="width:14%"><col style="width:11%">
        </colgroup>
        <thead>
          <tr>
            <th rowspan="2" class="df-th-prodotto">Prodotto</th>
            <th colspan="2">lotto materie Prime</th>
            <th colspan="3">dati prodotto</th>
          </tr>
          <tr>
            <th>Marca</th>
            <th>lotto</th>
            <th>qt.prod.</th>
            <th>data scadenza</th>
            <th>lotto</th>
          </tr>
        </thead>
        <tbody>
          ${tableRowsHtml}
        </tbody>
      </table>

      <div class="df-firma">
        <em>Firma Resp. Produzione (al termine delle attività)</em>
        <span class="df-firma-nome">${escapeHtml(batch.operator || "")}</span>
        <span class="df-firma-linea">______________________________</span>
      </div>
    </div>
  `;
}

async function saveProductionOnly() {
  if (!validateProductionBeforeSave()) return;
  await withProductionSaveLock("Registra produzione", async () => {
    const raw = collectCurrentBatchObject();
    if (!raw) return;
    const { batch, isNew } = getOrCreateBatchNoDuplicate(raw);
    await saveStateToCloud();
    if (isNew) {
      updateAutoLot();
      showToast(`✅ Produzione "${cleanDisplayText(batch.recipeName)}" registrata. Lotto ${batch.finalLot}.`);
    } else {
      showToast(`ℹ️ Lotto ${batch.finalLot} già registrato: aggiornato senza doppioni.`);
    }
  });
}

async function saveAndPrintPDF() {
  const printWin = window.open("", "_blank");
  if (!validateProductionBeforeSave()) { if (printWin) printWin.close(); return; }
  await withProductionSaveLock("Registra e stampa", async () => {
    const raw = collectCurrentBatchObject();
    if (!raw) return;
    const { batch } = getOrCreateBatchNoDuplicate(raw);
    await saveStateToCloud();
    printBatchSheet(batch, printWin);
  });
}

function printBatchSheet(batch, printWin) {
  const html = buildHaccpSheetHTML(batch);
  const css = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(l => '<link rel="stylesheet" href="' + l.href + '">').join("");
  if (printWin && !printWin.closed) {
    printWin.document.open();
    printWin.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Scheda ' + batch.finalLot + '</title>' + css + '<style>@page{size:A4;margin:10mm}body{margin:0;background:#fff}</style></head><body class="print-mode-a4"><div id="printSheet">' + html + '</div><script>window.onload=function(){setTimeout(function(){window.focus();window.print();},350)}<\/script></body></html>');
    printWin.document.close(); return;
  }
  document.body.className = "print-mode-a4";
  document.getElementById("printSheet").innerHTML = html;
  setTimeout(() => window.print(), 350);
}

async function saveAndDownloadDirectPDF() {
  if (!validateProductionBeforeSave()) return;
  await withProductionSaveLock("Registra e scarica PDF", async () => {
    const raw = collectCurrentBatchObject();
    if (!raw) return;
    const { batch } = getOrCreateBatchNoDuplicate(raw);
    await saveStateToCloud();
    await downloadBatchAsPDF(batch);
    showToast(`✅ Produzione registrata e PDF scaricato. Lotto ${batch.finalLot}.`);
  });
}

function isCanvasBlank(canvas) {
  /* CONTROLLO ANTI-BIANCO (27/12/2026: PDF bianco sul telefono di
     Cristian): campiona i pixel del canvas e dice se è (quasi)
     tutto bianco. La scheda vera ha bordi e testo neri ovunque,
     quindi i pixel non bianchi devono essere ben più dello 0,1%. */
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width, h = canvas.height;
    if (!ctx || !w || !h) return true;
    const data = ctx.getImageData(0, 0, w, h).data;
    const step = Math.max(1, Math.floor(Math.min(w, h) / 200));
    let sampled = 0, nonWhite = 0;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        sampled++;
        if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) nonWhite++;
      }
    }
    return sampled === 0 || (nonWhite / sampled) < 0.001;
  } catch (e) {
    return true; // se non riesco a controllare, non consegno alla cieca
  }
}

async function downloadBatchAsPDF(batch) {
  /* PDF scaricato IDENTICO alla stampa: nasce dalla STESSA scheda
     HTML di buildHaccpSheetHTML() usata da printBatchSheet().
     Correzione 27/12/2026 sera (PDF BIANCO sul telefono): la scheda
     NON va più fuori schermo con z-index:-1 (html2canvas su iOS la
     rendeva bianca senza errore). Ora si mostra in un overlay
     bianco visibile durante la cattura, scale 2 (limiti canvas
     Safari), e prima di salvare si controlla che il canvas non sia
     bianco: se lo è, scatta automaticamente il PDF di riserva a
     coordinate (downloadBatchAsPDFLegacy). Mai un PDF bianco. */
  const safeName = (batch.recipeName || "Prodotto").replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileName = "Lotto_" + batch.finalLot + "_" + safeName + ".pdf";
  let overlay = null;
  try {
    if (typeof window.html2pdf !== "function" || typeof window.html2canvas !== "function") {
      await new Promise((res, rej) => {
        const sc = document.createElement("script");
        sc.src = "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js";
        sc.onload = res; sc.onerror = rej;
        document.head.appendChild(sc);
      });
    }
    if (typeof window.html2canvas !== "function") throw new Error("html2canvas non disponibile");
    const JsPDFCtor = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (!JsPDFCtor) throw new Error("jsPDF non disponibile");

    // Overlay VISIBILE a tutto schermo: la scheda si vede mentre
    // viene fotografata, così html2canvas la rende davvero.
    overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;z-index:99999;background:#ffffff;overflow:auto;-webkit-overflow-scrolling:touch;";
    overlay.innerHTML =
      '<div style="position:sticky;top:0;background:#111827;color:#fff;font-family:Arial,sans-serif;font-size:15px;font-weight:700;padding:12px 16px;">⏳ Generazione PDF…</div>' +
      '<div class="df-pdf-capture" style="width:190mm;margin:0 auto;padding:0;background:#ffffff;color:#000000;box-sizing:border-box;">' +
      buildHaccpSheetHTML(batch) + "</div>";
    document.body.appendChild(overlay);
    const sheetEl = overlay.querySelector(".df-pdf-capture");
    // Aspetta layout/font prima della foto della scheda
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }
    await new Promise(r => setTimeout(r, 250));

    const canvas = await window.html2canvas(sheetEl, {
      scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false,
      windowWidth: Math.max(760, sheetEl.scrollWidth + 40), scrollX: 0, scrollY: 0
    });

    // ANTI-BIANCO: se la resa è bianca, scarta e usa la riserva.
    if (isCanvasBlank(canvas)) throw new Error("resa scheda bianca");

    const doc = new JsPDFCtor({ unit: "mm", format: "a4", orientation: "portrait" });
    const imgW = 190, maxH = 277;
    let imgH = imgW * canvas.height / canvas.width;
    let w = imgW;
    if (imgH > maxH) { w = imgW * maxH / imgH; imgH = maxH; }
    doc.addImage(canvas.toDataURL("image/jpeg", 0.98), "JPEG", (210 - w) / 2, 10, w, imgH);
    // Ultimo controllo: un PDF vero con la scheda pesa molto più
    // dei ~3 KB del PDF bianco visto il 27/12/2026.
    const blob = doc.output("blob");
    if (!blob || blob.size < 10000) throw new Error("PDF troppo leggero, probabile bianco");
    doc.save(fileName);
  } catch (err) {
    console.warn("PDF da scheda HTML fallito/bianco, uso il PDF di riserva:", err);
    showToast("ℹ️ PDF generato in modalità compatibilità.");
    await downloadBatchAsPDFLegacy(batch);
  } finally {
    if (overlay) overlay.remove();
  }
}

async function downloadBatchAsPDFLegacy(batch) {
  /* RISERVA: vecchio PDF disegnato a coordinate jsPDF, usato solo
     se la generazione dalla scheda HTML fallisce. */
  if (!(window.jspdf && window.jspdf.jsPDF)) {
    await new Promise((res, rej) => { const sc = document.createElement("script"); sc.src = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); }).catch(() => null);
  }
  const JsPDFCtor = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
  if (!JsPDFCtor) { alert("Libreria PDF non caricata: controlla la connessione e riprova."); return; }
  const doc = new JsPDFCtor({ unit: "mm", format: "a4", orientation: "portrait" });
  const M = 10, W = 190;
  doc.setDrawColor(0, 0, 0); doc.setTextColor(0, 0, 0); doc.setLineWidth(0.35);

  // Intestazione: marchio a sinistra, modulistica a destra
  doc.setFont("times", "bold"); doc.setFontSize(22);
  doc.text("DOLCE FOLLIA", M, 18);
  doc.setFont("times", "italic"); doc.setFontSize(13);
  doc.text("di Adinolfi Giovanni", M, 25);
  doc.text("Via Posidonia 129/131 - Salerno", M, 31.5);
  const boxW = 72, boxX = M + W - boxW;
  doc.rect(boxX, 10, boxW, 17);
  doc.setFont("times", "normal"); doc.setFontSize(9.5);
  doc.text("Modulistica registrazione", boxX + 2.5, 15.5);
  doc.text("Data di emissione: 26/03/2018 · numero Pagina: 1", boxX + 2.5, 20.5);
  doc.text("N° Revisione: 00 del 06/03/18 · n° edizione 00", boxX + 2.5, 25.5);

  // Bande Piano di Autocontrollo / Scheda Lavorazione
  const bandW = W * 0.82, bandX = M + (W - bandW) / 2;
  doc.setLineWidth(0.55); doc.rect(bandX, 38, bandW, 9);
  doc.setFont("times", "bold"); doc.setFontSize(15);
  doc.text("PIANO DI AUTOCONTROLLO", 105, 44.5, { align: "center" });
  doc.setLineWidth(0.4); doc.rect(bandX, 49.5, bandW, 9.5);
  doc.setFontSize(16);
  const title = "Scheda Lavorazione";
  doc.text(title, 105, 56.5, { align: "center" });
  const titleW = doc.getTextWidth(title);
  doc.setLineWidth(0.35); doc.line(105 - titleW / 2, 57.6, 105 + titleW / 2, 57.6);

  // Prodotto / Lavorazione del giorno: blocco data misurato e
  // ancorato a destra, nome prodotto limitato allo spazio rimasto
  // (prima etichetta e data si sovrapponevano, 27/12/2026).
  doc.setFontSize(13);
  const lavLabel = "Lavorazione del giorno:";
  const lavDate = formatDateIT(batch.prodDate);
  doc.setFont("times", "bold");
  const lavLabelW = doc.getTextWidth(lavLabel);
  doc.setFont("times", "normal");
  const lavDateW = doc.getTextWidth(lavDate);
  const lavX = M + W - lavLabelW - 3 - lavDateW;
  doc.setFont("times", "bold"); doc.text("Prodotto:", M, 67);
  doc.setFont("times", "normal");
  const nameMaxW = lavX - (M + 24) - 4;
  let nameSize = 13;
  let nameLines = doc.splitTextToSize(cleanDisplayText(batch.recipeName), nameMaxW);
  while (nameLines.length > 2 && nameSize > 10) {
    nameSize -= 0.5; doc.setFontSize(nameSize);
    nameLines = doc.splitTextToSize(cleanDisplayText(batch.recipeName), nameMaxW);
  }
  doc.text(nameLines.slice(0, 2), M + 24, 67);
  doc.setFontSize(13);
  doc.setFont("times", "bold"); doc.text(lavLabel, lavX, 67);
  doc.setFont("times", "normal"); doc.text(lavDate, M + W, 67, { align: "right" });

  // Tabella come il modulo: Prodotto | Marca | lotto | qt.prod. | data scadenza | lotto
  const cols = [M, M + 64.6, M + 98.8, M + 129.2, M + 148.2, M + 169.1];
  const widths = [64.6, 34.2, 30.4, 19, 20.9, 20.9];
  // Se il nome prodotto va a capo, la tabella scende per non coprirlo
  const tableTop = nameLines.length > 1 ? 74 : 71;
  doc.setLineWidth(0.4);
  doc.rect(M, tableTop, W, 13);
  // Divisori a tutta altezza solo tra i gruppi; dentro i gruppi
  // (Marca|lotto, qt|scadenza|lotto) solo nella riga bassa
  [1, 3].forEach(i => doc.line(cols[i], tableTop, cols[i], tableTop + 13));
  doc.line(cols[1], tableTop + 6.5, M + W, tableTop + 6.5);
  [2, 4, 5].forEach(i => doc.line(cols[i], tableTop + 6.5, cols[i], tableTop + 13));
  // Intestazioni centrate sulla propria colonna, carattere ridotto
  // finché il testo sta dentro la colonna (niente sconfinamenti)
  const headerText = (text, centerX, maxW, y) => {
    let size = 11;
    doc.setFont("times", "bolditalic"); doc.setFontSize(size);
    while (doc.getTextWidth(text) > maxW && size > 7.5) { size -= 0.5; doc.setFontSize(size); }
    doc.text(text, centerX, y, { align: "center" });
  };
  doc.setFont("times", "bolditalic"); doc.setFontSize(11);
  doc.text("Prodotto", cols[0] + 2, tableTop + 5);
  headerText("lotto materie Prime", cols[1] + (widths[1] + widths[2]) / 2, widths[1] + widths[2] - 3, tableTop + 5);
  headerText("dati prodotto", cols[3] + (widths[3] + widths[4] + widths[5]) / 2, widths[3] + widths[4] + widths[5] - 3, tableTop + 5);
  headerText("Marca", cols[1] + widths[1] / 2, widths[1] - 2, tableTop + 11.5);
  headerText("lotto", cols[2] + widths[2] / 2, widths[2] - 2, tableTop + 11.5);
  headerText("qt.prod.", cols[3] + widths[3] / 2, widths[3] - 1.5, tableTop + 11.5);
  headerText("data scadenza", cols[4] + widths[4] / 2, widths[4] - 1.5, tableTop + 11.5);
  headerText("lotto", cols[5] + widths[5] / 2, widths[5] - 1.5, tableTop + 11.5);

  const rows = batch.ingredients || [];
  const totalSlots = Math.max(16, rows.length);
  const bodyTop = tableTop + 13;
  const rowH = Math.min(9.6, 178 / totalSlots);
  const tableH = rowH * totalSlots;
  doc.setFontSize(rows.length > 22 ? 8.5 : 10.5);
  for (let i = 0; i < totalSlots; i++) {
    const y = bodyTop + i * rowH;
    const ing = rows[i];
    doc.line(M, y, M + W, y);
    if (ing) {
      doc.setFont("times", "normal");
      doc.text(doc.splitTextToSize(cleanDisplayText(ing.name), widths[0] - 4).slice(0, 3), cols[0] + 2, y + 4.2);
      doc.text(doc.splitTextToSize(cleanDisplayText(ing.brand), widths[1] - 4).slice(0, 3), cols[1] + 2, y + 4.2);
      doc.setFont("times", "bold");
      doc.text(doc.splitTextToSize(String(ing.lot || ""), widths[2] - 4).slice(0, 3), cols[2] + 2, y + 4.2);
    }
  }
  const tableBottom = bodyTop + tableH;
  doc.line(M, tableBottom, M + W, tableBottom);
  cols.forEach(x => doc.line(x, bodyTop, x, tableBottom));
  doc.line(M + W, bodyTop, M + W, tableBottom);

  // Dati prodotto uniti sulle righe: quantità, scadenza, lotto finale verticale
  const midY = bodyTop + tableH / 2;
  doc.setFont("times", "bold"); doc.setFontSize(11);
  const qtyLines = batch.qty ? doc.splitTextToSize(String(batch.qty), widths[3] - 2.5) : [];
  if (qtyLines.length) {
    doc.text(qtyLines, cols[3] + widths[3] / 2,
      midY + 1.6 - (qtyLines.length - 1) * 2.3, { align: "center" });
  }
  if (batch.expDate) {
    let expSize = 11.5;
    doc.setFontSize(expSize);
    const expText = formatDateIT(batch.expDate);
    while (doc.getTextWidth(expText) > widths[4] - 3 && expSize > 8) { expSize -= 0.5; doc.setFontSize(expSize); }
    doc.text(expText, cols[4] + widths[4] / 2, midY + 1.6, { align: "center" });
  }
  // Lotto finale verticale centrato NELLA colonna "lotto".
  // ATTENZIONE jsPDF: con angle+align:"center" il testo ruotato
  // viene spostato di mezza lunghezza a sinistra e in alto (cadeva
  // nella colonna scadenza, prova di Cristian 27/12/2026).
  // Formula verificata sul rendering: align:"left", x = centro
  // colonna + mezza altezza maiuscole (~0,127 x corpo), y = centro
  // tabella + mezza lunghezza del testo.
  const finalLotText = String(batch.finalLot || "-");
  let lotSize = 30;
  doc.setFont("helvetica", "bold"); doc.setFontSize(lotSize);
  while ((doc.getTextWidth(finalLotText) > tableH - 8 || lotSize * 0.243 > widths[5] - 3) && lotSize > 14) {
    lotSize -= 1; doc.setFontSize(lotSize);
  }
  doc.text(finalLotText,
    cols[5] + widths[5] / 2 + lotSize * 0.127,
    midY + doc.getTextWidth(finalLotText) / 2,
    { angle: 90, align: "left" });

  // Firma responsabile
  const fy = tableBottom + 12;
  doc.setFont("times", "italic"); doc.setFontSize(12);
  doc.text("Firma Resp. Produzione (al termine delle attività)", M, fy);
  doc.setFont("times", "bold");
  doc.text(String(batch.operator || ""), M + 88, fy);
  doc.setFont("times", "normal");
  doc.text("______________________________", M + 112, fy);

  const safeName = (batch.recipeName || "Prodotto").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save("Lotto_" + batch.finalLot + "_" + safeName + ".pdf");
}

function buildLabelHTML(batch, svgId) {
  return `
    <div style="font-weight:900; font-size:9pt; letter-spacing:0.4px; border-bottom:1px solid #000; padding-bottom:1mm; margin-bottom:1mm;">
      DOLCE FOLLIA
    </div>
    <div style="font-weight:800; font-size:8pt; line-height:1.15; margin-bottom:1mm;">
      ${escapeHtml(batch.recipeName)}
    </div>
    <div style="font-size:7pt; margin-bottom:1mm;">
      Prod: <strong>${formatDateIT(batch.prodDate)}</strong> ${batch.expDate ? "• Scad: <strong>" + formatDateIT(batch.expDate) + "</strong>" : ""}
    </div>
    <div style="font-weight:900; font-size:11pt; letter-spacing:0.6px; margin-bottom:0.5mm;">
      LOTTO: ${escapeHtml(batch.finalLot)}
    </div>
    <svg id="${svgId}" style="max-width:100%; height:9mm;"></svg>
  `;
}

function openLabelPreview(existingBatch = null) {
  const raw = existingBatch || collectCurrentBatchObject();
  if (!raw) return;
  const batch = existingBatch || raw; // Anteprima: non registra la produzione
  window._currentLabelBatch = batch;
  document.getElementById("labelModalContent").innerHTML = `
    <div class="label-box-preview">
      ${buildLabelHTML(batch, "previewLabelBarcode")}
    </div>
  `;
  try {
    JsBarcode("#previewLabelBarcode", batch.finalLot, {
      format: "CODE128",
      width: 1.4,
      height: 24,
      displayValue: false,
      margin: 0
    });
  } catch (e) {}
  document.getElementById("labelPreviewModal").classList.remove("hidden");
}

function closeLabelPreview() {
  document.getElementById("labelPreviewModal").classList.add("hidden");
}

function executePrintLabel() {
  const batch = window._currentLabelBatch;
  if (!batch) return;
  document.body.className = "print-mode-label";
  document.getElementById("printLabelSheet").innerHTML = buildLabelHTML(batch, "printLabelBarcode");
  try {
    JsBarcode("#printLabelBarcode", batch.finalLot, {
      format: "CODE128",
      width: 1.4,
      height: 24,
      displayValue: false,
      margin: 0
    });
  } catch (e) {}
  window.print();
}

function initReportSelectors() {
  const monthInput = document.getElementById("reportMonthInput");
  if (!monthInput.value) {
    monthInput.value = getLocalTodayISO().slice(0, 7);
  }
  const yearSel = document.getElementById("reportYearSelect");
  if (!yearSel.options.length) {
    const currentYear = new Date().getFullYear();
    for (let y = currentYear; y >= currentYear - 3; y--) {
      const opt = document.createElement("option");
      opt.value = String(y);
      opt.textContent = String(y);
      yearSel.appendChild(opt);
    }
  }
}

function renderHistory() {
  const q = (document.getElementById("searchLotInput").value || "").toLowerCase().trim();
  const list = document.getElementById("historyList");
  let reverseBox = document.getElementById("reverseLotResults");
  if (!reverseBox && list.parentElement) {
    reverseBox = document.createElement("div");
    reverseBox.id = "reverseLotResults";
    list.before(reverseBox);
  }
  if (reverseBox) {
    if (!q) reverseBox.innerHTML = "";
    else {
      const rev = searchLotReverse(q, state.batches, state.materials);
      reverseBox.innerHTML = `
        <div class="reverse-lot-box">
          <strong>🔎 Ricerca inversa lotto "${escapeHtml(q)}"</strong>
          <div style="margin-top:6px;"><strong>Produzioni in cui è stato usato (${rev.productions.length}):</strong>
          ${rev.productions.length ? rev.productions.slice(0, 30).map(pr => `
            <div class="reverse-lot-row">🍰 <strong>${escapeHtml(cleanDisplayText(pr.product))}</strong> — ${formatDateIT(pr.date)} • Op. ${escapeHtml(cleanDisplayText(pr.operator))} • Lotto finale <strong>${escapeHtml(cleanDisplayText(pr.finalLot))}</strong>
            ${pr.matchedLots.map(m => `<div style="font-size:12px;">↳ ${escapeHtml(cleanDisplayText(m.name))} — lotto ${escapeHtml(cleanDisplayText(m.lot))} (${escapeHtml(cleanDisplayText(m.brand))}, scad. ${escapeHtml(cleanDisplayText(m.exp))})</div>`).join("")}
            </div>`).join("") : `<div class="reverse-lot-row">Nessuna produzione con questo lotto.</div>`}
          </div>
          <div style="margin-top:8px;"><strong>In magazzino con questo lotto (${rev.warehouse.length}):</strong>
          ${rev.warehouse.length ? rev.warehouse.slice(0, 30).map(w => `
            <div class="reverse-lot-row">📦 <strong>${escapeHtml(cleanDisplayText(w.name))}</strong> — lotto ${escapeHtml(cleanDisplayText(w.lot))} • ${escapeHtml(cleanDisplayText(w.brand))} • Cod. ${escapeHtml(cleanDisplayText(w.code))} • Scad. ${escapeHtml(cleanDisplayText(w.exp))}</div>`).join("")
            : `<div class="reverse-lot-row">Nessuna materia prima in magazzino con questo lotto.</div>`}
          </div>
        </div>`;
    }
  }
  const filtered = (state.batches || []).filter(b => {
    if (!q) return true;
    const inIng = (b.ingredients || []).some(i =>
      (i.lot || "").toLowerCase().includes(q) || (i.name || "").toLowerCase().includes(q)
    );
    return (b.finalLot || "").toLowerCase().includes(q) ||
      (b.recipeName || "").toLowerCase().includes(q) ||
      (b.operator || "").toLowerCase().includes(q) ||
      inIng;
  });

  if (!filtered.length) {
    list.innerHTML = `<p style="font-size:13px; color:var(--muted);">Nessuna produzione registrata trovata.</p>`;
    return;
  }

  list.innerHTML = filtered.slice(0, 80).map(b => `
    <div style="border:1px solid var(--border); border-radius:10px; padding:10px; margin-bottom:8px; background:#fff;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
        <div>
          <div style="font-weight:800; font-size:14px;">${escapeHtml(b.recipeName)}</div>
          <div style="font-size:12px; color:var(--muted);">
            Lotto Finale: <strong style="font-family:monospace; color:#0369a1;">${escapeHtml(b.finalLot)}</strong> • Data: <strong>${formatDateIT(b.prodDate)}</strong> • Op: <strong>${escapeHtml(b.operator)}</strong>
          </div>
        </div>
        <button class="btn btn-danger btn-sm" style="padding:3px 7px; font-size:11px;" onclick='deleteBatchById("${b.id}")' title="Elimina lotto">🗑️ Elimina</button>
      </div>
      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
        <button class="btn btn-blue btn-sm" onclick='downloadBatchById("${b.id}")'>📥 Scarica PDF</button>
        <button class="btn btn-accent btn-sm" onclick='printBatchById("${b.id}")'>🖨️ Stampa A4</button>
        <button class="btn btn-dark btn-sm" onclick='labelBatchById("${b.id}")'>🏷️ Etichetta</button>
      </div>
    </div>
  `).join("");
}

async function deleteBatchById(id) {
  const b = state.batches.find(x => x.id === id);
  if (!b) return;
  if (!confirm(`Eliminare dallo storico "${b.recipeName}" (Lotto ${b.finalLot})?`)) return;
  state.batches = state.batches.filter(x => x.id !== id);
  addAuditLog("Eliminazione Lotto", `Eliminato ${b.recipeName} — Lotto ${b.finalLot}`);
  await saveStateToCloud();
  renderHistory();
  updateAutoLot();
}

function downloadBatchById(id) {
  const b = state.batches.find(x => x.id === id);
  if (b) downloadBatchAsPDF(b);
}

function printBatchById(id) {
  const b = state.batches.find(x => x.id === id);
  if (b) printBatchSheet(b);
}

function labelBatchById(id) {
  const b = state.batches.find(x => x.id === id);
  if (b) openLabelPreview(b);
}

async function generatePeriodReportPDF(mode) {
  const printWin = window.open("", "_blank");
  const monthVal = document.getElementById("reportMonthInput").value || getLocalTodayISO().slice(0, 7);
  const yearVal = document.getElementById("reportYearSelect").value || String(new Date().getFullYear());
  const prefix = mode === "month" ? monthVal : yearVal;
  const label = mode === "month" ? `Mese ${monthVal}` : `Anno ${yearVal}`;

  const matching = (state.batches || []).filter(b => (b.prodDate || "").startsWith(prefix));
  if (!matching.length) {
    if (printWin) printWin.close();
    alert(`Nessuna produzione trovata per il periodo selezionato (${label}).`);
    return;
  }

  const rowsHtml = matching.map(b => {
    const ings = (b.ingredients || []).map(i => `${i.name} [${i.lot}]`).join(", ");
    return `
      <tr>
        <td style="border:1px solid #374151; padding:4px;">${formatDateIT(b.prodDate)}</td>
        <td style="border:1px solid #374151; padding:4px; font-weight:700;">${escapeHtml(b.finalLot)}</td>
        <td style="border:1px solid #374151; padding:4px;">${escapeHtml(b.recipeName)}</td>
        <td style="border:1px solid #374151; padding:4px;">${escapeHtml(b.operator)}</td>
        <td style="border:1px solid #374151; padding:4px; font-size:7.5pt;">${escapeHtml(ings)}</td>
      </tr>
    `;
  }).join("");

  const staging = document.getElementById("pdfRenderStaging");
  const appWrapper = document.querySelector("main") || document.getElementById("tab-prod").parentElement;
  const headerEl = document.querySelector("header");
  const navEl = document.querySelector("nav");

  const prevScrollY = window.scrollY;
  window.scrollTo(0, 0);

  if (headerEl) headerEl.style.display = "none";
  if (navEl) navEl.style.display = "none";
  if (appWrapper) appWrapper.style.display = "none";

  staging.innerHTML = `
    <div style="font-family:Arial,sans-serif; color:#111827;">
      <div style="border:1px solid #374151; padding:8px; margin-bottom:8px; background:#eef2f6;">
        <div style="font-weight:900; font-size:13pt;">DOLCE FOLLIA — RIEPILOGO PRODUZIONI & RINTRACCIABILITÀ</div>
        <div style="font-size:9.5pt; margin-top:2px;">Periodo: <strong>${label}</strong> • Totale Lotti Prodotti: <strong>${matching.length}</strong></div>
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:8.2pt;">
        <thead>
          <tr style="background:#e5ebf1;">
            <th style="border:1px solid #374151; padding:5px;">Data</th>
            <th style="border:1px solid #374151; padding:5px;">Lotto Finale</th>
            <th style="border:1px solid #374151; padding:5px;">Prodotto</th>
            <th style="border:1px solid #374151; padding:5px;">Operatore</th>
            <th style="border:1px solid #374151; padding:5px;">Lotti Materie Prime Utilizzate</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
  if (printWin && !printWin.closed) { printWin.document.open(); printWin.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Registro ASL</title><style>@page{size:A4 landscape;margin:8mm}body{margin:0;font-family:Arial,sans-serif}</style></head><body>' + staging.innerHTML + '<script>window.onload=function(){setTimeout(function(){window.focus();window.print();},350)}<\/script></body></html>'); printWin.document.close(); }
  staging.style.cssText = "display:block; position:absolute; left:0; top:0; z-index:9999; width:1080px; margin:0 auto; padding:12px; background:#ffffff; color:#111827; box-sizing:border-box;";

  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 350)));

  try {
    await html2pdf()
      .set({
        margin: [6, 6, 6, 6],
        filename: `Report_HACCP_${prefix}.pdf`,
        image: { type: "jpeg", quality: 0.98 },
        html2canvas: { scale: 2, backgroundColor: "#ffffff", windowWidth: 1120, scrollX: 0, scrollY: 0 },
        jsPDF: { unit: "mm", format: "a4", orientation: "landscape" }
      })
      .from(staging)
      .save();
  } finally {
    staging.innerHTML = "";
    staging.style.cssText = "display:none;";
    if (headerEl) headerEl.style.display = "";
    if (navEl) navEl.style.display = "";
    if (appWrapper) appWrapper.style.display = "";
    window.scrollTo(0, prevScrollY);
  }
}

function exportIncrementalCSV() {
  const header = ["Data_Produzione", "Lotto_Finale", "Prodotto", "Quantita", "Operatore", "Materia_Prima", "Marca_Fornitore", "Codice", "Lotto_Ingresso", "Scadenza"];
  const lines = [header.join(";")];
  (state.batches || []).forEach(b => {
    (b.ingredients || []).forEach(i => {
      lines.push([
        formatDateIT(b.prodDate),
        b.finalLot,
        `"${(b.recipeName || "").replace(/"/g, '""')}"`,
        `"${(b.qty || "").replace(/"/g, '""')}"`,
        b.operator,
        `"${(i.name || "").replace(/"/g, '""')}"`,
        `"${(i.brand || "").replace(/"/g, '""')}"`,
        `"${(i.code || "").replace(/"/g, '""')}"`,
        `"${(i.lot || "").replace(/"/g, '""')}"`,
        `"${(i.exp || "").replace(/"/g, '""')}"`
      ].join(";"));
    });
  });
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `Registro_Lotti_DolceFollia_${getLocalTodayISO()}.csv`;
  a.click();
}

function exportBackupJSON() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `Backup_DolceFollia_${getLocalTodayISO()}.json`;
  a.click();
}

function renderAuditLogs() {
  const list = document.getElementById("auditLogList");
  const logs = state.auditLogs || [];
  if (!logs.length) {
    list.innerHTML = `<p style="font-size:12px; color:var(--muted);">Nessuna attività registrata.</p>`;
    return;
  }
  list.innerHTML = logs.slice(0, 60).map(l => {
    const dt = new Date(l.timestamp);
    const when = isNaN(dt) ? l.timestamp : dt.toLocaleString("it-IT");
    return `
      <div style="font-size:11px; padding:5px 0; border-bottom:1px solid var(--border);">
        <strong>${escapeHtml(cleanDisplayText(l.operator, "Operatore"))}</strong> • <span style="color:#0369a1; font-weight:700;">${escapeHtml(cleanDisplayText(l.action, "Attività"))}</span>: ${escapeHtml(cleanDisplayText(l.details, "Dettaglio non disponibile"))}
        <div style="font-size:10px; color:var(--muted);">${when}</div>
      </div>
    `;
  }).join("");
}

function openVideoTour() {
  currentTourStep = 0;
  renderVideoTourStep();
  document.getElementById("videoTourModal").classList.remove("hidden");
}

function closeVideoTour() {
  document.getElementById("videoTourModal").classList.add("hidden");
}

function stepVideoTour(delta) {
  currentTourStep += delta;
  if (currentTourStep < 0) currentTourStep = 0;
  if (currentTourStep >= TOUR_STEPS.length) {
    closeVideoTour();
    return;
  }
  renderVideoTourStep();
}

function renderVideoTourStep() {
  const step = TOUR_STEPS[currentTourStep];
  document.getElementById("tourSlideContainer").innerHTML = `
    <div class="tour-screen">
      <div>
        <span style="background:#ede9fe; color:#5b21b6; font-size:11px; font-weight:800; padding:3px 8px; border-radius:999px;">${step.badge}</span>
        <h3 style="margin:8px 0 6px 0; font-size:16px; color:var(--primary);">${step.title}</h3>
        <p style="font-size:13px; color:#334155; margin:0 0 10px 0;">${step.desc}</p>
      </div>
      ${step.mockup}
    </div>
  `;
  document.getElementById("tourDots").innerHTML = TOUR_STEPS.map((_, idx) =>
    `<span class="tour-dot ${idx === currentTourStep ? "active" : ""}"></span>`
  ).join("");
  document.getElementById("tourPrevBtn").disabled = currentTourStep === 0;
  document.getElementById("tourNextBtn").textContent = currentTourStep === TOUR_STEPS.length - 1 ? "Fine ✓" : "Avanti →";
}

function renderAll() {
  injectQuickRecipeUI();
  renderOperators();
  renderDashboard();
  renderRecipeSelect();
  if (!document.getElementById("prodDate").value) {
    document.getElementById("prodDate").value = getLocalTodayISO();
  }
  updateAutoLot();
  loadRecipeIngredients();
  renderDashboard();
  renderProductionSummary();
}

window.addEventListener("popstate", () => {
  const tabId = (location.hash || "#tab-prod").slice(1);
  if (["tab-prod","tab-lotti","tab-ricette","tab-storico"].includes(tabId)) switchTab(tabId, null, false);
});

window.addEventListener("DOMContentLoaded", async () => {
  // Il controllo login deve partire anche se un pezzo di interfaccia
  // dà errore: mai app aperta senza schermata di accesso.
  try {
    initLogos();
    ensureHeaderLayout();
    ensureVersionBadge();
    ensureDdtRawToggle();
    ensureMonthlyCsvButton();
    ensureLogoutButton();
    loadCachedState();
    ensureBaselineCatalog();
    renderAll();
    setupOfflineSync();
    registerOfflineShell();
  } catch (e) { console.error("Avvio interfaccia:", e); }
  const initialTab = (location.hash || "#tab-prod").slice(1);
  try {
    if (["tab-prod","tab-lotti","tab-ricette","tab-storico"].includes(initialTab)) switchTab(initialTab, null, false);
  } catch (e) {}
  const accessToken = await getValidAccessToken();
  if (!accessToken && !authSession) {
    // Nessuna sessione salvata: serve il login (con Internet).
    // Con sessione salvata si entra anche offline/token scaduto:
    // loadStateFromCloud usa i dati sul telefono e la coda resta.
    showLoginOverlay();
    return;
  }
  hideLoginOverlay();
  await loadStateFromCloud();
  if (paperImportPendingSave) {
    paperImportPendingSave = false;
    await saveStateToCloud();
  }
  renderAll();
  if (["tab-prod","tab-lotti","tab-ricette","tab-storico"].includes(initialTab)) switchTab(initialTab, null, false);
});
