/* script.js — FUTURISTIC AI EDITION
   - Voice search (Web Speech API) with stylish mic
   - Predictive availability using TF.js (client-side learning) + EWMA fallback
   - Recommendation engine + highlight
   - Chat assistant (local rule-based + model queries)
*/

/* ---------- constants & helpers ---------- */
const STORAGE_KEY = "parkingSlots";
const DEFAULT_TOTAL = 20;
const MAX_SLOTS = 60;

const STATUS = { EMPTY: "empty", OCCUPIED: "occupied" };

const TYPES = {
  normal: { label: "Normal", icon: "🚗" },
  vip: { label: "VIP", icon: "⭐" },
  handicapped: { label: "Handicapped", icon: "♿" },
};
const TYPE_KEYS = Object.keys(TYPES);

const THEME_KEY = "parkingTheme";
const THEMES = { LIGHT: "light", DARK: "dark" };

const searchQueries = { admin: "", user: "" };
const latestData = { admin: null, user: null };
const SEARCH_DEFAULT_MESSAGE = 'Showing all slots. Try “Slot 3”, “empty slots”, or “nearest empty slot”.';
const timerIntervals = {};

/* ---------- AI CONFIG ---------- */
const AI_CONFIG = {
  horizonMinutes: 10,
  ewmaAlpha: 0.2,
  fallbackMeanSeconds: 600,
  proximityWeight: 0.32,
  scoreWeights: { emptyBase: 100, vipBonus: 12, handicappedBonus: 22, avgFreeBonus: 6 },
  tfEpochs: 24,
  tfBatchSize: 8,
  tfLearningRate: 0.03,
  minSamplesToTrain: 6,
};

/* ---------- small util funcs ---------- */
function nowMs() { return Date.now(); }

function createEmptySlot(overrides = {}) {
  const now = nowMs();
  return {
    status: STATUS.EMPTY,
    type: "normal",
    lastChanged: now,
    lastFreeDuration: 0,
    lastOccupiedDuration: 0,
    avgFreeDuration: overrides.avgFreeDuration || 0,
    avgOccupiedDuration: overrides.avgOccupiedDuration || 0,
    ...overrides,
  };
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map(n => String(n).padStart(2, "0")).join(":");
}

function getCurrentTimerText(slot, now = nowMs()) {
  const label = slot.status === STATUS.OCCUPIED ? "Occupied for" : "Free for";
  const duration = formatDuration(now - (slot.lastChanged || now));
  return `${label} ${duration}`;
}

function getPreviousTimerText(slot) {
  const label = slot.status === STATUS.OCCUPIED ? "Last free" : "Last occupied";
  const previous = slot.status === STATUS.OCCUPIED ? slot.lastFreeDuration : slot.lastOccupiedDuration;
  if (!previous) return `${label}: --`;
  return `${label}: ${formatDuration(previous)}`;
}

/* ---------- theme & storage ---------- */
applyThemePreference(getStoredTheme());

function readStorage() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { return null; }
}
function writeStorage(data) { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); }

function getStoredTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === THEMES.DARK ? THEMES.DARK : THEMES.LIGHT;
}
function updateThemeToggleVisual(theme = document.documentElement.dataset.theme) {
  const toggle = document.getElementById("themeToggle");
  if (!toggle) return;
  const isDark = theme === THEMES.DARK;
  toggle.classList.toggle("is-dark", isDark);
  toggle.setAttribute("aria-pressed", String(isDark));
}
function applyThemePreference(theme) {
  const normalized = theme === THEMES.DARK ? THEMES.DARK : THEMES.LIGHT;
  document.documentElement.dataset.theme = normalized;
  updateThemeToggleVisual(normalized);
  return normalized;
}
function setThemePreference(theme) {
  const applied = applyThemePreference(theme);
  localStorage.setItem(THEME_KEY, applied);
}
function initThemeToggle() {
  const toggle = document.getElementById("themeToggle");
  if (!toggle) return;
  updateThemeToggleVisual();
  toggle.addEventListener("click", () => {
    const current = document.documentElement.dataset.theme || THEMES.LIGHT;
    const next = current === THEMES.DARK ? THEMES.LIGHT : THEMES.DARK;
    setThemePreference(next);
  });
}

