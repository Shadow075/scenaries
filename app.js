import {
  ACTION_MODES,
  ARCHETYPES,
  DEFAULT_SPEAKERS,
  FORMATS,
  GUARDRAILS,
  RANDOM_NAMES,
  RANDOM_SETTINGS,
  RANDOM_STYLE_NOTES,
  RANDOM_TOPICS,
  TONE_PRESETS,
} from './presets.js';
import {
  buildActionPrompt,
  buildCriticPrompt,
  buildHooksPrompt,
  buildScriptPrompt,
  buildSystemPrompt,
  getWordLimit,
} from './prompts.js';
import { extractJson, generateText, isApiConfigured } from './api.js';

const STORAGE_KEY = 'stopvoda_state_v1';
const API_KEY_STORAGE = 'stopvoda_api_v1';
const HISTORY_KEY = 'stopvoda_history_v1';

const defaultState = {
  topic: '',
  formatId: 'argument',
  duration: 60,
  setting: '',
  speakerCount: 3,
  speakers: DEFAULT_SPEAKERS.map((s) => ({ ...s })),
  tonePresetId: 'kitchen',
  sliders: {
    absurdity: 35,
    edginess: 60,
    humorDensity: 55,
    tempo: 72,
    irony: 65,
  },
  styleNote: '',
  guardrails: Object.fromEntries(GUARDRAILS.map((g) => [g.id, g.default])),
  customBanned: 'кринж, краш, жиза, лайфхак, ор выше гор',
  profanity: 'none',
  hooks: [],
  selectedHookIndex: null,
  scriptText: '',
  criticResult: null,
};

const defaultApiConfig = {
  provider: 'gemini',
  geminiKey: '',
  geminiModel: 'gemini-2.5-flash',
  openaiBaseUrl: 'https://openrouter.ai/api/v1',
  openaiKey: '',
  openaiModel: 'meta-llama/llama-3.3-70b-instruct:free',
};

let state = loadJson(STORAGE_KEY, defaultState, true);
let apiConfig = { ...defaultApiConfig, ...loadJson(API_KEY_STORAGE, {}) };
let history = loadJson(HISTORY_KEY, []);
let editMode = false;
let isBusy = false;
let currentInspectorTab = 'system';

const $ = (id) => document.getElementById(id);

function loadJson(key, fallback, merge = false) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    if (merge && typeof fallback === 'object' && !Array.isArray(fallback)) {
      return {
        ...structuredClone(fallback),
        ...parsed,
        sliders: { ...fallback.sliders, ...(parsed.sliders || {}) },
        guardrails: { ...fallback.guardrails, ...(parsed.guardrails || {}) },
      };
    }
    return parsed;
  } catch {
    return structuredClone(fallback);
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function saveApiConfig() {
  localStorage.setItem(API_KEY_STORAGE, JSON.stringify(apiConfig));
}

function saveHistory() {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 40)));
  $('historyCount').textContent = String(history.length);
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

function setBanner(text, type = 'info', loading = false) {
  const banner = $('statusBanner');
  banner.className = `status-banner ${type}`;
  $('statusText').textContent = text;
  $('statusSpinner').classList.toggle('hidden', !loading);
}

function hideBanner() {
  $('statusBanner').classList.add('hidden');
}

function setBusy(busy) {
  isBusy = busy;
  ['btnGenHooks', 'btnGenFull', 'btnRunCritic', 'btnRandomFull', 'btnShuffle'].forEach((id) => {
    const el = $(id);
    if (el) el.disabled = busy;
  });
  document.querySelectorAll('.chip-action').forEach((btn) => (btn.disabled = busy));
}

function pickRandom(arr, exclude = null) {
  const pool = exclude !== null && arr.length > 1 ? arr.filter((x) => x !== exclude) : arr;
  return pool[Math.floor(Math.random() * pool.length)];
}

