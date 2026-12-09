"use strict";

const voiceNumerals = {
  ноль: 0, нуль: 0, один: 1, одна: 1, одну: 1, одно: 1, два: 2, две: 2, три: 3, четыре: 4,
  пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, одиннадцать: 11,
  двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16,
  семнадцать: 17, восемнадцать: 18, девятнадцать: 19, двадцать: 20, тридцать: 30,
  сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600,
  семьсот: 700, восемьсот: 800, девятьсот: 900,
};

function voiceNumbers(text) {
  const words = text.split(" "), output = [];
  let index = 0;
  const value = () => voiceNumerals[words[index]];
  while (index < words.length) {
    const start = index;
    let number = 0;
    if (value() >= 1 && value() <= 9 && /^тысяч(?:а|и)?$/.test(words[index + 1])) {
      number = value() * 1000;
      index += 2;
    } else if (/^тысяч[ау]$/.test(words[index])) {
      number = 1000;
      index++;
    }
    if (value() >= 100) number += voiceNumerals[words[index++]];
    if (value() >= 20 && value() < 100) {
      number += voiceNumerals[words[index++]];
      if (value() > 0 && value() < 10) number += voiceNumerals[words[index++]];
    } else if (value() >= 0 && value() < 20) {
      number += voiceNumerals[words[index++]];
    }
    output.push(start === index ? words[index++] : String(number));
  }
  return output.join(" ").replace(/(\d+) с половиной/g, (_, n) => String(Number(n) + 0.5))
    .replace(/полтор[аы]/g, "1.5").replace(/минус (?=\d)/g, "-");
}

class VoiceCommandError extends Error {}

function voiceDuration(text) {
  if (!text) return null;
  text = text.replace(/^полминуты$/, "30 секунд");
  const units = text.match(/^(?:(?:(\d+(?:\.\d+)?)\s*)?(минут[ауые]?|мин|м)\s*)?(?:и\s+)?(?:(\d+(?:\.\d+)?)\s*)?(секунд[ауые]?|сек|с)?$/);
  if (units && (units[2] || units[3] || units[4])) {
    const minutes = units[2] ? Number(units[1] || 1) : 0;
    const seconds = minutes * 60 + Number(units[3] || (units[4] ? 1 : 0));
    if (seconds > 0 && Number.isSafeInteger(seconds) && Number.isSafeInteger(Date.now() + seconds * 1000)) return seconds;
  }
  throw new VoiceCommandError("Назови длительность, например «таймер на минуту тридцать секунд».");
}

function voiceExerciseQuery(text) {
  const custom = /^(?:добавь|добавить|создай) (?:новое )?упражнение |^новое упражнение /.exec(text);
  const name = custom ? text.slice(custom[0].length) : text.replace(/^(?:(?:выбери|выбрать|выбираю|добавь|переключись на) (?:упражнение )?|упражнение )/, "");
  return { name: name.trim(), custom: Boolean(custom) };
}