/* ---------- Search & NLP (unchanged, enhanced voice hook) ---------- */
function runSlotSearch(query, data) {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return { indices: [], message: SEARCH_DEFAULT_MESSAGE };
  const slots = data.slots;
  const slotMatch = trimmed.match(/slot\s*(\d+)/);
  if (slotMatch) {
    const requested = Number(slotMatch[1]);
    if (requested >= 1 && requested <= slots.length) {
      return { indices: [requested - 1], message: `Highlighted Slot ${requested}.` };
    }
    return { indices: [], message: `Slot ${requested} is outside the current range.` };
  }
  const wantsNearest = trimmed.includes("nearest") || trimmed.includes("closest");
  const wantsEmpty = /(empty|free|available)/.test(trimmed);
  const wantsOccupied = trimmed.includes("occupied") || trimmed.includes("taken") || trimmed.includes("busy");
  const typeKey = TYPE_KEYS.find(key => trimmed.includes(key));
  const statusFilter = wantsEmpty ? STATUS.EMPTY : wantsOccupied ? STATUS.OCCUPIED : null;
  if (wantsNearest && (wantsEmpty || !statusFilter)) {
    const idx = slots.findIndex(slot => slot.status === STATUS.EMPTY && (!typeKey || slot.type === typeKey));
    if (idx >= 0) {
      const label = typeKey ? `${TYPES[typeKey].label} ` : "";
      return { indices: [idx], message: `Nearest empty ${label}slot is Slot ${idx + 1}.` };
    }
    const label = typeKey ? `${TYPES[typeKey].label.toLowerCase()} ` : "";
    return { indices: [], message: `No empty ${label}slots available right now.` };
  }
  if (!statusFilter && !typeKey) return { indices: [], message: `No matches. Try “Slot 4” or “empty slots”.` };
  const indices = [];
  slots.forEach((slot, idx) => {
    if (typeKey && slot.type !== typeKey) return;
    if (statusFilter && slot.status !== statusFilter) return;
    indices.push(idx);
  });
  if (indices.length) {
    let descriptor = "";
    if (statusFilter === STATUS.EMPTY) descriptor += "empty ";
    if (statusFilter === STATUS.OCCUPIED) descriptor += "occupied ";
    if (typeKey) descriptor += `${TYPES[typeKey].label} `;
    descriptor = descriptor.trim() || "matching";
    const plural = indices.length > 1 ? "slots" : "slot";
    return { indices, message: `Highlighted ${indices.length} ${descriptor} ${plural}.` };
  }
  return { indices: [], message: `No slots found for “${query.trim()}”.` };
}

function applySearchHighlights(page, data) {
  const query = searchQueries[page] ?? "";
  const { indices, message } = runSlotSearch(query, data);
  const hint = document.getElementById(`${page}SearchHint`);
  if (hint) hint.textContent = message;
  return indices;
}

function setupSearchInputs(page, rerender) {
  const input = document.getElementById(`${page}Search`);
  if (!input) return;
  const clearBtn = document.getElementById(`${page}SearchClear`);
  input.value = searchQueries[page] ?? "";
  const refresh = () => rerender(ensureData());
  input.addEventListener("input", () => {
    searchQueries[page] = input.value;
    refresh();
  });
  clearBtn?.addEventListener("click", () => {
    searchQueries[page] = "";
    input.value = "";
    refresh();
  });
  attachVoiceButtonToSearch(page, input);
}

/* ---------- data normalization & ensure ---------- */
function normalizeSlot(entry) {
  if (typeof entry === "string") return createEmptySlot({ status: entry });
  if (!entry || typeof entry !== "object") return createEmptySlot();
  return {
    status: entry.status === STATUS.OCCUPIED ? STATUS.OCCUPIED : STATUS.EMPTY,
    type: TYPE_KEYS.includes(entry.type) ? entry.type : "normal",
    lastChanged: typeof entry.lastChanged === "number" ? entry.lastChanged : nowMs(),
    lastFreeDuration: typeof entry.lastFreeDuration === "number" ? entry.lastFreeDuration : 0,
    lastOccupiedDuration: typeof entry.lastOccupiedDuration === "number" ? entry.lastOccupiedDuration : 0,
    avgFreeDuration: typeof entry.avgFreeDuration === "number" ? entry.avgFreeDuration : (entry.lastFreeDuration ? entry.lastFreeDuration / 1000 : 0),
    avgOccupiedDuration: typeof entry.avgOccupiedDuration === "number" ? entry.avgOccupiedDuration : (entry.lastOccupiedDuration ? entry.lastOccupiedDuration / 1000 : 0),
  };
}

function ensureData() {
  let data = readStorage();
  let changed = false;
  if (!data || !Array.isArray(data.slots)) {
    data = { total: DEFAULT_TOTAL, slots: Array(DEFAULT_TOTAL).fill(null).map(() => createEmptySlot()), updatedAt: nowMs() };
    changed = true;
  }
  data.slots = data.slots.map(normalizeSlot);
  if (data.slots.length !== data.total) {
    const diff = data.total - data.slots.length;
    if (diff > 0) {
      data.slots = data.slots.concat(Array(diff).fill(null).map(() => createEmptySlot()));
    } else data.slots = data.slots.slice(0, data.total);
    changed = true;
  }
  if (changed) writeStorage(data);
  return data;
}

