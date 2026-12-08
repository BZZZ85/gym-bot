"use strict";

const muscleNames = { legs: "Ноги", chest: "Грудь", back: "Спина", shoulders: "Плечи", arms: "Руки", core: "Пресс", other: "Без группы" };
const muscleTerms = {
  arms: /бицепс|трицепс|разгибание рук|брусьях/, core: /скручив|ног в висе|планка|пресс/,
  legs: /присед|ногами|выпад|румынск|ягодич|носки|становая/, chest: /лежа|отжиман/,
  back: /подтягив|блока|штанги в наклоне/, shoulders: /сидя|в стороны|над головой/,
};
const weekdayNames = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
const defaultRestTimes = { work: 90, warmup: 45 };
const cloud = { version: 0, epoch: 0, dirty: false, ready: false, busy: false, conflict: null, retry: null, message: "" };
const advanced = { plan: null, slot: null, move: null, lastPlanRequest: 0, editSet: null, exercise: null, sessions: [], muscles: null };
const templateKey = (template) => template.key || template.id;

function buttonWith(label, className, click) {
  const button = el("button", className, label);
  button.type = "button";
  button.addEventListener("click", click);
  return button;
}

function replaceOptions(select, entries) {
  select.replaceChildren(...entries.map(([value, label]) => {
    const option = el("option", "", label);
    option.value = value;
    return option;
  }));
}

function muscleGroup(exercise, assigned = null) {
  if (assigned && Object.hasOwn(muscleNames, assigned)) return assigned;
  const name = normalizeExercise(exercise);
  return Object.keys(muscleTerms).find((group) => muscleTerms[group].test(name)) || "other";
}

function ensureDraft(draft) {
  if (!draft?.id || !Number.isFinite(draft.started) || !Array.isArray(draft.items)) return null;
  draft.rest ||= { ...defaultRestTimes };
  for (const item of draft.items) {
    item.id ||= uuid();
    for (const set of item.sets) set.kind ||= "work";
  }
  return draft;
}

function restoreDraft(account) {
  state.draftKey = "gym-workout-draft-v1:" + account;
  try {
    const stored = JSON.parse(localStorage.getItem(state.draftKey));
    if (stored && typeof stored.version === "number") {
      cloud.version = stored.version;
      cloud.dirty = Boolean(stored.dirty);
      state.draft = ensureDraft(stored.draft);
    } else {
      state.draft = ensureDraft(stored);
      cloud.dirty = Boolean(state.draft);
    }
  } catch (_) { /* Local storage may be unavailable. */ }
}

function cacheDraft() {
  try {
    localStorage.setItem(state.draftKey, JSON.stringify({ draft: state.draft, version: cloud.version, dirty: cloud.dirty }));
  } catch (_) {
    if (!state.draftStorageFailed) toast("Браузер не сохраняет локальную копию черновика.");
    state.draftStorageFailed = true;
  }
}

function updateDraft() {
  cloud.epoch++;
  cloud.dirty = true;
  cacheDraft();
  queueDraftSync();
}

function renderCloud() {
  $("#draft-conflict").hidden = !cloud.conflict;
  $("#draft-sync-state").textContent = cloud.message;
  $("#home-draft-conflict").hidden = !cloud.conflict || Boolean(state.draft);
}

function queueDraftSync(delay = 450) {
  clearTimeout(cloud.retry);
  if (state.draftKey && !cloud.conflict) cloud.retry = setTimeout(syncDraft, delay);
}

function applyCloudDraft(remote, open = false) {
  cloud.version = remote.version;
  cloud.conflict = null;
  cloud.dirty = false;
  cloud.message = "";
  state.draft = ensureDraft(remote.draft);
  cacheDraft();
  if (state.summary) renderToday();
  if (state.draft && (state.tab === "workout" || (open && state.tab === "today"))) showWorkout();
  else if (!state.draft && state.tab === "workout") setTab("today");
  renderCloud();
}

function compareCloud(remote, open = false) {
  if (state.draft?.submission && (remote.finished || (!remote.draft && remote.version > cloud.version))) {
    cloud.version = remote.version;
    cloud.dirty = false;
    cacheDraft();
    return;
  }
  if (!cloud.dirty || (!state.draft && !remote.draft) || remote.finished) {
    if (remote.finished) toast("Тренировка уже сохранена.");
    applyCloudDraft(remote, open);
  } else if (cloud.version !== remote.version) {
    cloud.conflict = remote;
    cloud.message = "";
    renderCloud();
  } else queueDraftSync(0);
}