function parseVoiceCommand(transcript) {
  const text = normalizeExercise(transcript).replace(/(\d),\s*(?=\d)/g, "$1.")
    .replace(/[«»,;:!?…]|\.(?!\d)/g, " ").replace(/\s+/g, " ").trim();
  if (!text) throw new VoiceCommandError("Назови упражнение, подход или время отдыха.");
  const words = voiceNumbers(text);
  if (/^(?:выключи|отключи|останови) (?:микрофон|голосовой ввод)$/.test(text)) return { type: "off" };
  if (/^(?:подтверждаю|подтвердить|подтверди)$/.test(text)) return { type: "confirm" };
  if (/^(?:отмена|отмени)$/.test(text)) return { type: "cancel" };
  if (/^(?:сохрани|сохранить|запиши) (?:подходы|запись)$/.test(text)) return { type: "save" };
  if (/^(?:заверши|завершить|закончи|сохрани|сохранить) тренировку$/.test(text)) return { type: "finish" };
  if (/^(?:пауза(?: таймера)?|(?:поставь )?(?:таймер )?на паузу|(?:останови|приостанови|стоп) (?:таймер|отдых)|таймер (?:стоп|пауза))$/.test(text)) return { type: "pause" };
  if (/^(?:продолжи|продолжить|возобнови)(?: (?:таймер|отдых))?$/.test(text)) return { type: "resume" };
  if (/^(?:сбрось|сбросить|сброс|выключи) (?:таймер|таймера|отдых)$/.test(text)) return { type: "reset" };
  const timerCommand = words.match(/^(?:(?:поставь|поставить|запусти|запустить|включи|начни) )?(?:таймер(?: отдыха)?|отдых)(?: (?:на )?(.+))?$/);
  if (timerCommand) return { type: "timer", seconds: voiceDuration(timerCommand[1]) };

  // Only an entire weight/reps pair at the end of the phrase can create a set.
  const pair = words.match(/^(?:(.*?) )?(-?\d+(?:\.\d+)?)(?:\s*(?:кг|килограмм(?:а|ов)?)\s*(?:(?:на|по|[xх×])\s*)?|\s*(?:на|по|[xх×])\s*|\s+)(-?\d+(?:\.\d+)?)(?:\s*(?:раз(?:а)?|повтор(?:а|ов|ение|ения|ений)?))?$/);
  const setPrefix = /(?:^| )(?:(?:добавь|добавить|запиши|сделал[аи]?) )?(?:(?:еще|новый|следующий)(?: один| 1)? )?подход$/;
  if (pair) {
    const values = { weight: Number(pair[2]), reps: Number(pair[3]) };
    if (!validSet(values)) throw new VoiceCommandError("Вес — от 0 до 2000 кг, повторения — целое число от 1 до 1000.");
    const prefix = (pair[1] || "").replace(/(?:^| )(?:с весом|вес)$/, "").replace(setPrefix, "").trim();
    return { type: "set", ...voiceExerciseQuery(prefix), values };
  }
  if (setPrefix.test(words) && !words.replace(setPrefix, "").trim()) return { type: "set", name: "", values: null };
  return { type: "exercise", ...voiceExerciseQuery(text) };
}

function resolveVoiceExercise(command) {
  const choices = new Map();
  const groups = [...exerciseGroups(true), ["Тренировка", state.draft?.items || []]];
  for (const [, items] of groups) {
    for (const item of items) choices.set(normalizeExercise(item.exercise), item);
  }
  const exact = choices.get(normalizeExercise(command.name));
  if (exact) return exact.exercise;
  const matches = filteredExercises([...choices.values()], command.name);
  if (matches.length === 1) return matches[0].exercise;
  if (matches.length > 1) throw new VoiceCommandError("Уточни упражнение. Например, «" + matches[0].exercise + "» или «" + matches[1].exercise + "».");
  if (command.custom && command.name.length <= 120 && /[а-яa-z]/i.test(command.name)) {
    return command.name[0].toLocaleUpperCase("ru") + command.name.slice(1);
  }
  throw new VoiceCommandError("Назови упражнение из каталога или скажи «добавь упражнение» и своё название.");
}

function applyVoiceTimer(command) {
  switch (command.type) {
    case "pause":
      stopTimer();
      return timer.paused ? "Таймер на паузе" : "Таймер остановлен";
    case "reset":
      resetTimer();
      return "Таймер сброшен";
    case "resume":
      if (!timer.paused && !timer.interval) return "Сначала запусти таймер";
      break;
    case "timer":
      if (command.seconds !== null) resetTimer(command.seconds);
      break;
  }
  if (!timer.interval) startTimer(true);
  return "Идёт отдых · " + $("#timer-display").textContent;
}