function shuffleArr(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function clamp(v, min = 10, max = 95) {
  return Math.max(min, Math.min(max, Math.round(v)));
}

function randomizeAll() {
  state.topic = pickRandom(RANDOM_TOPICS, state.topic);
  state.formatId = pickRandom(FORMATS).id;
  state.duration = pickRandom([30, 45, 45, 60, 60, 60, 75]);
  state.setting = pickRandom(RANDOM_SETTINGS, state.setting);
  state.speakerCount = pickRandom([2, 3, 3, 4]);

  const pickedNames = shuffleArr(RANDOM_NAMES).slice(0, 4);
  const pickedArchs = shuffleArr(ARCHETYPES).slice(0, 4);
  state.speakers = pickedNames.map((name, i) => ({
    name,
    archetype: pickedArchs[i].id,
    habit: pickedArchs[i].habit,
  }));

  const preset = pickRandom(TONE_PRESETS);
  state.tonePresetId = preset.id;
  state.sliders = {
    absurdity: clamp(preset.sliders.absurdity + (Math.random() * 30 - 15)),
    edginess: clamp(preset.sliders.edginess + (Math.random() * 30 - 15)),
    humorDensity: clamp(preset.sliders.humorDensity + (Math.random() * 30 - 15)),
    tempo: clamp(preset.sliders.tempo + (Math.random() * 24 - 12)),
    irony: clamp(preset.sliders.irony + (Math.random() * 30 - 15)),
  };
  state.styleNote = pickRandom(RANDOM_STYLE_NOTES, state.styleNote);

  // Держим анти-кринж и анти-воду включёнными, чтобы рандом не скатывался в чушь
  state.guardrails = Object.fromEntries(GUARDRAILS.map((g) => [g.id, true]));
  state.profanity = pickRandom(['none', 'none', 'mild']);

  state.hooks = [];
  state.selectedHookIndex = null;
  editMode = false;

  saveState();
  renderSidebarControls();
  renderHooks();
  renderScript();
}

function runRandomFull() {
  if (isBusy) return;
  randomizeAll();
  const fmt = FORMATS.find((f) => f.id === state.formatId)?.label || '';
  if (!isApiConfigured(apiConfig)) {
    openModal('modalPrompts');
    selectInspectorTab('script');
    setBanner(`Рандом готов (${fmt}, ${state.speakerCount} чел., ${state.duration} сек). API-ключ не задан — копируйте готовый промт!`, 'info');
    return;
  }
  showToast(`Рандом: ${fmt} · ${state.speakerCount} чел. · ${state.duration} сек`);
  runGenerateScript(null, true);
}

async function copyText(text, label = 'Скопировано') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(label);
  }
}

function switchTab(tabName) {
  document.querySelectorAll('.pipe-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  $('tabHooks').classList.toggle('active', tabName === 'hooks');
  $('tabScript').classList.toggle('active', tabName === 'script');
  $('tabCritic').classList.toggle('active', tabName === 'critic');
}

function updateApiBadge() {
  const dot = $('apiStatusDot');
  const label = $('apiStatusLabel');
  if (apiConfig.provider === 'manual') {
    dot.classList.remove('connected');
    label.textContent = 'Режим промтов';
  } else if (isApiConfigured(apiConfig)) {
    dot.classList.add('connected');
    label.textContent = apiConfig.provider === 'gemini' ? `Gemini · ${apiConfig.geminiModel.replace('gemini-', '')}` : 'OpenAI-API готов';
  } else {
    dot.classList.remove('connected');
    label.textContent = 'Подключить API';
  }
}

function renderSidebarControls() {
  // Formats
  const fmtSel = $('formatSelect');
  fmtSel.innerHTML = FORMATS.map(
    (f) => `<option value="${f.id}">${f.label}</option>`
  ).join('');
  fmtSel.value = state.formatId;

  $('topicInput').value = state.topic;
  $('durationSelect').value = String(state.duration);
  $('settingInput').value = state.setting;
  $('styleNoteInput').value = state.styleNote;
  $('customBannedInput').value = state.customBanned;
  $('profanitySelect').value = state.profanity || 'none';

  // Tone presets
  const toneBox = $('tonePresets');
  toneBox.innerHTML = TONE_PRESETS.map(
    (t) =>
      `<button type="button" class="chip-preset ${state.tonePresetId === t.id ? 'active' : ''}" data-tone="${t.id}" title="${t.note}">${t.label}</button>`
  ).join('');
  toneBox.querySelectorAll('.chip-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = TONE_PRESETS.find((t) => t.id === btn.dataset.tone);
      if (!preset) return;
      state.tonePresetId = preset.id;
      state.sliders = { ...preset.sliders };
      saveState();
      syncSliders();
      renderSidebarControls();
      showToast(`Тон: ${preset.label}`);
    });
  });

  syncSliders();

  // Guardrails
  const gBox = $('guardrailsList');
  gBox.innerHTML = GUARDRAILS.map(
    (g) => `
      <label class="toggle-item">
        <input type="checkbox" data-guardrail="${g.id}" ${state.guardrails[g.id] ? 'checked' : ''}>
        <span>
          <span class="toggle-title">${g.title}</span>
          <span class="toggle-desc">${g.desc}</span>
        </span>
      </label>`
  ).join('');
  gBox.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', () => {
      state.guardrails[cb.dataset.guardrail] = cb.checked;
      saveState();
    });
  });

  renderSpeakers();
}