async function syncDraft() {
  if (cloud.busy || cloud.conflict || !cloud.dirty) return;
  if (!cloud.ready) {
    await loadCloudDraft();
    return;
  }
  cloud.busy = true;
  const epoch = cloud.epoch;
  const draft = JSON.stringify({ version: cloud.version, draft: state.draft });
  try {
    const result = await api("/api/draft", { method: "PUT", body: draft, keepalive: draft.length < 19000 });
    if (result.conflict || result.finished) {
      compareCloud(result);
    } else {
      cloud.version = result.version;
      cloud.dirty = cloud.epoch !== epoch;
      cloud.message = "";
      cacheDraft();
    }
  } catch (_) {
    cloud.message = "Черновик на этом устройстве. Синхронизация возобновится после соединения.";
    queueDraftSync(5000);
    renderCloud();
    return;
  } finally {
    cloud.busy = false;
  }
  if (cloud.dirty && !cloud.conflict) queueDraftSync();
  renderCloud();
}

async function loadCloudDraft(open = false) {
  if (!state.draftKey || cloud.busy || state.finishing || cloud.conflict || modalStack.some((dialog) => dialog.open)) return;
  cloud.busy = true;
  try {
    const result = await api("/api/draft");
    const changed = !cloud.ready || result.version !== cloud.version;
    cloud.ready = true;
    if (changed) compareCloud(result, open);
    else if (cloud.dirty) queueDraftSync(0);
  } catch (_) {
    if (state.draft) {
      cloud.message = "Черновик на этом устройстве. Синхронизация возобновится после соединения.";
      renderCloud();
    }
    if (cloud.dirty) queueDraftSync(5000);
  } finally {
    cloud.busy = false;
  }
}

function chooseCloud(useCloud) {
  if (!cloud.conflict) return;
  if (useCloud) applyCloudDraft(cloud.conflict, true);
  else {
    cloud.version = cloud.conflict.version;
    cloud.conflict = null;
    updateDraft();
    renderCloud();
  }
}

function setMetadataText(set) {
  return [set.kind === "warmup" ? "Разминочный" : "Рабочий",
    set.rir != null ? set.rir + " в запасе" : "", set.note ? "Есть заметка" : ""].filter(Boolean).join(" · ");
}

function previousNoteText(note) {
  return [note.rir != null ? "Повторений в запасе: " + note.rir : "", note.note].filter(Boolean).join(" · ");
}

function metadataFields(prefix, set) {
  $("#" + prefix + "-kind").value = set.kind || "work";
  $("#" + prefix + "-rir").value = set.rir ?? "";
  $("#" + prefix + "-note").value = set.note || "";
}

function readMetadata(prefix) {
  const rir = $("#" + prefix + "-rir");
  return { kind: $("#" + prefix + "-kind").value || "work", rir: rir.value ? rir.valueAsNumber : null,
    note: $("#" + prefix + "-note").value.trim() || null };
}

function setDetailsButton(set, caption, onChange) {
  const button = buttonWith(setMetadataText(set), "set-options", () => {
    advanced.editSet = { set, button, onChange };
    $("#set-detail-title").textContent = caption;
    metadataFields("detail", set);
    openDialog($("#set-detail-dialog"));
  });
  return button;
}

function openRestSettings() {
  const rest = state.draft.rest;
  $("#warmup-rest").value = rest.warmup;
  $("#work-rest").value = rest.work;
  openDialog($("#workout-rest-dialog"));
}

function restAfterSet(set) {
  resetTimer(state.draft.rest[set.kind] || state.draft.rest.work);
  for (const button of $$("[data-seconds]")) button.setAttribute("aria-pressed", String(Number(button.dataset.seconds) === timer.duration));
  startTimer();
}

function pairPartner(item) {
  return item.pair && state.draft.items.find((candidate) => candidate.id !== item.id && candidate.pair === item.pair);
}

function nextWorkoutSet(item, set) {
  const other = set.kind !== "warmup" && pairPartner(item);
  const sameKind = (entry) => entry.kind !== "warmup";
  const round = item.sets.filter(sameKind).indexOf(set);
  const otherSet = other && other.sets.filter(sameKind)[round];
  if (!otherSet || otherSet.done) {
    restAfterSet(set);
    const next = other && other.sets.filter(sameKind).slice(round + 1).find((candidate) => !candidate.done);
    if (next) focusWorkoutSet(other, next);
    return;
  }
  stopTimer();
  timer.paused = false;
  timer.remaining = timer.duration;
  renderTimer();
  focusWorkoutSet(other, otherSet);
}

function focusWorkoutSet(item, set) {
  const card = document.getElementById("exercise-" + item.id);
  const row = card && $$(".workout-set", card)[item.sets.indexOf(set)];
  row?.scrollIntoView({ block: "center", behavior: "smooth" });
  if (row) $(".set-done", row).focus({ preventScroll: true });
}

function removePair(item) {
  const other = pairPartner(item);
  if (other) other.pair = null;
  item.pair = null;
}