function voiceRecordSet(values) {
  const rows = $$("#set-rows .set-row");
  let row = rows.find(item => !$(".weight-input", item).value && !$(".reps-input", item).value);
  if (!row) row = addSet();
  if (!row) throw new VoiceCommandError("В одной записи помещается до 30 подходов.");
  if (!values) return "Назови вес и повторения";
  $(".weight-input", row).value = values.weight;
  $(".reps-input", row).value = values.reps;
  updateVolume();
  $("#form-error").hidden = true;
  return "Подход " + $(".set-number", row).textContent + " · " + fmt(values.weight) + " кг × " + values.reps;
}

function voiceWorkoutSet(session, item, values) {
  if (!item) throw new VoiceCommandError("Сначала назови упражнение, например «выбери жим лёжа».");
  let set = item.sets.find(entry => !entry.done && entry.weight === "" && entry.reps === "");
  if (set && !values) return item.exercise + " · назови вес и повторения";
  if (!set && values) set = item.sets.find(entry => !entry.done);
  if (!set) {
    if (item.sets.length >= 30) throw new VoiceCommandError("В упражнении помещается до 30 подходов.");
    set = draftSet();
    item.sets.push(set);
  }
  if (values) Object.assign(set, values, { done: true });
  updateDraft();
  renderWorkout();
  if (!values) return item.exercise + " · назови вес и повторения";
  const next = nextWorkoutSet(item, set);
  session.exerciseId = next.id;
  const logged = item.exercise + " · подход " + (item.sets.indexOf(set) + 1) + " · " + fmt(values.weight) + " кг × " + values.reps;
  return next === item ? logged : logged + ". Дальше · " + next.exercise;
}

function applyVoiceExercise(session, command) {
  if (session.mode === "record") {
    if (command.name) {
      const exercise = resolveVoiceExercise(command);
      if (recordPicker.value && recordPicker.value !== exercise && $$("#set-rows input").some(input => input.value !== "")) {
        throw new VoiceCommandError("Сначала сохрани подходы для «" + recordPicker.value + "».");
      }
      recordPicker.set(exercise);
      recordPicker.close();
      updatePreviousSets();
    }
    return command.type === "set" ? voiceRecordSet(command.values) : "Выбрано · " + recordPicker.value;
  }
  const items = state.draft.items;
  let item = items.find(entry => entry.id === session.exerciseId) || (items.length === 1 ? items[0] : null);
  if (command.name) {
    const exercise = resolveVoiceExercise(command);
    item = items.find(entry => normalizeExercise(entry.exercise) === normalizeExercise(exercise));
    workoutPicker.close();
    if (!item) item = addExerciseToWorkout(exercise);
    if (!item) throw new VoiceCommandError("В тренировку помещается до 24 упражнений.");
    session.exerciseId = item.id;
  }
  return command.type === "set" ? voiceWorkoutSet(session, item, command.values) : "Выбрано · " + item.exercise;
}