function syncSliders() {
  const map = [
    ['sliderAbsurdity', 'valAbsurdity', 'absurdity'],
    ['sliderEdginess', 'valEdginess', 'edginess'],
    ['sliderHumorDensity', 'valHumorDensity', 'humorDensity'],
    ['sliderTempo', 'valTempo', 'tempo'],
    ['sliderIrony', 'valIrony', 'irony'],
  ];
  map.forEach(([inputId, valId, key]) => {
    $(inputId).value = state.sliders[key];
    $(valId).textContent = state.sliders[key];
  });
}

function renderSpeakers() {
  document.querySelectorAll('.count-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.count) === state.speakerCount);
  });

  const box = $('speakersContainer');
  box.innerHTML = '';

  for (let i = 0; i < state.speakerCount; i++) {
    const sp = state.speakers[i] || DEFAULT_SPEAKERS[i];
    const card = document.createElement('div');
    card.className = 'speaker-card';
    card.dataset.idx = String(i);
    card.innerHTML = `
      <div class="speaker-row">
        <input class="speaker-name" type="text" value="${escapeAttr(sp.name)}" placeholder="ИМЯ" maxlength="16">
        <select class="speaker-arch">
          ${ARCHETYPES.map(
            (a) => `<option value="${a.id}" ${a.id === sp.archetype ? 'selected' : ''}>${a.label}</option>`
          ).join('')}
        </select>
      </div>
      <input class="speaker-habit" type="text" value="${escapeAttr(sp.habit)}" placeholder="Манера речи (короткие фразы, сарказм, цифры...)">
    `;

    card.querySelector('.speaker-name').addEventListener('input', (e) => {
      state.speakers[i].name = e.target.value;
      saveState();
    });
    card.querySelector('.speaker-arch').addEventListener('change', (e) => {
      const arch = ARCHETYPES.find((a) => a.id === e.target.value);
      state.speakers[i].archetype = e.target.value;
      if (arch) {
        state.speakers[i].habit = arch.habit;
        card.querySelector('.speaker-habit').value = arch.habit;
      }
      saveState();
    });
    card.querySelector('.speaker-habit').addEventListener('input', (e) => {
      state.speakers[i].habit = e.target.value;
      saveState();
    });

    box.appendChild(card);
  }
}

function renderHooks() {
  const list = $('hooksList');
  if (!state.hooks || !state.hooks.length) {
    list.innerHTML = `
      <div class="empty-card">
        <div class="empty-title">Пока нет хуков</div>
        <p>Введите тему слева и нажмите <strong>«Сгенерировать хуки»</strong> (или сразу <strong>«Сценарий + Критик»</strong>). Если API-ключ не задан — скопируйте промт и вставьте его в бесплатный чат Gemini / ChatGPT.</p>
      </div>`;
    return;
  }

  list.innerHTML = state.hooks
    .map(
      (h, idx) => `
      <article class="hook-card">
        <div class="hook-angle">${escapeHtml(h.angle || `Вариант ${idx + 1}`)}</div>
        <div class="hook-title">${escapeHtml(h.title || '')}</div>
        <div class="hook-opener">${escapeHtml(h.opener || '')}</div>
        <div class="hook-why">${escapeHtml(h.why || '')}</div>
        <button type="button" class="btn btn-secondary btn-sm" data-pick-hook="${idx}">
          Написать сценарий с этим хуком
        </button>
      </article>`
    )
    .join('');

  list.querySelectorAll('[data-pick-hook]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.pickHook);
      state.selectedHookIndex = idx;
      saveState();
      runGenerateScript(state.hooks[idx]);
    });
  });
}

function analyzeScript(text) {
  const lines = (text || '').split(/\r?\n/);
  let spokenWords = 0;
  let dialogueLines = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^\[[\d:–\-—\s]+\]$/.test(line) || /^\(.*\)$/.test(line)) {
      continue;
    }
    const match = line.match(/^([А-ЯЁA-Z0-9_\-\s]{2,20}):\s*(.+)$/u);
    const spoken = match ? match[2] : line;
    if (match) dialogueLines += 1;
    const clean = spoken.replace(/\([^)]*\)/g, '').trim();
    const words = clean.split(/\s+/).filter((w) => /[а-яёa-z0-9]/i.test(w));
    spokenWords += words.length;
  }

  const paceFactor = 2.15 + (state.sliders.tempo / 100) * 0.6; // words per second
  const estSeconds = spokenWords > 0 ? Math.round(spokenWords / paceFactor) : 0;
  return { spokenWords, dialogueLines, estSeconds };
}