function setExercisePair(id) {
  const item = advanced.exercise;
  const target = state.draft.items.find((candidate) => candidate.id === id);
  if (target?.pair && target.pair !== item.pair) return;
  removePair(item);
  if (target) item.pair = target.pair = uuid();
  updateDraft();
  renderWorkout();
  renderExerciseTools();
}

function suggestionsFor(item) {
  const names = [...exerciseCatalog.flatMap(([, list]) => list), ...state.exercises.map(({ exercise }) => exercise)];
  const occupied = new Set(state.draft.items.map(({ exercise }) => normalizeExercise(exercise)));
  const group = muscleGroup(item.exercise, item.group);
  return [...new Set(names)].filter((name) => !occupied.has(normalizeExercise(name)) && muscleGroup(name) === group).slice(0, 4);
}

function renderExerciseTools() {
  const item = advanced.exercise;
  const partner = pairPartner(item);
  $("#exercise-tools-title").textContent = item.exercise;
  replaceOptions($("#exercise-muscle"), Object.entries(muscleNames));
  $("#exercise-muscle").value = muscleGroup(item.exercise, item.group);
  const candidates = state.draft.items.filter((candidate) => candidate.id !== item.id && (!candidate.pair || candidate.pair === item.pair));
  replaceOptions($("#exercise-pair"), [["", "Без суперсета"], ...candidates.map(({ id, exercise }) => [id, exercise])]);
  $("#exercise-pair").value = partner?.id || "";
  $("#pair-hint").hidden = !partner;
  $("#replacement-suggestions").replaceChildren(...suggestionsFor(item).map((name) =>
    buttonWith("Заменить на «" + name + "»", "outline-button", () => requestReplacement(name))));
}

function openExerciseTools(item) {
  advanced.exercise = item;
  advanced.replacement.close();
  advanced.replacement.set("");
  renderExerciseTools();
  openDialog($("#exercise-tools-dialog"));
}

function requestReplacement(name) {
  const item = advanced.exercise;
  if (state.draft.items.some((candidate) => normalizeExercise(candidate.exercise) === normalizeExercise(name))) {
    toast("Это упражнение уже в тренировке");
    return;
  }
  const replace = () => {
    if (item.sets.some((set) => set.done)) {
      const old = { ...item, id: uuid(), pair: null, sets: item.sets.filter((set) => set.done) };
      item.sets = item.sets.filter((set) => !set.done);
      state.draft.items.splice(state.draft.items.indexOf(item), 0, old);
    }
    const previous = previousSets(name)?.entries || [];
    item.exercise = name;
    item.group = muscleGroup(name);
    item.sets = item.sets.map((set, index) => draftSet({ kind: set.kind, reps: set.reps, weight: previous[index]?.weight ?? previous.at(-1)?.weight ?? "" }));
    updateDraft();
    closeDialog($("#exercise-tools-dialog"));
    renderWorkout();
  };
  if (item.sets.some((set) => set.done)) {
    if (state.draft.items.length >= 24 || item.sets.every((set) => set.done)) {
      toast("Добавь замену отдельным упражнением");
      return;
    }
    confirmAction("Заменить оставшиеся подходы?", "Отмеченные подходы останутся в тренировке.", "Заменить", replace);
  } else replace();
}

const defaultPlates = "25 × 2\n20 × 4\n15 × 2\n10 × 4\n5 × 4\n2,5 × 4\n1,25 × 2";

function plateStock(text) {
  const counts = new Map();
  for (const line of text.trim().split(/\r?\n/)) {
    const match = line.trim().match(/^(\d{1,4}(?:[.,]\d{1,2})?)\s*[×xх:*]\s*(\d{1,3})$/i);
    if (!match) return null;
    const weight = Math.round(Number(match[1].replace(",", ".")) * 100);
    const count = Number(match[2]);
    if (!weight || count > 100) return null;
    counts.set(weight, (counts.get(weight) || 0) + count);
  }
  return [...counts].sort((a, b) => b[0] - a[0]);
}

function plateSolution(target, bar, stock) {
  const capacity = Math.floor((Math.round(target * 100) - Math.round(bar * 100)) / 2);
  if (capacity < 0) return null;
  const choices = new Map([[0, { count: 0 }]]);
  for (const [weight, count] of stock) {
    let pairs = Math.min(Math.floor(count / 2), Math.floor(capacity / weight));
    for (let maxChunk = 1; pairs; maxChunk *= 2) {
      const chunk = Math.min(maxChunk, pairs);
      pairs -= chunk;
      for (const [current, choice] of [...choices]) {
        const loaded = current + weight * chunk, size = choice.count + chunk;
        if (loaded <= capacity && (!choices.has(loaded) || choices.get(loaded).count > size)) {
          choices.set(loaded, { count: size, previous: choice, weight: weight / 100, chunk });
        }
      }
    }
  }
  let best = 0;
  for (const weight of choices.keys()) best = Math.max(best, weight);
  const plates = [];
  for (let choice = choices.get(best); choice.previous; choice = choice.previous) plates.push(...Array(choice.chunk).fill(choice.weight));
  return { total: (Math.round(bar * 100) + best * 2) / 100, plates: plates.sort((a, b) => b - a) };
}

