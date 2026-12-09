"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const tg = window.Telegram?.WebApp;
const initData = tg?.initData || "";
const demo = !initData && (location.protocol === "file:" || new URLSearchParams(location.search).get("demo") === "1");
const state = {
  summary: null, exercises: [], history: [], historyDays: 0, tab: "today",
  saving: false, pending: null, progressRun: 0, progressData: null, progressMetric: "top_weight",
  draft: null, draftKey: "", finishing: false, editEntry: null,
  historyView: "list", progressView: "chart", templates: [],
  hiddenTemplates: new Set(), deletingTemplates: new Set(), templateLibraryVersion: 0, templateLibraryReady: false,
};
const modalStack = [];
const screenScroll = new Map();
const exerciseCatalog = [
  ["Ноги", ["Приседания со штангой", "Жим ногами", "Выпады", "Румынская тяга", "Ягодичный мост", "Подъём на носки"]],
  ["Грудь и плечи", ["Жим лёжа", "Жим гантелей лёжа", "Жим гантелей сидя", "Отжимания", "Разведения гантелей в стороны"]],
  ["Спина", ["Подтягивания", "Тяга верхнего блока", "Тяга горизонтального блока", "Тяга штанги в наклоне", "Становая тяга"]],
  ["Руки и пресс", ["Подъём гантелей на бицепс", "Разгибание рук на блоке", "Отжимания на брусьях", "Скручивания", "Подъём ног в висе"]],
];
const fmt = (value) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value || 0);
const dayKey = (date = new Date()) => { const parts = new Intl.DateTimeFormat("en", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date); const get = (type) => parts.find((part) => part.type === type).value; return get("year") + "-" + get("month") + "-" + get("day"); };
const dateLabel = (date, options = { day: "numeric", month: "long" }) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", ...options }).format(new Date(date.length === 10 ? date + "T12:00:00+03:00" : date));
const icon = (name) => { const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("aria-hidden", "true"); const use = document.createElementNS(svg.namespaceURI, "use"); use.setAttribute("href", "#i-" + name); svg.append(use); return svg; };
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const uuid = () => crypto.randomUUID?.() || "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (digit) => (digit ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> digit / 4).toString(16));

function setupAppearance() {
  const root = document.documentElement;
  const system = window.matchMedia?.("(prefers-color-scheme: dark)");
  const inTelegram = Boolean(initData || (tg?.platform && tg.platform !== "unknown"));
  function theme() {
    const dark = inTelegram && tg.colorScheme ? tg.colorScheme === "dark" : Boolean(system?.matches);
    root.dataset.theme = dark ? "dark" : "light";
    const colors = inTelegram ? tg.themeParams || {} : {};
    const page = colors.secondary_bg_color || (dark ? "#101416" : "#f2f4f5");
    const surface = colors.section_bg_color || colors.bg_color || (dark ? "#1d2326" : "#ffffff");
    root.style.setProperty("--page", page);
    root.style.setProperty("--surface", surface);
    $('meta[name="theme-color"]').setAttribute("content", page);
    if (inTelegram && tg.isVersionAtLeast?.("6.1")) {
      try {
        tg.setBackgroundColor?.(page);
        tg.setHeaderColor?.(tg.isVersionAtLeast("6.9") ? page : "secondary_bg_color");
        if (tg.isVersionAtLeast("7.10")) tg.setBottomBarColor?.(surface);
      } catch (_) { /* Some clients expose theme methods before their host supports them. */ }
    }
  }
  theme();
  system?.addEventListener?.("change", theme);
  tg?.onEvent?.("themeChanged", theme);
  const viewport = window.visualViewport;
  if (viewport) {
    let restingHeight = viewport.height, width = viewport.width;
    const resize = () => {
      const editing = document.activeElement?.matches("input:not([type=checkbox]):not([type=button]), textarea");
      if (!editing || Math.abs(viewport.width - width) > 30) restingHeight = viewport.height;
      width = viewport.width;
      const gap = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      root.classList.toggle("keyboard-open", Boolean(editing && viewport.scale === 1 && Math.max(gap, restingHeight - viewport.height) > 100));
      root.style.setProperty("--keyboard-gap", gap + "px");
      root.style.setProperty("--visual-height", viewport.height + "px");
    };
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    document.addEventListener("focusin", resize);
    document.addEventListener("focusout", () => window.requestAnimationFrame(resize));
    resize();
  }
}

setupAppearance();
tg?.ready();
tg?.expand();
if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("./sw.js").catch(() => {});

class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
async function api(url, options = {}) {
  if (demo) return demoApi(url, options);
  const { controller = new AbortController(), timeoutMs = 15000, responseType, ...fetchOptions } = options;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers, "X-Telegram-Init-Data": initData };
    const response = await fetch(url, { ...fetchOptions, signal: controller.signal, headers });
    if (response.ok && responseType === "text") return await response.text();
    if (response.ok && responseType === "blob") return await response.blob();
    let data;
    try { data = await response.json(); } catch (_) { throw new ApiError("Сервер временно недоступен. Попробуйте ещё раз.", response.status); }
    if (!response.ok) throw new ApiError(typeof data.detail === "string" ? data.detail : "Проверьте название упражнения, вес и повторения.", response.status);
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("Не удалось связаться с сервером. Проверьте интернет и повторите.", 0);
  } finally { clearTimeout(timeout); }
}

function showNotice(error) {
  $("#notice-text").textContent = error.message;
  $("#retry").hidden = error.status === 401;
  $("#notice").hidden = false;
}
let toastTimeout;
function toast(message) {
  clearTimeout(toastTimeout);
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  toastTimeout = setTimeout(() => { $("#toast").hidden = true; }, 4200);
}

async function loadData() {
  $("#main").setAttribute("aria-busy", "true");
  $("#notice").hidden = true;
  try {
    const [summary, exercises, history] = await Promise.all([api("/api/summary"), api("/api/exercises"), api("/api/history")]);
    Object.assign(state, { summary, exercises, history });
    voiceControls.configure(summary.assistant_enabled === true, summary.assistant_provider);
    const account = demo ? "demo" : summary.user?.id;
    const opening = !state.draftKey && account;
    if (opening) restoreDraft(account);
    renderToday();
    renderHistory();
    updateProgressPicker();
    $("#screens").hidden = false;
    $("#navigation").hidden = false;
    $("#screen-headings").hidden = false;
    document.body.classList.add("journal-open");
    document.body.dataset.screen = state.tab;
    $("#header-timer").hidden = false;
    $("#welcome").hidden = true;
    if (opening && state.draft) showWorkout();
    if (opening) loadCloudDraft(true);
    fetchPlan();
    if (state.tab === "progress") showProgressView();
    if (state.tab === "history" && state.historyView === "calendar") loadCalendar();
  } catch (error) { showNotice(error); }
  finally { $("#loading").hidden = true; $("#main").setAttribute("aria-busy", "false"); }
}

function emptyState(title, description, action) {
  const node = el("div", "empty"); node.append(el("h3", "", title), el("p", "", description));
  if (action) {
    const button = el("button", "text-button", "Записать подходы");
    button.type = "button";
    button.addEventListener("click", () => openRecord());
    node.append(button);
  }
  return node;
}

const pluralRules = new Intl.PluralRules("ru");
function countLabel(count, forms) {
  return forms[pluralRules.select(count)] || forms.many;
}
const setsLabel = (count) => countLabel(count, { one: "подход", few: "подхода", many: "подходов" });
const workSetsLabel = (count) => countLabel(count, { one: "рабочий подход", few: "рабочих подхода", many: "рабочих подходов" });

function plannedForToday() {
  return advanced.plan?.occurrences.find((item) => item.date === advanced.plan.today && !item.done);
}

function renderSessionCard() {
  const draft = state.draft, planned = plannedForToday();
  $("#session-state").textContent = draft ? "В процессе" : planned ? "По расписанию" : "Без шаблона";
  $("#hero-heading").textContent = draft?.name || planned?.template.name || "Новая тренировка";
  let description;
  if (draft) {
    const counts = workoutNumbers(draft.items);
    description = counts.planned ? "Выполнено подходов " + counts.done + " из " + counts.planned : "Выбор упражнений и запись подходов";
  } else if (planned) {
    const count = planned.template.exercises.length;
    description = count + " " + countLabel(count, { one: "упражнение", few: "упражнения", many: "упражнений" });
    if (planned.reminder) description += " · " + planned.reminder + " МСК";
  }
  $("#hero-description").textContent = description || "";
  $("#hero-description").hidden = !description;
  $("#start-workout span").textContent = draft ? "Продолжить тренировку" : "Начать тренировку";
}

function openHistoryDay(date) {
  calendar.month = date.slice(0, 7);
  calendar.selected = date;
  state.historyView = "calendar";
  setPressedButton($('[data-history-view="calendar"]'));
  setTab("history");
}

