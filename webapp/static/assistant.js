"use strict";

function assistantContext(session) {
  const items = state.draft?.items || [];
  const selected = session.mode === "record" ? recordPicker.value :
    (items.find(item => item.id === session.exerciseId) || (items.length === 1 ? items[0] : null))?.exercise;
  const names = [selected, ...items.map(item => item.exercise), ...exerciseCatalog.flatMap(([, group]) => group),
    ...state.exercises.map(item => item.exercise)];
  const current = [];
  if (session.mode === "record") {
    const rows = $$("#set-rows .set-row").map(row => {
      const weight = $(".weight-input", row).value, reps = $(".reps-input", row).value;
      return weight || reps ? (weight || "?") + " кг × " + (reps || "?") : null;
    }).filter(Boolean);
    if (rows.length) current.push(((selected || "Упражнение ещё не выбрано") + " — " + rows.join(", ")).slice(0, 650));
  } else {
    for (const item of items.slice(0, 24)) {
      const done = item.sets.filter(set => set.done);
      const last = done.slice(-6).map(set => set.weight + " кг × " + set.reps);
      current.push((item.exercise + " — выполнено " + done.length + " из " + item.sets.length + ". Последние подходы " + last.join(", ")).slice(0, 650));
    }
  }
  const recent = [];
  for (const day of state.history.slice(0, 4)) {
    const groups = new Map();
    for (const set of day.entries) {
      if (!groups.has(set.exercise)) groups.set(set.exercise, []);
      groups.get(set.exercise).push(set.weight + " кг × " + set.reps);
    }
    for (const [exercise, sets] of groups) recent.push((day.date + " · " + exercise + " · " + sets.join(", ")).slice(0, 650));
  }
  return { mode: session.mode, confirming: Boolean(session.confirming && $("#confirm-dialog").open),
    selected: selected && selected.length <= 120 ? selected : null, exercises: [...new Set(names.filter(name => name && name.length <= 120))].slice(0, 60),
    current, recent: recent.slice(0, 12), timer: (timer.interval ? "Идёт" : timer.paused ? "Пауза" : "Остановлен") + " · " + $("#timer-display").textContent,
    overview: state.summary ? "Сегодня " + dayKey() + ". Тренировочных дней всего " + state.summary.total_sessions +
      ", за последние 7 дней " + state.summary.week_sessions + ", рабочих подходов за 7 дней " + state.summary.week_work_sets + "." : "" };
}

function assistantCommand(action) {
  if (action.type === "exercise" || action.type === "set" || action.type === "add_set") {
    const values = action.type === "set" ? { weight: action.weight, reps: action.reps } : null;
    if (values && !validSet(values)) throw new VoiceCommandError("Проверь вес и число повторений.");
    return { type: action.type === "exercise" ? "exercise" : "set", name: action.name || "", custom: true, values };
  }
  return action;
}

function prepareAssistantCommands(session, actions) {
  const commands = actions.map(assistantCommand);
  const exercises = new Set();
  for (const command of commands) {
    if (command.name) {
      command.name = resolveVoiceExercise(command);
      exercises.add(command.name);
    }
  }
  if (session.mode === "record") {
    if (exercises.size > 1) throw new VoiceCommandError("В этой форме помещается одно упражнение. Какое записать первым?");
    const rows = $$("#set-rows .set-row");
    const filled = rows.filter(row => $(".weight-input", row).value || $(".reps-input", row).value).length;
    if (filled + commands.filter(command => command.type === "set" && command.values).length > 30) {
      throw new VoiceCommandError("В этой записи не хватит места для всех подходов.");
    }
  }
  return commands;
}

