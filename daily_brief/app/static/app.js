/* ==========================================================================
   Daily Brief - Material You Frontend Application
   Supports Home Assistant Ingress (relative URLs), ID3 Chapters, Full/Item
   Seekbar Modes, Dark/Light Theme, and Google Drive Settings.
   ========================================================================== */

(() => {
  "use strict";

  const RETENTION_OPTIONS = ["1", "5", "10", "30", "60", "120", "365", "All"];

  // ── Application State ────────────────────────────────────────────────────

  const state = {
    briefings: [],          // [{date, day_of_week, location, duration_seconds, item_count, has_mp3}]
    todaySystemDate: "",
    sidebarMode: "dates",   // "dates" | "items"
    selectedDate: null,     // "YYYY-MM-DD"
    currentBriefing: null,  // full briefing object from /api/briefings/{date}

    // Detail view state
    // { type: "today" | "item" | "filter" | "taxonomy" | "taxonomy_items" | "settings" | "empty", ... }
    view: { type: "empty" },
    mobilePane: "sidebar",  // "sidebar" | "detail"
    transcriptOpen: {},     // { [itemId]: boolean }

    taxonomy: {
      categories: [],
      tags: [],
      tab: "category",      // "category" | "tag"
      sort: "recent",       // "recent" | "oldest" | "alpha_asc" | "alpha_desc"
      search: "",
      selectedKind: null,   // "category" | "tag"
      selectedValue: null,
      items: [],
      itemsSort: "recent",
      itemsSearch: "",
    },

    cast: {
      activeEntityId: null,
      activeName: "",
      devices: [],
      haAvailable: false,
    },

    settings: null,
    oauthAuthUrl: "",

    // Audio player state
    player: {
      date: null,
      briefing: null,       // snapshot of briefing currently loaded in audio element
      mode: "full",         // "full" (from Today) | "item" (from an Item)
      activeItemIndex: -1,  // index into briefing.items when in item mode (or tracked in full mode)
      expanded: false,
      isScrubbing: false,
    },
  };

  // ── DOM References ───────────────────────────────────────────────────────

  const el = {
    workspace: document.getElementById("workspace"),
    sidebarContent: document.getElementById("sidebarContent"),
    detailContent: document.getElementById("detailContent"),
    themeToggleBtn: document.getElementById("themeToggleBtn"),
    themeToggleIcon: document.getElementById("themeToggleIcon"),
    castBtn: document.getElementById("castBtn"),
    castModal: document.getElementById("castModal"),
    castModalCloseBtn: document.getElementById("castModalCloseBtn"),
    castModalBody: document.getElementById("castModalBody"),
    toast: document.getElementById("toast"),

    audioPlayer: document.getElementById("audioPlayer"),
    audio: document.getElementById("audioEl"),
    playerMarqueeViewport: document.getElementById("playerMarqueeViewport"),
    playerMarqueeTrack: document.getElementById("playerMarqueeTrack"),
    playerTitleText: document.getElementById("playerTitleText"),
    playerModeBadge: document.getElementById("playerModeBadge"),
    playerPlayBtn: document.getElementById("playerPlayBtn"),
    playerPlayIcon: document.getElementById("playerPlayIcon"),
    seekbarTrack: document.getElementById("seekbarTrack"),
    seekbarBuffer: document.getElementById("seekbarBuffer"),
    seekbarProgress: document.getElementById("seekbarProgress"),
    seekbarChapters: document.getElementById("seekbarChapters"),
    seekbarThumb: document.getElementById("seekbarThumb"),
    playerCurrentTime: document.getElementById("playerCurrentTime"),
    playerChapterLabel: document.getElementById("playerChapterLabel"),
    playerDurationTime: document.getElementById("playerDurationTime"),
    playerExpandBtn: document.getElementById("playerExpandBtn"),
    playerExpandedRow: document.getElementById("playerExpandedRow"),
    prevChapterBtn: document.getElementById("prevChapterBtn"),
    skipBackBtn: document.getElementById("skipBackBtn"),
    skipFwdBtn: document.getElementById("skipFwdBtn"),
    nextChapterBtn: document.getElementById("nextChapterBtn"),
  };

  // ── Utilities ────────────────────────────────────────────────────────────

  function formatLongDate(isoDate) {
    if (!isoDate) return "";
    const parts = isoDate.split("-").map(Number);
    if (parts.length !== 3) return isoDate;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  }

  function formatMmSs(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "00:00";
    const s = Math.floor(totalSeconds);
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function formatDurationFromMs(startMs, endMs) {
    const diffSec = Math.max(0, (Number(endMs || 0) - Number(startMs || 0)) / 1000);
    return formatMmSs(diffSec);
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function showToast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 3200);
  }

  async function apiFetch(path, options = {}) {
    const resp = await fetch(`./api${path}`, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data;
  }

  // ── Theme & Home Assistant Accent Color Integration ──────────────────────

  function applyHomeAssistantAccent() {
    try {
      if (window.parent && window.parent !== window) {
        const parentStyle = window.parent.getComputedStyle(window.parent.document.documentElement);
        const accent =
          parentStyle.getPropertyValue("--accent-color").trim() ||
          parentStyle.getPropertyValue("--primary-color").trim();
        if (accent) {
          document.documentElement.style.setProperty("--ha-accent", accent);
        }
      }
    } catch (_) {
      // Cross-origin or standalone mode: keep default HA blue (#03a9f4)
    }
  }

  const SUN_SVG =
    '<svg class="icon-svg" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">' +
    '<path d="M6.76 4.84l-1.8-1.79-1.41 1.41 1.79 1.79 1.42-1.41zM4 10.5H1v2h3v-2zm9-9.95h-2V3.5h2V.55zm7.45 3.91l-1.41-1.41-1.79 1.79 1.41 1.41 1.79-1.79zm-3.21 13.7l1.79 1.8 1.41-1.41-1.8-1.79-1.4 1.4zM20 10.5v2h3v-2h-3zm-8-5c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6-2.69-6-6-6zm-1 16.95h2V19.5h-2v2.95zm-7.45-3.91l1.41 1.41 1.79-1.8-1.41-1.41-1.79 1.8z"/>' +
    "</svg>";

  const MOON_SVG =
    '<svg class="icon-svg" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">' +
    '<path d="M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 0 1-4.4 2.26 5.403 5.403 0 0 1-3.14-9.8c-.44-.06-.9-.1-1.36-.1z"/>' +
    "</svg>";

  function setTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("daily_brief_theme", t);
    el.themeToggleIcon.innerHTML = t === "dark" ? SUN_SVG : MOON_SVG;
    el.themeToggleBtn.title = t === "dark" ? "Switch to light mode" : "Switch to dark mode";
  }

  function initTheme() {
    applyHomeAssistantAccent();
    const saved = localStorage.getItem("daily_brief_theme") || "dark";
    setTheme(saved);
  }

  // ── Data Loading ─────────────────────────────────────────────────────────

  async function loadBriefingsList() {
    const data = await apiFetch("/briefings");
    state.briefings = data.briefings || [];
    state.todaySystemDate = data.today || "";
  }

  async function loadBriefing(dateStr) {
    const data = await apiFetch(`/briefings/${encodeURIComponent(dateStr)}`);
    state.selectedDate = dateStr;
    state.currentBriefing = data;
    // Also refresh player briefing metadata if same date
    if (state.player.date === dateStr) {
      state.player.briefing = data;
      renderSeekbarChapters();
    }
    return data;
  }

  async function loadSettings() {
    state.settings = await apiFetch("/settings");
    return state.settings;
  }

  function getTodayTargetDate() {
    if (!state.briefings.length) return null;
    const exact = state.briefings.find((b) => b.date === state.todaySystemDate);
    return exact ? exact.date : state.briefings[0].date;
  }

  // ── Navigation Actions ───────────────────────────────────────────────────

  function updateMobilePaneClass() {
    el.workspace.classList.toggle("mobile-show-sidebar", state.mobilePane === "sidebar");
    el.workspace.classList.toggle("mobile-show-detail", state.mobilePane === "detail");
  }

  async function openDate(dateStr, showTodayOnDesktop = true) {
    try {
      await loadBriefing(dateStr);
      state.sidebarMode = "items";
      if (showTodayOnDesktop) {
        state.view = { type: "today" };
      }
      // On mobile, selecting a date shows the items list first
      state.mobilePane = "sidebar";
      renderAll();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function openTodayShortcut() {
    const target = getTodayTargetDate();
    if (!target) {
      state.view = { type: "empty" };
      state.mobilePane = "detail";
      renderAll();
      return;
    }
    await openDate(target, true);
  }

  function openTodayOverview() {
    if (!state.currentBriefing) return;
    state.view = { type: "today" };
    state.mobilePane = "detail";
    renderAll();
  }

  function openItem(itemId) {
    state.view = { type: "item", itemId };
    state.mobilePane = "detail";
    renderAll();
  }

  function openFilterView(filterKind, filterValue) {
    const returnView = { ...state.view };
    state.view = {
      type: "filter",
      filterKind,   // "category" | "tag"
      filterValue,
      returnView,
    };
    state.mobilePane = "detail";
    renderAll();
  }

  async function openSettings() {
    try {
      await loadSettings();
      state.view = { type: "settings" };
      state.mobilePane = "detail";
      renderAll();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function openTaxonomyPage(tab = state.taxonomy.tab || "category") {
    try {
      const data = await apiFetch("/taxonomy");
      state.taxonomy.categories = data.categories || [];
      state.taxonomy.tags = data.tags || [];
      state.taxonomy.tab = tab;
      state.view = { type: "taxonomy" };
      state.mobilePane = "detail";
      renderAll();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function openTaxonomyItems(kind, value) {
    try {
      const data = await apiFetch(
        `/taxonomy/items?kind=${encodeURIComponent(kind)}&value=${encodeURIComponent(value)}`
      );
      state.taxonomy.selectedKind = kind;
      state.taxonomy.selectedValue = value;
      state.taxonomy.items = data.items || [];
      state.taxonomy.itemsSort = "recent";
      state.taxonomy.itemsSearch = "";
      state.view = { type: "taxonomy_items", kind, value };
      state.mobilePane = "detail";
      renderAll();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function openDateAndItem(dateStr, itemId) {
    try {
      await loadBriefing(dateStr);
      state.sidebarMode = "items";
      state.view = { type: "item", itemId };
      state.mobilePane = "detail";
      renderAll();
    } catch (err) {
      showToast(err.message);
    }
  }

  function goBackToDates() {
    state.sidebarMode = "dates";
    state.mobilePane = "sidebar";
    renderAll();
  }

  function goBackMobileToSidebar() {
    state.mobilePane = "sidebar";
    renderAll();
  }

  // ── Rendering: Sidebar ───────────────────────────────────────────────────

  function renderSidebar() {
    const container = el.sidebarContent;
    container.innerHTML = "";

    if (state.sidebarMode === "dates") {
      // 1st option: Today
      const todayDate = getTodayTargetDate();
      const todayBtn = document.createElement("button");
      todayBtn.type = "button";
      todayBtn.className = "nav-row nav-action" + (state.view.type === "today" && state.selectedDate === todayDate ? " active" : "");
      todayBtn.innerHTML = `
        <span class="nav-row-icon">☀</span>
        <span class="nav-row-text">Today</span>
      `;
      todayBtn.addEventListener("click", openTodayShortcut);
      container.appendChild(todayBtn);

      // 2nd option: Category & Tags
      const taxBtn = document.createElement("button");
      taxBtn.type = "button";
      const isTaxActive = state.view.type === "taxonomy" || state.view.type === "taxonomy_items";
      taxBtn.className = "nav-row nav-action" + (isTaxActive ? " active" : "");
      taxBtn.innerHTML = `
        <span class="nav-row-icon">🏷</span>
        <span class="nav-row-text">Category &amp; Tags</span>
      `;
      taxBtn.addEventListener("click", () => openTaxonomyPage(state.taxonomy.tab));
      container.appendChild(taxBtn);

      // 3rd option: ⚙ Settings
      const settingsBtn = document.createElement("button");
      settingsBtn.type = "button";
      settingsBtn.className = "nav-row nav-action" + (state.view.type === "settings" ? " active" : "");
      settingsBtn.innerHTML = `
        <span class="nav-row-icon">⚙</span>
        <span class="nav-row-text">Settings</span>
      `;
      settingsBtn.addEventListener("click", openSettings);
      container.appendChild(settingsBtn);

      const div = document.createElement("div");
      div.className = "nav-divider";
      container.appendChild(div);

      if (!state.briefings.length) {
        const empty = document.createElement("div");
        empty.className = "nav-section-header";
        empty.textContent = "No briefings yet";
        container.appendChild(empty);
        return;
      }

      // Remaining options: formatted dates newest -> oldest
      for (const b of state.briefings) {
        const btn = document.createElement("button");
        btn.type = "button";
        const isActive =
          state.selectedDate === b.date &&
          state.view.type !== "settings" &&
          state.view.type !== "taxonomy" &&
          state.view.type !== "taxonomy_items";
        btn.className = "nav-row" + (isActive ? " active" : "");
        btn.innerHTML = `
          <span class="nav-row-text">${escapeHtml(formatLongDate(b.date))}</span>
          <span class="nav-row-meta">${b.has_mp3 ? "♪" : ""}</span>
        `;
        btn.addEventListener("click", () => openDate(b.date, true));
        container.appendChild(btn);
      }
      return;
    }

    // Sidebar Mode: "items" (for selected date)
    // 1st option: ‹ Back
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "nav-row nav-action";
    backBtn.innerHTML = `
      <span class="nav-row-icon">‹</span>
      <span class="nav-row-text">Back</span>
    `;
    backBtn.addEventListener("click", goBackToDates);
    container.appendChild(backBtn);

    // 2nd option: ☀ Today
    const dayBtn = document.createElement("button");
    dayBtn.type = "button";
    dayBtn.className = "nav-row nav-action" + (state.view.type === "today" ? " active" : "");
    dayBtn.innerHTML = `
      <span class="nav-row-icon">☀</span>
      <span class="nav-row-text">Today</span>
    `;
    dayBtn.addEventListener("click", openTodayOverview);
    container.appendChild(dayBtn);

    const div = document.createElement("div");
    div.className = "nav-divider";
    container.appendChild(div);

    const briefing = state.currentBriefing;
    if (!briefing || !briefing.items || !briefing.items.length) {
      const empty = document.createElement("div");
      empty.className = "nav-section-header";
      empty.textContent = "No items for this date";
      container.appendChild(empty);
      return;
    }

    const playingSameDate = state.player.date === briefing.date && !el.audio.paused;

    briefing.items.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = state.view.type === "item" && state.view.itemId === item.id;
      const isPlayingThis = playingSameDate && state.player.activeItemIndex === idx;
      btn.className = "nav-row" + (isSelected ? " active" : "");
      btn.innerHTML = `
        ${isPlayingThis ? '<span class="playing-dot" aria-label="Playing"></span>' : ""}
        <span class="nav-row-text">${escapeHtml(item.name)}</span>
      `;
      btn.addEventListener("click", () => openItem(item.id));
      container.appendChild(btn);
    });
  }

  // ── Rendering: Detail Pane ───────────────────────────────────────────────

  function renderDetail() {
    const container = el.detailContent;
    container.innerHTML = "";

    if (state.view.type === "today" && state.currentBriefing) {
      renderTodayView(container, state.currentBriefing);
    } else if (state.view.type === "item" && state.currentBriefing) {
      const item = state.currentBriefing.items.find((i) => i.id === state.view.itemId);
      if (item) {
        renderItemView(container, state.currentBriefing, item);
      } else {
        renderTodayView(container, state.currentBriefing);
      }
    } else if (state.view.type === "filter" && state.currentBriefing) {
      renderFilterView(container, state.currentBriefing, state.view.filterKind, state.view.filterValue);
    } else if (state.view.type === "taxonomy") {
      renderTaxonomyView(container);
    } else if (state.view.type === "taxonomy_items") {
      renderTaxonomyItemsView(container);
    } else if (state.view.type === "settings") {
      renderSettingsView(container);
    } else {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">☀</div>
          <h2 class="page-title">Welcome to Daily Brief</h2>
          <p class="page-subtitle">Select a date from the list or configure Google Drive in Settings to sync your briefings.</p>
          <button id="emptySettingsBtn" class="btn-primary" type="button">⚙ Open Settings</button>
        </div>
      `;
      container.querySelector("#emptySettingsBtn")?.addEventListener("click", openSettings);
    }
  }

  function createMobileBackButton(label = "‹ Back", onClick = goBackMobileToSidebar) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mobile-back-btn";
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function renderTodayView(container, briefing) {
    container.appendChild(createMobileBackButton("‹ Back"));

    const header = document.createElement("div");
    header.className = "page-header";
    const subtitleParts = [briefing.day_of_week, briefing.location].filter(Boolean);
    header.innerHTML = `
      <h1 class="page-title">${escapeHtml(formatLongDate(briefing.date))}</h1>
      ${subtitleParts.length ? `<p class="page-subtitle">${escapeHtml(subtitleParts.join(" • "))}</p>` : ""}
    `;
    container.appendChild(header);

    // Large Play ► / Pause ❚❚ OR Download button
    const isThisPlaying =
      state.player.date === briefing.date &&
      state.player.mode === "full" &&
      !el.audio.paused;

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "btn-primary-lg btn-play-toggle";
    if (briefing.has_mp3) {
      actionBtn.textContent = isThisPlaying ? "Pause ❚❚" : "Play ▶\uFE0E";
      actionBtn.addEventListener("click", () => togglePlayFullBriefing(briefing));
    } else {
      actionBtn.textContent = "Download";
      actionBtn.addEventListener("click", async () => {
        actionBtn.disabled = true;
        actionBtn.textContent = "Downloading...";
        try {
          await apiFetch(`/briefings/${encodeURIComponent(briefing.date)}/download-mp3`, {
            method: "POST",
          });
          showToast("MP3 downloaded!");
          await loadBriefingsList();
          await loadBriefing(briefing.date);
          renderAll();
        } catch (err) {
          showToast(err.message);
          actionBtn.disabled = false;
          actionBtn.textContent = "Download";
        }
      });
    }
    container.appendChild(actionBtn);

    // Weather: today_forecast then week_outlook
    const w = briefing.weather || {};
    if (w.today_forecast || w.week_outlook) {
      const weatherCard = document.createElement("section");
      weatherCard.className = "card";
      weatherCard.innerHTML = `
        <h2 class="card-title">Weather</h2>
        <div class="weather-block">
          ${
            w.today_forecast
              ? `<div class="weather-row">
                   <span class="weather-label">Today's Forecast</span>
                   <p class="weather-text">${escapeHtml(w.today_forecast)}</p>
                 </div>`
              : ""
          }
          ${
            w.week_outlook
              ? `<div class="weather-row">
                   <span class="weather-label">Week Outlook</span>
                   <p class="weather-text">${escapeHtml(w.week_outlook)}</p>
                 </div>`
              : ""
          }
        </div>
      `;
      container.appendChild(weatherCard);
    }

    // Calendar Events
    const events = briefing.calendar_events || [];
    const calCard = document.createElement("section");
    calCard.className = "card";
    calCard.innerHTML = `<h2 class="card-title">Calendar Events</h2>`;
    if (events.length) {
      const list = document.createElement("div");
      list.className = "calendar-list";
      for (const ev of events) {
        const row = document.createElement("div");
        row.className = "calendar-item";
        const timeStr = [ev.start_time, ev.end_time].filter(Boolean).join(" – ");
        row.innerHTML = `
          <span class="calendar-time">${escapeHtml(timeStr)}</span>
          <span class="calendar-title">${escapeHtml(ev.title)}</span>
        `;
        list.appendChild(row);
      }
      calCard.appendChild(list);
    } else {
      const none = document.createElement("p");
      none.className = "page-subtitle";
      none.textContent = "No calendar events scheduled.";
      calCard.appendChild(none);
    }
    container.appendChild(calCard);

    // Categories pills
    const categories = briefing.categories || [];
    if (categories.length) {
      const catCard = document.createElement("section");
      catCard.className = "card";
      catCard.innerHTML = `<h2 class="card-title">Categories</h2>`;
      const wrap = document.createElement("div");
      wrap.className = "pill-wrap";
      for (const cat of categories) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "pill pill-category";
        pill.textContent = cat;
        pill.addEventListener("click", () => openFilterView("category", cat));
        wrap.appendChild(pill);
      }
      catCard.appendChild(wrap);
      container.appendChild(catCard);
    }

    // Tags pills
    const tags = briefing.tags || [];
    if (tags.length) {
      const tagCard = document.createElement("section");
      tagCard.className = "card";
      tagCard.innerHTML = `<h2 class="card-title">Tags</h2>`;
      const wrap = document.createElement("div");
      wrap.className = "pill-wrap";
      for (const tag of tags) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "pill pill-tag";
        pill.textContent = `#${tag}`;
        pill.addEventListener("click", () => openFilterView("tag", tag));
        wrap.appendChild(pill);
      }
      tagCard.appendChild(wrap);
      container.appendChild(tagCard);
    }
  }

  function renderItemView(container, briefing, item) {
    container.appendChild(createMobileBackButton("‹ Back"));

    // Item Name
    const header = document.createElement("div");
    header.className = "page-header";
    header.innerHTML = `<h1 class="page-title">${escapeHtml(item.name)}</h1>`;
    container.appendChild(header);

    // Play ► (or Pause ❚❚) + Duration: mm:ss
    const itemIndex = briefing.items.findIndex((i) => i.id === item.id);
    const isPlayingThisItem =
      state.player.date === briefing.date &&
      state.player.activeItemIndex === itemIndex &&
      !el.audio.paused;

    const actionRow = document.createElement("div");
    actionRow.className = "item-action-row";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn-primary btn-play-toggle";
    if (briefing.has_mp3) {
      playBtn.textContent = isPlayingThisItem ? "Pause ❚❚" : "Play ▶\uFE0E";
      playBtn.addEventListener("click", () => togglePlayItem(briefing, itemIndex));
    } else {
      playBtn.textContent = "Download MP3";
      playBtn.addEventListener("click", async () => {
        playBtn.disabled = true;
        playBtn.textContent = "Downloading...";
        try {
          await apiFetch(`/briefings/${encodeURIComponent(briefing.date)}/download-mp3`, {
            method: "POST",
          });
          showToast("MP3 downloaded!");
          await loadBriefingsList();
          await loadBriefing(briefing.date);
          renderAll();
        } catch (err) {
          showToast(err.message);
          playBtn.disabled = false;
          playBtn.textContent = "Download MP3";
        }
      });
    }
    actionRow.appendChild(playBtn);

    const durBadge = document.createElement("span");
    durBadge.className = "duration-badge";
    durBadge.textContent = `Duration: ${formatDurationFromMs(item.start_ms, item.end_ms)}`;
    actionRow.appendChild(durBadge);
    container.appendChild(actionRow);

    // Horizontally scrolling Category pill row
    if (item.category) {
      const catScroll = document.createElement("div");
      catScroll.className = "pill-scroll";
      const catPill = document.createElement("button");
      catPill.type = "button";
      catPill.className = "pill pill-category";
      catPill.textContent = item.category;
      catPill.addEventListener("click", () => openFilterView("category", item.category));
      catScroll.appendChild(catPill);
      container.appendChild(catScroll);
    }

    // Horizontally scrolling Tags pill row
    if (item.tags && item.tags.length) {
      const tagScroll = document.createElement("div");
      tagScroll.className = "pill-scroll";
      for (const tag of item.tags) {
        const tagPill = document.createElement("button");
        tagPill.type = "button";
        tagPill.className = "pill pill-tag";
        tagPill.textContent = `#${tag}`;
        tagPill.addEventListener("click", () => openFilterView("tag", tag));
        tagScroll.appendChild(tagPill);
      }
      container.appendChild(tagScroll);
    }

    // Summary
    const summaryCard = document.createElement("section");
    summaryCard.className = "card";
    summaryCard.innerHTML = `
      <h2 class="card-title">Summary</h2>
      <p class="summary-text">${escapeHtml(item.summary)}</p>
    `;
    container.appendChild(summaryCard);

    // Sources
    if (item.sources && item.sources.length) {
      const srcCard = document.createElement("section");
      srcCard.className = "card";
      srcCard.innerHTML = `<h2 class="card-title">Sources</h2>`;
      const ul = document.createElement("ul");
      ul.className = "sources-list";
      for (const url of item.sources) {
        const li = document.createElement("li");
        let label = url;
        try {
          const parsed = new URL(url);
          label = `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname}`;
        } catch (_) {
          // keep raw url
        }
        li.innerHTML = `
          <a class="source-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
            <span aria-hidden="true">↗</span>
            <span>${escapeHtml(label)}</span>
          </a>
        `;
        ul.appendChild(li);
      }
      srcCard.appendChild(ul);
      container.appendChild(srcCard);
    }

    // Show / Hide Transcript
    if (item.transcript) {
      const transCard = document.createElement("section");
      transCard.className = "card";
      const isOpen = !!state.transcriptOpen[item.id];

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "btn-tonal";
      toggleBtn.style.alignSelf = "flex-start";
      toggleBtn.textContent = isOpen ? "Hide Transcript" : "Show Transcript";

      const box = document.createElement("div");
      box.className = "transcript-box";
      box.textContent = item.transcript;
      box.hidden = !isOpen;

      toggleBtn.addEventListener("click", () => {
        const next = !state.transcriptOpen[item.id];
        state.transcriptOpen[item.id] = next;
        box.hidden = !next;
        toggleBtn.textContent = next ? "Hide Transcript" : "Show Transcript";
      });

      transCard.appendChild(toggleBtn);
      transCard.appendChild(box);
      container.appendChild(transCard);
    }
  }

  function renderFilterView(container, briefing, kind, value) {
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "inline-back-btn";
    backBtn.textContent = "‹ Back";
    backBtn.addEventListener("click", () => {
      if (state.view.returnView && state.view.returnView.type !== "filter") {
        state.view = state.view.returnView;
      } else {
        state.view = { type: "today" };
      }
      renderAll();
    });
    container.appendChild(backBtn);

    const matching = briefing.items.filter((item) =>
      kind === "category"
        ? item.category === value
        : Array.isArray(item.tags) && item.tags.includes(value)
    );

    const header = document.createElement("div");
    header.className = "page-header";
    const kindLabel = kind === "category" ? "Category" : "Tag";
    const displayVal = kind === "tag" ? `#${value}` : value;
    header.innerHTML = `
      <h1 class="page-title">${escapeHtml(displayVal)}</h1>
      <p class="page-subtitle">${kindLabel} • ${escapeHtml(formatLongDate(briefing.date))} • ${matching.length} item${matching.length === 1 ? "" : "s"}</p>
    `;
    container.appendChild(header);

    for (const item of matching) {
      const card = document.createElement("article");
      card.className = "filter-item-card";
      const itemIdx = briefing.items.findIndex((i) => i.id === item.id);

      card.innerHTML = `
        <div class="filter-item-header">
          <h3 class="filter-item-title">${escapeHtml(item.name)}</h3>
          <span class="nav-row-meta">${formatDurationFromMs(item.start_ms, item.end_ms)}</span>
        </div>
        <p class="filter-item-summary">${escapeHtml(item.summary)}</p>
      `;

      card.addEventListener("click", () => openItem(item.id));

      if (briefing.has_mp3) {
        const playMini = document.createElement("button");
        playMini.type = "button";
        playMini.className = "btn-tonal";
        playMini.style.alignSelf = "flex-start";
        playMini.textContent = "Play ▶\uFE0E";
        playMini.addEventListener("click", (e) => {
          e.stopPropagation();
          togglePlayItem(briefing, itemIdx);
        });
        card.appendChild(playMini);
      }

      container.appendChild(card);
    }
  }

  function sortTaxonomyEntries(entries, sortMode) {
    const copy = [...entries];
    if (sortMode === "alpha_asc") {
      copy.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    } else if (sortMode === "alpha_desc") {
      copy.sort((a, b) => b.name.localeCompare(a.name, undefined, { sensitivity: "base" }));
    } else if (sortMode === "oldest") {
      copy.sort(
        (a, b) =>
          (a.last_date || "").localeCompare(b.last_date || "") ||
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      );
    } else {
      // "recent" (default)
      copy.sort(
        (a, b) =>
          (b.last_date || "").localeCompare(a.last_date || "") ||
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      );
    }
    return copy;
  }

  function sortTaxonomyItems(items, sortMode) {
    const copy = [...items];
    if (sortMode === "alpha_asc") {
      copy.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    } else if (sortMode === "alpha_desc") {
      copy.sort((a, b) => b.name.localeCompare(a.name, undefined, { sensitivity: "base" }));
    } else if (sortMode === "oldest") {
      copy.sort(
        (a, b) =>
          (a.briefing_date || "").localeCompare(b.briefing_date || "") ||
          (a.position ?? 0) - (b.position ?? 0)
      );
    } else {
      // "recent" (default)
      copy.sort(
        (a, b) =>
          (b.briefing_date || "").localeCompare(a.briefing_date || "") ||
          (a.position ?? 0) - (b.position ?? 0)
      );
    }
    return copy;
  }

  function renderTaxonomyView(container) {
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "inline-back-btn";
    backBtn.textContent = "‹ Back";
    backBtn.addEventListener("click", () => {
      state.sidebarMode = "dates";
      state.mobilePane = "sidebar";
      if (state.currentBriefing) {
        state.view = { type: "today" };
      } else {
        state.view = { type: "empty" };
      }
      renderAll();
    });
    container.appendChild(backBtn);

    const header = document.createElement("div");
    header.className = "page-header";
    header.innerHTML = `<h1 class="page-title">Category &amp; Tags</h1>`;
    container.appendChild(header);

    // Top tabs: Category | Tags
    const tabs = document.createElement("div");
    tabs.className = "segmented-tabs";
    tabs.setAttribute("role", "tablist");

    const catTab = document.createElement("button");
    catTab.type = "button";
    catTab.role = "tab";
    catTab.className = "segmented-tab" + (state.taxonomy.tab === "category" ? " active" : "");
    catTab.setAttribute("aria-selected", String(state.taxonomy.tab === "category"));
    catTab.textContent = `Category (${state.taxonomy.categories.length})`;
    catTab.addEventListener("click", () => {
      state.taxonomy.tab = "category";
      renderDetail();
    });

    const tagTab = document.createElement("button");
    tagTab.type = "button";
    tagTab.role = "tab";
    tagTab.className = "segmented-tab" + (state.taxonomy.tab === "tag" ? " active" : "");
    tagTab.setAttribute("aria-selected", String(state.taxonomy.tab === "tag"));
    tagTab.textContent = `Tags (${state.taxonomy.tags.length})`;
    tagTab.addEventListener("click", () => {
      state.taxonomy.tab = "tag";
      renderDetail();
    });

    tabs.appendChild(catTab);
    tabs.appendChild(tagTab);
    container.appendChild(tabs);

    // Search + Sort toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "browser-toolbar";

    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "text-input browser-search";
    searchInput.placeholder =
      state.taxonomy.tab === "category" ? "Search categories..." : "Search tags...";
    searchInput.value = state.taxonomy.search;

    const sortSelect = document.createElement("select");
    sortSelect.className = "browser-sort";
    sortSelect.setAttribute("aria-label", "Sort order");
    sortSelect.innerHTML = `
      <option value="recent">Most Recent</option>
      <option value="oldest">Oldest</option>
      <option value="alpha_asc">Alphabetical (A–Z)</option>
      <option value="alpha_desc">Alphabetical (Z–A)</option>
    `;
    sortSelect.value = state.taxonomy.sort;

    toolbar.appendChild(searchInput);
    toolbar.appendChild(sortSelect);
    container.appendChild(toolbar);

    const listEl = document.createElement("div");
    listEl.className = "taxonomy-list";
    container.appendChild(listEl);

    const renderList = () => {
      listEl.innerHTML = "";
      const kind = state.taxonomy.tab;
      const source = kind === "category" ? state.taxonomy.categories : state.taxonomy.tags;
      const q = state.taxonomy.search.trim().toLowerCase();
      const filtered = q
        ? source.filter((entry) => entry.name.toLowerCase().includes(q))
        : source;
      const sorted = sortTaxonomyEntries(filtered, state.taxonomy.sort);

      if (!sorted.length) {
        listEl.innerHTML = `<p class="page-subtitle">No matching ${kind === "category" ? "categories" : "tags"} found.</p>`;
        return;
      }

      for (const entry of sorted) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "taxonomy-card";
        const displayName = kind === "tag" ? `#${entry.name}` : entry.name;
        card.innerHTML = `
          <div class="taxonomy-card-top">
            <span class="taxonomy-card-name">${escapeHtml(displayName)}</span>
            <span class="taxonomy-count-badge">${entry.count} ${entry.count === 1 ? "item" : "items"}</span>
          </div>
          <div class="taxonomy-dates">
            <span>First added: ${escapeHtml(formatLongDate(entry.first_date))}</span>
            <span>Most recent: ${escapeHtml(formatLongDate(entry.last_date))}</span>
          </div>
        `;
        card.addEventListener("click", () => openTaxonomyItems(kind, entry.name));
        listEl.appendChild(card);
      }
    };

    searchInput.addEventListener("input", () => {
      state.taxonomy.search = searchInput.value;
      renderList();
    });

    sortSelect.addEventListener("change", () => {
      state.taxonomy.sort = sortSelect.value;
      renderList();
    });

    renderList();
  }

  function renderTaxonomyItemsView(container) {
    const kind = state.taxonomy.selectedKind || "category";
    const value = state.taxonomy.selectedValue || "";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "inline-back-btn";
    backBtn.textContent = "‹ Back";
    backBtn.addEventListener("click", () => openTaxonomyPage(kind));
    container.appendChild(backBtn);

    const header = document.createElement("div");
    header.className = "page-header";
    const displayTitle = kind === "tag" ? `#${value}` : value;
    const kindLabel = kind === "tag" ? "Tag" : "Category";
    const total = state.taxonomy.items.length;
    header.innerHTML = `
      <h1 class="page-title">${escapeHtml(displayTitle)}</h1>
      <p class="page-subtitle">${kindLabel} • ${total} ${total === 1 ? "item" : "items"}</p>
    `;
    container.appendChild(header);

    // Search + Sort toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "browser-toolbar";

    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "text-input browser-search";
    searchInput.placeholder = "Search items...";
    searchInput.value = state.taxonomy.itemsSearch;

    const sortSelect = document.createElement("select");
    sortSelect.className = "browser-sort";
    sortSelect.setAttribute("aria-label", "Sort items");
    sortSelect.innerHTML = `
      <option value="recent">Most Recent</option>
      <option value="oldest">Oldest</option>
      <option value="alpha_asc">Alphabetical (A–Z)</option>
      <option value="alpha_desc">Alphabetical (Z–A)</option>
    `;
    sortSelect.value = state.taxonomy.itemsSort;

    toolbar.appendChild(searchInput);
    toolbar.appendChild(sortSelect);
    container.appendChild(toolbar);

    const listEl = document.createElement("div");
    listEl.className = "taxonomy-list";
    container.appendChild(listEl);

    const renderList = () => {
      listEl.innerHTML = "";
      const q = state.taxonomy.itemsSearch.trim().toLowerCase();
      const filtered = q
        ? state.taxonomy.items.filter(
            (it) =>
              it.name.toLowerCase().includes(q) ||
              (it.briefing_date && formatLongDate(it.briefing_date).toLowerCase().includes(q))
          )
        : state.taxonomy.items;
      const sorted = sortTaxonomyItems(filtered, state.taxonomy.itemsSort);

      if (!sorted.length) {
        listEl.innerHTML = `<p class="page-subtitle">No matching items found.</p>`;
        return;
      }

      for (const item of sorted) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "taxonomy-card";
        card.innerHTML = `
          <div class="taxonomy-card-top">
            <span class="taxonomy-card-name">${escapeHtml(item.name)}</span>
          </div>
          <div class="taxonomy-dates">
            <span>Added: ${escapeHtml(formatLongDate(item.briefing_date))}</span>
          </div>
        `;
        card.addEventListener("click", () => openDateAndItem(item.briefing_date, item.id));
        listEl.appendChild(card);
      }
    };

    searchInput.addEventListener("input", () => {
      state.taxonomy.itemsSearch = searchInput.value;
      renderList();
    });

    sortSelect.addEventListener("change", () => {
      state.taxonomy.itemsSort = sortSelect.value;
      renderList();
    });

    renderList();
  }

  function renderSettingsView(container) {
    const s = state.settings || {};
    container.appendChild(createMobileBackButton("‹ Back"));

    const header = document.createElement("div");
    header.className = "page-header";
    header.innerHTML = `
      <h1 class="page-title">⚙ Settings</h1>
      <p class="page-subtitle">Configure Google Drive sync, local storage, schedule, retries, and MP3 retention.</p>
    `;
    container.appendChild(header);

    // Sync Status Card
    const statusCard = document.createElement("section");
    statusCard.className = "card";
    const statusKind =
      s.last_sync_status === "success"
        ? "success"
        : s.last_sync_status === "error"
          ? "error"
          : "";
    statusCard.innerHTML = `
      <h2 class="card-title">Sync Status</h2>
      <div class="status-banner ${statusKind}">
        <strong>${escapeHtml((s.last_sync_status || "never").toUpperCase())}</strong>:
        ${escapeHtml(s.last_sync_message || "Not synced yet.")}
        ${s.last_sync_time ? `<div class="field-hint">Last updated: ${escapeHtml(new Date(s.last_sync_time).toLocaleString())}</div>` : ""}
      </div>
      <div class="settings-actions">
        <button id="syncNowBtn" class="btn-primary" type="button">Sync Google Drive Now</button>
        <button id="scanLocalBtn" class="btn-tonal" type="button">Scan Local Folder</button>
        <button id="testDriveBtn" class="btn-outlined" type="button">Test Connection</button>
      </div>
    `;
    container.appendChild(statusCard);

    // Settings Form
    const form = document.createElement("form");
    form.className = "form-grid";
    form.id = "settingsForm";

    // Card 1: Google Drive & Storage
    const driveCard = document.createElement("section");
    driveCard.className = "card";
    driveCard.innerHTML = `
      <h2 class="card-title">Google Drive &amp; Storage</h2>
      <div class="field">
        <label class="field-label" for="gdrive_folder">Google Drive Folder</label>
        <input id="gdrive_folder" class="text-input" type="text" value="${escapeHtml(s.gdrive_folder || "/AI/Daily Brief")}" placeholder="/AI/Daily Brief" />
        <p class="field-hint">Path in My Drive (e.g. /AI/Daily Brief) or prefix with id:FOLDER_ID.</p>
      </div>

      <div class="field">
        <label class="field-label" for="storage_path">Local Storage Folder (.json &amp; .mp3)</label>
        <input id="storage_path" class="text-input" type="text" value="${escapeHtml(s.storage_path || "/share/daily-brief")}" placeholder="/share/daily-brief" />
        <p class="field-hint">Folder on Home Assistant where briefings are stored locally.</p>
      </div>

      <div class="field">
        <label class="field-label" for="gdrive_client_id">Google OAuth Client ID</label>
        <input id="gdrive_client_id" class="text-input" type="text" value="${escapeHtml(s.gdrive_client_id || "")}" placeholder="xxxx.apps.googleusercontent.com" />
      </div>

      <div class="field">
        <label class="field-label" for="gdrive_client_secret">
          <span>Google OAuth Client Secret</span>
          ${s.has_client_secret ? '<span class="field-hint">Saved (leave blank to keep)</span>' : ""}
        </label>
        <input id="gdrive_client_secret" class="text-input" type="password" value="" placeholder="${s.has_client_secret ? "•••••••• (saved)" : "Paste Client Secret"}" />
      </div>

      <div class="field">
        <label class="field-label" for="gdrive_refresh_token">
          <span>Google OAuth Refresh Token</span>
          ${s.has_refresh_token ? '<span class="field-hint">Saved (leave blank to keep)</span>' : ""}
        </label>
        <input id="gdrive_refresh_token" class="text-input" type="password" value="" placeholder="${s.has_refresh_token ? "•••••••• (saved)" : "Paste Refresh Token or use OAuth Helper below"}" />
      </div>

      <div class="oauth-helper">
        <div class="field-label">Quick OAuth Helper (Get Refresh Token)</div>
        <p class="field-hint">1. Enter Client ID &amp; Secret above, click "Generate Auth Link", sign in to Google, then paste the redirected URL (or code) below.</p>
        <div class="settings-actions">
          <button id="genAuthUrlBtn" class="btn-tonal" type="button">Generate Auth Link</button>
          <a id="openAuthLink" class="btn-outlined" href="#" target="_blank" rel="noopener noreferrer" hidden>Open Google Sign-In ↗</a>
        </div>
        <div class="field">
          <input id="oauthCodeInput" class="text-input" type="text" placeholder="Paste full http://localhost/?code=... URL or authorization code" />
        </div>
        <button id="exchangeCodeBtn" class="btn-primary" type="button" style="align-self:flex-start;">Connect &amp; Save Refresh Token</button>
      </div>
    `;
    form.appendChild(driveCard);

    // Card 2: Schedule & Retries
    const numRetries = Number(s.num_retries ?? 5);
    const retriesTimeout = Number(s.retries_timeout ?? 5);
    const schedCard = document.createElement("section");
    schedCard.className = "card";
    schedCard.innerHTML = `
      <h2 class="card-title">Daily Schedule &amp; Retries</h2>
      <div class="field">
        <label class="field-label" for="schedule_time">Daily Check Time</label>
        <input id="schedule_time" class="time-input" type="time" value="${escapeHtml(s.schedule_time || "06:30")}" />
        <p class="field-hint">Checks Google Drive every morning at this time (default 6:30 AM).</p>
      </div>

      <div class="field">
        <label class="field-label" for="num_retries">Number of Retries</label>
        <div class="slider-row">
          <input id="num_retries" class="range-slider" type="range" min="0" max="10" step="1" value="${numRetries}" />
          <span id="numRetriesVal" class="slider-value">${numRetries}</span>
        </div>
        <p class="field-hint">How many times to re-check if both .json and .mp3 are not yet available (0–10).</p>
      </div>

      <div class="field">
        <label class="field-label" for="retries_timeout">Retries Timeout (minutes)</label>
        <div class="slider-row">
          <input id="retries_timeout" class="range-slider" type="range" min="1" max="30" step="1" value="${retriesTimeout}" />
          <span id="retriesTimeoutVal" class="slider-value">${retriesTimeout} min</span>
        </div>
        <p class="field-hint">Wait time between retry attempts (1–30 minutes).</p>
      </div>
    `;
    form.appendChild(schedCard);

    // Card 3: MP3 Retention
    let selectedRetention = String(s.mp3_retention || "30");
    const retCard = document.createElement("section");
    retCard.className = "card";
    retCard.innerHTML = `
      <h2 class="card-title">MP3 Files to Keep</h2>
      <p class="field-hint">Older MP3 files beyond this limit are removed to save space while keeping your briefing history. You can re-download any MP3 anytime.</p>
      <div id="retentionChips" class="retention-chips"></div>
    `;
    const chipsWrap = retCard.querySelector("#retentionChips");
    for (const opt of RETENTION_OPTIONS) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "retention-chip" + (selectedRetention === opt ? " selected" : "");
      chip.textContent = opt;
      chip.addEventListener("click", () => {
        selectedRetention = opt;
        chipsWrap.querySelectorAll(".retention-chip").forEach((c) => {
          c.classList.toggle("selected", c.textContent === opt);
        });
      });
      chipsWrap.appendChild(chip);
    }
    form.appendChild(retCard);

    // Card 4: Podcast RSS Feed (Android Auto / Pocket Casts / AntennaPod)
    let podcastEnabled = s.podcast_enabled === "true";
    const podcastCard = document.createElement("section");
    podcastCard.className = "card";
    podcastCard.innerHTML = `
      <h2 class="card-title">Podcast RSS Feed (Android Auto / Pocket Casts)</h2>
      <p class="field-hint">Publishes a private RSS feed with ID3 &amp; JSON chapters to Home Assistant's <code>/local/</code> folder (accessible via Nabu Casa Cloud) so you can browse dates and skip chapters natively in Pocket Casts or AntennaPod on Android Auto.</p>
      <div class="settings-actions">
        <button id="podcastOffBtn" type="button" class="retention-chip ${!podcastEnabled ? "selected" : ""}">Disabled</button>
        <button id="podcastOnBtn" type="button" class="retention-chip ${podcastEnabled ? "selected" : ""}">Enabled</button>
      </div>
      <div class="field">
        <label class="field-label" for="podcast_base_url">Home Assistant / Nabu Casa URL</label>
        <input id="podcast_base_url" class="text-input" type="url" value="${escapeHtml(s.podcast_base_url || "")}" placeholder="https://xxxx.ui.nabu.casa" />
        <p class="field-hint">Your external Home Assistant URL (no trailing slash).</p>
      </div>
      <div class="field">
        <label class="field-label" for="podcast_title">Podcast Title</label>
        <input id="podcast_title" class="text-input" type="text" value="${escapeHtml(s.podcast_title || "Daily Brief")}" placeholder="Daily Brief" />
      </div>
      <div class="field">
        <label class="field-label" for="podcast_feed_url">Private RSS Feed URL</label>
        <input id="podcast_feed_url" class="text-input" type="text" readonly value="${escapeHtml(s.podcast_feed_url || "")}" placeholder="Enable &amp; save your Nabu Casa URL to generate" />
        <p class="field-hint">For Pocket Casts, submit this URL as <strong>Private</strong> at <code>pocketcasts.com/submit/</code>, or paste directly into AntennaPod.</p>
      </div>
      <div class="settings-actions">
        <button id="copyFeedUrlBtn" class="btn-tonal" type="button">Copy RSS URL</button>
        <button id="rebuildFeedBtn" class="btn-outlined" type="button">Rebuild Feed</button>
        <button id="rotateFeedBtn" class="btn-outlined" type="button">Regenerate Secret URL</button>
      </div>
    `;
    form.appendChild(podcastCard);

    // Card 5: Appearance
    const currentTheme = document.documentElement.getAttribute("data-theme") || "dark";
    const themeCard = document.createElement("section");
    themeCard.className = "card";
    themeCard.innerHTML = `
      <h2 class="card-title">Appearance</h2>
      <div class="settings-actions">
        <button id="setDarkBtn" type="button" class="retention-chip ${currentTheme === "dark" ? "selected" : ""}">☾ Dark Mode</button>
        <button id="setLightBtn" type="button" class="retention-chip ${currentTheme === "light" ? "selected" : ""}">☀ Light Mode</button>
      </div>
    `;
    form.appendChild(themeCard);

    // Save Button
    const saveRow = document.createElement("div");
    saveRow.className = "settings-actions";
    saveRow.innerHTML = `<button type="submit" class="btn-primary-lg">Save Settings</button>`;
    form.appendChild(saveRow);

    container.appendChild(form);

    // Wire sliders
    const retriesSlider = form.querySelector("#num_retries");
    const retriesVal = form.querySelector("#numRetriesVal");
    retriesSlider.addEventListener("input", () => {
      retriesVal.textContent = retriesSlider.value;
    });

    const timeoutSlider = form.querySelector("#retries_timeout");
    const timeoutVal = form.querySelector("#retriesTimeoutVal");
    timeoutSlider.addEventListener("input", () => {
      timeoutVal.textContent = `${timeoutSlider.value} min`;
    });

    // Wire podcast toggle & buttons
    const podcastOffBtn = form.querySelector("#podcastOffBtn");
    const podcastOnBtn = form.querySelector("#podcastOnBtn");
    const updatePodcastToggleUI = () => {
      podcastOffBtn.classList.toggle("selected", !podcastEnabled);
      podcastOnBtn.classList.toggle("selected", podcastEnabled);
    };
    podcastOffBtn.addEventListener("click", () => {
      podcastEnabled = false;
      updatePodcastToggleUI();
    });
    podcastOnBtn.addEventListener("click", () => {
      podcastEnabled = true;
      updatePodcastToggleUI();
    });

    form.querySelector("#copyFeedUrlBtn").addEventListener("click", async () => {
      const urlVal = form.querySelector("#podcast_feed_url").value.trim();
      if (!urlVal) {
        showToast("Enter your Nabu Casa URL and click Save Settings first.");
        return;
      }
      try {
        await navigator.clipboard.writeText(urlVal);
        showToast("Private RSS Feed URL copied!");
      } catch (_) {
        const inp = form.querySelector("#podcast_feed_url");
        inp.select();
        document.execCommand("copy");
        showToast("Private RSS Feed URL copied!");
      }
    });

    form.querySelector("#rebuildFeedBtn").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/podcast/rebuild", { method: "POST" });
        if (res.warning) {
          showToast(res.warning);
        } else if (!res.enabled) {
          showToast("Enable Podcast RSS Feed and save settings first.");
        } else {
          showToast(`RSS feed rebuilt (${res.episodes} episode${res.episodes === 1 ? "" : "s"}).`);
        }
      } catch (err) {
        showToast(err.message);
      }
    });

    form.querySelector("#rotateFeedBtn").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/podcast/rotate", { method: "POST" });
        await loadSettings();
        showToast("Secret RSS URL regenerated!");
        renderDetail();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Wire theme buttons inside Settings
    form.querySelector("#setDarkBtn").addEventListener("click", () => {
      setTheme("dark");
      renderDetail();
    });
    form.querySelector("#setLightBtn").addEventListener("click", () => {
      setTheme("light");
      renderDetail();
    });

    // Wire OAuth Helper
    form.querySelector("#genAuthUrlBtn").addEventListener("click", async () => {
      const cid = form.querySelector("#gdrive_client_id").value.trim();
      try {
        const res = await apiFetch("/gdrive/auth-url", {
          method: "POST",
          body: JSON.stringify({ client_id: cid }),
        });
        const link = form.querySelector("#openAuthLink");
        link.href = res.auth_url;
        link.hidden = false;
        showToast("Authorization link ready — click 'Open Google Sign-In'.");
      } catch (err) {
        showToast(err.message);
      }
    });

    form.querySelector("#exchangeCodeBtn").addEventListener("click", async () => {
      const cid = form.querySelector("#gdrive_client_id").value.trim();
      const csec = form.querySelector("#gdrive_client_secret").value.trim();
      const code = form.querySelector("#oauthCodeInput").value.trim();
      try {
        const res = await apiFetch("/gdrive/exchange-code", {
          method: "POST",
          body: JSON.stringify({ client_id: cid, client_secret: csec, code }),
        });
        showToast(res.message || "Google Drive connected!");
        await loadSettings();
        renderDetail();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Wire Status Actions
    statusCard.querySelector("#testDriveBtn").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/gdrive/test", { method: "POST" });
        showToast(`Connected! Found ${res.json_files} JSON & ${res.mp3_files} MP3 file(s).`);
      } catch (err) {
        showToast(err.message);
      }
    });

    statusCard.querySelector("#syncNowBtn").addEventListener("click", async () => {
      const btn = statusCard.querySelector("#syncNowBtn");
      btn.disabled = true;
      btn.textContent = "Syncing...";
      try {
        const res = await apiFetch("/sync/now", {
          method: "POST",
          body: JSON.stringify({ mode: "all" }),
        });
        showToast(`Synced! Imported ${(res.imported || []).length} briefing(s).`);
        await loadBriefingsList();
        await loadSettings();
        renderAll();
      } catch (err) {
        showToast(err.message);
        await loadSettings();
        renderDetail();
      }
    });

    statusCard.querySelector("#scanLocalBtn").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/sync/scan", { method: "POST" });
        showToast(`Scanned local folder: ${res.total} briefing(s) available.`);
        await loadBriefingsList();
        renderAll();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Wire Form Submit
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        gdrive_folder: form.querySelector("#gdrive_folder").value.trim(),
        storage_path: form.querySelector("#storage_path").value.trim(),
        gdrive_client_id: form.querySelector("#gdrive_client_id").value.trim(),
        gdrive_client_secret: form.querySelector("#gdrive_client_secret").value.trim(),
        gdrive_refresh_token: form.querySelector("#gdrive_refresh_token").value.trim(),
        schedule_time: form.querySelector("#schedule_time").value,
        num_retries: Number(retriesSlider.value),
        retries_timeout: Number(timeoutSlider.value),
        mp3_retention: selectedRetention,
        podcast_enabled: podcastEnabled ? "true" : "false",
        podcast_base_url: form.querySelector("#podcast_base_url").value.trim(),
        podcast_title: form.querySelector("#podcast_title").value.trim() || "Daily Brief",
      };
      try {
        state.settings = await apiFetch("/settings", {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        await loadBriefingsList();
        showToast("Settings saved!");
        renderAll();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function renderAll() {
    updateMobilePaneClass();
    renderSidebar();
    renderDetail();
  }

  // ── Audio Player Engine (ID3 Chapters + Full/Item Seekbar Modes) ─────────

  function getActiveBriefingAudioDurationSec() {
    if (Number.isFinite(el.audio.duration) && el.audio.duration > 0) {
      return el.audio.duration;
    }
    const b = state.player.briefing;
    if (b && b.duration_seconds > 0) return Number(b.duration_seconds);
    if (b && b.chapters && b.chapters.length) {
      return Math.max(...b.chapters.map((c) => Number(c.end_ms || 0))) / 1000;
    }
    return 0;
  }

  function findItemIndexAtMs(briefing, ms) {
    if (!briefing || !briefing.items || !briefing.items.length) return -1;
    for (let i = 0; i < briefing.items.length; i++) {
      const it = briefing.items[i];
      if (ms >= it.start_ms && ms < it.end_ms) {
        return i;
      }
    }
    return -1;
  }

  function findChapterAtMs(briefing, ms) {
    if (!briefing || !briefing.chapters || !briefing.chapters.length) return null;
    for (const ch of briefing.chapters) {
      if (ms >= ch.start_ms && ms < ch.end_ms) return ch;
    }
    // Fallback to nearest chapter started at or before ms
    let match = briefing.chapters[0];
    for (const ch of briefing.chapters) {
      if (ms >= ch.start_ms) match = ch;
    }
    return match;
  }

  let marqueeRaf = 0;

  function updateMarqueeScroll() {
    cancelAnimationFrame(marqueeRaf);
    marqueeRaf = requestAnimationFrame(() => {
      el.playerMarqueeTrack.classList.remove("scrolling");
      el.playerMarqueeViewport.classList.remove("is-scrolling");
      el.playerMarqueeTrack.style.removeProperty("--marquee-distance");
      el.playerMarqueeTrack.style.removeProperty("--marquee-duration");

      const viewportW = el.playerMarqueeViewport.clientWidth;
      const textW = Math.ceil(el.playerMarqueeTrack.getBoundingClientRect().width);

      if (viewportW > 0 && textW > viewportW + 2) {
        // Account for 12px left + 12px right padding added when .scrolling is active
        const overflow = textW + 24 - viewportW;
        const duration = Math.max(7, Math.min(32, overflow / 32 + 3));
        el.playerMarqueeTrack.style.setProperty("--marquee-distance", `-${overflow}px`);
        el.playerMarqueeTrack.style.setProperty("--marquee-duration", `${duration.toFixed(1)}s`);
        // Force reflow so animation restarts cleanly for the new title
        void el.playerMarqueeTrack.offsetWidth;
        el.playerMarqueeViewport.classList.add("is-scrolling");
        el.playerMarqueeTrack.classList.add("scrolling");
      }
    });
  }

  function setMarqueeTitle(text) {
    if (el.playerTitleText.textContent === text) return;
    el.playerTitleText.textContent = text;
    updateMarqueeScroll();
  }

  function renderSeekbarChapters() {
    el.seekbarChapters.innerHTML = "";
    const b = state.player.briefing;
    if (!b || state.player.mode !== "full") return;

    const totalMs = getActiveBriefingAudioDurationSec() * 1000;
    if (!totalMs || !b.chapters || !b.chapters.length) return;

    for (const ch of b.chapters) {
      if (ch.start_ms <= 0) continue;
      const pct = (ch.start_ms / totalMs) * 100;
      if (pct <= 0 || pct >= 100) continue;
      const tick = document.createElement("div");
      tick.className = "chapter-break";
      tick.style.left = `${pct}%`;
      tick.title = ch.name;
      el.seekbarChapters.appendChild(tick);
    }
  }

  function getSeekWindowSec() {
    const b = state.player.briefing;
    const fullDur = getActiveBriefingAudioDurationSec();
    if (
      state.player.mode === "item" &&
      b &&
      b.items &&
      state.player.activeItemIndex >= 0 &&
      state.player.activeItemIndex < b.items.length
    ) {
      const item = b.items[state.player.activeItemIndex];
      const startSec = Number(item.start_ms || 0) / 1000;
      const endSec = Math.max(startSec + 1, Number(item.end_ms || 0) / 1000);
      return { startSec, endSec, spanSec: endSec - startSec };
    }
    return { startSec: 0, endSec: fullDur, spanSec: fullDur };
  }

  function syncPlayerUI() {
    const b = state.player.briefing;
    if (!b) {
      el.playerPlayBtn.disabled = true;
      el.playerPlayIcon.textContent = "▶\uFE0E";
      el.playerModeBadge.hidden = true;
      return;
    }

    el.playerPlayBtn.disabled = false;
    el.playerPlayIcon.textContent = el.audio.paused ? "▶\uFE0E" : "❚❚";

    const currentSec = el.audio.currentTime || 0;
    const currentMs = currentSec * 1000;

    // Detect current item and auto-advance in item mode when playback crosses past end_ms
    const prevIdx = state.player.activeItemIndex;
    const detectedIdx = findItemIndexAtMs(b, currentMs);

    if (state.player.mode === "item") {
      if (detectedIdx !== -1 && detectedIdx !== state.player.activeItemIndex) {
        // Playback moved into the next (or another) item -> reset seekbar window to that item!
        state.player.activeItemIndex = detectedIdx;
      } else if (
        detectedIdx === -1 &&
        prevIdx >= 0 &&
        prevIdx < b.items.length - 1 &&
        currentMs >= b.items[prevIdx].end_ms
      ) {
        // In the brief gap between items: advance to the upcoming item so seekbar resets cleanly to 00:00
        const nextItem = b.items[prevIdx + 1];
        if (currentMs >= b.items[prevIdx].end_ms && currentMs <= nextItem.start_ms) {
          state.player.activeItemIndex = prevIdx + 1;
        }
      }
      el.playerModeBadge.textContent = "Item";
      el.playerModeBadge.hidden = false;
    } else {
      state.player.activeItemIndex = detectedIdx;
      el.playerModeBadge.textContent = "Full Brief";
      el.playerModeBadge.hidden = false;
    }

    // Update scrolling title: prefer active item name, else ID3 chapter name
    const chapter = findChapterAtMs(b, currentMs);
    let title = formatLongDate(b.date);
    if (
      state.player.activeItemIndex >= 0 &&
      b.items[state.player.activeItemIndex]
    ) {
      title = b.items[state.player.activeItemIndex].name;
    } else if (chapter) {
      title = chapter.name;
    }
    setMarqueeTitle(title);

    // Update OS lock screen / Bluetooth / Media Session metadata
    if ("mediaSession" in navigator && typeof MediaMetadata !== "undefined") {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title,
          artist: "Daily Brief",
          album: formatLongDate(b.date),
        });
        navigator.mediaSession.playbackState = el.audio.paused ? "paused" : "playing";
      } catch (_) {
        // Ignore if unsupported
      }
    }

    // Chapter label between times
    if (chapter) {
      el.playerChapterLabel.textContent = `${chapter.name} (${chapter.index}/${b.chapters.length})`;
    } else {
      el.playerChapterLabel.textContent = "";
    }

    // Update seekbar progress & times
    if (!state.player.isScrubbing) {
      const { startSec, spanSec } = getSeekWindowSec();
      const relSec = Math.max(0, Math.min(spanSec, currentSec - startSec));
      const pct = spanSec > 0 ? (relSec / spanSec) * 100 : 0;

      el.seekbarProgress.style.width = `${pct}%`;
      el.seekbarThumb.style.left = `${pct}%`;
      el.seekbarTrack.setAttribute("aria-valuenow", String(Math.round(pct)));
      el.playerCurrentTime.textContent = formatMmSs(relSec);
      el.playerDurationTime.textContent = formatMmSs(spanSec);
    }

    // Refresh sidebar playing dot if item index changed
    if (prevIdx !== state.player.activeItemIndex) {
      renderSidebar();
      if (state.view.type === "item") renderDetail();
    }
  }

  function loadAudioSourceIfNeeded(briefing) {
    const targetSrc = `./api/briefings/${encodeURIComponent(briefing.date)}/audio`;
    if (state.player.date !== briefing.date) {
      state.player.date = briefing.date;
      state.player.briefing = briefing;
      el.audio.src = targetSrc;
      el.audio.load();
    } else {
      state.player.briefing = briefing;
    }
  }

  function seekAndPlay(targetSec) {
    const startPlayback = () => {
      if (Number.isFinite(targetSec)) {
        el.audio.currentTime = Math.max(0, targetSec);
      }
      el.audio.play().catch((err) => showToast(`Playback error: ${err.message}`));
    };

    if (el.audio.readyState >= 1) {
      startPlayback();
    } else {
      el.audio.addEventListener("loadedmetadata", startPlayback, { once: true });
    }
  }

  function togglePlayFullBriefing(briefing) {
    if (!briefing.has_mp3) return;
    if (state.player.date === briefing.date && state.player.mode === "full") {
      if (el.audio.paused) {
        el.audio.play().catch((err) => showToast(err.message));
      } else {
        el.audio.pause();
      }
      return;
    }
    const sameDate = state.player.date === briefing.date;
    state.player.mode = "full";
    loadAudioSourceIfNeeded(briefing);
    renderSeekbarChapters();
    seekAndPlay(sameDate ? el.audio.currentTime : 0);
    syncPlayerUI();
    renderAll();
  }

  function togglePlayItem(briefing, itemIndex) {
    if (!briefing.has_mp3) return;
    const item = briefing.items[itemIndex];
    if (!item) return;

    if (
      state.player.date === briefing.date &&
      state.player.mode === "item" &&
      state.player.activeItemIndex === itemIndex
    ) {
      if (el.audio.paused) {
        el.audio.play().catch((err) => showToast(err.message));
      } else {
        el.audio.pause();
      }
      return;
    }

    state.player.mode = "item";
    state.player.activeItemIndex = itemIndex;
    loadAudioSourceIfNeeded(briefing);
    renderSeekbarChapters();
    seekAndPlay(Number(item.start_ms || 0) / 1000);
    syncPlayerUI();
    renderAll();
  }

  function skipSeconds(deltaSec) {
    if (!state.player.briefing) return;
    const dur = getActiveBriefingAudioDurationSec();
    const next = Math.max(0, Math.min(dur || Infinity, (el.audio.currentTime || 0) + deltaSec));
    el.audio.currentTime = next;
    syncPlayerUI();
  }

  function jumpChapter(direction) {
    const b = state.player.briefing;
    if (!b) return;
    const currentMs = (el.audio.currentTime || 0) * 1000;

    // In item mode, step between items; in full mode, step between ID3 chapters (fallback to items)
    const list =
      state.player.mode === "item"
        ? b.items
        : b.chapters && b.chapters.length
          ? b.chapters
          : b.items;

    if (!list || !list.length) return;

    let idx = 0;
    for (let i = 0; i < list.length; i++) {
      if (currentMs >= list[i].start_ms) idx = i;
    }

    let targetIdx = idx;
    if (direction < 0) {
      // If more than 3 seconds into current chapter/item, restart it; otherwise go to previous
      if (currentMs - list[idx].start_ms > 3000) {
        targetIdx = idx;
      } else {
        targetIdx = Math.max(0, idx - 1);
      }
    } else {
      targetIdx = Math.min(list.length - 1, idx + 1);
    }

    if (state.player.mode === "item") {
      state.player.activeItemIndex = targetIdx;
    }
    el.audio.currentTime = Number(list[targetIdx].start_ms || 0) / 1000;
    syncPlayerUI();
  }

  // ── Seekbar Pointer Scrubbing ────────────────────────────────────────────

  function ratioFromClientX(clientX) {
    const rect = el.seekbarTrack.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function applyScrubRatio(ratio, commit) {
    const { startSec, spanSec } = getSeekWindowSec();
    const relSec = ratio * spanSec;
    const pct = ratio * 100;
    el.seekbarProgress.style.width = `${pct}%`;
    el.seekbarThumb.style.left = `${pct}%`;
    el.playerCurrentTime.textContent = formatMmSs(relSec);
    if (commit && state.player.briefing) {
      el.audio.currentTime = startSec + relSec;
    }
  }

  function initPlayerListeners() {
    el.playerPlayBtn.addEventListener("click", () => {
      if (!state.player.briefing) return;
      if (el.audio.paused) {
        el.audio.play().catch((err) => showToast(err.message));
      } else {
        el.audio.pause();
      }
    });

    el.playerExpandBtn.addEventListener("click", () => {
      state.player.expanded = !state.player.expanded;
      el.audioPlayer.classList.toggle("expanded", state.player.expanded);
      el.playerExpandedRow.hidden = !state.player.expanded;
      el.playerExpandBtn.setAttribute("aria-expanded", String(state.player.expanded));
    });

    el.prevChapterBtn.addEventListener("click", () => jumpChapter(-1));
    el.skipBackBtn.addEventListener("click", () => skipSeconds(-10));
    el.skipFwdBtn.addEventListener("click", () => skipSeconds(10));
    el.nextChapterBtn.addEventListener("click", () => jumpChapter(1));

    // Wire Media Session API for lock-screen, Bluetooth & steering-wheel controls
    if ("mediaSession" in navigator) {
      const bindAction = (action, fn) => {
        try {
          navigator.mediaSession.setActionHandler(action, fn);
        } catch (_) {
          // Action not supported on this browser
        }
      };
      bindAction("play", () => {
        if (state.player.briefing) el.audio.play().catch(() => {});
      });
      bindAction("pause", () => el.audio.pause());
      bindAction("previoustrack", () => jumpChapter(-1));
      bindAction("nexttrack", () => jumpChapter(1));
      bindAction("seekbackward", (d) => skipSeconds(-(d && d.seekOffset ? d.seekOffset : 10)));
      bindAction("seekforward", (d) => skipSeconds(d && d.seekOffset ? d.seekOffset : 10));
      bindAction("seekto", (d) => {
        if (d && Number.isFinite(d.seekTime)) {
          el.audio.currentTime = Math.max(0, d.seekTime);
          syncPlayerUI();
        }
      });
    }

    // Pointer scrubbing on seekbar
    el.seekbarTrack.addEventListener("pointerdown", (e) => {
      if (!state.player.briefing) return;
      state.player.isScrubbing = true;
      el.seekbarTrack.setPointerCapture(e.pointerId);
      applyScrubRatio(ratioFromClientX(e.clientX), false);
    });

    el.seekbarTrack.addEventListener("pointermove", (e) => {
      if (!state.player.isScrubbing) return;
      applyScrubRatio(ratioFromClientX(e.clientX), false);
    });

    el.seekbarTrack.addEventListener("pointerup", (e) => {
      if (!state.player.isScrubbing) return;
      state.player.isScrubbing = false;
      applyScrubRatio(ratioFromClientX(e.clientX), true);
      syncPlayerUI();
    });

    el.seekbarTrack.addEventListener("pointercancel", () => {
      state.player.isScrubbing = false;
      syncPlayerUI();
    });

    // Audio element lifecycle events
    el.audio.addEventListener("loadedmetadata", () => {
      renderSeekbarChapters();
      syncPlayerUI();
    });
    el.audio.addEventListener("timeupdate", syncPlayerUI);
    el.audio.addEventListener("play", () => {
      syncPlayerUI();
      renderSidebar();
      if (state.view.type === "today" || state.view.type === "item") renderDetail();
    });
    el.audio.addEventListener("pause", () => {
      syncPlayerUI();
      renderSidebar();
      if (state.view.type === "today" || state.view.type === "item") renderDetail();
    });
    el.audio.addEventListener("ended", () => {
      syncPlayerUI();
      renderSidebar();
      if (state.view.type === "today" || state.view.type === "item") renderDetail();
    });
    el.audio.addEventListener("progress", () => {
      if (state.player.mode !== "full" || !el.audio.duration || !el.audio.buffered.length) {
        el.seekbarBuffer.style.width = "0%";
        return;
      }
      const end = el.audio.buffered.end(el.audio.buffered.length - 1);
      el.seekbarBuffer.style.width = `${Math.min(100, (end / el.audio.duration) * 100)}%`;
    });
  }

  // ── Audio Casting (Home Assistant media_player + Browser Fallback) ───────

  function closeCastModal() {
    if (el.castModal) el.castModal.hidden = true;
  }

  function getBriefingForCasting() {
    if (state.player.briefing && state.player.briefing.has_mp3) {
      return state.player.briefing;
    }
    if (state.currentBriefing && state.currentBriefing.has_mp3) {
      return state.currentBriefing;
    }
    return null;
  }

  function updateCastButtonState() {
    if (!el.castBtn) return;
    const active = Boolean(state.cast.activeEntityId);
    el.castBtn.classList.toggle("casting", active);
    el.castBtn.title = active
      ? `Casting to ${state.cast.activeName}`
      : "Cast audio to nearby device";
  }

  async function renderCastModalBody() {
    const body = el.castModalBody;
    body.innerHTML = `<p class="page-subtitle">Searching for Home Assistant media players...</p>`;

    let resp;
    try {
      resp = await apiFetch("/cast/devices");
      state.cast.haAvailable = !!resp.available;
      state.cast.devices = resp.devices || [];
    } catch (err) {
      state.cast.haAvailable = false;
      state.cast.devices = [];
      resp = { available: false, reason: err.message, devices: [] };
    }

    body.innerHTML = "";

    // Active casting banner
    if (state.cast.activeEntityId) {
      const activeBox = document.createElement("div");
      activeBox.className = "cast-active-box";
      activeBox.innerHTML = `
        <div>
          <strong>Casting to ${escapeHtml(state.cast.activeName)}</strong>
        </div>
        <div class="settings-actions">
          <button id="castPlayPauseBtn" class="btn-tonal" type="button">Play / Pause</button>
          <button id="castStopBtn" class="btn-outlined" type="button">Stop Casting</button>
        </div>
      `;
      activeBox.querySelector("#castPlayPauseBtn").addEventListener("click", async () => {
        try {
          await apiFetch("/cast/control", {
            method: "POST",
            body: JSON.stringify({ entity_id: state.cast.activeEntityId, action: "play_pause" }),
          });
        } catch (err) {
          showToast(err.message);
        }
      });
      activeBox.querySelector("#castStopBtn").addEventListener("click", async () => {
        try {
          await apiFetch("/cast/control", {
            method: "POST",
            body: JSON.stringify({ entity_id: state.cast.activeEntityId, action: "stop" }),
          });
          showToast(`Stopped casting to ${state.cast.activeName}.`);
          state.cast.activeEntityId = null;
          state.cast.activeName = "";
          updateCastButtonState();
          renderCastModalBody();
        } catch (err) {
          showToast(err.message);
        }
      });
      body.appendChild(activeBox);
    }

    const briefing = getBriefingForCasting();
    if (!briefing) {
      const warn = document.createElement("p");
      warn.className = "page-subtitle";
      warn.textContent = "Select a briefing with a downloaded MP3 to cast.";
      body.appendChild(warn);
    }

    // Home Assistant media_player devices
    if (state.cast.haAvailable) {
      if (!state.cast.devices.length) {
        const empty = document.createElement("p");
        empty.className = "page-subtitle";
        empty.textContent =
          "No available media_player devices were found in Home Assistant. Make sure your Cast/speaker integration is online.";
        body.appendChild(empty);
      } else {
        const list = document.createElement("div");
        list.className = "cast-device-list";
        for (const dev of state.cast.devices) {
          const btn = document.createElement("button");
          btn.type = "button";
          const isCurrent = state.cast.activeEntityId === dev.entity_id;
          btn.className = "cast-device-btn" + (isCurrent ? " active" : "");
          btn.innerHTML = `
            <div class="cast-device-info">
              <span class="cast-device-name">${escapeHtml(dev.name)}</span>
              <span class="cast-device-meta">${escapeHtml(dev.state)}${dev.media_title ? ` • ${escapeHtml(dev.media_title)}` : ""}</span>
            </div>
            <span aria-hidden="true">${isCurrent ? "●" : "▶\uFE0E"}</span>
          `;
          btn.addEventListener("click", async () => {
            const targetBriefing = getBriefingForCasting();
            if (!targetBriefing) {
              showToast("Select a briefing with audio first.");
              return;
            }
            btn.disabled = true;
            try {
              const posSec =
                state.player.date === targetBriefing.date ? el.audio.currentTime || 0 : 0;
              await apiFetch("/cast/play", {
                method: "POST",
                body: JSON.stringify({
                  entity_id: dev.entity_id,
                  date: targetBriefing.date,
                  position_seconds: posSec,
                  title: `Daily Brief - ${formatLongDate(targetBriefing.date)}`,
                }),
              });
              // Pause local browser playback so audio doesn't double-play
              if (!el.audio.paused) {
                el.audio.pause();
              }
              state.cast.activeEntityId = dev.entity_id;
              state.cast.activeName = dev.name;
              updateCastButtonState();
              showToast(`Casting to ${dev.name}`);
              closeCastModal();
            } catch (err) {
              showToast(err.message);
              btn.disabled = false;
            }
          });
          list.appendChild(btn);
        }
        body.appendChild(list);
      }
    } else {
      const note = document.createElement("p");
      note.className = "page-subtitle";
      note.textContent =
        "Home Assistant media players appear here when running as a Home Assistant Add-on.";
      body.appendChild(note);

      // Optional browser Remote Playback / AirPlay fallback when running standalone
      const hasBrowserCast =
        (el.audio.remote && typeof el.audio.remote.prompt === "function") ||
        typeof el.audio.webkitShowPlaybackTargetPicker === "function";
      if (hasBrowserCast && briefing) {
        const browserBtn = document.createElement("button");
        browserBtn.type = "button";
        browserBtn.className = "btn-tonal";
        browserBtn.textContent = "Use Browser Cast / AirPlay";
        browserBtn.addEventListener("click", async () => {
          loadAudioSourceIfNeeded(briefing);
          closeCastModal();
          if (el.audio.remote && typeof el.audio.remote.prompt === "function") {
            try {
              await el.audio.remote.prompt();
            } catch (err) {
              if (err && err.name !== "NotAllowedError") {
                showToast("No castable devices found via browser.");
              }
            }
          } else if (typeof el.audio.webkitShowPlaybackTargetPicker === "function") {
            el.audio.webkitShowPlaybackTargetPicker();
          }
        });
        body.appendChild(browserBtn);
      }
    }
  }

  function initCastSupport() {
    if (!el.castBtn || !el.castModal) return;

    el.castBtn.addEventListener("click", () => {
      el.castModal.hidden = false;
      renderCastModalBody();
    });

    el.castModalCloseBtn?.addEventListener("click", closeCastModal);
    el.castModal.addEventListener("click", (e) => {
      if (e.target === el.castModal) closeCastModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !el.castModal.hidden) closeCastModal();
    });
  }

  // ── Bootstrap ────────────────────────────────────────────────────────────

  async function init() {
    initTheme();
    initPlayerListeners();
    initCastSupport();

    el.themeToggleBtn.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      setTheme(cur === "dark" ? "light" : "dark");
      if (state.view.type === "settings") renderDetail();
    });

    window.addEventListener("resize", updateMarqueeScroll);
    if (typeof ResizeObserver !== "undefined") {
      const marqueeResizeObs = new ResizeObserver(updateMarqueeScroll);
      marqueeResizeObs.observe(el.playerMarqueeViewport);
    }

    try {
      await loadBriefingsList();
      const latest = getTodayTargetDate();
      if (latest) {
        await loadBriefing(latest);
        state.view = { type: "today" };
      } else {
        state.view = { type: "empty" };
      }
      state.sidebarMode = "dates";
      state.mobilePane = "sidebar";
      renderAll();
    } catch (err) {
      showToast(`Failed to load briefings: ${err.message}`);
      renderAll();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