/* ---------- totals / toggles / EWMA updates ---------- */
function setTotalSlots(total) {
  const sanitized = Math.max(1, Math.min(MAX_SLOTS, Number(total) || DEFAULT_TOTAL));
  const data = ensureData();
  data.total = sanitized;
  if (data.slots.length > sanitized) data.slots = data.slots.slice(0, sanitized);
  else if (data.slots.length < sanitized) data.slots = data.slots.concat(Array(sanitized - data.slots.length).fill(null).map(()=> createEmptySlot()));
  data.updatedAt = nowMs();
  writeStorage(data);
  return data;
}
function updateEwma(old, latestSeconds) {
  if (!old || old <= 0) return latestSeconds;
  const a = AI_CONFIG.ewmaAlpha;
  return a * latestSeconds + (1 - a) * old;
}
function toggleSlot(index) {
  const data = ensureData();
  const slot = data.slots[index];
  if (!slot) return data;
  const now = nowMs();
  if (slot.status === STATUS.EMPTY) {
    const lastFreeMs = now - slot.lastChanged;
    slot.lastFreeDuration = lastFreeMs;
    const lastFreeSeconds = Math.max(1, Math.round(lastFreeMs / 1000));
    slot.avgFreeDuration = updateEwma(slot.avgFreeDuration, lastFreeSeconds);
    slot.status = STATUS.OCCUPIED;
  } else {
    const lastOccMs = now - slot.lastChanged;
    slot.lastOccupiedDuration = lastOccMs;
    const lastOccSeconds = Math.max(1, Math.round(lastOccMs / 1000));
    slot.avgOccupiedDuration = updateEwma(slot.avgOccupiedDuration, lastOccSeconds);
    slot.status = STATUS.EMPTY;
  }
  slot.lastChanged = now;
  data.updatedAt = now;
  writeStorage(data);

  // If TF model exists, add a sample with the observed outcome and train small step
  if (TFModel && TFModel.ready) {
    // label: 1 if now free, else 0 (for short horizon)
    const label = slot.status === STATUS.EMPTY ? 1 : 0;
    TFModel.addSample({
      avgFree: slot.avgFreeDuration,
      avgOcc: slot.avgOccupiedDuration,
      status: slot.status === STATUS.EMPTY ? 1 : 0,
      horizon: AI_CONFIG.horizonMinutes * 60
    }, label);
    TFModel.trainMini();
  }

  return data;
}
function setSlotType(index, type) {
  if (!TYPE_KEYS.includes(type)) return ensureData();
  const data = ensureData();
  data.slots[index].type = type;
  data.updatedAt = nowMs();
  writeStorage(data);
  return data;
}

/* ---------- stats & rendering ---------- */
function getCounts(data) {
  const summary = data.slots.reduce((acc, slot) => {
    if (slot.status === STATUS.OCCUPIED) acc.occupied++;
    if (slot.type === "vip") { acc.vipTotal++; if (slot.status === STATUS.EMPTY) acc.vipFree++; }
    return acc;
  }, { occupied: 0, vipTotal: 0, vipFree: 0 });
  const empty = data.total - summary.occupied;
  const occupancy = data.total ? Math.round((summary.occupied / data.total) * 100) : 0;
  const freePercent = data.total ? Math.round((empty / data.total) * 100) : 0;
  return { empty, occupied: summary.occupied, vipFree: summary.vipFree, vipTotal: summary.vipTotal, occupancy, freePercent };
}
function renderStats(container, data) {
  if (!container) return;
  const { empty, occupied, vipFree, vipTotal, occupancy, freePercent } = getCounts(data);
  container.innerHTML = `
    <div class="stat-card primary">
      <p class="stat-label">Total Slots</p>
      <p class="stat-value">${data.total}</p>
      <p class="stat-sub">Configured capacity</p>
    </div>
    <div class="stat-card positive">
      <p class="stat-label">Free Slots</p>
      <p class="stat-value">${empty}</p>
      <p class="stat-sub">${freePercent}% available</p>
    </div>
    <div class="stat-card alert">
      <p class="stat-label">Occupied Slots</p>
      <p class="stat-value">${occupied}</p>
      <p class="stat-sub">${occupancy}% in use</p>
    </div>
    <div class="stat-card neutral">
      <p class="stat-label">VIP Free Slots</p>
      <p class="stat-value">${vipFree}</p>
      <p class="stat-sub">of ${vipTotal} VIP spots</p>
    </div>
    <div class="stat-card accent">
      <div class="stat-chart" style="--value: ${occupancy};">
        <span>${occupancy}<small>%</small></span>
      </div>
      <div>
        <p class="stat-label">% Occupancy</p>
        <p class="stat-value">${occupancy}%</p>
        <p class="stat-sub">${occupied} of ${data.total} slots</p>
      </div>
    </div>
  `;
}