function renderScript() {
  const viewer = $('scriptViewer');
  const editor = $('scriptEditor');
  const pill = $('selectedHookPill');

  const hook = state.selectedHookIndex !== null ? state.hooks[state.selectedHookIndex] : null;
  if (hook) {
    pill.textContent = `Активный хук: ${hook.angle} — ${hook.title}`;
    pill.classList.remove('hidden');
  } else {
    pill.classList.add('hidden');
  }

  const stats = analyzeScript(state.scriptText);
  const limit = getWordLimit(state.duration);
  $('metricWords').textContent = String(stats.spokenWords);
  $('metricWords').className = `metric-val ${stats.spokenWords === 0 ? '' : stats.spokenWords > limit + 10 ? 'over' : 'good'}`;
  $('metricLimit').textContent = String(limit);
  $('metricDuration').textContent = `${stats.estSeconds} сек`;
  $('metricDuration').className = `metric-val ${stats.estSeconds === 0 ? '' : stats.estSeconds > state.duration + 6 ? 'over' : 'good'}`;
  $('metricLines').textContent = String(stats.dialogueLines);

  editor.value = state.scriptText;
  viewer.classList.toggle('hidden', editMode);
  editor.classList.toggle('hidden', !editMode);
  $('btnToggleEdit').textContent = editMode ? 'Готово (просмотр)' : 'Редактировать';

  if (!state.scriptText.trim()) {
    viewer.innerHTML = `
      <div class="empty-card">
        <div class="empty-title">Рабочий стол пуст</div>
        <p>Запустите генерацию или нажмите «Редактировать», чтобы вставить черновик из любого чата и прогнать его через встроенного критика и счётчик хронометража.</p>
      </div>`;
    return;
  }

  const speakerColorMap = new Map();
  state.speakers.forEach((s, i) => {
    speakerColorMap.set((s.name || '').trim().toUpperCase(), i % 4);
  });

  const html = state.scriptText
    .split(/\r?\n/)
    .map((raw) => {
      const line = raw.trim();
      if (!line) return '';
      if (line.startsWith('#')) {
        return `<div class="script-heading">${escapeHtml(line.replace(/^#+\s*/, ''))}</div>`;
      }
      if (/^\[.*\]$/.test(line)) {
        return `<div class="script-time">${escapeHtml(line)}</div>`;
      }
      if (/^\(.*\)$/.test(line)) {
        return `<div class="script-note">${escapeHtml(line)}</div>`;
      }
      const match = line.match(/^([А-ЯЁA-Z0-9_\-\s]{2,20}):\s*(.+)$/u);
      if (match) {
        const spk = match[1].trim().toUpperCase();
        if (!speakerColorMap.has(spk)) {
          speakerColorMap.set(spk, speakerColorMap.size % 4);
        }
        const colorIdx = speakerColorMap.get(spk);
        return `<div class="script-line"><span class="script-spk spk-${colorIdx}">${escapeHtml(spk)}</span><span class="script-text">${escapeHtml(match[2])}</span></div>`;
      }
      return `<div class="script-note" style="padding-left:0">${escapeHtml(line)}</div>`;
    })
    .filter(Boolean)
    .join('');

  viewer.innerHTML = html;
}

function renderCritic() {
  const scoresBox = $('criticScores');
  const body = $('criticBody');
  const applyBtn = $('btnApplyCritic');

  if (!state.criticResult) {
    scoresBox.classList.add('hidden');
    applyBtn.classList.add('hidden');
    body.innerHTML = `
      <div class="empty-card">
        <div class="empty-title">Разбор ещё не запускался</div>
        <p>Когда в редакторе есть сценарий, нажмите <strong>«Прогнать критика»</strong> (или используйте кнопку <strong>«Сценарий + Критик»</strong> для автоматического двойного прохода).</p>
      </div>`;
    return;
  }

  const c = state.criticResult;
  const labels = [
    ['hook', 'Хук (0–3 сек)'],
    ['pacing', 'Темп и ритм'],
    ['humor', 'Живой юмор'],
    ['voices', 'Голоса героев'],
    ['antiFluff', 'Анти-вода'],
  ];

  scoresBox.innerHTML = labels
    .map(([key, label]) => {
      const val = Number(c.scores?.[key] ?? 0);
      const cls = val >= 8 ? 'high' : val >= 6 ? 'mid' : 'low';
      return `<div class="score-card"><div class="score-label">${label}</div><div class="score-val ${cls}">${val}/10</div></div>`;
    })
    .join('');
  scoresBox.classList.remove('hidden');

  const cutsHtml = Array.isArray(c.cuts) && c.cuts.length
    ? `<h4>Что порезал критик</h4><ul>${c.cuts.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`
    : '';

  body.innerHTML = `
    <h4>Вердикт</h4>
    <p>${escapeHtml(c.verdict || '')}</p>
    ${cutsHtml}
    ${c.rewritten ? `<h4>Отжатая версия</h4><div style="font-family:var(--font-mono);font-size:12.5px;white-space:pre-wrap;background:var(--bg-input);padding:14px;border-radius:8px;border:1px solid var(--border);">${escapeHtml(c.rewritten)}</div>` : ''}
  `;

  applyBtn.classList.toggle('hidden', !c.rewritten);
}