function renderWeek(today) {
  const history = new Map(state.history.map((workout) => [workout.date, workout]));
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = plusDays(today, index - 6);
    const workout = history.get(date);
    const sets = workout?.entries.filter((entry) => entry.kind !== "warmup").length || 0;
    return { date, sets, trained: Boolean(workout) };
  });
  const peak = Math.max(1, ...days.map((day) => day.sets));
  const trainingDays = days.filter(day => day.trained).length;
  const dayWord = countLabel(trainingDays, { one: "день", few: "дня", many: "дней" });
  $("#week-count").textContent = fmt(trainingDays);
  $("#week-caption").textContent = dayWord + " из 7";
  const dial = $("#week-dial");
  dial.setAttribute("aria-label", "С тренировками — " + trainingDays + " " + dayWord + " из семи");
  const arc = 360 / days.length;
  const segments = days.map((day, i) => {
    const start = i * arc, end = (i + 1) * arc;
    return (day.trained ? "var(--accent)" : "#485358") + " " + start + "deg " + (end - 4) + "deg, transparent " + (end - 4) + "deg " + end + "deg";
  });
  dial.style.setProperty("--day-arcs", segments.join(", "));
  const strip = $("#week-strip");
  strip.replaceChildren();
  for (const { date, sets, trained } of days) {
    const day = el("button", "week-day");
    day.type = "button";
    day.title = dateLabel(date) + " · " + (trained ? fmt(sets) + " " + workSetsLabel(sets) : "Нет записей");
    day.setAttribute("aria-label", day.title + ". Открыть в истории");
    if (date === today) day.setAttribute("aria-current", "date");
    const track = el("span", "week-track");
    const bar = el("span", sets ? "week-bar" : "week-zero");
    if (sets) bar.style.setProperty("--height", (sets / peak * 100) + "%");
    if (trained) bar.append(el("b", "", fmt(sets)));
    track.append(bar);
    day.append(track, el("span", "week-label", dateLabel(date, { weekday: "short" })));
    day.addEventListener("click", () => openHistoryDay(date));
    strip.append(day);
  }
  const first = days[0].date;
  const startFormat = first.slice(0, 7) === today.slice(0, 7) ? { day: "numeric" } : { day: "numeric", month: "short" };
  $("#week-range").textContent = dateLabel(first, startFormat) + " – " + dateLabel(today, { day: "numeric", month: "short" });
}

function renderToday() {
  const summary = state.summary;
  const name = summary.user?.first_name;
  $("#avatar").hidden = !name;
  if (name) $("#avatar").textContent = Array.from(name)[0].toUpperCase();
  $("#today-date").textContent = dateLabel(new Date().toISOString(), { weekday: "long", day: "numeric", month: "long" });
  const last = state.history[0];
  $("#recent-workout").hidden = !last;
  if (last) $("#recent-workout-info").textContent = dateLabel(last.date) + " · " + fmt(last.sets) + " " + setsLabel(last.sets) + " · " + fmt(last.volume) + " кг";
  $("#week-work-sets").textContent = fmt(summary.week_work_sets);
  $("#week-work-label").textContent = workSetsLabel(summary.week_work_sets);
  $("#today-sets").textContent = fmt(summary.today?.sets);
  $("#today-volume").textContent = fmt(summary.today?.volume);
  renderSessionCard();
  renderWeek(dayKey());
  renderExercises();
}

function normalizeExercise(value) {
  return value.trim().toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/\s+/g, " ");
}

function filteredExercises(exercises, query) {
  const terms = normalizeExercise(query).split(" ");
  return exercises.filter(({ exercise }) => {
    const name = normalizeExercise(exercise);
    return terms.every((term) => name.includes(term));
  });
}

function renderExercises() {
  const list = $("#exercise-list"); list.replaceChildren();
  const exercises = filteredExercises(state.exercises, $("#exercise-search").value);
  if (!state.exercises.length) list.append(emptyState("Тут будут твои упражнения", "Выбери упражнение в каталоге и запиши первый подход."));
  else if (!exercises.length) list.append(emptyState("Упражнения не найдены", "Попробуй другое название или открой каталог."));
  for (const exercise of exercises) {
    const row = el("button", "exercise-row"); row.type = "button";
    const copy = el("span", "exercise-copy");
    const count = exercise.sets_count;
    const meta = count ? fmt(count) + " " + setsLabel(count) + (exercise.last_date ? " · " + dateLabel(exercise.last_date) : "") : "Подходов пока нет";
    const lastSet = exercise.last_sets?.entries?.find(validSet);
    copy.append(el("strong", "", exercise.exercise), el("small", "", meta));
    row.append(copy);
    if (lastSet) {
      const value = el("span", "exercise-value");
      const weightAndReps = lastSet.weight ? setDescription(lastSet) : fmt(lastSet.reps) + " повт.";
      value.append(el("b", "", weightAndReps), el("small", "", "из последней записи"));
      row.append(value);
    }
    const arrow = icon("chevron"); arrow.classList.add("row-arrow");
    row.append(arrow); row.addEventListener("click", () => openRecord(exercise.exercise)); list.append(row);
  }
}

function renderHistory() {
  const list = $("#history-list");
  const openDays = new Set($$("details[open]", list).map((item) => item.dataset.date));
  list.replaceChildren();
  const cutoff = dayKey(new Date(Date.now() - (state.historyDays - 1) * 86400000));
  const workouts = state.historyDays ? state.history.filter((workout) => workout.date >= cutoff) : state.history;
  if (!workouts.length) {
    list.append(state.history.length
      ? emptyState("За этот период тренировок нет", "Выбери другой период.")
      : emptyState("История пока пуста", "Здесь появятся сохранённые тренировки.", true));
    return;
  }
  for (const workout of workouts) list.append(workoutDayCard(workout, openDays.has(workout.date)));
}

function workoutDayCard(workout, opened = false) {
  const details = el("details", "history-item"), summary = el("summary"), copy = el("div");
  details.dataset.date = workout.date;
  details.open = opened;
  const badge = el("span", "history-icon");
  badge.append(el("strong", "", dateLabel(workout.date, { day: "numeric" })), el("small", "", dateLabel(workout.date, { month: "short" })));
  const weekday = dateLabel(workout.date, { weekday: "long" });
  const heading = workout.date.slice(0, 4) === dayKey().slice(0, 4) ? weekday : weekday + ", " + workout.date.slice(0, 4);
  copy.append(el("h3", "", heading), el("p", "", workout.exercises.join(" · ")));
  const volume = el("div", "history-volume");
  volume.append(el("strong", "", fmt(workout.volume) + " кг"), el("span", "", fmt(workout.sets) + " " + setsLabel(workout.sets)));
  const arrow = icon("down"); arrow.classList.add("history-arrow");
  summary.append(badge, copy, volume, arrow);
  const entries = el("div", "history-entries");
  for (const entry of workout.entries) {
    const row = el("div", "history-entry");
    const label = el("span", "", entry.exercise);
    if (entry.kind === "warmup" || entry.rir != null || entry.note) {
      const recap = [entry.kind === "warmup" ? "Разминочный" : "", entry.rir != null ? entry.rir + " в запасе" : "", entry.note];
      label.append(el("small", "history-set-note", recap.filter(Boolean).join(" · ")));
    }
    row.append(label, el("span", "", setDescription(entry)));
    if (entry.record_id != null) {
      const edit = el("button", "history-edit");
      edit.type = "button";
      edit.setAttribute("aria-label", "Изменить подход: " + entry.exercise + ", " + setDescription(entry));
      edit.append(icon("edit"));
      edit.addEventListener("click", () => openEdit(entry));
      row.append(edit);
    }
    entries.append(row);
  }
  details.append(summary, entries);
  return details;
}

function setDescription(entry) {
  return fmt(entry.weight) + " кг × " + fmt(entry.reps);
}

const calendar = { month: dayKey().slice(0, 7), selected: dayKey(), loadedMonth: null, workouts: new Map(), run: 0 };
const monthDate = (month) => new Date(month + "-01T12:00:00Z");

function showHistoryView() {
  const calendarOpen = state.historyView === "calendar";
  $("#history-list").hidden = calendarOpen;
  $("#history-period").hidden = calendarOpen;
  $("#calendar-view").hidden = !calendarOpen;
  if (calendarOpen) loadCalendar();
}

function shiftMonth(step) {
  const next = monthDate(calendar.month);
  next.setUTCMonth(next.getUTCMonth() + step);
  const month = next.toISOString().slice(0, 7);
  if (month > dayKey().slice(0, 7) || month < "1900-01") return;
  calendar.month = month;
  calendar.selected = month === dayKey().slice(0, 7) ? dayKey() : "";
  loadCalendar();
}

async function loadCalendar() {
  const run = ++calendar.run;
  const month = calendar.month;
  renderCalendar();
  const refreshing = month === calendar.loadedMonth && Boolean(calendar.selected);
  if (refreshing) renderCalendarDay();
  else $("#calendar-day").replaceChildren();
  const status = $("#calendar-status");
  const retry = $("#calendar-retry");
  retry.hidden = true;
  status.textContent = "Загружаем календарь…";
  status.hidden = refreshing;
  $("#calendar-grid").setAttribute("aria-busy", "true");
  try {
    const workouts = await api("/api/history?month=" + month);
    if (run !== calendar.run) return;
    calendar.workouts = new Map(workouts.map((workout) => [workout.date, workout]));
    calendar.loadedMonth = month;
    calendar.selected ||= workouts[0]?.date || month + "-01";
    status.hidden = true;
    renderCalendar();
    renderCalendarDay();
  } catch (error) {
    if (run !== calendar.run) return;
    status.textContent = error.message;
    status.hidden = false;
    retry.hidden = false;
  } finally {
    if (run === calendar.run) $("#calendar-grid").setAttribute("aria-busy", "false");
  }
}