/* ---------- render slots ---------- */
function renderSlots(container, data, options = {}) {
  if (!container) return;
  const { readOnly = false, highlights = [], onUpdate } = options;
  const highlightSet = new Set(highlights);
  container.innerHTML = "";
  data.slots.forEach((slotData, idx) => {
    const slot = document.createElement("div");
    slot.className = `slot ${slotData.status} type-${slotData.type}${readOnly ? " read-only" : ""}`;
    if (highlightSet.has(idx)) slot.classList.add("highlight");
    slot.setAttribute("role", "button");
    slot.tabIndex = readOnly ? -1 : 0;

    const head = document.createElement("div");
    head.className = "slot-head";
    head.innerHTML = `<strong>Slot ${idx + 1}</strong>`;

    const badge = document.createElement("span");
    badge.className = `type-badge type-${slotData.type}`;
    const meta = TYPES[slotData.type];
    badge.textContent = `${meta.icon} ${meta.label}`;
    head.appendChild(badge);

    const statusText = document.createElement("div");
    statusText.className = "slot-status";
    statusText.textContent = slotData.status === STATUS.EMPTY ? "Empty" : "Occupied";

    const timers = document.createElement("div");
    timers.className = "slot-timers";

    const currentTimer = document.createElement("p");
    currentTimer.className = "slot-timer slot-timer-current";
    currentTimer.textContent = getCurrentTimerText(slotData);

    const previousTimer = document.createElement("p");
    previousTimer.className = "slot-timer slot-timer-previous";
    previousTimer.textContent = getPreviousTimerText(slotData);

    if (readOnly) {
      const aiHint = document.createElement("p");
      aiHint.className = "slot-ai-hint";
      aiHint.textContent = "";
      timers.appendChild(aiHint);
      timers.appendChild(currentTimer);
      timers.appendChild(previousTimer);
    } else {
      timers.append(currentTimer, previousTimer);
    }

    slot.append(head, statusText, timers);

    if (!readOnly) {
      slot.addEventListener("click", () => {
        const updated = toggleSlot(idx);
        onUpdate?.(updated);
      });
      slot.addEventListener("keydown", (evt) => {
        if (evt.key === "Enter" || evt.key === " ") {
          evt.preventDefault();
          slot.click();
        }
      });

      const typeWrap = document.createElement("div");
      typeWrap.className = "type-select-wrapper";
      const select = document.createElement("select");
      select.className = "type-select";
      TYPE_KEYS.forEach((key) => {
        const option = document.createElement("option");
        option.value = key;
        option.textContent = TYPES[key].label;
        select.appendChild(option);
      });
      select.value = slotData.type;
      select.addEventListener("click", (evt) => evt.stopPropagation());
      select.addEventListener("change", (evt) => {
        const updated = setSlotType(idx, evt.target.value);
        onUpdate?.(updated);
      });
      typeWrap.appendChild(select);
      slot.appendChild(typeWrap);
    } else {
      slot.classList.add("read-only");
    }

    container.appendChild(slot);
  });
}

/* ---------- slot timer updates & AI annotation ---------- */
function updateSlotTimers(container, data) {
  if (!container) return;
  const now = nowMs();
  const slotElements = container.querySelectorAll(".slot");
  slotElements.forEach((slotEl, idx) => {
    const slotData = data.slots[idx];
    if (!slotData) return;
    const currentEl = slotEl.querySelector(".slot-timer-current");
    const previousEl = slotEl.querySelector(".slot-timer-previous");
    const aiHint = slotEl.querySelector(".slot-ai-hint");
    if (currentEl) currentEl.textContent = getCurrentTimerText(slotData, now);
    if (previousEl) previousEl.textContent = getPreviousTimerText(slotData);
    if (aiHint) {
      // fill later by annotateSlotProbabilities
    }
  });
}

/* ---------- main loops & inits ---------- */
function startSlotTimerLoop(page, containerId) {
  clearInterval(timerIntervals[page]);
  timerIntervals[page] = setInterval(() => {
    const container = document.getElementById(containerId);
    if (!container) return;
    const data = latestData[page];
    if (!data) return;
    updateSlotTimers(container, data);
    computePredictions(data, AI_CONFIG.horizonMinutes).then(pred => {
      updatePredictionDisplay(page, pred);
    });
    if (page === "user") annotateSlotProbabilities(container, data);
  }, 1000);
}

/* ---------- page init functions ---------- */
function initAdminPage() {
  const totalInput = document.getElementById("totalInput");
  const statsEl = document.getElementById("adminStats");
  const gridEl = document.getElementById("adminSlotGrid");

  const render = (payload) => {
    latestData.admin = payload;
    if (totalInput) totalInput.value = payload.total;
    renderStats(statsEl, payload);
    renderAIPanel("admin", payload);
    const highlights = applySearchHighlights("admin", payload);
    renderSlots(gridEl, payload, { highlights, onUpdate: render });
    updateSlotTimers(gridEl, payload);
  };

  render(ensureData());
  setupSearchInputs("admin", render);
  startSlotTimerLoop("admin", "adminSlotGrid");

  const applyBtn = document.getElementById("applyTotal");
  applyBtn?.addEventListener("click", () => {
    const newTotal = Number(totalInput.value);
    const updated = setTotalSlots(newTotal);
    render(updated);
  });

  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) {
      const updated = readStorage() ?? ensureData();
      render(updated);
    }
  });
}