function setupVoiceInput() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const controls = {
    record: { button: $("#voice-input"), status: $("#voice-status"), method: $("#voice-method") },
    workout: { button: $("#workout-voice-input"), status: $("#workout-voice-status"), method: $("#workout-voice-method") },
  };
  const launch = $("#start-voice-workout"), confirmDialog = $("#confirm-dialog");
  const confirmHint = $("#confirm-voice-hint"), confirmResume = $("#resume-confirm-voice");
  const keyboard = $("#voice-keyboard"), commandInput = $("#voice-command");
  const keyboardLabel = "Диктовка с клавиатуры";
  let keyboardPreferred = !Recognition;
  try { keyboardPreferred ||= localStorage.getItem("gym-voice-input") === "keyboard"; } catch (_) {}
  let current = null;

  function showInputMethod() {
    for (const control of Object.values(controls)) {
      control.method.hidden = !Recognition;
      control.method.textContent = keyboardPreferred ? "Включить микрофон приложения" : "Диктовать с клавиатуры";
      if (control.button !== current?.button) control.status.textContent = keyboardPreferred ? keyboardLabel : "Включить микрофон";
    }
  }

  function preferKeyboard(preferred) {
    if (keyboardPreferred === preferred) return;
    keyboardPreferred = preferred;
    try { localStorage.setItem("gym-voice-input", preferred ? "keyboard" : "microphone"); } catch (_) {}
    showInputMethod();
  }

  function stop() {
    if (!current) return;
    const session = current;
    current = null;
    session.button.setAttribute("aria-pressed", "false");
    delete session.button.dataset.listening;
    session.status.textContent = keyboardPreferred ? keyboardLabel : "Микрофон выключен";
    commandInput.value = "";
    keyboard.hidden = true;
    confirmHint.hidden = true;
    session.recognition?.abort();
  }

  function inContext(session, allowHidden = false) {
    if (document.hidden && !allowHidden) return false;
    const dialog = modalStack.findLast(item => item.open);
    if (session.mode === "record") return dialog === $("#record-dialog") && !state.saving;
    return state.tab === "workout" && state.draft && state.draft.id === session.draftId && !state.draft.submission && !state.finishing
      && (!dialog || (dialog === confirmDialog && session.confirming && confirmedAction === finishWorkout));
  }

  function sync() {
    // A native permission dialog can briefly hide the WebView before listening starts.
    const waitingForMic = current?.recognition && !current.button.dataset.listening;
    if (current && !inContext(current, waitingForMic)) stop();
    if (current && !confirmDialog.open) current.confirming = false;
    const confirming = Boolean(current?.confirming && confirmDialog.open);
    confirmHint.hidden = !confirming;
    confirmResume.hidden = !confirming || Boolean(current.recognition || current.keyboard);
    if (current?.keyboard) {
      const anchor = confirming ? confirmHint : current.button;
      if (anchor.nextElementSibling !== keyboard) anchor.after(keyboard);
    }
    const locked = Boolean(state.draft?.submission || state.finishing);
    launch.disabled = controls.workout.button.disabled = controls.workout.method.disabled = locked;
  }

  function useKeyboard(session, message) {
    const recognition = session.recognition;
    session.recognition = null;
    recognition?.abort();
    session.keyboard = true;
    preferKeyboard(true);
    delete session.button.dataset.listening;
    session.status.textContent = message;
    sync();
    if (current !== session) return;
    keyboard.hidden = false;
    commandInput.focus();
  }

  function dispatch(session, command) {
    if (command.type === "off") { stop(); return; }
    if (confirmDialog.open) {
      if (command.type === "confirm") $("#confirm-action").click();
      else if (command.type === "cancel") closeDialog(confirmDialog);
      else throw new VoiceCommandError("Скажи «подтверждаю» или «отмена».");
      session.confirming = false;
      return "Продолжаем тренировку";
    }
    switch (command.type) {
      case "timer": case "pause": case "resume": case "reset":
        return applyVoiceTimer(command);
      case "exercise": case "set":
        return applyVoiceExercise(session, command);
      case "save":
        if (session.mode !== "record") throw new VoiceCommandError("Чтобы сохранить тренировку, скажи «заверши тренировку».");
        $("#record-form").requestSubmit();
        return $("#form-error").hidden ? "Сохраняем подходы…" : $("#form-error").textContent;
      case "finish":
        if (session.mode !== "workout") throw new VoiceCommandError("Чтобы сохранить запись, скажи «сохрани подходы».");
        if (!workoutNumbers(state.draft.items).done) throw new VoiceCommandError("Сначала запиши хотя бы один подход.");
        session.confirming = true;
        requestFinishWorkout();
        return;
      default:
        throw new VoiceCommandError("Сейчас подтверждение не требуется.");
    }
  }

  function handleTranscript(session, transcript) {
    const phrases = transcript.trim().split(/(?:\s*[,;]\s*|\s+(?:и|затем|потом)\s+)(?=(?:добавь|выбери|поставь|запусти|таймер|подход|сохрани|заверши)\s)/i);
    try {
      for (const phrase of phrases) {
        if (current !== session) return;
        if (!inContext(session)) { stop(); return; }
        const message = dispatch(session, parseVoiceCommand(phrase));
        if (message && current === session) session.status.textContent = message;
      }
    } catch (error) {
      session.status.textContent = error instanceof VoiceCommandError ? error.message : "Не удалось выполнить команду. Повтори её.";
      if (!(error instanceof VoiceCommandError)) console.error(error);
    }
  }

  function listen(session) {
    session.keyboard = false;
    keyboard.hidden = true;
    session.status.textContent = "Включаем микрофон…";
    let recognition;
    try {
      recognition = new Recognition();
    } catch (_) {
      useKeyboard(session, "В этом браузере доступна диктовка с клавиатуры.");
      return;
    }
    session.recognition = recognition;
    sync();
    recognition.lang = "ru-RU";
    recognition.continuous = true;
    recognition.interimResults = false;
    let processed = 0;
    const active = () => current === session && session.recognition === recognition;
    recognition.onstart = () => {
      if (!active()) return;
      if (!inContext(session)) { stop(); return; }
      session.button.dataset.listening = "true";
      session.status.textContent = "Слушаю. Назови упражнение, подход или время отдыха.";
    };
    recognition.onresult = event => {
      if (!active()) return;
      for (let index = Math.max(processed, event.resultIndex || 0); index < event.results.length; index++) {
        if (!event.results[index].isFinal) break;
        processed = index + 1;
        handleTranscript(session, event.results[index][0].transcript);
        if (!active()) return;
      }
    };
    recognition.onerror = event => {
      if (!active() || event.error === "no-speech") return;
      const messages = {
        "not-allowed": "Нет доступа к микрофону. Разреши его в настройках Telegram или браузера либо диктуй с клавиатуры.",
        "service-not-allowed": "Распознавание речи недоступно в этом браузере.",
        "audio-capture": "Микрофон недоступен. Проверь подключение и разрешение.",
        network: "Сервис распознавания недоступен. Проверь интернет.",
      };
      useKeyboard(session, messages[event.error] || "Распознавание прервалось. Доступна диктовка с клавиатуры.");
    };
    recognition.onend = () => {
      if (!active()) return;
      session.recognition = null;
      if (!inContext(session)) { stop(); return; }
      if (!processed) {
        useKeyboard(session, "Речь не распознана. Можно продиктовать команду с клавиатуры.");
        return;
      }
      // Some WebViews ask for permission on every start. Resume only from a button.
      delete session.button.dataset.listening;
      session.button.setAttribute("aria-pressed", "false");
      const feedback = session.confirming ? "" : session.status.textContent + " · ";
      session.status.textContent = feedback + "Нажми, чтобы продолжить голосом";
      sync();
    };
    try { recognition.start(); } catch (_) { useKeyboard(session, "Не удалось включить микрофон. Доступна диктовка с клавиатуры."); }
  }

  function start(mode, switchMethod = false) {
    if (current && (current.mode !== mode || !inContext(current))) stop();
    const session = current || { ...controls[mode], mode, draftId: state.draft?.id };
    if (!inContext(session)) return;
    if (!switchMethod && (session.recognition || session.keyboard)) { stop(); return; }
    current = session;
    if (switchMethod) preferKeyboard(!keyboardPreferred);
    session.button.setAttribute("aria-pressed", "true");
    if (keyboardPreferred) useKeyboard(session, keyboardLabel);
    else listen(session);
  }

  showInputMethod();
  for (const [mode, control] of Object.entries(controls)) {
    control.button.addEventListener("click", () => start(mode));
    control.method.addEventListener("click", () => start(mode, true));
  }
  confirmResume.addEventListener("click", () => start("workout"));
  function submitCommand() {
    if (!current?.keyboard || !commandInput.value.trim()) return;
    const transcript = commandInput.value;
    commandInput.value = "";
    handleTranscript(current, transcript);
    if (current?.keyboard) commandInput.focus();
  }
  $("#send-voice-command").addEventListener("click", submitCommand);
  commandInput.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); submitCommand(); }
  });
  launch.addEventListener("click", () => { startWorkout(); start("workout"); });
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("pagehide", () => stop());
  return { sync };
}