function addToHistory(title, scriptText) {
  if (!scriptText || !scriptText.trim()) return;
  const entry = {
    id: Date.now(),
    title: title || state.topic || 'Без названия',
    format: FORMATS.find((f) => f.id === state.formatId)?.label || '',
    speakers: state.speakerCount,
    duration: state.duration,
    date: new Date().toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
    scriptText,
    criticResult: state.criticResult,
  };
  history.unshift(entry);
  history = history.slice(0, 40);
  saveHistory();
}

function renderHistoryList() {
  const box = $('historyList');
  if (!history.length) {
    box.innerHTML = '<div class="empty-card"><div class="empty-title">История пуста</div><p>Сгенерированные сценарии будут автоматически сохраняться здесь.</p></div>';
    return;
  }
  box.innerHTML = history
    .map(
      (item) => `
      <div class="history-item">
        <div class="history-meta">
          <div class="history-topic">${escapeHtml(item.title)}</div>
          <div class="history-sub">${escapeHtml(item.date)} · ${escapeHtml(item.format)} · ${item.speakers} чел. · ${item.duration} сек</div>
        </div>
        <div class="history-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-load-hist="${item.id}">Открыть</button>
          <button type="button" class="btn btn-ghost btn-sm" data-del-hist="${item.id}">&times;</button>
        </div>
      </div>`
    )
    .join('');

  box.querySelectorAll('[data-load-hist]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = history.find((h) => h.id === Number(btn.dataset.loadHist));
      if (!item) return;
      state.scriptText = item.scriptText;
      state.criticResult = item.criticResult || null;
      editMode = false;
      saveState();
      renderScript();
      renderCritic();
      closeModal('modalHistory');
      switchTab('script');
      showToast('Сценарий загружен из истории');
    });
  });

  box.querySelectorAll('[data-del-hist]').forEach((btn) => {
    btn.addEventListener('click', () => {
      history = history.filter((h) => h.id !== Number(btn.dataset.delHist));
      saveHistory();
      renderHistoryList();
    });
  });
}