function initUserPage() {
  const statsEl = document.getElementById("userStats");
  const gridEl = document.getElementById("userSlotGrid");

  const render = (payload) => {
    latestData.user = payload;
    renderStats(statsEl, payload);
    renderAIPanel("user", payload);
    const highlights = applySearchHighlights("user", payload);
    renderSlots(gridEl, payload, { readOnly: true, highlights });
    updateSlotTimers(gridEl, payload);
    annotateSlotProbabilities(gridEl, payload);
  };

  render(ensureData());
  setupSearchInputs("user", render);
  startSlotTimerLoop("user", "userSlotGrid");

  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) {
      const updated = readStorage() ?? ensureData();
      render(updated);
    }
  });

  initChatAssistant(); // futuristic assistant handlers
}

/* ---------- Prediction math (EWMA exponential fallback) ---------- */
function probFreeAtHorizon_exp(slot, horizonMinutes) {
  const t = Math.max(0, Math.round(horizonMinutes * 60));
  const meanFree = slot.avgFreeDuration > 0 ? slot.avgFreeDuration : AI_CONFIG.fallbackMeanSeconds;
  const meanOcc = slot.avgOccupiedDuration > 0 ? slot.avgOccupiedDuration : AI_CONFIG.fallbackMeanSeconds;
  if (slot.status === STATUS.EMPTY) return Math.exp(-t / meanFree);
  return 1 - Math.exp(-t / meanOcc);
}

/* ---------- TF.js model wrapper ---------- */
let TFModel = null;

function initTFModel() {
  if (!window.tf) return null;
  if (TFModel) return TFModel;

  TFModel = {
    ready: false,
    model: null,
    xs: [],
    ys: [],
    addSample(sample, label) {
      // sample: {avgFree, avgOcc, status, horizon}
      this.xs.push([sample.avgFree || 0, sample.avgOcc || 0, sample.status ? 1 : 0, sample.horizon || AI_CONFIG.horizonMinutes*60]);
      this.ys.push([label]);
    },
    async buildAndTrain(initialEpochs = AI_CONFIG.tfEpochs) {
      // simple dense model
      try {
        const model = tf.sequential();
        model.add(tf.layers.dense({ inputShape: [4], units: 16, activation: "relu" }));
        model.add(tf.layers.dense({ units: 8, activation: "relu" }));
        model.add(tf.layers.dense({ units: 1, activation: "sigmoid" }));
        const opt = tf.train.adam(AI_CONFIG.tfLearningRate);
        model.compile({ optimizer: opt, loss: "binaryCrossentropy" });

        // prepare data
        const xs = tf.tensor2d(this.xs);
        const ys = tf.tensor2d(this.ys);
        await model.fit(xs, ys, { epochs: Math.min(50, initialEpochs), batchSize: AI_CONFIG.tfBatchSize, verbose: 0 });
        xs.dispose(); ys.dispose();
        this.model = model;
        this.ready = true;
        console.info("TFModel: trained and ready");
      } catch (e) {
        console.warn("TFModel build/train failed", e);
        this.ready = false;
        this.model = null;
      }
    },
    async trainMini() {
      if (!this.model || !this.ready) return;
      // use latest few samples to continue training
      try {
        const recentCount = Math.min(64, this.xs.length);
        const xs = tf.tensor2d(this.xs.slice(-recentCount));
        const ys = tf.tensor2d(this.ys.slice(-recentCount));
        await this.model.fit(xs, ys, { epochs: 6, batchSize: Math.min(AI_CONFIG.tfBatchSize, recentCount), verbose: 0 });
        xs.dispose(); ys.dispose();
      } catch (e) {
        console.warn("TFModel mini-train failed", e);
      }
    },
    predictSamples(samples) {
      // samples: array of [avgFree, avgOcc, status, horizon]
      if (!this.model || !this.ready) return null;
      try {
        const t = tf.tensor2d(samples);
        const out = this.model.predict(t);
        const arr = out.dataSync();
        t.dispose(); out.dispose();
        return Array.from(arr);
      } catch (e) { console.warn("TF predict error", e); return null; }
    }
  };

  return TFModel;
}

/* ---------- build initial dataset from exponential baseline and train TF if enough samples ---------- */
async function seedAndTrainTF(data) {
  if (!window.tf) return null;
  const tfm = initTFModel();
  tfm.xs = [];
  tfm.ys = [];
  const horizonS = AI_CONFIG.horizonMinutes * 60;
  data.slots.forEach(slot => {
    const label = probFreeAtHorizon_exp(slot, AI_CONFIG.horizonMinutes);
    // convert label to binary-ish target for classification: scaled to 0..1
    const cl = Math.max(0, Math.min(1, label));
    tfm.addSample({ avgFree: slot.avgFreeDuration, avgOcc: slot.avgOccupiedDuration, status: slot.status === STATUS.EMPTY ? 1 : 0, horizon: horizonS }, cl);
  });
  if (tfm.xs.length >= AI_CONFIG.minSamplesToTrain) {
    await tfm.buildAndTrain();
  }
}