function openPlates() {
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem("gym-plate-stock")) || {}; } catch (_) {}
  $("#plates-bar").value = stored.bar ?? 20;
  $("#plates-stock").value = stored.stock || defaultPlates;
  $("#plates-result").textContent = "";
  openDialog($("#plates-dialog"));
}

function showPlates(event) {
  event.preventDefault();
  const target = $("#plates-target").valueAsNumber, bar = $("#plates-bar").valueAsNumber;
  const input = $("#plates-stock").value;
  const stock = plateStock(input);
  const result = $("#plates-result");
  if (!stock) {
    result.textContent = "Проверь номиналы и количество. Например, 2,5 × 4.";
    return;
  }
  const solution = plateSolution(target, bar, stock);
  if (!solution) {
    result.textContent = "Общий вес должен быть не меньше веса грифа.";
    return;
  }
  try { localStorage.setItem("gym-plate-stock", JSON.stringify({ bar, stock: input })); } catch (_) {}
  const title = solution.total === target ? "Общий вес " : "Ближайший доступный вес ";
  const values = solution.plates.length ? "На одну сторону: " + solution.plates.map(fmt).join(" + ") + " кг" : "Достаточно одного грифа.";
  result.replaceChildren(el("strong", "", title + fmt(solution.total) + " кг"), el("p", "", values));
}