// --- AI Generation Actions ---
async function runGenerateHooks() {
  if (!state.topic.trim()) {
    setBanner('Сначала напишите тему диалога слева (хотя бы 1 предложение).', 'error');
    $('topicInput').focus();
    return;
  }
  if (!isApiConfigured(apiConfig)) {
    openModal('modalPrompts');
    selectInspectorTab('hooks');
    setBanner('API-ключ не указан — открыл готовый промт для копирования в любой бесплатный чат.', 'info');
    return;
  }

  setBusy(true);
  switchTab('hooks');
  setBanner('Придумываю 4 разных угла и хука...', 'info', true);
  try {
    const raw = await generateText(apiConfig, {
      systemPrompt: buildSystemPrompt(state),
      userPrompt: buildHooksPrompt(state),
      temperature: 0.92,
      jsonMode: true,
    });
    const parsed = extractJson(raw);
    if (!Array.isArray(parsed) || !parsed.length) {
      throw new Error('Модель вернула некорректный список хуков.');
    }
    state.hooks = parsed.slice(0, 4);
    state.selectedHookIndex = null;
    saveState();
    renderHooks();
    setBanner('Готово! Выберите самый цепляющий хук, чтобы развернуть его в сценарий.', 'success');
  } catch (err) {
    setBanner(err.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function runGenerateScript(selectedHook = null, autoCritic = false) {
  if (!state.topic.trim() && !selectedHook) {
    setBanner('Сначала напишите тему диалога слева.', 'error');
    $('topicInput').focus();
    return;
  }
  if (!isApiConfigured(apiConfig)) {
    openModal('modalPrompts');
    selectInspectorTab('script');
    setBanner('API-ключ не указан — открыл готовый промт сценария для копирования.', 'info');
    return;
  }

  setBusy(true);
  editMode = false;
  switchTab('script');
  setBanner('Пишу диалог с таймкодами и ограничителями...', 'info', true);

  try {
    const scriptRaw = await generateText(apiConfig, {
      systemPrompt: buildSystemPrompt(state),
      userPrompt: buildScriptPrompt(state, selectedHook),
      temperature: 0.85,
    });
    state.scriptText = scriptRaw.replace(/^```\w*\s*/i, '').replace(/\s*```$/i, '').trim();
    state.criticResult = null;
    saveState();
    renderScript();
    renderCritic();

    if (autoCritic) {
      await runCritic(true);
    } else {
      addToHistory(selectedHook?.title || state.topic, state.scriptText);
      setBanner('Сценарий готов. Можно прогнать критика или докрутить кнопками ниже.', 'success');
    }
  } catch (err) {
    setBanner(err.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function runCritic(fromPipeline = false) {
  if (!state.scriptText.trim()) {
    setBanner('Нет сценария для проверки.', 'error');
    return;
  }
  if (!isApiConfigured(apiConfig)) {
    openModal('modalPrompts');
    selectInspectorTab('critic');
    setBanner('API-ключ не указан — открыл промт критика для копирования.', 'info');
    return;
  }

  if (!fromPipeline) setBusy(true);
  setBanner('Критик режет воду и проверяет юмор...', 'info', true);

  try {
    const raw = await generateText(apiConfig, {
      systemPrompt: buildSystemPrompt(state),
      userPrompt: buildCriticPrompt(state, state.scriptText),
      temperature: 0.5,
      jsonMode: true,
    });
    const parsed = extractJson(raw);
    state.criticResult = parsed;
    saveState();
    renderCritic();
    switchTab('critic');
    addToHistory(state.topic || 'Сценарий (после критика)', state.scriptText);
    setBanner('Критик закончил разбор! Если версия нравится — нажмите «Применить правку».', 'success');
  } catch (err) {
    setBanner(err.message, 'error');
  } finally {
    if (!fromPipeline) setBusy(false);
  }
}

async function runQuickAction(actionKey) {
  const mode = ACTION_MODES[actionKey];
  if (!mode) return;
  if (!state.scriptText.trim()) {
    setBanner('Сначала сгенерируйте или вставьте сценарий.', 'error');
    return;
  }
  if (!isApiConfigured(apiConfig)) {
    copyText(
      `${buildSystemPrompt(state)}\n\n---\n\n${buildActionPrompt(state, state.scriptText, mode.instruction)}`,
      `Промт «${mode.label}» скопирован`
    );
    return;
  }

  setBusy(true);
  editMode = false;
  setBanner(`Применяю правку: ${mode.label}...`, 'info', true);
  try {
    const updated = await generateText(apiConfig, {
      systemPrompt: buildSystemPrompt(state),
      userPrompt: buildActionPrompt(state, state.scriptText, mode.instruction),
      temperature: 0.8,
    });
    state.scriptText = updated.replace(/^```\w*\s*/i, '').replace(/\s*```$/i, '').trim();
    saveState();
    renderScript();
    addToHistory(`${state.topic || 'Сценарий'} · ${mode.label}`, state.scriptText);
    setBanner(`Готово: «${mode.label}».`, 'success');
  } catch (err) {
    setBanner(err.message, 'error');
  } finally {
    setBusy(false);
  }
}

// --- Modals & Inspector ---
function openModal(id) {
  $(id).classList.remove('hidden');
}

function closeModal(id) {
  $(id).classList.add('hidden');
}

function selectInspectorTab(tab) {
  currentInspectorTab = tab;
  document.querySelectorAll('.insp-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.insp === tab);
  });
  const sys = buildSystemPrompt(state);
  let out = sys;
  if (tab === 'hooks') {
    out = `${sys}\n\n=== ЗАДАНИЕ (ЭТАП 1: ХУКИ) ===\n\n${buildHooksPrompt(state)}`;
  } else if (tab === 'script') {
    const hook = state.selectedHookIndex !== null ? state.hooks[state.selectedHookIndex] : null;
    out = `${sys}\n\n=== ЗАДАНИЕ (ЭТАП 2: СЦЕНАРИЙ) ===\n\n${buildScriptPrompt(state, hook)}`;
  } else if (tab === 'critic') {
    out = `${sys}\n\n=== ЗАДАНИЕ (ЭТАП 3: КРИТИК) ===\n\n${buildCriticPrompt(state, state.scriptText || '[ВСТАВЬТЕ СЮДА СЦЕНАРИЙ]')}`;
  }
  $('inspectorOutput').value = out;
}

function syncApiModalFields() {
  $('apiProvider').value = apiConfig.provider;
  $('geminiKey').value = apiConfig.geminiKey || '';
  $('geminiModel').value = apiConfig.geminiModel || 'gemini-2.5-flash';
  $('openaiBaseUrl').value = apiConfig.openaiBaseUrl || '';
  $('openaiKey').value = apiConfig.openaiKey || '';
  $('openaiModel').value = apiConfig.openaiModel || '';

  const p = apiConfig.provider;
  $('geminiFields').classList.toggle('hidden', p !== 'gemini');
  $('openaiFields').classList.toggle('hidden', p !== 'openai');
  $('manualFields').classList.toggle('hidden', p !== 'manual');
}

function readApiModalIntoConfig() {
  apiConfig = {
    provider: $('apiProvider').value,
    geminiKey: $('geminiKey').value.trim(),
    geminiModel: $('geminiModel').value,
    openaiBaseUrl: $('openaiBaseUrl').value.trim(),
    openaiKey: $('openaiKey').value.trim(),
    openaiModel: $('openaiModel').value.trim(),
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

// --- Event Wiring ---
function init() {
  renderSidebarControls();
  renderHooks();
  renderScript();
  renderCritic();
  updateApiBadge();
  $('historyCount').textContent = String(history.length);

  // Inputs
  $('topicInput').addEventListener('input', (e) => {
    state.topic = e.target.value;
    saveState();
  });
  $('formatSelect').addEventListener('change', (e) => {
    state.formatId = e.target.value;
    saveState();
  });
  $('durationSelect').addEventListener('change', (e) => {
    state.duration = Number(e.target.value);
    saveState();
    renderScript();
  });
  $('settingInput').addEventListener('input', (e) => {
    state.setting = e.target.value;
    saveState();
  });
  $('styleNoteInput').addEventListener('input', (e) => {
    state.styleNote = e.target.value;
    saveState();
  });
  $('customBannedInput').addEventListener('input', (e) => {
    state.customBanned = e.target.value;
    saveState();
  });
  $('profanitySelect').addEventListener('change', (e) => {
    state.profanity = e.target.value;
    saveState();
  });

  // Speaker count (always 2–4)
  document.querySelectorAll('.count-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.speakerCount = Math.max(2, Math.min(4, Number(btn.dataset.count)));
      saveState();
      renderSpeakers();
    });
  });

  // Sliders
  [
    ['sliderAbsurdity', 'valAbsurdity', 'absurdity'],
    ['sliderEdginess', 'valEdginess', 'edginess'],
    ['sliderHumorDensity', 'valHumorDensity', 'humorDensity'],
    ['sliderTempo', 'valTempo', 'tempo'],
    ['sliderIrony', 'valIrony', 'irony'],
  ].forEach(([inputId, valId, key]) => {
    $(inputId).addEventListener('input', (e) => {
      const val = Number(e.target.value);
      state.sliders[key] = val;
      state.tonePresetId = null;
      $(valId).textContent = String(val);
      document.querySelectorAll('.chip-preset').forEach((c) => c.classList.remove('active'));
      saveState();
      if (key === 'tempo') renderScript();
    });
  });

  // Tabs
  document.querySelectorAll('.pipe-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Pipeline buttons
  $('btnShuffle').addEventListener('click', () => {
    if (isBusy) return;
    randomizeAll();
    const fmt = FORMATS.find((f) => f.id === state.formatId)?.label || '';
    showToast(`Перемешано: ${fmt} · ${state.speakerCount} чел. · ${state.duration} сек`);
    setBanner(`Случайный сетап готов: «${state.topic}». Можете подкрутить или нажать «Сценарий + Критик».`, 'info');
  });
  $('btnRandomFull').addEventListener('click', runRandomFull);
  $('btnGenHooks').addEventListener('click', runGenerateHooks);
  $('btnGenFull').addEventListener('click', () => {
    const hook = state.selectedHookIndex !== null ? state.hooks[state.selectedHookIndex] : null;
    runGenerateScript(hook, true);
  });
  $('btnRunCritic').addEventListener('click', () => runCritic(false));
  $('btnApplyCritic').addEventListener('click', () => {
    if (!state.criticResult?.rewritten) return;
    state.scriptText = state.criticResult.rewritten.trim();
    editMode = false;
    saveState();
    renderScript();
    switchTab('script');
    addToHistory(`${state.topic || 'Сценарий'} (отжатый)`, state.scriptText);
    showToast('Правка критика применена');
  });

  // Quick edit chips
  document.querySelectorAll('.chip-action').forEach((btn) => {
    btn.addEventListener('click', () => runQuickAction(btn.dataset.action));
  });

  // Script edit & export
  $('btnToggleEdit').addEventListener('click', () => {
    editMode = !editMode;
    renderScript();
    if (editMode) $('scriptEditor').focus();
  });
  $('scriptEditor').addEventListener('input', (e) => {
    state.scriptText = e.target.value;
    saveState();
    const stats = analyzeScript(state.scriptText);
    const limit = getWordLimit(state.duration);
    $('metricWords').textContent = String(stats.spokenWords);
    $('metricWords').className = `metric-val ${stats.spokenWords === 0 ? '' : stats.spokenWords > limit + 10 ? 'over' : 'good'}`;
    $('metricDuration').textContent = `${stats.estSeconds} сек`;
    $('metricDuration').className = `metric-val ${stats.estSeconds === 0 ? '' : stats.estSeconds > state.duration + 6 ? 'over' : 'good'}`;
    $('metricLines').textContent = String(stats.dialogueLines);
  });
  $('btnCopyScript').addEventListener('click', () => {
    if (!state.scriptText.trim()) return showToast('Нечего копировать');
    copyText(state.scriptText, 'Сценарий скопирован');
  });
  $('btnDownloadMd').addEventListener('click', () => {
    if (!state.scriptText.trim()) return showToast('Сначала создайте сценарий');
    const blob = new Blob([state.scriptText], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `shorts-script-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Файл .md скачан');
  });

  // Prompt copy helpers
  $('btnCopyHooksPrompt').addEventListener('click', () => {
    copyText(`${buildSystemPrompt(state)}\n\n---\n\n${buildHooksPrompt(state)}`, 'Промт хуков скопирован');
  });
  $('btnCopyCriticPrompt').addEventListener('click', () => {
    copyText(
      `${buildSystemPrompt(state)}\n\n---\n\n${buildCriticPrompt(state, state.scriptText || '[ВСТАВЬТЕ СЮДА СЦЕНАРИЙ]')}`,
      'Промт критика скопирован'
    );
  });

  // Banner dismiss
  $('btnDismissBanner').addEventListener('click', hideBanner);

  // Modals
  $('btnApiSettings').addEventListener('click', () => {
    syncApiModalFields();
    openModal('modalApi');
  });
  $('apiProvider').addEventListener('change', (e) => {
    const p = e.target.value;
    $('geminiFields').classList.toggle('hidden', p !== 'gemini');
    $('openaiFields').classList.toggle('hidden', p !== 'openai');
    $('manualFields').classList.toggle('hidden', p !== 'manual');
  });
  $('btnSaveApi').addEventListener('click', () => {
    readApiModalIntoConfig();
    saveApiConfig();
    updateApiBadge();
    closeModal('modalApi');
    showToast('Настройки API сохранены');
  });
  $('btnTestApi').addEventListener('click', async () => {
    readApiModalIntoConfig();
    if (!isApiConfigured(apiConfig)) {
      return showToast('Укажите ключ или выберите режим промтов');
    }
    showToast('Проверяю соединение...');
    try {
      const res = await generateText(apiConfig, {
        systemPrompt: 'Отвечай максимально коротко.',
        userPrompt: 'Напиши одно слово: ОК',
        temperature: 0,
      });
      showToast(`Работает! Ответ: ${res.slice(0, 20)}`);
    } catch (err) {
      setBanner(err.message, 'error');
      closeModal('modalApi');
    }
  });

  $('btnPromptInspector').addEventListener('click', () => {
    selectInspectorTab(currentInspectorTab);
    openModal('modalPrompts');
  });
  document.querySelectorAll('.insp-tab').forEach((btn) => {
    btn.addEventListener('click', () => selectInspectorTab(btn.dataset.insp));
  });
  $('btnCopyInspector').addEventListener('click', () => {
    copyText($('inspectorOutput').value, 'Промт скопирован');
  });

  $('btnHistory').addEventListener('click', () => {
    renderHistoryList();
    openModal('modalHistory');
  });
  $('btnClearHistory').addEventListener('click', () => {
    history = [];
    saveHistory();
    renderHistoryList();
    showToast('История очищена');
  });

  document.querySelectorAll('[data-close]').forEach((el) => {
    el.addEventListener('click', () => closeModal(el.dataset.close));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      ['modalApi', 'modalPrompts', 'modalHistory'].forEach(closeModal);
    }
  });
}

init();