function renderCalendar() {
  const grid = $("#calendar-grid");
  const first = monthDate(calendar.month);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const today = dayKey();
  $("#calendar-month").textContent = dateLabel(first.toISOString(), { month: "long", year: "numeric" });
  $('[data-month-step="1"]').disabled = calendar.month >= today.slice(0, 7);
  $('[data-month-step="-1"]').disabled = calendar.month <= "1900-01";
  grid.replaceChildren();
  const offset = (first.getUTCDay() + 6) % 7;
  for (let i = 0; i < offset; i++) grid.append(el("span"));
  for (let i = 1; i <= last.getUTCDate(); i++) {
    const date = calendar.month + "-" + String(i).padStart(2, "0");
    const trained = calendar.workouts.has(date);
    const button = el("button", "calendar-cell", i);
    button.type = "button";
    button.classList.toggle("trained", trained);
    button.setAttribute("aria-label", dateLabel(date) + (trained ? ", есть тренировка" : ""));
    if (date === today) button.setAttribute("aria-current", "date");
    button.setAttribute("aria-pressed", String(date === calendar.selected));
    button.addEventListener("click", () => {
      calendar.selected = date;
      setPressedButton(button);
      renderCalendarDay();
    });
    grid.append(button);
  }
}

function renderCalendarDay() {
  const workout = calendar.workouts.get(calendar.selected);
  $("#calendar-day").replaceChildren(workout
    ? workoutDayCard(workout, true)
    : emptyState(dateLabel(calendar.selected), "В этот день нет записей."));
}

function exerciseGroups(includeCatalog) {
  const groups = [["Мои упражнения", state.exercises]];
  if (includeCatalog) {
    const used = new Set(state.exercises.map(({ exercise }) => normalizeExercise(exercise)));
    for (const [group, names] of exerciseCatalog) {
      groups.push([group, names.filter((name) => !used.has(normalizeExercise(name))).map((exercise) => ({ exercise }))]);
    }
  }
  return groups;
}

function createExercisePicker(root, includeCatalog, onSelect) {
  const toggle = $(".picker-toggle", root), label = $("[data-picker-choice]", root);
  const panel = $(".picker-panel", root), input = $("input", panel), results = $(".picker-results", panel);
  const placeholder = label.textContent;
  let selected = "";

  function set(value) {
    selected = value;
    label.textContent = selected || placeholder;
    toggle.classList.toggle("has-selection", Boolean(selected));
  }

  function close(returnFocus = false) {
    if (panel.hidden) return false;
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    if (returnFocus) toggle.focus();
    return true;
  }

  function choose(name) {
    set(name);
    close(true);
    onSelect();
  }

  function option(name, custom = false) {
    const button = el("button", "picker-option");
    button.type = "button";
    button.append(el("span", "", custom ? "Добавить «" + name + "»" : name));
    if (custom || name === selected) button.append(icon(custom ? "plus" : "check"));
    button.addEventListener("click", () => choose(name));
    return button;
  }

  function render() {
    results.replaceChildren();
    const query = input.value.trim();
    const normalized = normalizeExercise(query);
    let hasExact = false;
    let hasResults = false;
    for (const [group, exercises] of exerciseGroups(includeCatalog)) {
      const matches = filteredExercises(exercises, query);
      if (!matches.length) continue;
      hasResults = true;
      const section = el("div", "picker-group");
      section.append(el("p", "picker-group-title", group));
      for (const { exercise } of matches) {
        hasExact ||= normalizeExercise(exercise) === normalized;
        section.append(option(exercise));
      }
      results.append(section);
    }
    if (includeCatalog && query && !hasExact) {
      results.append(option(query, true));
    } else if (!hasResults) {
      results.append(el("p", "picker-empty", "Упражнения не найдены"));
    }
    results.scrollTop = 0;
  }

  function open(query = "") {
    input.value = query;
    render();
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
  }

  toggle.addEventListener("click", () => { if (!close()) open(); });
  input.addEventListener("input", render);
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && close(true)) { event.preventDefault(); event.stopPropagation(); }
    if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      if (results.querySelectorAll("button").length === 1) $("button", results).click();
    }
  });
  document.addEventListener("click", (event) => { if (!panel.hidden && !root.contains(event.target)) close(); }, true);
  return { set, open, close, toggle, get value() { return selected; } };
}

function updateProgressPicker() {
  if (!state.exercises.some(({ exercise }) => exercise === progressPicker.value)) {
    const initial = state.exercises.find((item) => item.sets_count) || state.exercises[0];
    progressPicker.set(initial?.exercise || "");
  }
  progressPicker.toggle.disabled = !state.exercises.length;
}

async function renderProgress() {
  const run = ++state.progressRun;
  const exercise = progressPicker.value, container = $("#progress-content");
  if (container.dataset.exercise !== exercise || !state.progressData) {
    container.dataset.exercise = exercise;
    state.progressData = null;
    $("#progress-metrics").hidden = true;
    container.replaceChildren(exercise ? el("p", "chart-subtitle", "Загружаем прогресс…")
      : emptyState("Прогресса пока нет", "Запиши подходы, чтобы построить график.", true));
  }
  if (!exercise) return;
  try {
    const data = await api("/api/exercise/history?exercise=" + encodeURIComponent(exercise));
    if (run !== state.progressRun) return;
    if (!data.sessions.length) {
      state.progressData = null;
      $("#progress-metrics").hidden = true;
      container.replaceChildren(emptyState("Пока нет записанных подходов", "Запиши подходы для этого упражнения.", true));
      return;
    }
    state.progressData = data;
    $("#progress-metrics").hidden = false;
    renderProgressData();
  } catch (error) {
    if (run !== state.progressRun) return;
    state.progressData = null;
    $("#progress-metrics").hidden = true;
    const retry = el("button", "text-button", "Повторить");
    retry.type = "button";
    retry.addEventListener("click", renderProgress);
    const message = emptyState("Не удалось загрузить прогресс", error.message);
    message.append(retry);
    container.replaceChildren(message);
  }
}

const progressMetrics = {
  top_weight: { label: "Максимальный вес", unit: " кг" },
  volume: { label: "Объём нагрузки", unit: " кг" },
  sets: { label: "Подходы за тренировку", unit: "" },
};

function renderProgressData() {
  const data = state.progressData;
  if (!data) return;
  const metric = state.progressMetric;
  const { label, unit } = progressMetrics[metric];
  const stats = el("div", "progress-stats");
  for (const [caption, value] of [
    ["Максимальный вес", fmt(data.max_weight) + " кг"],
    ["Общий объём", fmt(data.total_volume) + " кг"],
    ["Тренировок на графике", fmt(data.sessions.length)],
  ]) {
    const card = el("div", "progress-stat");
    card.append(el("span", "", caption), el("strong", "", value));
    stats.append(card);
  }
  const chart = el("section", "chart-card");
  chart.append(el("h2", "", label), progressChart(data.sessions, metric));
  const table = el("div", "history-list progress-table");
  for (const point of [...data.sessions].reverse()) {
    const row = el("div", "progress-session");
    row.append(el("span", "", dateLabel(point.date)), el("strong", "", fmt(point[metric]) + (metric === "sets" ? " " + setsLabel(point.sets) : unit)));
    table.append(row);
  }
  $("#progress-content").replaceChildren(stats, chart, table);
}

function progressChart(points, metric) {
  const { label, unit } = progressMetrics[metric];
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.classList.add("progress-chart");
  svg.setAttribute("viewBox", "0 0 500 224");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label + ": " + points.map((point) => dateLabel(point.date) + ", " + fmt(point[metric]) + unit).join("; "));
  function add(tag, attrs, text) {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    svg.append(node);
    return node;
  }
  const max = Math.max(1, Math.ceil(Math.max(...points.map((point) => point[metric])) / 3)) * 3;
  const x = (index) => points.length === 1 ? 274 : 57 + index * 429 / (points.length - 1);
  const y = (value) => 179 - value / max * 151;
  for (let index = 0; index <= 3; index++) {
    const value = max * index / 3, pos = y(value);
    add("line", { x1: 57, x2: 486, y1: pos, y2: pos, class: "chart-grid" });
    add("text", { x: 47, y: pos + 5, "text-anchor": "end" }, fmt(value));
  }
  const coordinates = points.map((point, index) => x(index) + "," + y(point[metric])).join(" ");
  if (points.length > 1) {
    add("polygon", { points: x(0) + ",179 " + coordinates + " " + x(points.length - 1) + ",179", class: "chart-area" });
    add("polyline", { points: coordinates, class: "chart-line" });
  }
  points.forEach((point, index) => {
    const circle = add("circle", { cx: x(index), cy: y(point[metric]), r: 5 });
    const title = document.createElementNS(ns, "title");
    title.textContent = dateLabel(point.date) + ": " + fmt(point[metric]) + unit;
    circle.append(title);
  });
  const labels = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
  for (const index of labels) {
    const anchor = index === 0 && points.length > 1 ? "start" : index === points.length - 1 && points.length > 1 ? "end" : "middle";
    add("text", { x: x(index), y: 208, "text-anchor": anchor }, dateLabel(points[index].date, { day: "numeric", month: "short" }));
  }
  return svg;
}