function correctLastVoiceSet(session, action) {
  const name = action.name && resolveVoiceExercise({ name: action.name });
  if (session.mode === "record") {
    if (name && name !== recordPicker.value) throw new VoiceCommandError("В этой форме выбрано другое упражнение.");
    const row = $$("#set-rows .set-row").findLast(entry => $(".weight-input", entry).value !== "" && $(".reps-input", entry).value !== "");
    if (!row) throw new VoiceCommandError("В этой записи пока нет заполненного подхода.");
    const weight = $(".weight-input", row), reps = $(".reps-input", row);
    const values = { weight: action.weight ?? weight.valueAsNumber, reps: action.reps ?? reps.valueAsNumber };
    if (!validSet(values)) throw new VoiceCommandError("Проверь вес и число повторений.");
    weight.value = values.weight;
    reps.value = values.reps;
    updateVolume();
    return "Исправил подход " + $(".set-number", row).textContent + " · " + fmt(values.weight) + " кг × " + values.reps;
  }
  const items = state.draft.items;
  const item = name ? items.find(entry => entry.exercise === name) :
    items.find(entry => entry.id === session.exerciseId) || (items.length === 1 ? items[0] : null);
  const set = item?.sets.findLast(entry => entry.done);
  if (!set) throw new VoiceCommandError("Уточни упражнение с выполненным подходом.");
  const values = { weight: action.weight ?? set.weight, reps: action.reps ?? set.reps };
  if (!validSet(values)) throw new VoiceCommandError("Проверь вес и число повторений.");
  Object.assign(set, values);
  updateDraft();
  renderWorkout();
  return "Исправил последний подход · " + item.exercise + " · " + fmt(values.weight) + " кг × " + values.reps;
}