function plusDays(day, amount) {
  const value = new Date(day + "T12:00:00Z");
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

function planName(template) {
  return { name: template.name, exercises: template.exercises, key: templateKey(template) };
}

function renderTodayPlan() {
  const parent = $("#today-plan");
  const plan = advanced.plan;
  const items = plan?.occurrences.filter((item) => item.date === plan.today) || [];
  parent.hidden = !items.length;
  parent.replaceChildren();
  if (!items.length) return;
  parent.append(el("h3", "", "По плану сегодня"));
  for (const item of items) {
    const text = item.template.name + (item.done ? " · выполнено" : item.reminder ? " · " + item.reminder + " МСК" : "");
    parent.append(item.done ? el("p", "panel-meta", text) : buttonWith(text, "plan-today-button", () => startPlan(item)));
  }
}

async function fetchPlan(showError = false) {
  const run = ++advanced.lastPlanRequest;
  try {
    const result = await api("/api/plan");
    if (run !== advanced.lastPlanRequest) return;
    advanced.plan = result;
    renderTodayPlan();
    renderSessionCard();
    if ($("#plan-dialog").open) renderPlan();
  } catch (error) {
    if (showError && run === advanced.lastPlanRequest) showPlanError(error.message);
  }
}

function renderPlan() {
  const { occurrences, rules, today = dayKey() } = advanced.plan || { occurrences: [], rules: [] };
  const list = $("#plan-occurrences");
  list.replaceChildren();
  if (!occurrences.length) list.append(el("p", "panel-meta", "Назначь шаблон на день недели."));
  for (const item of occurrences) {
    const row = el("div", "plan-row");
    const copy = el("div");
    const status = item.done ? "Выполнено" : item.date < today ? "Пропущено" : item.date === today ? "Сегодня" : "";
    copy.append(el("strong", "", item.template.name), el("small", "", [dateLabel(item.date), status, item.reminder && item.reminder + " МСК"].filter(Boolean).join(" · ")));
    row.append(copy);
    if (!item.done) {
      const buttons = el("div", "small-actions");
      if (item.date <= today) buttons.append(buttonWith("Начать", "text-button", () => startPlan(item)));
      buttons.append(buttonWith("Перенести", "text-button", () => openPlanMove(item)));
      row.append(buttons);
    }
    list.append(row);
  }
  const ruleList = $("#plan-rules");
  ruleList.replaceChildren();
  for (const rule of rules) {
    const row = el("div", "plan-row");
    const copy = el("div");
    copy.append(el("strong", "", weekdayNames[rule.weekday] + " · " + rule.template.name),
      el("small", "", rule.reminder ? "Напоминание в " + rule.reminder + " МСК" : "Без напоминания"));
    row.append(copy, buttonWith("Изменить", "text-button", () => editPlanRule(rule)),
      buttonWith("Удалить", "text-button danger-button", () => confirmAction(
        "Удалить из расписания?", rule.template.name, "Удалить", () => deletePlanRule(rule.id))));
    ruleList.append(row);
  }
}

function startPlan(item) {
  if (state.finishing) return;
  if (state.draft?.plan?.slot_id === item.slot_id && state.draft.plan.origin === item.origin) {
    closeDialog($("#plan-dialog"));
    showWorkout();
    return;
  }
  templateWorkout(item.template, { slot_id: item.slot_id, origin: item.origin });
}

function showPlanError(message, move = false) {
  const target = $(move ? "#move-plan-error" : "#plan-error");
  target.textContent = message;
  target.hidden = false;
}

function setPlanTemplates(rule = null) {
  const templates = availableTemplates().map(planName);
  if (rule && !templates.some((template) => template.key === rule.template.key)) templates.unshift(rule.template);
  advanced.planTemplates = templates;
  replaceOptions($("#plan-template"), [["", "Выбрать шаблон"], ...templates.map((template) => [template.key, template.name])]);
}

function editPlanRule(rule) {
  advanced.slot = rule?.id || null;
  setPlanTemplates(rule);
  $("#plan-template").value = rule?.template.key || "";
  $("#plan-weekday").value = rule?.weekday ?? (new Date(dayKey() + "T12:00:00Z").getUTCDay() + 6) % 7;
  $("#plan-reminder").value = rule?.reminder || "";
  $("#save-plan").textContent = rule ? "Сохранить расписание" : "Добавить в расписание";
  $("#plan-error").hidden = true;
}

async function openPlan() {
  editPlanRule();
  $("#plan-settings").open = !advanced.plan?.rules.length;
  renderPlan();
  openDialog($("#plan-dialog"));
  fetchPlan(true);
  try {
    await refreshTemplateLibrary();
    if (!$("#plan-dialog").open || advanced.slot) return;
    const selected = $("#plan-template").value;
    setPlanTemplates();
    if (advanced.planTemplates.some(({ key }) => key === selected)) $("#plan-template").value = selected;
  } catch (error) {
    if ($("#plan-dialog").open) showPlanError(error.message);
  }
}

async function telegramWriteAccess() {
  if (demo || !tg?.requestWriteAccess || !tg?.isVersionAtLeast?.("6.9")) return true;
  return new Promise((resolve) => {
    try { tg.requestWriteAccess(resolve); }
    catch (_) { resolve(false); }
  });
}

async function savePlan(event) {
  event.preventDefault();
  const dialog = $("#plan-dialog");
  if (dialog.dataset.saving === "true") return;
  const template = advanced.planTemplates.find(({ key }) => key === $("#plan-template").value);
  if (!template) return;
  const input = $("#plan-reminder").value;
  const [hour, minutes] = input.split(":").map(Number);
  const button = $("#save-plan");
  dialog.dataset.saving = "true";
  button.disabled = true;
  $("#plan-error").hidden = true;
  try {
    if (input && !(await telegramWriteAccess())) {
      showPlanError("Разреши боту писать в Telegram или оставь время пустым.");
      return;
    }
    const id = advanced.slot || uuid();
    const body = { weekday: Number($("#plan-weekday").value), template, reminder: input ? hour * 60 + minutes : null };
    await api("/api/plan/" + id, { method: "PUT", body: JSON.stringify(body) });
    editPlanRule();
    await fetchPlan(true);
  } catch (error) {
    showPlanError(error.message);
  } finally {
    button.disabled = false;
    dialog.dataset.saving = "false";
  }
}

async function deletePlanRule(id) {
  try {
    await api("/api/plan/" + id, { method: "DELETE" });
    if (id === advanced.slot) editPlanRule();
    await fetchPlan(true);
  } catch (error) { showPlanError(error.message); }
}

function openPlanMove(item) {
  advanced.move = item;
  const input = $("#move-plan-date");
  input.min = advanced.plan?.today || dayKey();
  input.value = item.date < input.min ? input.min : plusDays(item.date, 1);
  $("#move-plan-error").hidden = true;
  openDialog($("#move-plan-dialog"));
}

async function movePlan(event) {
  event.preventDefault();
  const dialog = $("#move-plan-dialog");
  if (dialog.dataset.saving === "true") return;
  dialog.dataset.saving = "true";
  const { slot_id, origin } = advanced.move;
  const button = $("button[type=submit]", dialog);
  button.disabled = true;
  try {
    await api("/api/plan/" + slot_id + "/move/" + origin, {
      method: "PUT", body: JSON.stringify({ date: $("#move-plan-date").value }),
    });
    dialog.close();
    await fetchPlan(true);
  } catch (error) { showPlanError(error.message, true); }
  finally { dialog.dataset.saving = "false"; button.disabled = false; }
}

async function loadMuscles() {
  const series = $("#muscle-series");
  series.replaceChildren(el("p", "panel-meta", "Загружаем рабочие подходы…"));
  try {
    advanced.muscles = await api("/api/muscles");
    const select = $("#muscle-select");
    const previous = select.value;
    const { groups, weeks } = advanced.muscles;
    replaceOptions(select, Object.entries(groups));
    const byCount = (first, second) => weeks.at(-1).sets[second] - weeks.at(-1).sets[first];
    select.value = previous in groups ? previous : Object.keys(groups).sort(byCount)[0];
    renderMuscles();
  } catch (error) {
    series.replaceChildren(el("p", "form-error", error.message), buttonWith("Повторить", "text-button", loadMuscles));
  }
}

function renderMuscles() {
  if (!advanced.muscles) return;
  const series = $("#muscle-series");
  const group = $("#muscle-select").value;
  const { weeks } = advanced.muscles;
  const max = Math.max(1, ...weeks.map((week) => week.sets[group]));
  series.replaceChildren();
  const total = weeks.at(-1).sets[group];
  series.append(el("p", "work-set-count", total + " " + setsLabel(total) + " на этой неделе"));
  for (const { date, sets } of weeks) {
    const row = el("div", "muscle-week");
    const meter = el("span", "muscle-meter");
    const bar = el("span");
    bar.style.width = (100 * sets[group] / max) + "%";
    meter.append(bar);
    row.append(el("span", "", dateLabel(date, { day: "numeric", month: "short" })), meter, el("strong", "", sets[group]));
    series.append(row);
  }
}

function chooseComparisonBase() {
  const current = advanced.sessions.find(({ id }) => id === $("#compare-new").value);
  if (!current) return;
  const earlier = advanced.sessions.filter((item) => item.id !== current.id && item.stamp <= current.stamp);
  const match = earlier.find((item) => current.template_key && item.template_key === current.template_key);
  $("#compare-old").value = match?.id || earlier[0]?.id || advanced.sessions.find(({ id }) => id !== current.id)?.id || "";
  renderComparison();
}

async function loadComparison() {
  const panel = $("#compare-results");
  panel.replaceChildren(el("p", "panel-meta", "Загружаем тренировки…"));
  const left = $("#compare-new"), right = $("#compare-old");
  try {
    const previous = [left.value, right.value];
    advanced.sessions = await api("/api/workout-sessions");
    const choices = advanced.sessions.map((item) => [item.id, item.name + " · " + comparisonDate(item)]);
    replaceOptions(left, choices);
    replaceOptions(right, choices);
    left.disabled = right.disabled = choices.length < 2;
    if (choices.some(([id]) => id === previous[0])) left.value = previous[0];
    if (previous[1] && choices.some(([id]) => id === previous[1]) && left.value !== previous[1]) {
      right.value = previous[1];
      renderComparison();
    } else chooseComparisonBase();
    if (!choices.length) renderComparison();
  } catch (error) {
    left.disabled = right.disabled = true;
    panel.replaceChildren(el("p", "form-error", error.message), buttonWith("Повторить", "text-button", loadComparison));
  }
}

function signedDelta(value) {
  return (value > 0 ? "+" : "") + fmt(value);
}

function comparisonDate(item) {
  const time = item.stamp.length > 10 ? ", " + dateLabel(item.stamp, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  return dateLabel(item.date) + time;
}

function renderComparison() {
  const panel = $("#compare-results");
  const current = advanced.sessions.find(({ id }) => id === $("#compare-new").value);
  const previous = advanced.sessions.find(({ id }) => id === $("#compare-old").value);
  if (!current || !previous || advanced.sessions.length < 2) {
    panel.replaceChildren(el("p", "panel-meta", "Для сравнения нужно две сохранённые тренировки."));
    return;
  }
  if (current.id === previous.id) {
    panel.replaceChildren(el("p", "panel-meta", "Выбери две разные тренировки."));
    return;
  }
  const byName = (item) => new Map(item.exercises.map((exercise) => [exercise.exercise, exercise]));
  const now = byName(current), before = byName(previous);
  panel.replaceChildren();
  const list = el("div", "comparison-list");
  const describe = (value) => value?.sets ? fmt(value.weight) + " кг · " + value.sets + " " + setsLabel(value.sets) + " · " + fmt(value.reps) + " повт." : "—";
  for (const name of new Set([...now.keys(), ...before.keys()])) {
    const old = before.get(name), next = now.get(name);
    const row = el("div", "comparison-row");
    const values = el("div", "comparison-values");
    const oldValue = el("div"), nextValue = el("div");
    oldValue.append(el("small", "", comparisonDate(previous)), el("span", "", describe(old)));
    nextValue.append(el("small", "", comparisonDate(current)), el("span", "", describe(next)));
    values.append(oldValue, nextValue);
    row.append(el("h3", "", name), values);
    if (old?.sets && next?.sets) {
      const change = (old.weight === next.weight ? "Тот же вес" : signedDelta(next.weight - old.weight) + " кг") + " · " +
        signedDelta(next.reps - old.reps) + " повт. · " + signedDelta(next.sets - old.sets) + " подходов";
      row.append(el("strong", "comparison-delta", change));
    }
    list.append(row);
  }
  panel.append(list);
}

async function downloadHistory() {
  const button = $("#export-history");
  button.disabled = true;
  try {
    if (!demo && tg?.downloadFile && tg?.isVersionAtLeast?.("8.0")) {
      const { path } = await api("/api/export/link", { method: "POST" });
      tg.downloadFile({ url: new URL(path, location.origin).href, file_name: "gym-history.csv" });
    } else {
      const csv = await api("/api/export", { responseType: "text" });
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const anchor = el("a");
      anchor.href = url;
      anchor.download = "gym-history.csv";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function bindAdvanced() {
  advanced.replacement = createExercisePicker($("#replacement-picker"), true, () => requestReplacement(advanced.replacement.value));
  replaceOptions($("#plan-weekday"), weekdayNames.map((name, index) => [index, name]));
  $("#open-plan").addEventListener("click", openPlan);
  $("#plan-form").addEventListener("submit", savePlan);
  $("#move-plan-form").addEventListener("submit", movePlan);
  $("#use-cloud-draft").addEventListener("click", () => chooseCloud(true));
  $("#keep-local-draft").addEventListener("click", () => chooseCloud(false));
  $("#open-cloud-draft").addEventListener("click", () => chooseCloud(true));
  $("#discard-cloud-draft").addEventListener("click", () =>
    confirmAction("Удалить черновик с сервера?", "Черновик будет удалён из аккаунта.", "Удалить", () => chooseCloud(false)));
  $("#open-workout-rest").addEventListener("click", openRestSettings);
  $("#workout-rest-form").addEventListener("submit", (event) => {
    event.preventDefault();
    state.draft.rest = { work: $("#work-rest").valueAsNumber, warmup: $("#warmup-rest").valueAsNumber };
    try { localStorage.setItem("gym-rest:" + state.draftKey, JSON.stringify(state.draft.rest)); } catch (_) {}
    updateDraft();
    closeDialog($("#workout-rest-dialog"));
  });
  $("#set-detail-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const { set, button, onChange } = advanced.editSet;
    Object.assign(set, readMetadata("detail"));
    button.textContent = setMetadataText(set);
    onChange?.();
    closeDialog($("#set-detail-dialog"));
  });
  $("#exercise-muscle").addEventListener("change", (event) => {
    advanced.exercise.group = event.target.value;
    updateDraft();
    renderWorkout();
    renderExerciseTools();
  });
  $("#exercise-pair").addEventListener("change", (event) => setExercisePair(event.target.value));
  $("#open-plates").addEventListener("click", openPlates);
  $("#plates-form").addEventListener("submit", showPlates);
  $("#muscle-select").addEventListener("change", renderMuscles);
  $("#compare-new").addEventListener("change", chooseComparisonBase);
  $("#compare-old").addEventListener("change", renderComparison);
  $("#export-history").addEventListener("click", downloadHistory);
  window.addEventListener?.("online", () => loadCloudDraft());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) syncDraft();
    else {
      loadCloudDraft();
      if (state.summary) fetchPlan();
    }
  });
}

function demoPlan(store) {
  const today = dayKey();
  const monday = plusDays(today, -((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7));
  const start = plusDays(monday, -7), end = plusDays(monday, 13);
  const rules = store.plan || [];
  const occurrences = [];
  for (const rule of rules) {
    const changes = (store.planChanges || []).filter((item) => item.slot_id === rule.id);
    const first = start > rule.start_on ? start : rule.start_on;
    const currentDay = (new Date(first + "T12:00:00Z").getUTCDay() + 6) % 7;
    const origins = new Set(changes.map((item) => item.origin));
    for (let origin = plusDays(first, (rule.weekday - currentDay + 7) % 7); origin <= end; origin = plusDays(origin, 7)) origins.add(origin);
    for (const origin of origins) {
      const change = changes.find((item) => item.origin === origin);
      const date = change?.date || origin;
      if (date >= start && date <= end) occurrences.push({ slot_id: rule.id, origin, date, done: Boolean(change?.done), template: rule.template,
        reminder: demoTime(rule.reminder) });
    }
  }
  occurrences.sort((a, b) => a.date.localeCompare(b.date) || (a.reminder || "").localeCompare(b.reminder || ""));
  return { today, occurrences, rules: rules.map((rule) => ({ ...rule, reminder: demoTime(rule.reminder) })) };
}

function demoTime(minutes) {
  return minutes == null ? null : String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
}

function demoMove(store, ref, date, done = false) {
  store.planChanges ||= [];
  const existing = store.planChanges.find((item) => item.slot_id === ref.slot_id && item.origin === ref.origin);
  if (existing) {
    if (existing.done && !done) throw new ApiError("Тренировка уже завершена", 409);
    if (done) existing.done = true;
    else existing.date = date;
  } else store.planChanges.push({ ...ref, date, done });
}

function demoMuscles(records) {
  const now = dayKey();
  const monday = plusDays(now, -((new Date(now + "T12:00:00Z").getUTCDay() + 6) % 7));
  const weeks = Array.from({ length: 8 }, (_, index) => ({
    date: plusDays(monday, (index - 7) * 7), sets: Object.fromEntries(Object.keys(muscleNames).map((key) => [key, 0])),
  }));
  for (const entry of records) {
    if (entry.kind !== "warmup" && entry.day >= weeks[0].date && entry.day < plusDays(monday, 7)) {
      const week = weeks.findLast((item) => item.date <= entry.day);
      week.sets[muscleGroup(entry.exercise, entry.group)]++;
    }
  }
  return { groups: muscleNames, weeks };
}

function demoWorkoutSessions(store) {
  const sessions = new Map();
  for (const entry of store.records) {
    const id = entry.workout_id || "day:" + entry.day;
    const header = store.headers?.[id];
    if (!sessions.has(id)) sessions.set(id, { id, date: entry.day, stamp: entry.date, name: header?.name || "Тренировка",
      template_key: header?.template_key, exercises: new Map() });
    const workout = sessions.get(id);
    if (!workout.exercises.has(entry.exercise)) workout.exercises.set(entry.exercise, { exercise: entry.exercise, weight: null, reps: 0, sets: 0, volume: 0 });
    const total = workout.exercises.get(entry.exercise);
    if (entry.kind !== "warmup") {
      total.weight = Math.max(total.weight ?? 0, entry.weight);
      total.reps += entry.reps;
      total.sets++;
      total.volume += entry.reps * entry.weight;
    }
  }
  return [...sessions.values()].sort((a, b) => b.stamp.localeCompare(a.stamp)).slice(0, 100)
    .map((session) => ({ ...session, exercises: [...session.exercises.values()] }));
}

function demoCsv(store) {
  const escape = (value) => {
    let text = String(value ?? "");
    if (typeof value === "string" && (/^[=+\-@]/.test(text.trimStart()) || /^[\t\r\n]/.test(text))) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const rows = [["Дата", "Время (МСК)", "Тренировка", "ID тренировки", "Упражнение", "Группа мышц", "Тип подхода", "Вес (кг)",
    "Повторения", "Повторений в запасе", "Заметка"]];
  const timeFormat = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  for (const entry of store.records) rows.push([entry.day, timeFormat.format(new Date(entry.date)), store.headers?.[entry.workout_id]?.name,
    entry.workout_id, entry.exercise, muscleNames[muscleGroup(entry.exercise, entry.group)], entry.kind === "warmup" ? "Разминочный" : "Рабочий",
    String(entry.weight).replace(".", ","), entry.reps, entry.rir, entry.note]);
  return "\ufeff" + rows.map((row) => row.map(escape).join(";")).join("\r\n") + "\r\n";
}

function demoAdvanced(store, path, options) {
  if (path === "/api/draft") {
    const current = store.cloudDraft || { version: 0, draft: null };
    if (options.method !== "PUT") return current;
    const { version, draft } = JSON.parse(options.body);
    if (draft && store.submissions.includes(draft.id)) return { ...current, finished: true };
    if (version !== current.version) return { ...current, conflict: true };
    store.cloudDraft = { version: version + 1, draft };
    writeDemo();
    return { version: version + 1 };
  }
  if (path === "/api/muscles") return demoMuscles(store.records);
  if (path === "/api/workout-sessions") return demoWorkoutSessions(store);
  if (path === "/api/export") return demoCsv(store);
  if (path === "/api/plan") return demoPlan(store);
  const move = path.match(/^\/api\/plan\/([^/]+)\/move\/([^/]+)$/);
  if (move) {
    const [, slot_id, origin] = move;
    if (!(store.plan || []).some((rule) => rule.id === slot_id)) throw new ApiError("Тренировка в расписании не найдена", 404);
    const { date } = JSON.parse(options.body);
    if (date < dayKey()) throw new ApiError("Выбери сегодняшний или будущий день", 422);
    demoMove(store, { slot_id, origin }, date);
    writeDemo();
    return { status: "ok" };
  }
  const slot = path.match(/^\/api\/plan\/([^/]+)$/);
  if (slot) {
    const id = slot[1];
    const previous = (store.plan || []).find((rule) => rule.id === id);
    store.plan = (store.plan || []).filter((rule) => rule.id !== id);
    if (options.method === "PUT") {
      const payload = JSON.parse(options.body);
      if (previous?.weekday !== payload.weekday) store.planChanges = (store.planChanges || []).filter((item) => item.slot_id !== id);
      store.plan.push({ ...payload, id, start_on: previous?.weekday === payload.weekday ? previous.start_on : dayKey() });
    } else store.planChanges = (store.planChanges || []).filter((item) => item.slot_id !== id);
    writeDemo();
    return { status: "ok" };
  }
}
