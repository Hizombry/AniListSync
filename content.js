// content.js – läuft auf aniworld.to

const THRESHOLD_SEC = 150; // 2:30 min Timer
let currentUrl = "";
let countdownInterval = null;
let urlCheckInterval = null;
let timeRemaining = 0;
let isTrackingCompleted = false;
let isPaused = false;
let currentAnimeInfo = null;
let cachedAnimeData = null;
let resolvedMedia = null;      // { id, episode } – aufgelöster AniList-Eintrag (inkl. Cour-Split)
let scoreFormat = "POINT_10";  // Score-Format des AniList-Nutzers
let infoRequestSeq = 0;        // verwirft veraltete Antworten bei schnellem Seitenwechsel
let lastInfoError = "";
let infoSettled = false;       // AniList-Antwort verarbeitet (für Re-Injection nach DOM-Updates)

// ─────────────────────────────────────────────
// URL parsen
// ─────────────────────────────────────────────
function setTextWithHint(element, value, hint = "") {
  if (!element) return;
  element.textContent = String(value ?? "");
  if (hint) {
    const hintElement = document.createElement("span");
    hintElement.className = "al-hint";
    hintElement.textContent = hint;
    element.appendChild(hintElement);
  }
}

function slugToTitle(slug) {
  return slug.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

// Titel von der Seite (mit korrekter Zeichensetzung).
// Neues AniWorld-Design (2026): Serientitel steht im Breadcrumb bzw. in der Hero-Überschrift.
function readPageTitle() {
  try {
    const candidates = [
      document.querySelector(".breadcrumb .show-name a"),
      document.querySelector(".series-hero__title"),
      document.querySelector(".episode-title__context"),
    ];
    for (const el of candidates) {
      let text = el?.textContent?.replace(/\s+/g, " ").trim();
      if (!text || /^staffel\b/i.test(text)) continue;
      // Fallback-Kontext ("Serie · Staffel 1 · Episode 1") auf den Serientitel kürzen
      if (el.classList?.contains("episode-title__context")) {
        text = text.replace(/\s*[·•|–-]?\s*(Staffel|Episode|Film)\s+\d+.*$/i, "").trim();
      }
      if (text) return text;
    }

    const og = document.querySelector('meta[property="og:title"]')?.getAttribute("content") || "";
    const cleaned = og.replace(/\s*(Staffel|Episode|Film)\s+\d+.*$/i, "").replace(/\s*\|\s*AniWorld\s*$/i, "").trim();
    return cleaned;
  } catch { return ""; }
}

function titlesFor(slug) {
  const slugTitle = slugToTitle(slug);
  return { title: readPageTitle() || slugTitle, altTitle: slugTitle };
}

// Neues URL-Schema seit dem AniWorld-Redesign:
//   /anime/[slug]/staffel-[n]/episode-[m]
// Alte Links (/anime/stream/...) werden weiterhin erkannt.
function parseAniWorldURL(url) {
  const match = url.match(
      /aniworld\.to\/anime\/(?:stream\/)?([^/]+)\/staffel-(\d+)\/episode-(\d+)/
  );
  if (!match) return null;
  const slug = decodeURIComponent(match[1]);
  const season = parseInt(match[2], 10);
  const episode = parseInt(match[3], 10);
  return {
    slug, ...titlesFor(slug), season, episode,
    pageType: season === 0 ? "film" : "episode",
  };
}

// Alte Filmseite: /anime/stream/[slug]/filme/film-[n]
// (Filme liegen im neuen Design unter /anime/[slug]/staffel-0/episode-[n])
function parseAniWorldFilmURL(url) {
  const match = url.match(/aniworld\.to\/anime\/(?:stream\/)?([^/]+)\/filme\/film-(\d+)/);
  if (!match) return null;
  const slug = decodeURIComponent(match[1]);
  return { slug, ...titlesFor(slug), season: 0, episode: parseInt(match[2], 10), pageType: "film" };
}

// Erkennt Staffel-Seite: /anime/[slug]/staffel-[n]
// oder Anime-Hauptseite: /anime/[slug]
function parseAniWorldOverviewURL(url) {
  // Staffel-Seite (staffel-0 ist die Film-Übersicht)
  const seasonMatch = url.match(
      /aniworld\.to\/anime\/(?:stream\/)?([^/]+)\/staffel-(\d+)\/?(?:[?#].*)?$/
  );
  if (seasonMatch) {
    const slug = decodeURIComponent(seasonMatch[1]);
    const season = parseInt(seasonMatch[2], 10);
    const filmOverview = season === 0;
    return {
      slug, ...titlesFor(slug),
      season: filmOverview ? 1 : season,
      episode: null, pageType: "season",
    };
  }

  // Alte Film-Übersicht: /anime/stream/[slug]/filme
  const oldFilms = url.match(
      /aniworld\.to\/anime\/(?:stream\/)?([^/]+)\/filme\/?(?:[?#].*)?$/
  );
  if (oldFilms) {
    const slug = decodeURIComponent(oldFilms[1]);
    return { slug, ...titlesFor(slug), season: 1, episode: null, pageType: "season" };
  }

  // Anime-Hauptseite
  const animeMatch = url.match(
      /aniworld\.to\/anime\/(?:stream\/)?([^/]+)\/?(?:[?#].*)?$/
  );
  if (animeMatch) {
    const slug = decodeURIComponent(animeMatch[1]);
    return { slug, ...titlesFor(slug), season: 1, episode: null, pageType: "anime" };
  }

  return null;
}

// ─────────────────────────────────────────────
// Floating Badge (Countdown)
// ─────────────────────────────────────────────
function getOrCreateBadge() {
  let badge = document.getElementById("anilist-tracker-container");
  if (!badge) {
    badge = document.createElement("div");
    badge.id = "anilist-tracker-container";
    badge.style.cssText = `
      position: fixed; bottom: 20px; right: 20px; z-index: 99999;
      background: #1e1e2e; border: 1px solid #313244; border-radius: 12px;
      padding: 12px 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #cdd6f4; box-shadow: 0 8px 24px rgba(0,0,0,0.5); width: 300px;
      transition: all 0.3s ease;
    `;

    badge.innerHTML = `
      <div id="at-main-view">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; font-size:13px; gap:6px;">
          <strong id="at-title" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1; cursor:pointer; color:#cdd6f4;" title="Klicken zum Bewerten">Lade...</strong>
          <div style="display:flex; gap:5px; align-items:center; flex-shrink:0;">
            <button id="at-pause-btn" title="Pausieren" style="
              background:#313244; border:none; border-radius:6px; color:#cdd6f4;
              cursor:pointer; font-size:12px; padding:3px 7px; line-height:1.5;
              transition:background 0.2s;">⏸</button>
            <button id="at-info-btn" title="AniList Infos" style="
              background:#313244; border:none; border-radius:6px; color:#89b4fa;
              cursor:pointer; font-size:12px; padding:3px 7px; line-height:1.5;
              transition:background 0.2s;">ℹ️</button>
            <span id="at-time" style="font-family:monospace; color:#a6adc8; font-weight:bold; min-width:38px; text-align:right;">02:30</span>
          </div>
        </div>
        <div id="at-progress-container" style="width:100%; height:6px; background:#313244; border-radius:3px; overflow:hidden; margin-bottom:4px;">
          <div id="at-progress" style="width:0; height:100%; background:#89b4fa; transition:width 1s linear;"></div>
        </div>
        <div id="at-status-text" style="font-size:11px; color:#9399b2; text-align:center; margin-top:4px;"></div>
      </div>

      <div id="at-rating-view" style="display:none; text-align:center;">
        <div style="font-size:13px; font-weight:bold; margin-bottom:10px;">Wie fandest du den Anime?</div>
        <div id="at-stars" style="display:flex; justify-content:center; gap:4px; margin-bottom:12px;"></div>
        <button id="at-cancel-rating" style="background:transparent; border:none; color:#f38ba8; cursor:pointer; font-size:11px;">Abbrechen</button>
      </div>

      <div id="at-info-view" style="display:none;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
          <span style="font-size:12px; font-weight:bold; color:#89b4fa;">📋 AniList Info</span>
          <button id="at-info-close" style="background:transparent; border:none; color:#6c7086; cursor:pointer; font-size:16px; line-height:1; padding:0;">✕</button>
        </div>
        <div id="at-info-content" style="display:flex; gap:10px;">
          <div style="color:#6c7086; font-size:12px; text-align:center; width:100%; padding:12px 0;">Lädt...</div>
        </div>
      </div>
    `;

    document.body.appendChild(badge);
    document.getElementById("at-title").onclick = () => showRatingView();
    document.getElementById("at-cancel-rating").onclick = () => hideRatingView();
    document.getElementById("at-info-btn").onclick = () => toggleInfoView();
    document.getElementById("at-info-close").onclick = () => hideInfoView();
    document.getElementById("at-pause-btn").onclick = () => togglePause();
  }
  return badge;
}

// ─────────────────────────────────────────────
// Pause / Resume
// ─────────────────────────────────────────────
function togglePause() {
  isPaused = !isPaused;
  const btn = document.getElementById("at-pause-btn");
  const statusEl = document.getElementById("at-status-text");
  if (isPaused) {
    btn.textContent = "▶";
    btn.title = "Fortsetzen";
    btn.style.color = "#a6e3a1";
    if (statusEl) { statusEl.textContent = "⏸ Pausiert"; statusEl.style.color = "#f9e2af"; }
  } else {
    btn.textContent = "⏸";
    btn.title = "Pausieren";
    btn.style.color = "#cdd6f4";
    if (statusEl) { statusEl.textContent = "Wird getrackt..."; statusEl.style.color = "#9399b2"; }
  }
}

// ─────────────────────────────────────────────
// Info-View (Badge)
// ─────────────────────────────────────────────
function toggleInfoView() {
  const iv = document.getElementById("at-info-view");
  const mv = document.getElementById("at-main-view");
  if (!iv || !mv) return;
  if (iv.style.display === "none") { mv.style.display = "none"; iv.style.display = "block"; }
  else { hideInfoView(); }
}

function hideInfoView() {
  const iv = document.getElementById("at-info-view");
  const mv = document.getElementById("at-main-view");
  if (iv) iv.style.display = "none";
  if (mv) mv.style.display = "block";
}

function mk(tag, css, text) {
  const e = document.createElement(tag);
  if (css) e.style.cssText = css;
  if (text != null) e.textContent = text;
  return e;
}

function renderBadgeAnimeInfo(anime) {
  const container = document.getElementById("at-info-content");
  if (!container) return;
  container.textContent = "";
  container.style.display = "flex";

  if (!anime) {
    container.appendChild(mk("div", "color:#f38ba8;font-size:12px;width:100%;text-align:center;",
      lastInfoError || "Keine Daten gefunden"));
    return;
  }

  const title = anime.title?.english || anime.title?.romaji || "?";
  const avg = anime.averageScore;
  const scoreColor = !avg ? "#6c7086" : avg >= 75 ? "#a6e3a1" : avg >= 60 ? "#f9e2af" : "#f38ba8";
  const statusMap = { FINISHED: "Abgeschlossen", RELEASING: "Läuft", NOT_YET_RELEASED: "Noch nicht", CANCELLED: "Abgebrochen", HIATUS: "Pause" };
  const statusLabel = statusMap[anime.status] || anime.status || "";
  const statusColor = anime.status === "RELEASING" ? "#a6e3a1" : "#6c7086";
  const studio = anime.studios?.nodes?.[0]?.name || "";
  const seasonYear = [anime.season ? capitalize(anime.season.toLowerCase()) : "", anime.seasonYear || ""].filter(Boolean).join(" ");

  const cover = anime.coverImage?.medium;
  if (typeof cover === "string" && cover.startsWith("https://")) {
    const img = document.createElement("img");
    img.src = cover;
    img.alt = "";
    img.style.cssText = "width:72px;height:102px;object-fit:cover;border-radius:6px;flex-shrink:0;border:1px solid #313244;";
    img.onerror = () => { img.style.display = "none"; };
    container.appendChild(img);
  }

  const right = mk("div", "flex:1;min-width:0;");
  const t = mk("div", "font-size:12px;font-weight:bold;color:#cdd6f4;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;", title);
  t.title = title;
  right.appendChild(t);

  const row = mk("div", "display:flex;gap:6px;align-items:center;margin-bottom:5px;flex-wrap:wrap;");
  row.append(
    mk("span", `font-size:11px;font-weight:bold;color:${scoreColor};`, `⭐ ${avg ? avg + "%" : "N/A"}`),
    mk("span", "font-size:10px;color:#6c7086;", "•"),
    mk("span", "font-size:10px;color:#a6adc8;", anime.episodes ? `${anime.episodes} Ep.` : "? Ep."),
    mk("span", "font-size:10px;color:#6c7086;", "•"),
    mk("span", `font-size:10px;color:${statusColor};`, statusLabel)
  );
  right.appendChild(row);

  const genres = mk("div", "display:flex;gap:4px;flex-wrap:wrap;margin-bottom:5px;");
  (anime.genres || []).slice(0, 3).forEach(g =>
    genres.appendChild(mk("span", "background:#313244;border-radius:4px;padding:2px 6px;font-size:10px;color:#89b4fa;", g)));
  right.appendChild(genres);

  right.appendChild(mk("div", "font-size:10px;color:#6c7086;margin-bottom:4px;", [studio, seasonYear].filter(Boolean).join(" · ")));

  let desc = (anime.description || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (desc.length > 120) desc = desc.slice(0, 117) + "…";
  if (desc) right.appendChild(mk("div", "font-size:10px;color:#9399b2;line-height:1.4;", desc));

  container.appendChild(right);
}

// ─────────────────────────────────────────────
// Integrierte AniList-Leiste
// ─────────────────────────────────────────────
function injectAniListBar(info, anime) {
  const old = document.getElementById("al-bar");
  if (old) old.remove();

  const bar = document.createElement("div");
  bar.id = "al-bar";
  bar.style.cssText = `
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    background: #161b22;
    border: 1px solid #30363d;
    border-radius: 6px;
    overflow: visible;
    margin: 10px 0 14px 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    position: relative;
    z-index: 1000;
  `;

  if (!anime) {
    const msg = document.createElement("div");
    msg.style.cssText = "grid-column:1/-1;padding:10px 16px;color:#6c7086;font-size:12px;text-align:center;";
    msg.textContent = `AniList: ${lastInfoError || "Anime nicht gefunden"}`;
    bar.appendChild(msg);
    insertBarIntoPage(bar);
    return;
  }

  const entry = anime.mediaListEntry || null;
  let inList = !!entry;
  const STATUS_MAP = {
    CURRENT: "Watching",
    COMPLETED: "Completed",
    PLANNING: "Planning",
    PAUSED: "Paused",
    DROPPED: "Dropped",
    REPEATING: "Rewatching"
  };

  const statusLabel = entry ? (STATUS_MAP[entry.status] || entry.status) : "–";
  const score10 = entry?.score ? toScore10(entry.score, scoreFormat) : null;
  const scoreLabel = score10 ? String(score10) : "–";
  const progressLabel = `${Number(entry?.progress) || 0}/${Number(anime.episodes) || "?"}`;
  const avgScore = anime.averageScore ?? "–";
  const anilistUrl = `https://anilist.co/anime/${anime.id}`;

  bar.innerHTML = `
    <style>
      #al-bar .al-cell { padding:10px 16px; border-right:1px solid #30363d; cursor:pointer;
        user-select:none; transition:background 0.15s; position:relative; overflow:visible; }
      #al-bar .al-cell:last-child { border-right: none !important; }
      #al-bar .al-cell:hover { background: #1c2333 !important; }
      #al-bar .al-lbl { display:block; font-size:10px; color:#8b949e; text-transform:uppercase; letter-spacing:.5px; margin-bottom:3px; }
      #al-bar .al-val { display:block; font-size:15px; font-weight:600; color:#e6edf3; }
      #al-bar .al-hint { font-size:10px; color:#484f58; margin-left:3px; }

      /* Dropdown */
      #al-bar .al-drop {
        position:absolute; top:calc(100% + 4px); left:0; min-width:170px;
        background:#1c2333; border:1px solid #30363d; border-radius:6px;
        box-shadow:0 8px 28px rgba(0,0,0,0.7); z-index:99999;
        overflow:hidden; display:none;
      }
      #al-bar .al-drop.open { display:block; }
      #al-bar .al-ditem { padding:9px 14px; font-size:12px; color:#c9d1d9; cursor:pointer; transition:background 0.12s; }
      #al-bar .al-ditem:hover { background:#21262d; }
      #al-bar .al-ditem.active { color:#58a6ff; font-weight:600; }

      /* Popup */
      #al-bar .al-pop {
        position:absolute; top:calc(100% + 4px); left:0; min-width:210px;
        background:#1c2333; border:1px solid #30363d; border-radius:6px;
        box-shadow:0 8px 28px rgba(0,0,0,0.7); z-index:99999;
        padding:14px; display:none;
      }
      #al-bar .al-pop.open { display:block; }
      #al-bar .al-plbl { font-size:11px; color:#8b949e; margin-bottom:8px; display:block; }
      #al-bar .al-inp {
        width:100%; padding:7px 9px; background:#0d1117; border:1px solid #30363d;
        border-radius:5px; color:#e6edf3; font-size:13px; box-sizing:border-box; outline:none;
      }
      #al-bar .al-inp:focus { border-color:#58a6ff; }
      #al-bar .al-sbtn {
        margin-top:9px; width:100%; padding:8px; background:#238636; border:none;
        border-radius:5px; color:#fff; font-size:12px; font-weight:600; cursor:pointer;
      }
      #al-bar .al-sbtn:hover { background:#2ea043; }
      #al-bar .al-fb { font-size:11px; text-align:center; margin-top:7px; min-height:14px; }
      #al-bar .al-srow { display:flex; gap:3px; justify-content:center; margin-bottom:10px; }
      #al-bar .al-star { font-size:22px; color:#30363d; cursor:pointer; transition:color 0.12s; line-height:1; }
    </style>

    <div class="al-cell" id="al-c-score" title="Auf AniList ansehen ↗">
      <span class="al-lbl">AniList Bewertung</span>
      <span class="al-val" id="al-v-community"></span>
    </div>

    <div class="al-cell" id="al-c-status" title="Status ändern">
      <span class="al-lbl">Status</span>
      <span class="al-val" id="al-v-status"></span>
      <div class="al-drop" id="al-d-status"></div>
    </div>

    <div class="al-cell" id="al-c-ep" title="Episoden-Fortschritt anpassen">
      <span class="al-lbl">Episode</span>
      <span class="al-val" id="al-v-ep"></span>
      <div class="al-pop" id="al-p-ep">
        <span class="al-plbl" id="al-l-ep-total"></span>
        <input class="al-inp" id="al-i-ep" type="number" min="0" max="9999" value="0" />
        <button class="al-sbtn" id="al-s-ep">Speichern</button>
        <div class="al-fb" id="al-f-ep"></div>
      </div>
    </div>

    <div class="al-cell" id="al-c-rate" title="Eigene Bewertung abgeben">
      <span class="al-lbl">Eigene Wertung</span>
      <span class="al-val" id="al-v-rate" style="color:#a6e3a1;"></span>
      <div class="al-pop" id="al-p-rate" style="min-width:230px;">
        <span class="al-plbl">Bewertung abgeben (1–10)</span>
        <div class="al-srow" id="al-srow"></div>
        <input class="al-inp" id="al-i-rate" type="number" min="1" max="10" value="" placeholder="1 – 10" />
        <button class="al-sbtn" id="al-s-rate">Speichern</button>
        <div class="al-fb" id="al-f-rate"></div>
      </div>
    </div>
  `;

  // Werte aus der Seite/API werden als Text bzw. DOM-Attribute gesetzt, nicht als HTML interpretiert.
  const communityValue = bar.querySelector("#al-v-community");
  communityValue.textContent = String(avgScore);
  const numericAverage = Number(avgScore);
  communityValue.style.color = numericAverage > 75 ? "#2ecc71" : (numericAverage >= 50 ? "#f0b429" : "#e74c3c");
  setTextWithHint(bar.querySelector("#al-v-status"), inList ? statusLabel : "+ Zur Liste", "▾");
  let displayedStatus = inList ? statusLabel : "+ Zur Liste";
  setTextWithHint(bar.querySelector("#al-v-ep"), progressLabel, inList ? "✎" : "");
  setTextWithHint(bar.querySelector("#al-v-rate"), scoreLabel, inList ? "✎" : "");
  bar.querySelector("#al-l-ep-total").textContent = `Gesehene Episoden (von ${anime.episodes ?? "?"})`;
  const episodeInput = bar.querySelector("#al-i-ep");
  episodeInput.max = String(Number(anime.episodes) || 9999);
  episodeInput.value = String(Number(entry?.progress) || 0);
  bar.querySelector("#al-i-rate").value = score10 ? String(Math.round(score10)) : "";

  const statusDropdown = bar.querySelector("#al-d-status");
  Object.entries(STATUS_MAP).forEach(([key, label]) => {
    const item = document.createElement("div");
    item.className = "al-ditem" + (entry?.status === key ? " active" : "");
    item.dataset.s = key;
    item.textContent = label;
    statusDropdown.appendChild(item);
  });

  insertBarIntoPage(bar);

  const animeId = anime.id;

  // ── Score → AniList-Link ──
  document.getElementById("al-c-score").onclick = () => window.open(anilistUrl, "_blank");

  // ── Status-Dropdown ──
  const ddStatus = document.getElementById("al-d-status");
  document.getElementById("al-c-status").onclick = (e) => {
    e.stopPropagation();
    closeAllBarPopups();
    ddStatus.classList.toggle("open");
  };
  ddStatus.querySelectorAll(".al-ditem").forEach(item => {
    item.onclick = (e) => {
      e.stopPropagation();
      const newStatus = item.dataset.s;
      item.textContent = "Speichert…";
      chrome.runtime.sendMessage(
          { type: "SAVE_LIST_ENTRY", payload: { mediaId: animeId, status: newStatus } },
          (res) => {
            closeAllBarPopups();
            if (res?.success) {
              displayedStatus = STATUS_MAP[newStatus];
              setTextWithHint(document.getElementById("al-v-status"), displayedStatus, "▾");
              if (!inList) {
                inList = true;
                const p = Number(res.entry?.progress) || 0;
                setTextWithHint(document.getElementById("al-v-ep"), `${p}/${Number(anime.episodes) || "?"}`, "✎");
                setTextWithHint(document.getElementById("al-v-rate"), "–", "✎");
              }
              ddStatus.querySelectorAll(".al-ditem").forEach(i => {
                i.className = "al-ditem" + (i.dataset.s === newStatus ? " active" : "");
                i.textContent = STATUS_MAP[i.dataset.s];
              });
            } else {
              ddStatus.querySelectorAll(".al-ditem").forEach(i => { i.textContent = STATUS_MAP[i.dataset.s]; });
              const vs = document.getElementById("al-v-status");
              vs.textContent = "❌ " + (res?.error || "Fehler");
              setTimeout(() => setTextWithHint(vs, displayedStatus, "▾"), 2500);
            }
          }
      );
    };
  });

  // ── Episoden-Popup ──
  const popEp = document.getElementById("al-p-ep");
  document.getElementById("al-c-ep").onclick = (e) => {
    e.stopPropagation();
    if (!inList) return;
    closeAllBarPopups();
    popEp.classList.toggle("open");
    if (popEp.classList.contains("open")) document.getElementById("al-i-ep").focus();
  };
  document.getElementById("al-s-ep").onclick = (e) => {
    e.stopPropagation();
    const val = parseInt(document.getElementById("al-i-ep").value);
    const fb = document.getElementById("al-f-ep");
    if (isNaN(val) || val < 0) { fb.style.color = "#f85149"; fb.textContent = "Ungültige Zahl"; return; }
    fb.style.color = "#8b949e"; fb.textContent = "Speichert…";
    chrome.runtime.sendMessage(
        { type: "SAVE_LIST_ENTRY", payload: { mediaId: animeId, progress: val } },
        (res) => {
          if (res?.success) {
            setTextWithHint(document.getElementById("al-v-ep"), `${val}/${anime.episodes ?? "?"}`, "✎");
            fb.style.color = "#3fb950"; fb.textContent = "✅ Gespeichert!";
            setTimeout(() => closeAllBarPopups(), 800);
          } else {
            fb.style.color = "#f85149"; fb.textContent = "❌ Fehler";
          }
        }
    );
  };

  // ── Bewertungs-Popup ──
  const popRate = document.getElementById("al-p-rate");
  const srow = document.getElementById("al-srow");
  const ratingInput = document.getElementById("al-i-rate");
  for (let i = 1; i <= 10; i++) {
    const s = document.createElement("span");
    s.className = "al-star";
    s.textContent = "★";
    s.dataset.v = i;
    s.onmouseover = () => hlBarStars(i);
    s.onmouseout = () => hlBarStars(parseInt(ratingInput.value) || 0);
    s.onclick = (e) => {
      e.stopPropagation();
      ratingInput.value = i;
      hlBarStars(i);
    };
    srow.appendChild(s);
  }
  hlBarStars(score10 ? Math.round(score10) : 0);
  ratingInput.oninput = () => hlBarStars(parseInt(ratingInput.value) || 0);

  document.getElementById("al-c-rate").onclick = (e) => {
    e.stopPropagation();
    if (!inList) return;
    closeAllBarPopups();
    popRate.classList.toggle("open");
  };
  document.getElementById("al-s-rate").onclick = (e) => {
    e.stopPropagation();
    const val = parseInt(ratingInput.value);
    const fb = document.getElementById("al-f-rate");
    if (isNaN(val) || val < 1 || val > 10) { fb.style.color = "#f85149"; fb.textContent = "Bitte 1–10 eingeben"; return; }
    fb.style.color = "#8b949e"; fb.textContent = "Speichert…";
    chrome.runtime.sendMessage(
        { type: "RATE_ANIME", payload: { mediaId: animeId, score: val } },
        (res) => {
          if (res?.success) {
            setTextWithHint(document.getElementById("al-v-rate"), val, "✎");
            fb.style.color = "#3fb950"; fb.textContent = "✅ Gespeichert!";
            setTimeout(() => closeAllBarPopups(), 800);
          } else {
            fb.style.color = "#f85149"; fb.textContent = "❌ Fehler";
          }
        }
    );
  };

}

function hlBarStars(count) {
  document.querySelectorAll("#al-srow .al-star").forEach((s, idx) => {
    s.style.color = idx < count ? "#f0b429" : "#30363d";
  });
}

function closeAllBarPopups() {
  document.querySelectorAll("#al-bar .al-drop, #al-bar .al-pop").forEach(el => el.classList.remove("open"));
}

function insertBarIntoPage(bar) {
  // Selektoren für Episode-Seiten (neues Design zuerst)
  const episodeSelectors = [
    "#episode-links",
    ".host-bar",
    ".player-wrap",
    "h1.episode-title",
    "#episode-nav",
    ".episode-section",
  ];

  // Selektoren für Übersichts-/Staffelseiten (neues Design zuerst)
  const overviewSelectors = [
    "#season-nav",
    ".episode-section",
    ".series-details",
    ".series-hero__body",
    ".series-cta",
    ".series-hero",
  ];

  // Alte Selektoren als Fallback (falls AniWorld zwischenzeitlich zurückwechselt)
  const legacySelectors = [
    ".hosterSite", "#streamLinks", ".episodesList", "h2.seasonEpisodeTitle",
    ".hosterSiteDirectNav", ".tabsContainer", ".seriesContentBox", ".series-details",
    ".seasonsList", ".episodes", "#seasonEpisodesList", ".seriesCover",
    ".seriesDescription", ".coverWrapper", "#stream", ".series-container",
  ];

  const allSelectors = [...episodeSelectors, ...overviewSelectors, ...legacySelectors];

  for (const sel of allSelectors) {
    const el = document.querySelector(sel);
    if (el) { el.parentNode.insertBefore(bar, el); return; }
  }
  const bc = document.querySelector(".breadcrumb, nav ol, .breadcrumbs");
  if (bc) { bc.insertAdjacentElement("afterend", bar); return; }
  document.body.insertBefore(bar, document.body.firstChild);
}

// ─────────────────────────────────────────────
// AniList-Daten laden
// ─────────────────────────────────────────────
// ─────────────────────────────────────────────
// AniWorld-Kontext: Episodenzahlen früherer Staffeln, Filmliste
// (AniWorld und AniList teilen Serien oft unterschiedlich auf)
// ─────────────────────────────────────────────
const CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;

async function cacheGet(key) {
  try {
    const o = await chrome.storage.local.get(key);
    const v = o[key];
    if (v && Date.now() - v.ts < CACHE_TTL_MS) return v.data;
  } catch { /* ignorieren */ }
  return null;
}

async function cacheSet(key, data) {
  try { await chrome.storage.local.set({ [key]: { ts: Date.now(), data } }); } catch { /* ignorieren */ }
}

function escapeRegExp(str) { return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

async function fetchText(path) {
  const res = await fetch(`${location.origin}${path}`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// Verschiedene URL-Schemata durchprobieren (neu zuerst, alt als Fallback)
async function fetchTextAny(paths) {
  let lastError = null;
  for (const path of paths) {
    try { return await fetchText(path); } catch (e) { lastError = e; }
  }
  throw lastError || new Error("Seite nicht erreichbar");
}

// Höchste Episodennummer einer AniWorld-Staffel (null = unbekannt)
async function getSeasonEpisodeCount(slug, n) {
  const key = `aw:count:v2:${slug}:${n}`;
  const cached = await cacheGet(key);
  if (cached) return cached;

  const html = await fetchTextAny([
    `/anime/${slug}/staffel-${n}`,
    `/anime/stream/${slug}/staffel-${n}`,
  ]);
  const patterns = [
    new RegExp(`/anime/${escapeRegExp(slug)}/staffel-${n}/episode-(\\d+)`, "g"),
    new RegExp(`/anime/stream/${escapeRegExp(slug)}/staffel-${n}/episode-(\\d+)`, "g"),
  ];
  let max = 0;
  for (const re of patterns) {
    for (const m of html.matchAll(re)) max = Math.max(max, parseInt(m[1], 10));
  }
  if (!max) return null;

  await cacheSet(key, max);
  return max;
}

// Summe der Episoden aller Staffeln vor `season` (null, falls eine Staffel nicht lesbar ist)
async function getPriorEpisodes(slug, season) {
  let sum = 0;
  for (let n = 1; n < season; n++) {
    const c = await getSeasonEpisodeCount(slug, n);
    if (!c) return null;
    sum += c;
  }
  return sum;
}

// Filmliste: { count, titles: { [filmNr]: [Titel…] } }
// Neues Design: /anime/[slug]/staffel-0 (Episodentabelle mit Filmtiteln)
async function getFilmList(slug) {
  const key = `aw:films:v2:${slug}`;
  const cached = await cacheGet(key);
  if (cached) return cached;

  let html;
  try {
    html = await fetchText(`/anime/${slug}/staffel-0`);
  } catch {
    html = await fetchText(`/anime/stream/${slug}/filme`);
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  const titles = {};
  let count = 0;

  const addTitle = (n, values) => {
    const list = values
      .map(v => String(v || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (!list.length) return;
    titles[n] = [...new Set([...(titles[n] || []), ...list])];
  };

  // Neue Episodentabelle (staffel-0)
  doc.querySelectorAll(".episode-row").forEach(row => {
    const links = [...row.querySelectorAll("a[href]")].map(a => a.getAttribute("href") || "").join(" ");
    const hay = `${row.getAttribute("onclick") || ""} ${links}`;
    const m = hay.match(/\/staffel-0\/episode-(\d+)/) || hay.match(/\/filme\/film-(\d+)/);
    if (!m) return;
    const n = parseInt(m[1], 10);
    count = Math.max(count, n);
    const ger = row.querySelector(".episode-title-ger");
    const eng = row.querySelector(".episode-title-eng");
    addTitle(n, [ger?.textContent, ger?.title, eng?.textContent, eng?.title]);
  });

  // Fallback für die alte Filme-Seite
  if (!count) {
    doc.querySelectorAll(`a[href*="/filme/film-"]`).forEach(a => {
      const m = (a.getAttribute("href") || "").match(/\/filme\/film-(\d+)/);
      if (!m) return;
      const n = parseInt(m[1], 10);
      count = Math.max(count, n);
      const parts = [...a.querySelectorAll("strong, span, small, i")]
        .map(e => e.textContent.replace(/\s+/g, " ").trim());
      parts.push(a.textContent.replace(/\s+/g, " ").trim());
      addTitle(n, parts);
    });
  }

  if (!count) return null;
  const data = { count, titles };
  await cacheSet(key, data);
  return data;
}

// Ergänzt `info` um alles, was der Background für die Zuordnung braucht
async function prepareContext(info) {
  try {
    if (info.pageType === "film") {
      const films = await getFilmList(info.slug);
      if (films) {
        info.filmCount = films.count;
        info.filmTitles = films.titles[info.episode] || [];
      }
    } else {
      info.priorEpisodes = info.season > 1 ? await getPriorEpisodes(info.slug, info.season) : 0;
    }
  } catch (e) {
    console.warn("[Tracker] AniWorld-Kontext nicht lesbar:", e?.message || e);
    if (info.pageType !== "film") info.priorEpisodes = null;
  }
}

function fetchAndRenderAll(info) {
  const seq = ++infoRequestSeq;
  resolvedMedia = null;
  lastInfoError = "";
  infoSettled = false;

  const container = document.getElementById("at-info-content");
  if (container) {
    container.textContent = "";
    container.appendChild(mk("div", "color:#6c7086;font-size:12px;text-align:center;width:100%;padding:12px 0;", "Lädt..."));
    container.style.display = "flex";
  }

  prepareContext(info).then(() => {
    if (seq !== infoRequestSeq) return;   // Seite wurde inzwischen gewechselt

    chrome.runtime.sendMessage(
        {
          type: "GET_ANIME_INFO",
          payload: {
            title: info.title, altTitle: info.altTitle, season: info.season,
            episode: info.episode ?? 1, pageType: info.pageType,
            priorEpisodes: info.priorEpisodes,
            filmTitles: info.filmTitles, filmCount: info.filmCount,
          }
        },
        (response) => {
          void chrome.runtime.lastError;
          if (seq !== infoRequestSeq) return;

          const ok = !!(response?.success && response.anime);
          cachedAnimeData = ok ? response.anime : null;
          scoreFormat = response?.scoreFormat || "POINT_10";
          resolvedMedia = ok ? { id: response.anime.id, episode: response.episode } : null;
          if (response && !response.success) lastInfoError = response.error || "";
          else if (response?.success && !response.anime) lastInfoError = response.reason || "";

          infoSettled = true;
          renderBadgeAnimeInfo(cachedAnimeData);
          tryInjectBar(info, cachedAnimeData, 20);
        }
    );
  });
}

function tryInjectBar(info, anime, retries) {
  if (info !== currentAnimeInfo) return;   // veralteter Retry nach Seitenwechsel
  const episodeFound = [
    "#episode-links", ".host-bar", ".player-wrap", "h1.episode-title",
    "#episode-nav", ".episode-section", ".hosterSite", "#streamLinks",
    ".episodesList", "h2.seasonEpisodeTitle", ".hosterSiteDirectNav", ".tabsContainer",
  ].some(sel => document.querySelector(sel));
  const overviewFound = [
    "#season-nav", ".episode-section", ".series-details", ".series-hero__body",
    ".series-cta", ".series-hero__title", ".seriesContentBox", ".seasonsList",
    ".episodes", "#seasonEpisodesList", ".seriesCover", ".seriesDescription", ".coverWrapper",
  ].some(sel => document.querySelector(sel));

  if (episodeFound || overviewFound || retries <= 0) {
    injectAniListBar(info, anime);
  } else {
    setTimeout(() => tryInjectBar(info, anime, retries - 1), 400);
  }
}

// ─────────────────────────────────────────────
// Übersichtsseite: nur Leiste, kein Badge/Tracking
// ─────────────────────────────────────────────
function startOverviewMode(info) {
  clearInterval(countdownInterval);
  isTrackingCompleted = false;
  isPaused = false;
  currentAnimeInfo = info;
  cachedAnimeData = null;

  // Badge verstecken – auf Übersichtsseiten nicht nötig
  const badge = document.getElementById("anilist-tracker-container");
  if (badge) badge.style.display = "none";

  fetchAndRenderAll(info);
}

// ─────────────────────────────────────────────
// Rating (Badge)
// ─────────────────────────────────────────────
function showRatingView() {
  getOrCreateBadge();
  document.getElementById("at-main-view").style.display = "none";
  document.getElementById("at-rating-view").style.display = "block";
  document.getElementById("at-info-view").style.display = "none";
  const starsContainer = document.getElementById("at-stars");
  starsContainer.innerHTML = "";
  for (let i = 1; i <= 10; i++) {
    const star = document.createElement("span");
    star.innerHTML = "★";
    star.style.cssText = `cursor:pointer;font-size:18px;color:#45475a;transition:color 0.2s;`;
    star.onmouseover = () => hlBadgeStars(i);
    star.onmouseout = () => hlBadgeStars(0);
    star.onclick = () => submitBadgeRating(i);
    starsContainer.appendChild(star);
  }
}

function hlBadgeStars(count) {
  document.querySelectorAll("#at-stars span").forEach((s, idx) => {
    s.style.color = idx < count ? "#f9e2af" : "#45475a";
  });
}

function hideRatingView() {
  document.getElementById("at-main-view").style.display = "block";
  document.getElementById("at-rating-view").style.display = "none";
}

function submitBadgeRating(score) {
  const statusText = document.getElementById("at-status-text");
  hideRatingView();
  statusText.textContent = `⭐ Sende ${score}/10 an AniList...`;
  chrome.runtime.sendMessage(
      { type: "RATE_ANIME", payload: { ...currentAnimeInfo, mediaId: resolvedMedia?.id, score } },
      (response) => {
        if (response?.success) {
          statusText.textContent = `✅ Bewertung gespeichert!`;
          statusText.style.color = "#3fb950";
          const vr = document.getElementById("al-v-rate");
          if (vr) setTextWithHint(vr, score, "✎");
        } else {
          statusText.textContent = `❌ Fehler beim Bewerten`;
          statusText.style.color = "#f85149";
        }
        setTimeout(() => { statusText.textContent = ""; statusText.style.color = "#9399b2"; }, 3000);
      }
  );
}

// ─────────────────────────────────────────────
// Badge UI-Updates
// ─────────────────────────────────────────────
function updateBadgeUI(info, statusText, color, hideTime = false) {
  getOrCreateBadge();
  document.getElementById("at-title").textContent =
      `${info.title} ${info.pageType === "film" ? "Film " + info.episode : "E" + info.episode}`;
  const statusEl = document.getElementById("at-status-text");
  if (statusText) { statusEl.textContent = statusText; statusEl.style.color = "#9399b2"; }
  document.getElementById("at-progress").style.backgroundColor = color || "#89b4fa";
  const timeEl = document.getElementById("at-time");
  const pauseBtn = document.getElementById("at-pause-btn");
  timeEl.style.display = hideTime ? "none" : "block";
  if (pauseBtn) pauseBtn.style.display = hideTime ? "none" : "block";
}

function updateProgress(secondsLeft) {
  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  document.getElementById("at-time").textContent =
      `${String(mins).padStart(2,"0")}:${String(secs).padStart(2,"0")}`;
  document.getElementById("at-progress").style.width =
      `${((THRESHOLD_SEC - secondsLeft) / THRESHOLD_SEC) * 100}%`;
}

// ─────────────────────────────────────────────
// Tracking (nur auf Episode-Seiten)
// ─────────────────────────────────────────────
function startTracking(info) {
  clearInterval(countdownInterval);
  timeRemaining = THRESHOLD_SEC;
  isTrackingCompleted = false;
  isPaused = false;
  currentAnimeInfo = info;
  cachedAnimeData = null;

  const badge = getOrCreateBadge();
  badge.style.display = "block";
  const pauseBtn = document.getElementById("at-pause-btn");
  if (pauseBtn) { pauseBtn.textContent = "⏸"; pauseBtn.style.color = "#cdd6f4"; }

  updateBadgeUI(info, "Wird getrackt...", null, false);
  updateProgress(timeRemaining);
  fetchAndRenderAll(info);

  countdownInterval = setInterval(() => {
    if (isPaused) return;
    timeRemaining--;
    if (timeRemaining > 0) {
      updateProgress(timeRemaining);
    } else {
      clearInterval(countdownInterval);
      isTrackingCompleted = true;
      document.getElementById("at-progress").style.width = "100%";
      updateBadgeUI(info, "📡 Speichere auf AniList...", "#f9e2af", true);

      chrome.runtime.sendMessage(
          { type: "TRACK_EPISODE", payload: { ...info, mediaId: resolvedMedia?.id, resolvedEpisode: resolvedMedia?.episode } },
          (response) => {
            if (response?.success) {
              let msg = info.pageType === "film" ? "✅ Film gespeichert!" : `✅ Episode ${info.episode} gespeichert!`;
              if (response.isCompleted) {
                msg = info.pageType === "film" ? "🏁 Film gesehen! Bitte bewerten:" : "🏁 Finale erreicht! Bitte bewerten:";
                showRatingView();
              }
              updateBadgeUI(info, msg, "#3fb950", true);
              const epEl = document.getElementById("al-v-ep");
              if (epEl && cachedAnimeData) {
                setTextWithHint(epEl, `${Number(response.progress ?? info.episode)}/${Number(cachedAnimeData.episodes) || "?"}`, "✎");
              }
            } else {
              updateBadgeUI(info, `❌ ${response?.error || "Fehler"}`, "#f85149", true);
            }
          }
      );
    }
  }, 1000);
}

// ─────────────────────────────────────────────
// Hilfsfunktionen & Init
// ─────────────────────────────────────────────
// AniList-Score im Nutzerformat → Anzeige auf 1–10-Skala
function toScore10(score, format) {
  const n = Number(score);
  if (!n) return null;
  let v;
  switch (format) {
    case "POINT_100": v = n / 10; break;
    case "POINT_5":   v = n * 2; break;
    case "POINT_3":   v = [0, 2, 5, 9][n] ?? n; break;
    default:          v = n;
  }
  return Math.round(v * 10) / 10;
}

function capitalize(str) { return str.charAt(0).toUpperCase() + str.slice(1); }

function init() {
  // Klick außerhalb schließt alle Popups (einmalig registrieren)
  document.addEventListener("click", closeAllBarPopups);

  urlCheckInterval = setInterval(() => {
    if (window.location.href === currentUrl) {
      // Das neue AniWorld-Design rendert Teile der Seite per JS neu.
      // Falls die Leiste dabei entfernt wurde, setzen wir sie wieder ein.
      if (currentAnimeInfo && infoSettled && !document.getElementById("al-bar")) {
        injectAniListBar(currentAnimeInfo, cachedAnimeData);
      }
      return;
    }

    currentUrl = window.location.href;

    // 1. Episodenseite hat Vorrang
    const episodeInfo = parseAniWorldURL(currentUrl) || parseAniWorldFilmURL(currentUrl);
    if (episodeInfo) {
      startTracking(episodeInfo);
      return;
    }

    // 2. Übersichts- oder Staffelseite
    const overviewInfo = parseAniWorldOverviewURL(currentUrl);
    if (overviewInfo) {
      startOverviewMode(overviewInfo);
      return;
    }

    // 3. Andere Seite → alles ausblenden
    clearInterval(countdownInterval);
    currentAnimeInfo = null;
    infoSettled = false;
    const badge = document.getElementById("anilist-tracker-container");
    if (badge) badge.style.display = "none";
    const bar = document.getElementById("al-bar");
    if (bar) bar.remove();
  }, 1000);
}

init();