async function prepareAssistantAudio(blob, provider) {
  const media = blob.type.split(";")[0];
  if (provider !== "Gemini" || media === "audio/ogg" || media === "audio/wav") return blob;
  // Telegram WebViews usually record WebM or MP4. Decode locally to the mono WAV Gemini accepts.
  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  let decoded;
  try {
    const context = new OfflineContext(1, 1, 16000);
    decoded = await context.decodeAudioData(await blob.arrayBuffer());
  } catch (_) {
    throw new VoiceCommandError("Не удалось прочитать запись микрофона. Можно продиктовать сообщение с клавиатуры.");
  }
  const dataSize = decoded.length * 2;
  if (!dataSize || dataSize + 44 > 4 * 1024 * 1024) throw new VoiceCommandError("Запиши короткую фразу ещё раз.");
  const wave = new DataView(new ArrayBuffer(44 + dataSize));
  function marker(offset, name) {
    for (let i = 0; i < name.length; i++) wave.setUint8(offset + i, name.charCodeAt(i));
  }
  marker(0, "RIFF");
  wave.setUint32(4, dataSize + 36, true);
  marker(8, "WAVE");
  marker(12, "fmt ");
  wave.setUint32(16, 16, true);
  wave.setUint16(20, 1, true);
  wave.setUint16(22, 1, true);
  wave.setUint32(24, decoded.sampleRate, true);
  wave.setUint32(28, decoded.sampleRate * 2, true);
  wave.setUint16(32, 2, true);
  wave.setUint16(34, 16, true);
  marker(36, "data");
  wave.setUint32(40, dataSize, true);
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
  for (let i = 0; i < decoded.length; i++) {
    let sum = 0;
    for (const channel of channels) sum += channel[i];
    const sample = Math.max(-1, Math.min(1, sum / channels.length));
    wave.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([wave.buffer], { type: "audio/wav" });
}

function setupAssistantChat(isActive, dispatch, sync) {
  const panel = $("#assistant-chat"), log = $("#assistant-messages");
  const sound = $("#assistant-sound"), player = $("#assistant-player"), audioStatus = $("#assistant-audio-status");
  let playback = null, audioUrl = null;
  try { sound.checked = localStorage.getItem("gym-assistant-sound") !== "off"; } catch (_) {}

  function quiet() {
    playback?.abort();
    playback = null;
    window.speechSynthesis?.cancel();
    if (audioUrl) {
      player.pause();
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(audioUrl);
      audioUrl = null;
    }
    player.hidden = true;
    audioStatus.textContent = "";
  }
  sound.addEventListener("change", () => {
    try { localStorage.setItem("gym-assistant-sound", sound.checked ? "on" : "off"); } catch (_) {}
    if (!sound.checked) quiet();
  });

  async function readAloud(session, text) {
    if (!sound.checked) return;
    const controller = new AbortController();
    playback = controller;
    try {
      const blob = await api("/api/assistant/speech", { method: "POST", body: JSON.stringify({ text }),
        controller, timeoutMs: 42000, responseType: "blob" });
      if (controller !== playback || !isActive(session)) return;
      audioUrl = URL.createObjectURL(blob);
      player.src = audioUrl;
      player.hidden = false;
      try { await player.play(); } catch (_) { /* Playback controls also work when autoplay is blocked. */ }
    } catch (_) {
      if (controller !== playback || !isActive(session)) return;
      if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
        const utterance = new window.SpeechSynthesisUtterance(text);
        utterance.lang = "ru-RU";
        utterance.onerror = () => {
          if (controller === playback && isActive(session)) audioStatus.textContent = "Телефон не смог озвучить ответ.";
        };
        window.speechSynthesis.speak(utterance);
      } else audioStatus.textContent = "Озвучка сейчас недоступна.";
    }
  }

  function appendMessage(author, text) {
    const message = el("p", author === "Ты" ? "assistant-message from-user" : "assistant-message");
    message.append(el("strong", "", author), el("span", "", text));
    log.append(message);
    while (log.childElementCount > 12) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  async function ask(session, text, audio = null) {
    if (session.pending || !isActive(session)) return;
    quiet();
    const controller = new AbortController();
    session.pending = controller;
    session.history ||= [];
    const active = () => session.pending === controller && isActive(session);
    sync();
    try {
      if (audio) {
        session.status.textContent = "Распознаю запись…";
        if (!audio.size || audio.size > 4 * 1024 * 1024) throw new VoiceCommandError("Запиши короткую фразу ещё раз.");
        const recording = await prepareAssistantAudio(audio, session.provider);
        if (!active()) return;
        const result = await api("/api/assistant/transcribe", { method: "POST", body: recording,
          headers: { "Content-Type": recording.type }, controller, timeoutMs: 42000 });
        if (!active()) return;
        text = result.text;
      }
      text = text.trim();
      if (!text || text.length > 1600) throw new VoiceCommandError("Отправь сообщение длиной до 1600 символов.");
      appendMessage("Ты", text);
      session.status.textContent = "Думаю…";
      const context = assistantContext(session);
      const answer = await api("/api/assistant", { method: "POST", controller, timeoutMs: 42000,
        body: JSON.stringify({ message: text, history: session.history, context }) });
      if (!active()) return;
      const outcomes = [];
      try {
        if (answer.actions.length) {
          const updated = assistantContext(session);
          if (updated.selected !== context.selected || updated.confirming !== context.confirming ||
              JSON.stringify(updated.current) !== JSON.stringify(context.current)) {
            throw new VoiceCommandError("Запись изменилась, пока я отвечал. Уточни, что добавить сейчас.");
          }
        }
        for (const command of prepareAssistantCommands(session, answer.actions)) {
          if (!active()) return;
          const result = dispatch(session, command);
          if (result) outcomes.push(result);
        }
        if (answer.reply.trim()) outcomes.push(answer.reply.trim());
      } catch (error) {
        outcomes.push(error instanceof VoiceCommandError ? error.message : "Не удалось выполнить действие.");
      }
      if (!active()) return;
      const reply = (outcomes.join("\n") || (session.confirming ? "Завершить тренировку?" : "Готово.")).slice(0, 2400);
      session.history.push({ user: text, assistant: reply });
      session.history = session.history.slice(-6);
      appendMessage("ИИ", reply);
      session.status.textContent = session.keyboard ? "Можно задать следующий вопрос" : "Нажми, чтобы ответить голосом";
      void readAloud(session, reply);
    } catch (error) {
      if (active()) {
        session.status.textContent = error.message || "Не удалось получить ответ.";
        appendMessage("GYM", session.status.textContent);
      }
    } finally {
      if (session.pending === controller) { session.pending = null; sync(); }
    }
  }

  function close(session) {
    session.pending?.abort();
    session.pending = null;
    quiet();
    log.replaceChildren();
    panel.hidden = true;
  }
  return { panel, ask, quiet, close };
}