/* ---------- compute predictions (use TF if available otherwise exponential) ---------- */
async function computePredictions(data, horizonMinutes = AI_CONFIG.horizonMinutes) {
  const perSlotProbs = [];
  const horizonS = horizonMinutes * 60;
  const tfm = TFModel && TFModel.ready ? TFModel : null;
  const samples = data.slots.map(slot => [slot.avgFreeDuration || 0, slot.avgOccupiedDuration || 0, slot.status === STATUS.EMPTY ? 1 : 0, horizonS]);
  if (tfm) {
    const preds = tfm.predictSamples(samples);
    if (preds && preds.length === samples.length) {
      for (let i=0;i<preds.length;i++) perSlotProbs.push(Math.min(1, Math.max(0, preds[i])));
      const expectedFree = perSlotProbs.reduce((s,p)=> s+p, 0);
      return { horizonMinutes, perSlotProbs, expectedFree };
    }
  }
  // fallback
  data.slots.forEach(slot => perSlotProbs.push(probFreeAtHorizon_exp(slot, horizonMinutes)));
  const expectedFree = perSlotProbs.reduce((s,p)=> s+p,0);
  return { horizonMinutes, perSlotProbs, expectedFree };
}

/* ---------- Prediction interpretation ---------- */
function interpretPrediction(value) {
  if (value <= 1) return { label: "Very Low Availability", color: "red" };
  if (value <= 4) return { label: "Low Availability", color: "orange" };
  if (value <= 8) return { label: "Moderate Availability", color: "gold" };
  if (value <= 12) return { label: "Good Availability", color: "green" };
  return { label: "High Availability", color: "limegreen" };
}
function updatePredictionDisplay(page, pred) {
  const valueEl = document.getElementById(`${page}PredictionValue`);
  const meaningEl = document.getElementById(`${page}PredictionMeaning`);

  if (!valueEl || !meaningEl) return;

  const expectedRounded = pred.expectedFree.toFixed(1);
  const meaning = interpretPrediction(pred.expectedFree);

  valueEl.textContent = expectedRounded;
  meaningEl.textContent = meaning.label;
  meaningEl.style.color = meaning.color;
  valueEl.style.color = meaning.color;
}



/* ---------- recommendation ---------- */
function computeRecommendation(data, horizonMinutes = AI_CONFIG.horizonMinutes, userPref = {}) {
  const predictions = { perSlotProbs: data.slots.map(s => probFreeAtHorizon_exp(s, horizonMinutes)) };
  const scores = data.slots.map((slot, idx) => {
    let score = 0;
    if (slot.status === STATUS.EMPTY) score += AI_CONFIG.scoreWeights.emptyBase;
    if (slot.type === "vip" && userPref.preferVIP) score += AI_CONFIG.scoreWeights.vipBonus;
    if (slot.type === "handicapped") {
      score += userPref.needsHandicapped ? AI_CONFIG.scoreWeights.handicappedBonus : -40;
    }
    if (slot.avgFreeDuration && slot.avgFreeDuration > AI_CONFIG.fallbackMeanSeconds / 2) score += AI_CONFIG.scoreWeights.avgFreeBonus;
    score -= idx * AI_CONFIG.proximityWeight;
    score += (predictions.perSlotProbs[idx] || 0) * 20;
    return { idx, score };
  });
  scores.sort((a,b)=> b.score - a.score);
  const best = scores[0];
  return { bestIndex: best ? best.idx : -1, bestScore: best ? best.score : 0, scores };
}

/* ---------- annotate slot probabilities in user grid ---------- */
async function annotateSlotProbabilities(container, data) {
  const pred = await computePredictions(data, AI_CONFIG.horizonMinutes);
  const slotElements = container.querySelectorAll(".slot");
  slotElements.forEach((slotEl, idx) => {
    const aiHint = slotEl.querySelector(".slot-ai-hint");
    if (!aiHint) return;
    const p = pred.perSlotProbs[idx] ?? 0;
    const percent = Math.round(p * 100);
    const text = data.slots[idx].status === STATUS.EMPTY
      ? `P(still free in ${AI_CONFIG.horizonMinutes}m): ${percent}%`
      : `P(free within ${AI_CONFIG.horizonMinutes}m): ${percent}%`;
    aiHint.textContent = text;
  });
}