function setTab(tab, restoreScroll = false) {
  const previous = state.tab;
  if (previous !== tab) screenScroll.set(previous, window.scrollY);
  state.tab = tab;
  document.body.dataset.screen = tab;
  for (const heading of $$("[data-heading]")) heading.hidden = heading.dataset.heading !== tab;
  $("#home").setAttribute("aria-label", tab === "today" ? "GYM, главная" : "Вернуться в дневник");
  voiceControls.sync();
  if (tab === "today") renderSessionCard();
  $("#nav-record").setAttribute("aria-label", tab === "workout" ? "Добавить упражнение" : "Записать подходы");
  $("#nav-record span").textContent = tab === "workout" ? "Упражнение" : "Запись";
  if (tab !== "progress") progressPicker.close();
  for (const screen of $$(".screen")) screen.hidden = screen.id !== "screen-" + tab;
  for (const button of $$("[data-tab]")) {
    const active = button.dataset.tab === (tab === "workout" ? "today" : tab);
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (tab === "progress") showProgressView();
  if (tab === "history") showHistoryView();
  syncTelegramBackButton();
  window.scrollTo({ top: restoreScroll && previous !== tab ? screenScroll.get(tab) || 0 : 0, behavior: "instant" });
}

function validSet({ weight, reps }) {
  return Number.isInteger(reps) && reps >= 1 && reps <= 1000 && Number.isFinite(weight) && weight >= 0 && weight <= 2000;
}

function previousSets(exercise) {
  if (!exercise) return null;
  const saved = state.exercises.find((item) => item.exercise === exercise)?.last_sets;
  const entries = saved?.entries.filter(validSet);
  if (entries?.length) return { date: saved.date, entries };
  for (const workout of state.history) {
    const entries = workout.entries.filter((entry) => entry.exercise === exercise && validSet(entry));
    if (entries.length) return { date: workout.date, entries: entries.slice(0, 30) };
  }
  return null;
}

function updatePreviousSets() {
  const last = previousSets(recordPicker.value);
  const previous = state.exercises.find(({ exercise }) => exercise === recordPicker.value)?.last_note;
  $("#quick-previous-note").hidden = !previous;
  if (previous) $("#quick-previous-note").textContent = previousNoteText(previous);
  $("#last-entry").hidden = !last;
  if (last) $("#last-entry-text").textContent = "Последняя запись · " + dateLabel(last.date);
  $("#form-error").hidden = true;
}

function openRecord(exercise = "", query = "") {
  const dialog = $("#record-dialog");
  if (dialog.open) return;
  state.pending = null;
  recordPicker.close();
  recordPicker.set(exercise);
  $("#set-rows").replaceChildren();
  addSet();
  updatePreviousSets();
  openDialog(dialog);
  if (!exercise) recordPicker.open(query);
  $(".record-fields", dialog).scrollTop = 0;
  dialog.scrollTop = 0;
}

function setStepper(className, value, minimum, maximum, increment, placeholder, onChange = updateVolume) {
  const control = el("div", "stepper");
  const input = el("input", className);
  input.type = "number";
  input.inputMode = increment === 1 ? "numeric" : "decimal";
  input.min = minimum;
  input.max = maximum;
  input.step = increment === 1 ? "1" : "any";
  input.placeholder = placeholder;
  input.required = true;
  input.value = value;

  function stepButton(change, symbol, label) {
    const button = el("button", "step-button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.append(icon(symbol));
    button.addEventListener("click", () => {
      const next = Math.round((Number(input.value) + change) * 100) / 100;
      input.value = Math.max(minimum, Math.min(maximum, next));
      onChange();
    });
    return button;
  }

  const field = increment === 1 ? "повторения" : "вес на 2,5 кг";
  control.append(stepButton(-increment, "minus", "Уменьшить " + field), input, stepButton(increment, "plus", "Увеличить " + field));
  return control;
}

function addSet(weight = "", reps = "", kind = "work") {
  if ($$("#set-rows .set-row").length >= 30) return;
  const row = el("div", "set-row"), number = el("span", "set-number");
  const weightControl = setStepper("weight-input", weight, 0, 2000, 2.5, "0");
  const repsControl = setStepper("reps-input", reps, 1, 1000, 1, "10");
  const remove = el("button", "remove-set");
  remove.type = "button";
  remove.append(icon("close"));
  remove.addEventListener("click", () => {
    row.remove();
    renumber();
    updateVolume();
  });
  row.training = { kind, note: null, rir: null };
  row.append(number, weightControl, repsControl, remove, setDetailsButton(row.training, "Подход"));
  $("#set-rows").append(row);
  renumber();
  updateVolume();
  return row;
}

function renumber() {
  const rows = $$("#set-rows .set-row");
  rows.forEach((row, index) => {
    const number = index + 1;
    $(".set-number", row).textContent = number;
    $(".weight-input", row).setAttribute("aria-label", "Вес в кг, подход " + number);
    $(".reps-input", row).setAttribute("aria-label", "Повторения, подход " + number);
    const remove = $(".remove-set", row);
    remove.setAttribute("aria-label", "Удалить подход " + number);
    remove.disabled = rows.length <= 1;
    $(".set-options", row).setAttribute("aria-label", "Настроить подход " + number);
  });
  $("#add-set").disabled = rows.length >= 30;
}

function updateVolume() {
  const total = $$("#set-rows .set-row").reduce((sum, row) => sum + Number($(".weight-input", row).value) * Number($(".reps-input", row).value), 0);
  $("#form-volume").textContent = fmt(total) + " кг";
}

function syncTelegramBackButton() {
  if (state.tab !== "today" || modalStack.some((dialog) => dialog.open)) tg?.BackButton?.show();
  else tg?.BackButton?.hide();
}

function openDialog(dialog) {
  if (dialog.open) return;
  dialog.showModal();
  modalStack.push(dialog);
  voiceControls.sync();
  syncTelegramBackButton();
}

function closeDialog(dialog) {
  if (dialog?.open && dialog.dataset.saving !== "true" && !(dialog === $("#record-dialog") && state.saving)) dialog.close();
}

let confirmedAction;
function confirmAction(title, message, label, callback) {
  $("#confirm-voice-hint").hidden = true;
  $("#confirm-title").textContent = title;
  $("#confirm-message").textContent = message;
  $("#confirm-action").textContent = label;
  confirmedAction = callback;
  openDialog($("#confirm-dialog"));
}

function closeRecord() {
  if (!state.saving && $("#record-dialog").open) $("#record-dialog").close();
}

async function saveRecord(event) {
  event.preventDefault(); if (state.saving) return;
  const exercise = recordPicker.value;
  const entries = $$("#set-rows .set-row").map((row) => ({
    weight: $(".weight-input", row).valueAsNumber,
    reps: $(".reps-input", row).valueAsNumber,
    ...row.training,
  }));
  const invalidInput = $("#set-rows input:invalid");
  const errorMessage = $("#form-error");
  if (!exercise || exercise.length > 120) {
    errorMessage.textContent = exercise ? "Название упражнения должно быть не длиннее 120 символов." : "Выбери упражнение или введи своё название.";
    errorMessage.hidden = false;
    recordPicker.open();
    recordPicker.toggle.focus();
    return;
  }
  if (invalidInput || !entries.length || !entries.every(validSet)) {
    errorMessage.textContent = "Укажи вес от 0 до 2000 кг и целые повторения от 1 до 1000.";
    errorMessage.hidden = false;
    invalidInput?.focus();
    return;
  }
  const fingerprint = JSON.stringify({ exercise, entries });
  if (!state.pending || state.pending.fingerprint !== fingerprint) state.pending = { fingerprint, request_id: uuid() };
  state.saving = true; $("#form-error").hidden = true;
  voiceControls.sync();
  const controls = $$("input:enabled,button:enabled", $("#record-form")); controls.forEach((control) => { control.disabled = true; });
  $("#save-record span").textContent = "Сохраняем…";
  try {
    const result = await api("/api/records", { method: "POST", body: JSON.stringify({ exercise, entries, group: muscleGroup(exercise), request_id: state.pending.request_id }) });
    state.pending = null; $("#record-dialog").close();
    const record = result.personal_records?.[0];
    toast(record ? record.exercise + " · " + recordLabel(record) : "Подходы сохранены");
    tg?.HapticFeedback?.notificationOccurred("success");
    startTimer(); setTab("today"); await loadData();
  } catch (error) { $("#form-error").textContent = error.message; $("#form-error").hidden = false; }
  finally {
    state.saving = false;
    controls.forEach((control) => { control.disabled = false; });
    voiceControls.sync();
    renumber();
    $("#save-record span").textContent = "Сохранить подходы";
  }
}

const timer = { duration: 90, remaining: 90, end: 0, interval: null, paused: false };
function renderTimer() {
  const seconds = Math.max(0, Math.ceil(timer.remaining));
  const label = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
  $("#timer-display").textContent = label;
  $("#timer-toggle").textContent = timer.interval ? "Пауза" : timer.paused ? "Продолжить" : "Начать отдых";
  $("#rest-remaining").textContent = label;
  $("#rest-dock").hidden = !(timer.interval || timer.paused);
  $("#rest-pause").textContent = timer.interval ? "Пауза" : "Продолжить";
  $("#timer-display").style.setProperty("--timer-progress", (Math.max(0, timer.remaining) / timer.duration * 100) + "%");
}
function stopTimer() {
  if (timer.interval) {
    timer.remaining = Math.max(0, (timer.end - Date.now()) / 1000);
    timer.paused = timer.remaining > 0;
  }
  clearInterval(timer.interval);
  timer.interval = null;
  renderTimer();
}
function resetTimer(duration = timer.duration) {
  stopTimer();
  timer.duration = duration;
  timer.remaining = duration;
  timer.paused = false;
  for (const button of $$("[data-seconds]")) button.setAttribute("aria-pressed", String(Number(button.dataset.seconds) === duration));
  renderTimer();
}
function tickTimer() {
  timer.remaining = Math.max(0, (timer.end - Date.now()) / 1000); renderTimer();
  if (timer.remaining <= 0) { stopTimer(); toast("Отдых закончен. Готов к следующему подходу?"); tg?.HapticFeedback?.notificationOccurred("success"); }
}
function startTimer(resume = false) {
  stopTimer();
  if (!resume || timer.remaining <= 0) timer.remaining = timer.duration;
  timer.paused = false;
  timer.end = Date.now() + timer.remaining * 1000;
  timer.interval = setInterval(tickTimer, 250);
  renderTimer();
}

function openRest() {
  openDialog($("#rest-dialog"));
}

function setPressedButton(button) {
  for (const option of $$("button", button.parentElement)) option.setAttribute("aria-pressed", String(option === button));
}

function newDraft(name = "Моя тренировка", items = [], template_key = null, plan = null) {
  let rest;
  try { rest = JSON.parse(localStorage.getItem("gym-rest:" + state.draftKey)); } catch (_) {}
  state.draft = ensureDraft({ id: uuid(), started: Date.now(), name, items, template_key, plan, rest, submission: null });
  updateDraft();
  renderToday();
  showWorkout();
}

function showWorkout() {
  workoutPicker.close();
  renderWorkout();
  setTab("workout");
}

function startWorkout() {
  if (state.draft) { showWorkout(); return; }
  const planned = plannedForToday();
  if (planned) startPlan(planned);
  else newDraft();
}

function clearDraft() {
  state.draft = null;
  updateDraft();
  renderToday();
  setTab("today");
}

function draftSet(entry) {
  return { weight: entry?.weight ?? "", reps: entry?.reps ?? "", kind: entry?.kind || "work", note: null, rir: null, done: false };
}

function addExerciseToWorkout(exercise) {
  const items = state.draft.items;
  workoutPicker.set("");
  const existing = items.findIndex((item) => item.exercise === exercise);
  if (existing !== -1) {
    $("#workout-exercises").children[existing].scrollIntoView({ block: "center" });
    toast("Упражнение уже в тренировке");
    return;
  }
  if (items.length >= 24) {
    toast("В тренировку помещается до 24 упражнений");
    return;
  }
  const previous = previousSets(exercise);
  const item = { id: uuid(), exercise, group: muscleGroup(exercise), sets: previous ? previous.entries.map(draftSet) : [draftSet()] };
  items.push(item);
  updateDraft();
  renderWorkout();
  $("#workout-exercises").lastElementChild.scrollIntoView({ block: "nearest" });
  return item;
}

function workoutNumbers(items) {
  const sets = items.flatMap((item) => item.sets);
  const done = sets.filter((set) => set.done);
  return { planned: sets.length, done: done.length, working: done.filter((set) => set.kind !== "warmup").length, volume: done.reduce((sum, set) => sum + set.weight * set.reps, 0) };
}

function updateWorkoutCounts() {
  const { planned, done, working, volume } = workoutNumbers(state.draft.items);
  $("#workout-done").textContent = fmt(done);
  $("#workout-planned").textContent = planned ? "из " + fmt(planned) : "";
  $("#workout-working").textContent = fmt(working);
  $("#workout-volume").textContent = fmt(volume);
  const progress = $("#workout-progress");
  progress.max = planned || 1;
  progress.value = done;
  progress.hidden = !planned;
  $("#finish-workout").disabled = state.finishing || !done;
}

function workoutSetRow(item, set, index, locked) {
  const row = el("div", "set-row workout-set");
  const number = index + 1;
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", item.exercise + ", подход " + number);
  const mark = el("button", "set-done");
  mark.type = "button";
  mark.append(icon("check"));
  const saveInput = () => {
    set.weight = weightInput.value === "" ? "" : weightInput.valueAsNumber;
    set.reps = repsInput.value === "" ? "" : repsInput.valueAsNumber;
    if (set.done && !validSet(set)) {
      set.done = false;
      renderMark();
    }
    updateDraft();
    updateWorkoutCounts();
  };
  const weight = setStepper("weight-input", set.weight, 0, 2000, 2.5, "0", saveInput);
  const reps = setStepper("reps-input", set.reps, 1, 1000, 1, "10", saveInput);
  const weightInput = $("input", weight), repsInput = $("input", reps);
  weightInput.setAttribute("aria-label", "Вес в кг");
  repsInput.setAttribute("aria-label", "Повторения");
  weightInput.addEventListener("input", saveInput);
  repsInput.addEventListener("input", saveInput);
  function renderMark() {
    row.classList.toggle("completed", set.done);
    mark.setAttribute("aria-pressed", String(set.done));
    mark.setAttribute("aria-label", set.done ? "Снять отметку о выполнении" : "Отметить подход выполненным");
  }
  mark.addEventListener("click", () => {
    if (!validSet(set)) {
      toast("Укажи вес и целое число повторений. Для собственного веса введи 0 кг.");
      (weightInput.validity.valid ? repsInput : weightInput).focus();
      return;
    }
    set.done = !set.done;
    renderMark();
    updateDraft();
    updateWorkoutCounts();
    if (set.done) nextWorkoutSet(item, set);
  });
  row.append(el("span", "set-number", number), weight, reps, mark,
    setDetailsButton(set, item.exercise + " · подход " + number, () => { updateDraft(); updateWorkoutCounts(); }));
  if (locked) for (const control of $$("input, button", row)) control.disabled = true;
  renderMark();
  return row;
}

function renderWorkout() {
  const draft = state.draft;
  voiceControls.sync();
  if (!draft) return;
  const locked = Boolean(draft.submission);
  $("#workout-heading").textContent = draft.name;
  $("#workout-started").textContent = "Начало " + dateLabel(new Date(draft.started).toISOString(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  $("#workout-picker").hidden = locked;
  $("#discard-workout").disabled = state.finishing;
  $("#save-workout-template").disabled = locked || !draft.items.length;
  $("#open-workout-rest").disabled = locked;
  $("#finish-workout span").textContent = state.finishing ? "Сохраняем…" : locked ? "Повторить сохранение" : "Завершить тренировку";
  $("#workout-error").hidden = !locked || state.finishing;
  if (locked) $("#workout-error").textContent = "Сохранение не подтверждено. Повтори отправку, чтобы сохранить тренировку.";
  const list = $("#workout-exercises");
  list.replaceChildren();
  for (const item of draft.items) {
    const card = el("section", "workout-card");
    card.id = "exercise-" + item.id;
    const heading = el("div", "workout-card-heading");
    const remove = el("button", "icon-button");
    remove.type = "button";
    remove.setAttribute("aria-label", "Убрать упражнение: " + item.exercise);
    remove.append(icon("close"));
    remove.hidden = locked;
    const deleteExercise = () => {
      removePair(item);
      draft.items.splice(draft.items.indexOf(item), 1);
      updateDraft();
      renderWorkout();
    };
    remove.addEventListener("click", () => {
      if (item.sets.some((set) => set.done)) {
        confirmAction("Убрать упражнение?", "Из черновика будут удалены и отмеченные подходы.", "Убрать", deleteExercise);
      } else deleteExercise();
    });
    const actions = el("div", "small-actions");
    const tools = buttonWith("Настроить", "text-button", () => openExerciseTools(item));
    tools.hidden = locked;
    tools.setAttribute("aria-label", "Настроить упражнение: " + item.exercise);
    actions.append(tools, remove);
    heading.append(el("h2", "", item.exercise), actions);
    card.append(heading);
    const partner = pairPartner(item);
    if (partner) card.append(el("p", "panel-meta paired-label", "Суперсет · " + partner.exercise));
    const note = state.exercises.find((entry) => entry.exercise === item.exercise)?.last_note;
    if (note) {
      const previousNote = el("details", "workout-previous");
      previousNote.append(el("summary", "", "Прошлая заметка · " + dateLabel(note.day)), el("p", "", previousNoteText(note)));
      card.append(previousNote);
    }
    const previous = previousSets(item.exercise);
    if (previous) {
      const last = el("details", "workout-previous");
      last.append(el("summary", "", "Прошлые подходы · " + dateLabel(previous.date)));
      const values = el("p", "");
      values.textContent = previous.entries.map(setDescription).join(" · ");
      last.append(values);
      card.append(last);
    }
    const labels = el("div", "sets-header");
    labels.setAttribute("aria-hidden", "true");
    for (const label of ["№", "Вес, кг", "Повторения", "Готово"]) labels.append(el("span", "", label));
    card.append(labels);
    item.sets.forEach((set, index) => card.append(workoutSetRow(item, set, index, locked)));
    if (!locked) {
      const add = el("button", "add-set");
      add.type = "button";
      add.append(icon("plus"), document.createTextNode("Добавить подход"));
      add.disabled = item.sets.length >= 30;
      add.addEventListener("click", () => {
        const set = draftSet(item.sets.at(-1));
        item.sets.push(set);
        add.before(workoutSetRow(item, set, item.sets.length - 1, false));
        add.disabled = item.sets.length >= 30;
        updateDraft();
        updateWorkoutCounts();
      });
      card.append(add);
    }
    list.append(card);
  }
  updateWorkoutCounts();
}

function completedExercises(items) {
  return items.map(({ exercise, sets, group }) => ({
    exercise, group, entries: sets.filter((set) => set.done).map(({ weight, reps, kind, note, rir }) => ({ weight, reps, kind, note, rir })),
  })).filter((group) => group.entries.length);
}

function requestFinishWorkout() {
  const draft = state.draft;
  if (!draft || state.finishing) return;
  const { planned, done } = workoutNumbers(draft.items);
  if (!done) return;
  if (!draft.submission && planned > done) {
    confirmAction("Завершить тренировку?", "Будут сохранены только отмеченные подходы: " + done + " из " + planned + ".", "Завершить", finishWorkout);
  } else finishWorkout();
}

async function finishWorkout() {
  const draft = state.draft;
  if (!draft || state.finishing) return;
  draft.submission ||= { request_id: draft.id, name: draft.name, template_key: draft.template_key, plan: draft.plan, exercises: completedExercises(draft.items) };
  const { exercises } = draft.submission;
  updateDraft();
  state.finishing = true;
  renderWorkout();
  try {
    const result = await api("/api/workouts", { method: "POST", body: JSON.stringify(draft.submission) });
    clearDraft();
    resetTimer();
    showWorkoutSummary(draft, exercises, result.personal_records || []);
    await loadData();
  } catch (error) {
    if (error.status === 422) {
      draft.submission = null;
      updateDraft();
    }
    state.finishing = false;
    renderWorkout();
    $("#workout-error").textContent = error.message + (draft.submission ? " Повтори сохранение." : "");
    $("#workout-error").hidden = false;
  } finally {
    state.finishing = false;
    voiceControls.sync();
  }
}

function showWorkoutSummary(draft, exercises, records) {
  const entries = exercises.flatMap((group) => group.entries);
  const volume = entries.reduce((sum, entry) => sum + entry.weight * entry.reps, 0);
  const elapsed = Math.max(1, Math.ceil((Date.now() - draft.started) / 60000));
  const stats = el("div", "workout-summary-stats");
  for (const [label, value] of [["Упражнения", exercises.length], ["Подходы", entries.length], ["Объём", fmt(volume) + " кг"], ["Длительность", elapsed + " мин"]]) {
    const stat = el("div", "progress-stat");
    stat.append(el("span", "", label), el("strong", "", value));
    stats.append(stat);
  }
  const container = $("#workout-summary");
  const list = el("ul", "summary-exercises");
  for (const { exercise, entries: sets } of exercises) {
    const row = el("li");
    row.append(el("span", "", exercise), el("strong", "", sets.length + " " + setsLabel(sets.length)));
    list.append(row);
  }
  container.replaceChildren(stats, list);
  if (records.length) {
    container.append(el("h3", "summary-records-heading", "Личные рекорды"));
    for (const record of records) container.append(recordCard(record));
  }
  openDialog($("#workout-summary-dialog"));
}

const starterTemplates = [
  ["starter:0", "День ног", ["Приседания со штангой", "Жим ногами", "Румынская тяга"]],
  ["starter:1", "Верх тела", ["Жим лёжа", "Тяга верхнего блока", "Жим гантелей сидя"]],
].map(([key, name, names]) => ({
  key, name,
  exercises: names.map((exercise) => ({ exercise, entries: Array.from({ length: 3 }, () => ({ weight: 0, reps: 10 })) })),
}));

function templateWorkout(template, plan = null) {
  if (state.finishing) return;
  const start = () => {
    const key = templateKey(template);
    const items = template.exercises.map(({ exercise, entries, group }) => {
      const recent = previousSets(exercise)?.entries || [];
      return {
        exercise, group: muscleGroup(exercise, group),
        sets: entries.map((entry, index) => draftSet({
          weight: recent[index]?.weight ?? recent.at(-1)?.weight ?? (key.startsWith("starter:") ? "" : entry.weight),
          reps: entry.reps, kind: entry.kind,
        })),
      };
    });
    closeDialog($("#templates-dialog"));
    closeDialog($("#plan-dialog"));
    newDraft(template.name, items, key, plan);
  };
  if (state.draft) {
    confirmAction("Заменить черновик?", "Текущая тренировка будет удалена с этого устройства.", "Заменить", start);
  } else start();
}

function availableTemplates() {
  if (!state.templateLibraryReady) return [];
  return [...state.templates, ...starterTemplates.filter(({ key }) => !state.hiddenTemplates.has(key))];
}

async function refreshTemplateLibrary() {
  const version = ++state.templateLibraryVersion;
  const result = await api("/api/templates?include_hidden=true");
  if (version !== state.templateLibraryVersion) return;
  state.templates = Array.isArray(result) ? result : result.templates;
  state.hiddenTemplates = new Set(result.hidden_starters);
  state.templateLibraryReady = true;
}

function renderTemplates() {
  const list = $("#template-list");
  list.replaceChildren();
  if (!state.templateLibraryReady) {
    if ($("#template-error").hidden) list.append(el("p", "panel-meta", "Загружаем шаблоны…"));
    return;
  }
  const templates = availableTemplates();
  if (!templates.length) list.append(el("p", "panel-meta", "Шаблонов пока нет. Можно сохранить шаблон из текущей тренировки."));
  for (const template of templates) {
    const key = templateKey(template);
    const row = el("div", "template-row");
    const start = el("button", "template-start");
    start.type = "button";
    const copy = el("span");
    copy.append(el("strong", "", template.name), el("small", "", template.exercises.map(({ exercise }) => exercise).join(" · ")));
    start.append(icon("layers"), copy, icon("chevron"));
    start.addEventListener("click", () => templateWorkout(template));
    const remove = el("button", "history-edit");
    remove.type = "button";
    remove.disabled = state.deletingTemplates.has(key);
    remove.setAttribute("aria-label", "Удалить шаблон: " + template.name);
    remove.append(icon("close"));
    remove.addEventListener("click", () => confirmAction("Удалить шаблон?", template.name, "Удалить", () => deleteTemplate(key)));
    row.append(start, remove);
    list.append(row);
  }
}

async function loadTemplates() {
  $("#template-error").hidden = true;
  $("#retry-templates").hidden = true;
  renderTemplates();
  try {
    await refreshTemplateLibrary();
    renderTemplates();
  } catch (error) {
    $("#template-error").textContent = error.message;
    $("#template-error").hidden = false;
    $("#retry-templates").hidden = false;
    renderTemplates();
  }
}

function openTemplates() {
  openDialog($("#templates-dialog"));
  loadTemplates();
}

async function deleteTemplate(key) {
  if (state.deletingTemplates.has(key)) return;
  state.deletingTemplates.add(key);
  $("#template-error").hidden = true;
  renderTemplates();
  try {
    await api("/api/templates/" + encodeURIComponent(key), { method: "DELETE" });
    state.templateLibraryVersion++;
    if (key.startsWith("starter:")) state.hiddenTemplates.add(key);
    else state.templates = state.templates.filter((template) => template.id !== key);
    toast("Шаблон удалён");
  } catch (error) {
    $("#template-error").textContent = error.message;
    $("#template-error").hidden = false;
  } finally {
    state.deletingTemplates.delete(key);
    renderTemplates();
  }
}

function openTemplateSave() {
  state.templateDraftId = uuid();
  $("#template-name").value = "";
  $("#template-save-error").hidden = true;
  openDialog($("#template-save-dialog"));
}

async function saveTemplate(event) {
  event.preventDefault();
  const dialog = $("#template-save-dialog");
  if (dialog.dataset.saving === "true") return;
  const name = $("#template-name").value.trim();
  const status = $("#template-save-error");
  if (!name) {
    status.textContent = "Укажи название шаблона.";
    status.hidden = false;
    return;
  }
  const exercises = state.draft.items.map(({ exercise, sets, group }) => ({
    exercise, group,
    entries: sets.map(({ weight, reps, kind }) => ({
      weight: Number.isFinite(weight) && weight >= 0 && weight <= 2000 ? weight : 0,
      reps: Number.isInteger(reps) && reps >= 1 && reps <= 1000 ? reps : 10,
      kind,
    })),
  }));
  const button = $("button[type=submit]", dialog);
  dialog.dataset.saving = "true";
  button.disabled = true;
  status.hidden = true;
  try {
    const saved = await api("/api/templates/" + state.templateDraftId, { method: "PUT", body: JSON.stringify({ name, exercises }) });
    state.templateLibraryVersion++;
    state.templates = [...state.templates.filter(({ id }) => id !== saved.id), saved];
    dialog.close();
    toast("Шаблон сохранён");
  } catch (error) {
    status.textContent = error.message;
    status.hidden = false;
  } finally {
    dialog.dataset.saving = "false";
    button.disabled = false;
  }
}

function openEdit(entry) {
  state.editEntry = entry;
  $("#edit-exercise").textContent = entry.exercise;
  $("#edit-weight").value = entry.weight;
  $("#edit-reps").value = entry.reps;
  metadataFields("edit", entry);
  $("#edit-error").hidden = true;
  openDialog($("#edit-dialog"));
}

async function saveEdit(remove = false) {
  const dialog = $("#edit-dialog");
  if (dialog.dataset.saving === "true") return;
  const entry = state.editEntry;
  const status = $("#edit-error");
  const values = { weight: $("#edit-weight").valueAsNumber, reps: $("#edit-reps").valueAsNumber, ...readMetadata("edit") };
  if (!remove && (!validSet(values) || !$("#edit-rir").validity.valid)) {
    status.textContent = "Проверь вес, количество повторений и запас от 0 до 10.";
    status.hidden = false;
    $("input:invalid", dialog)?.focus();
    return;
  }
  const controls = $$("input, button", dialog);
  dialog.dataset.saving = "true";
  controls.forEach((control) => { control.disabled = true; });
  status.hidden = true;
  try {
    const url = "/api/records/" + entry.record_id + "/" + entry.set_index;
    await api(url, remove ? { method: "DELETE" } : { method: "PATCH", body: JSON.stringify(values) });
    dialog.close();
    toast(remove ? "Подход удалён" : "Изменения сохранены");
    await loadData();
  } catch (error) {
    status.textContent = error.message;
    status.hidden = false;
  } finally {
    dialog.dataset.saving = "false";
    controls.forEach((control) => { control.disabled = false; });
  }
}

function recordLabel(record) {
  const unit = record.metric === "weight" ? " кг" : " повт.";
  const previous = record.previous;
  return (previous === undefined ? "" : "Рекорд ") + fmt(record.value) + unit +
    (previous != null ? " · +" + fmt(record.value - previous) + unit : "");
}

function recordCard(record, action) {
  const card = el(action ? "button" : "div", "record-card");
  const badge = el("span", "record-icon"); badge.append(icon("award"));
  const caption = el("div");
  caption.append(el("strong", "", record.exercise), el("small", "", dateLabel(record.date)));
  card.append(badge, caption, el("strong", "record-value", recordLabel(record)));
  if (action) {
    card.type = "button";
    card.addEventListener("click", action);
  }
  return card;
}

function showProgressView() {
  const recordsOpen = state.progressView === "records";
  const chartOpen = state.progressView === "chart";
  $("#progress-chart-view").hidden = !chartOpen;
  $("#personal-records").hidden = !recordsOpen;
  $("#muscle-view").hidden = state.progressView !== "muscles";
  $("#compare-view").hidden = state.progressView !== "compare";
  if (!chartOpen) progressPicker.close();
  if (chartOpen) renderProgress();
  if (recordsOpen) loadPersonalRecords();
  if (state.progressView === "muscles") loadMuscles();
  if (state.progressView === "compare") loadComparison();
}

async function loadPersonalRecords() {
  const parent = $("#personal-records");
  const run = (state.recordsRun || 0) + 1;
  state.recordsRun = run;
  if (!parent.childElementCount) parent.append(el("p", "chart-subtitle", "Загружаем личные рекорды…"));
  try {
    const records = await api("/api/personal-records");
    if (run !== state.recordsRun) return;
    parent.replaceChildren();
    if (!records.length) {
      parent.append(emptyState("Рекордов пока нет", "Первый подход по упражнению станет точкой отсчёта.", true));
    }
    for (const record of records) {
      parent.append(recordCard(record, () => {
        progressPicker.set(record.exercise);
        activateProgressButton($('[data-progress-view="chart"]'));
      }));
    }
  } catch (error) {
    if (run !== state.recordsRun) return;
    const retry = el("button", "text-button", "Повторить");
    retry.type = "button";
    retry.addEventListener("click", loadPersonalRecords);
    const message = emptyState("Не удалось загрузить рекорды", error.message);
    message.append(retry);
    parent.replaceChildren(message);
  }
}

function activateProgressButton(button) {
  state.progressView = button.dataset.progressView;
  setPressedButton(button);
  showProgressView();
}

// Demo is isolated from the authenticated API and never sends fake Telegram users.
let demoStore;
function seedDemo() {
  const records = [];
  for (let session = 0; session < 5; session++) {
    const stamp = new Date(Date.now() - (session * 3 + 1) * 86400000).toISOString(), day = dayKey(new Date(stamp));
    for (const [exercise, weight] of [["Жим лёжа", 70 - session * 2.5], ["Приседания со штангой", 85 - session * 2.5], ["Тяга верхнего блока", 50 - session * 2.5]]) {
      for (let set = 0; set < 3; set++) records.push({ exercise, weight, reps: 10 - set, date: stamp, day });
    }
  }
  return { records, submissions: [] };
}
function writeDemo() {
  try { localStorage.setItem("gym-demo-v1", JSON.stringify(demoStore)); }
  catch (_) { toast("Демо сохранено на время этого просмотра"); }
}

function readDemo() {
  if (!demoStore) {
    try {
      const stored = JSON.parse(localStorage.getItem("gym-demo-v1"));
      if (Array.isArray(stored?.records) && Array.isArray(stored?.submissions)) demoStore = stored;
    } catch (_) { /* Start with sample workouts. */ }
    demoStore ||= seedDemo();
    demoStore.templates ||= [];
    for (const entry of demoStore.records) {
      entry.record_id ||= uuid();
      entry.set_index = 0;
    }
  }
  return demoStore;
}

function demoSessions(records) {
  const days = new Map(); for (const record of records) { if (!days.has(record.day)) days.set(record.day, []); days.get(record.day).push(record); }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([date, entries]) => ({ date, entries, sets: entries.length, volume: entries.reduce((sum, entry) => sum + entry.weight * entry.reps, 0), exercises: [...new Set(entries.map((entry) => entry.exercise))] }));
}

function demoBests(entries) {
  const results = new Map();
  for (const entry of entries) {
    if (entry.kind === "warmup") continue;
    const metric = entry.weight > 0 ? "weight" : "reps";
    const value = entry[metric];
    const key = JSON.stringify([entry.exercise, metric]);
    if (!results.has(key) || value > results.get(key).value) {
      results.set(key, { exercise: entry.exercise, metric, value, date: entry.day });
    }
  }
  return results;
}

async function demoApi(url, options = {}) {
  const store = readDemo(), workouts = demoSessions(store.records), parsed = new URL(url, "https://demo.invalid");
  const extra = demoAdvanced(store, parsed.pathname, options);
  if (extra !== undefined) return extra;
  if (parsed.pathname === "/api/records" || parsed.pathname === "/api/workouts") {
    const payload = JSON.parse(options.body);
    if (store.submissions.includes(payload.request_id)) return { status: "ok", duplicate: true, added: 0 };
    const previous = demoBests(store.records);
    const groups = payload.exercises || [payload];
    const date = new Date().toISOString(), day = dayKey();
    const workout_id = payload.exercises ? payload.request_id : null;
    const entries = groups.flatMap(({ exercise, group, entries: sets }) => sets.map((set) =>
      ({ ...set, exercise, group, date, day, workout_id, record_id: uuid(), set_index: 0 })));
    const personal_records = [];
    for (const [key, best] of demoBests(entries)) {
      const old = previous.get(key);
      if (!old || best.value > old.value) personal_records.push({ ...best, previous: old?.value ?? null });
    }
    store.records.unshift(...entries);
    store.submissions.push(payload.request_id);
    if (workout_id) {
      store.headers ||= {};
      store.headers[workout_id] = { name: payload.name || "Тренировка", template_key: payload.template_key };
      if (payload.plan) demoMove(store, payload.plan, payload.plan.origin, true);
      if (store.cloudDraft?.draft?.id === workout_id) store.cloudDraft = { version: store.cloudDraft.version + 1, draft: null };
    }
    writeDemo();
    return { status: "ok", added: entries.length, personal_records };
  }
  const setPath = parsed.pathname.match(/^\/api\/records\/([^/]+)\/0$/);
  if (setPath) {
    const index = store.records.findIndex((entry) => entry.record_id === setPath[1]);
    if (index < 0) throw new ApiError("Подход не найден", 404);
    if (options.method === "DELETE") store.records.splice(index, 1);
    else Object.assign(store.records[index], JSON.parse(options.body));
    writeDemo();
    return { status: "ok" };
  }
  if (parsed.pathname === "/api/templates") {
    const templates = [...store.templates];
    return parsed.searchParams.get("include_hidden") === "true"
      ? { templates, hidden_starters: [...(store.hiddenTemplates || [])] }
      : templates;
  }
  const templatePath = parsed.pathname.match(/^\/api\/templates\/([^/]+)$/);
  if (templatePath) {
    const id = decodeURIComponent(templatePath[1]);
    if (options.method === "DELETE" && starterTemplates.some(({ key }) => key === id)) {
      const hidden = store.hiddenTemplates ||= [];
      if (!hidden.includes(id)) hidden.push(id);
      writeDemo();
      return { status: "ok" };
    }
    const index = store.templates.findIndex((template) => template.id === id);
    if (index >= 0) store.templates.splice(index, 1);
    const saved = options.method === "PUT" ? { ...JSON.parse(options.body), id } : null;
    if (saved) store.templates.push(saved);
    writeDemo();
    return saved || { status: "ok" };
  }
  if (parsed.pathname === "/api/personal-records") {
    return [...demoBests(store.records).values()].sort((a, b) => b.date.localeCompare(a.date));
  }
  if (parsed.pathname === "/api/history") {
    const month = parsed.searchParams.get("month");
    return month ? workouts.filter((workout) => workout.date.startsWith(month + "-")) : workouts.slice(0, 30);
  }
  if (parsed.pathname === "/api/exercises") {
    return [...new Set(store.records.map((entry) => entry.exercise))].map((exercise) => {
      const entries = store.records.filter((entry) => entry.exercise === exercise);
      const lastNote = entries.find((entry) => entry.note || entry.rir != null);
      return {
        exercise, sets_count: entries.length, last_date: entries[0].date,
        last_sets: { date: entries[0].day, entries: entries.filter((entry) => entry.day === entries[0].day).slice(0, 30) },
        last_note: lastNote && { note: lastNote.note, rir: lastNote.rir, day: lastNote.day },
      };
    });
  }
  if (parsed.pathname === "/api/summary") {
    const today = dayKey(), weekStart = dayKey(new Date(Date.now() - 6 * 86400000));
    return { user: { first_name: "" }, total_sessions: workouts.length, week_sessions: workouts.filter((workout) => workout.date >= weekStart && workout.date <= today).length,
      week_work_sets: store.records.filter((entry) => entry.day >= weekStart && entry.day <= today && entry.kind !== "warmup").length,
      last_workout: store.records[0]?.date, today: workouts.find((workout) => workout.date === today) || null };
  }
  if (parsed.pathname === "/api/exercise/history") {
    const records = store.records.filter((entry) => entry.exercise === parsed.searchParams.get("exercise"));
    return { max_weight: Math.max(0, ...records.map((entry) => entry.weight)), total_volume: records.reduce((sum, entry) => sum + entry.weight * entry.reps, 0), sessions: demoSessions(records).reverse().slice(-20).map((workout) => ({ date: workout.date, top_weight: Math.max(...workout.entries.map((entry) => entry.weight)), sets: workout.sets, volume: workout.volume })) };
  }
  throw new ApiError("Неизвестный запрос деморежима", 404);
}

const recordPicker = createExercisePicker($("#record-picker"), true, updatePreviousSets);
const progressPicker = createExercisePicker($("#progress-picker"), false, renderProgress);
const workoutPicker = createExercisePicker($("#workout-picker"), true, () => addExerciseToWorkout(workoutPicker.value));
const voiceControls = setupVoiceInput();

$("#try-demo").addEventListener("click", () => { location.search = "?demo=1"; });
$("#retry").addEventListener("click", loadData);
$("#home").addEventListener("click", () => { if (state.summary) setTab("today", true); });
$$("[data-tab]").forEach((button) => button.addEventListener("click", () => {
  if (button.dataset.tab !== state.tab && tg?.isVersionAtLeast?.("6.1")) tg.HapticFeedback?.selectionChanged?.();
  setTab(button.dataset.tab, true);
}));
$("#recent-workout").addEventListener("click", () => { if (state.history[0]) openHistoryDay(state.history[0].date); });
$("#nav-record").addEventListener("click", () => {
  if (state.tab !== "workout") openRecord();
  else if (!state.draft.submission) {
    workoutPicker.open();
    $("#workout-picker").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
});
$("#start-workout").addEventListener("click", startWorkout);
$("#new-exercise").addEventListener("click", () => openRecord("", $("#exercise-search").value.trim()));
$("#exercise-search").addEventListener("input", renderExercises);
$("#browse-templates").addEventListener("click", openTemplates);
$("#retry-templates").addEventListener("click", loadTemplates);
$("#save-workout-template").addEventListener("click", openTemplateSave);
$("#template-form").addEventListener("submit", saveTemplate);
$("#finish-workout").addEventListener("click", requestFinishWorkout);
$("#discard-workout").addEventListener("click", () => confirmAction(
  "Удалить черновик?", "Подходы из черновика будут удалены из аккаунта.", "Удалить", clearDraft,
));
$("#confirm-action").addEventListener("click", () => {
  const action = confirmedAction;
  confirmedAction = null;
  closeDialog($("#confirm-dialog"));
  action?.();
});
$("#view-saved-workout").addEventListener("click", () => {
  closeDialog($("#workout-summary-dialog"));
  calendar.selected = dayKey();
  calendar.month = calendar.selected.slice(0, 7);
  setTab("history");
});
$("#edit-form").addEventListener("submit", (event) => { event.preventDefault(); saveEdit(); });
$("#delete-set").addEventListener("click", () => confirmAction(
  "Удалить подход?", state.editEntry.exercise + " · " + setDescription(state.editEntry), "Удалить", () => saveEdit(true),
));
$$("[data-history-view]").forEach((button) => button.addEventListener("click", () => {
  state.historyView = button.dataset.historyView;
  setPressedButton(button);
  showHistoryView();
}));
$$("[data-month-step]").forEach((button) => button.addEventListener("click", () => shiftMonth(Number(button.dataset.monthStep))));
$("#calendar-retry").addEventListener("click", loadCalendar);
$$("[data-progress-view]").forEach((button) => button.addEventListener("click", () => activateProgressButton(button)));
$$("[data-history-days]").forEach((button) => button.addEventListener("click", () => {
  state.historyDays = Number(button.dataset.historyDays);
  setPressedButton(button);
  renderHistory();
}));
$$("[data-metric]").forEach((button) => button.addEventListener("click", () => {
  state.progressMetric = button.dataset.metric;
  setPressedButton(button);
  renderProgressData();
}));
$("#copy-last").addEventListener("click", () => {
  const last = previousSets(recordPicker.value);
  if (!last) return;
  $("#set-rows").replaceChildren();
  last.entries.forEach(({ weight, reps, kind }) => addSet(weight, reps, kind));
});
$("#add-set").addEventListener("click", () => {
  const last = $$("#set-rows .set-row").at(-1);
  addSet(last ? $(".weight-input", last).value : "", last ? $(".reps-input", last).value : "", last?.training.kind);
});
$("#record-form").addEventListener("input", updateVolume);
$("#record-form").addEventListener("submit", saveRecord);
$("#close-dialog").addEventListener("click", closeRecord);
$("#record-dialog").addEventListener("cancel", (event) => { if (state.saving) event.preventDefault(); });
$("#record-dialog").addEventListener("close", () => {
  recordPicker.close();
});
$("#header-timer").addEventListener("click", openRest);
$("#open-rest").addEventListener("click", openRest);
$("#close-rest").addEventListener("click", () => $("#rest-dialog").close());
$$("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => closeDialog(button.closest("dialog"))));
function addSheetHandle(dialog) {
  const handle = el("div", "sheet-handle");
  handle.setAttribute("aria-hidden", "true");
  dialog.prepend(handle);
  let gesture = null;
  function reset() {
    gesture = null;
    dialog.style.removeProperty("--sheet-drag");
  }
  handle.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || dialog.dataset.saving === "true" || (dialog === $("#record-dialog") && state.saving)) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", event => {
    if (gesture?.id !== event.pointerId) return;
    dialog.style.setProperty("--sheet-drag", Math.max(0, event.clientY - gesture.y) + "px");
  });
  handle.addEventListener("pointerup", event => {
    if (gesture?.id !== event.pointerId) return;
    const distance = event.clientY - gesture.y;
    if (distance >= 64 && distance > Math.abs(event.clientX - gesture.x)) closeDialog(dialog);
    reset();
  });
  handle.addEventListener("lostpointercapture", reset);
  dialog.addEventListener("close", reset);
}

$$("dialog").forEach((dialog) => {
  addSheetHandle(dialog);
  dialog.addEventListener("close", () => {
    const index = modalStack.lastIndexOf(dialog);
    if (index !== -1) modalStack.splice(index, 1);
    voiceControls.sync();
    syncTelegramBackButton();
  });
  dialog.addEventListener("cancel", (event) => {
    if (dialog.dataset.saving === "true") event.preventDefault();
  });
});
tg?.BackButton?.onClick(() => {
  const dialog = modalStack.findLast((item) => item.open);
  if (dialog === $("#record-dialog")) {
    if (!state.saving && !recordPicker.close(true)) closeRecord();
  } else if (dialog) closeDialog(dialog);
  else if (state.tab === "workout" && workoutPicker.close(true)) return;
  else if (state.tab === "progress" && progressPicker.close(true)) return;
  else if (state.tab !== "today") setTab("today", true);
});
$("#timer-toggle").addEventListener("click", () => timer.interval ? stopTimer() : startTimer(true));
$("#rest-pause").addEventListener("click", () => timer.interval ? stopTimer() : startTimer(true));
$("#timer-reset").addEventListener("click", () => resetTimer());
$$("[data-seconds]").forEach((button) => button.addEventListener("click", () => {
  resetTimer(Number(button.dataset.seconds));
}));
document.addEventListener("visibilitychange", () => { if (!document.hidden && timer.interval) tickTimer(); });
bindAdvanced();
renderTimer();
if (demo || initData) { $("#demo-banner").hidden = !demo; loadData(); }
else { $("#loading").hidden = true; $("#welcome").hidden = false; $("#main").setAttribute("aria-busy", "false"); }