/* ---------- render AI control panel (futuristic) ---------- */
function renderAIPanel(page, data) {
  const containerId = `${page}AiPanel`;
  const panel = document.getElementById(containerId);
  if (!panel) return;
  computePredictions(data, AI_CONFIG.horizonMinutes).then(pred => {
    const rec = computeRecommendation(data, AI_CONFIG.horizonMinutes, { preferVIP: false, needsHandicapped: false });
    const expectedRounded = pred.expectedFree.toFixed(1);
    // Apply interpretation (color + label)
const interpretation = interpretPrediction(pred.expectedFree);

setTimeout(() => {
  const predictionMeaningEl = document.getElementById(`${page}PredictionMeaning`);
  const predictionValueEl = document.getElementById(`${page}PredictionValue`);

  if (predictionMeaningEl && predictionValueEl) {
    predictionMeaningEl.textContent = interpretation.label;
    predictionMeaningEl.style.color = interpretation.color;
    predictionValueEl.style.color = interpretation.color;
  }
}, 50);

    panel.innerHTML = `
      <div class="ai-panel-row futuristic">
        <div class="ai-pred">
          <p class="stat-label">Prediction (${pred.horizonMinutes} min)</p>
          <p id="${page}PredictionValue" class="stat-value neon">${expectedRounded}</p>
          <p class="stat-sub">Expected free slots in ${pred.horizonMinutes} minutes</p>
          <p id="${page}PredictionMeaning" class="prediction-meaning"></p>
        </div>

        <div class="ai-rec">
          <p class="stat-label">Recommendation</p>
          <p class="stat-value neon">Slot ${(rec.bestIndex >= 0) ? rec.bestIndex + 1 : "--"}</p>
          <p class="stat-sub">Score ${(rec.bestScore ? rec.bestScore.toFixed(1) : "--")}</p>
          <div style="display:flex;gap:8px;margin-top:8px;">
            <input id="${page}AiHorizon" type="number" min="1" max="60" step="1" value="${AI_CONFIG.horizonMinutes}" style="width:90px;padding:8px;border-radius:8px;border:1px solid var(--border)" />
            <button class="btn" id="${page}AiApply">Apply</button>
            <button class="btn ghost" id="${page}AiHighlight">Highlight</button>
          </div>
        </div>
      </div>
      <small style="color:var(--muted);display:block;margin-top:8px">Client-only model. TF.js used for adaptive predictions.</small>
    `;

    const input = document.getElementById(`${page}AiHorizon`);
    const apply = document.getElementById(`${page}AiApply`);
    const hl = document.getElementById(`${page}AiHighlight`);

    apply?.addEventListener("click", () => {
      const v = Number(input.value) || AI_CONFIG.horizonMinutes;
      AI_CONFIG.horizonMinutes = Math.max(1, Math.min(60, v));
      const updated = ensureData();
      if (page === "admin") renderAdminHack(updated);
      else renderUserHack(updated);
    });

    hl?.addEventListener("click", () => {
      const recNew = computeRecommendation(data, AI_CONFIG.horizonMinutes, { preferVIP: false, needsHandicapped: false });
      const idx = recNew.bestIndex;
      if (idx >= 0) {
        const q = `slot ${idx + 1}`;
        const inputEl = document.getElementById(`${page}Search`);
        if (inputEl) {
          inputEl.value = q;
          searchQueries[page] = q;
          inputEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    });
  });
}

/* ---------- small render helpers to reuse page rendering logic ---------- */
function renderAdminHack(payload) {
  writeStorage(payload);
  const updated = readStorage() ?? ensureData();
  const statsEl = document.getElementById("adminStats");
  const gridEl = document.getElementById("adminSlotGrid");
  if (!statsEl || !gridEl) return;
  const highlights = applySearchHighlights("admin", updated);
  renderStats(statsEl, updated);
  renderAIPanel("admin", updated);
  renderSlots(gridEl, updated, { highlights, onUpdate: (p) => { latestData.admin = p; renderAIPanel("admin", p); }});
  updateSlotTimers(gridEl, updated);
}

function renderUserHack(payload) {
  writeStorage(payload);
  const updated = readStorage() ?? ensureData();
  const statsEl = document.getElementById("userStats");
  const gridEl = document.getElementById("userSlotGrid");
  if (!statsEl || !gridEl) return;
  const highlights = applySearchHighlights("user", updated);
  renderStats(statsEl, updated);
  renderAIPanel("user", updated);
  renderSlots(gridEl, updated, { readOnly: true, highlights });
  updateSlotTimers(gridEl, updated);
  annotateSlotProbabilities(gridEl, updated);
}

/* ---------- Voice button: attach to search input + futuristic mic animation ---------- */
function attachVoiceButtonToSearch(page, inputEl) {
  if (!inputEl || inputEl.dataset.hasVoiceButton) return;
  inputEl.dataset.hasVoiceButton = "1";

  const wrapper = document.createElement("div");
  wrapper.style.display = "inline-flex";
  wrapper.style.gap = "0.6rem";
  wrapper.style.alignItems = "center";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ai-mic-btn";
  btn.title = "Voice search";
  btn.innerHTML = `<span class="mic-icon">🎤</span>`;

  // insert btn right after input
  inputEl.parentElement?.appendChild(wrapper);
  wrapper.appendChild(inputEl);
  wrapper.appendChild(btn);

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    btn.disabled = true;
    btn.title = "Voice not supported";
    return;
  }

  const recog = new SpeechRecognition();
  recog.lang = "en-US";
  recog.interimResults = false;
  recog.maxAlternatives = 1;

  let listening = false;
  btn.addEventListener("click", () => {
    if (listening) { recog.stop(); return; }
    try { recog.start(); } catch {}
  });

  recog.addEventListener("start", () => {
    listening = true; btn.classList.add("listening");
    btn.innerHTML = `<span class="mic-icon">🎙️</span>`;
  });
  recog.addEventListener("end", () => {
    listening = false; btn.classList.remove("listening");
    btn.innerHTML = `<span class="mic-icon">🎤</span>`;
  });
  recog.addEventListener("error", (e) => {
    listening = false; btn.classList.remove("listening");
    btn.innerHTML = `<span class="mic-icon">🎤</span>`;
    console.warn("Speech error", e);
    alert("Voice recognition error. Check mic permissions.");
  });
  recog.addEventListener("result", (ev) => {
    const transcript = (ev.results && ev.results[0] && ev.results[0][0].transcript) || "";
    if (!transcript) return;
    const input = document.getElementById(`${page}Search`);
    if (input) {
      input.value = transcript;
      searchQueries[page] = transcript;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

/* ---------- TF.js bootstrap: seed and train (using exponential baseline for seed) ---------- */
document.addEventListener("DOMContentLoaded", () => {
  // init visual theme and pages
  initThemeToggle();
  const page = document.body.dataset.page;
  if (page === "admin") initAdminPage();
  if (page === "user") initUserPage();

  // init TF model (if available), seed with baseline then train
  const data = ensureData();
  if (window.tf) {
    initTFModel();
    seedAndTrainTF(data).then(()=> {
      console.info("TF seed/train completed (if enough data).");
      // if model ready, attach to TFModel variable (already set in initTFModel)
    }).catch(e => console.warn("TF seed train error", e));
  }
});

/* ---------- storage event for theme sync ---------- */
window.addEventListener("storage", (event) => {
  if (event.key === THEME_KEY) applyThemePreference(event.newValue);
  if (event.key === STORAGE_KEY) {
    const updated = readStorage() ?? ensureData();
    // update whichever page is open
    const page = document.body.dataset.page;
    if (page === "admin") renderAdminHack(updated);
    if (page === "user") renderUserHack(updated);
  }
});

/* ---------- Chat assistant (simple rule-based + uses computeRecommendation) ---------- */
function initChatAssistant() {
  const openBtn = document.getElementById("aiChatOpen");
  const panel = document.getElementById("aiChatPanel");
  const closeBtn = document.getElementById("aiClose");
  const body = document.getElementById("aiChatBody");
  const input = document.getElementById("aiChatInput");
  const send = document.getElementById("aiSendBtn");
  const voice = document.getElementById("aiVoiceBtn");

  if (!openBtn || !panel) return;
  openBtn.addEventListener("click", () => panel.classList.toggle("hidden"));
  closeBtn?.addEventListener("click", () => panel.classList.add("hidden"));

  function appendBot(text) {
    const el = document.createElement("div"); el.className = "ai-chat-row bot"; el.textContent = text; body.appendChild(el); body.scrollTop = body.scrollHeight;
  }
  function appendUser(text) {
    const el = document.createElement("div"); el.className = "ai-chat-row user"; el.textContent = text; body.appendChild(el); body.scrollTop = body.scrollHeight;
  }

  send?.addEventListener("click", () => {
    const q = input.value.trim();
    if (!q) return;
    appendUser(q);
    input.value = "";
    handleChatQuery(q).then(res => appendBot(res));
  });

  // small voice assistant button inside chat
  if (voice) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) voice.disabled = true;
    else {
      const recog = new SpeechRecognition();
      recog.lang = "en-US"; recog.interimResults = false; recog.maxAlternatives = 1;
      voice.addEventListener("click", () => {
        try { recog.start(); } catch {}
      });
      recog.addEventListener("result", (ev) => {
        const transcript = (ev.results && ev.results[0] && ev.results[0][0].transcript) || "";
        if (!transcript) return;
        appendUser(transcript);
        handleChatQuery(transcript).then(res => appendBot(res));
      });
    }
  }
}

async function handleChatQuery(text) {
  const q = text.toLowerCase();
  const data = ensureData();
  if (q.includes("nearest")) {
    const res = runSlotSearch(q, data);
    if (res.indices.length) return `Nearest match: Slot ${res.indices[0] + 1}.`;
    return `Couldn't find a nearest match right now.`;
  }
  if (q.includes("recommend") || q.includes("suggest")) {
    const rec = computeRecommendation(data, AI_CONFIG.horizonMinutes, { preferVIP: q.includes("vip"), needsHandicapped: q.includes("handicap") || q.includes("handicapped") });
    if (rec.bestIndex >= 0) return `I recommend Slot ${rec.bestIndex + 1} (score ${rec.bestScore.toFixed(1)}). Click Highlight to show it.`;
    return `No recommendation available right now.`;
  }
  if (q.includes("predict") || q.includes("expected") || q.includes("how many")) {
    const pred = await computePredictions(data, AI_CONFIG.horizonMinutes);
    return `Expected free slots in ${pred.horizonMinutes} minutes: ${pred.expectedFree.toFixed(1)}.`;
  }
  // fallback: run as search
  const res = runSlotSearch(q, data);
  if (res.indices.length) return res.message;
  return "Sorry — I didn't understand. Try: 'nearest empty', 'recommend slot', or 'predict'.";
}
