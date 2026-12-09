const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const html = fs.readFileSync('webapp/static/index.html','utf8');
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="\.\/([^"]+)"[^>]*>/g)]
  .map(match => fs.readFileSync('webapp/static/' + match[1], 'utf8'));
const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(match=>match[1]));
for (const script of scripts) {
  for (const match of script.matchAll(/\$\("#([^"\s]+)"\)/g)) assert.ok(ids.has(match[1]), 'Missing HTML id: '+match[1]);
}
function environment(search='', SpeechRecognition, storage=new Map(), media={}) {
 const nodes=new Map();
 const node = (selector) => {
   if (!nodes.has(selector)) {
     nodes.set(selector, {
       hidden: true, textContent: '', value: '', dataset: {},
       querySelector: child => node(selector + ' ' + child), querySelectorAll: () => [],
       classList: { add(){}, toggle(){} }, style: { setProperty(){} },
       listeners: new Map(),
       addEventListener(type, listener) {
         if (!this.listeners.has(type)) this.listeners.set(type, []);
         this.listeners.get(type).push(listener);
       },
       click() { for (const listener of this.listeners.get('click') || []) listener(); },
       attributes: {}, setAttribute(name, value) { this.attributes[name] = value; },
       after(sibling) { this.nextElementSibling = sibling; }, focus(){},
       removeAttribute(){}, append(){}, replaceChildren(){},
     });
   }
   return nodes.get(selector);
 };
 let now=Date.UTC(2026,10,22,10); let intervalId=0;
 class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
 const fetchCalls=[];
 const context=vm.createContext({console,Date:Clock,Intl,Map,Set,Math,JSON,Number,String,URL,URLSearchParams,Uint8Array,Error,AbortController,Blob,
 crypto:require('node:crypto').webcrypto,
 navigator:{mediaDevices:media.devices},location:{search,origin:'http://localhost',protocol:'http:'},window:{SpeechRecognition,MediaRecorder:media.Recorder,Telegram:undefined,scrollTo(){},addEventListener(){}},
 document:{documentElement:node('html'),body:node('body'),querySelector:node,querySelectorAll:()=>[],createElement:()=>node('created-'+Math.random()),createElementNS:()=>node('created-'+Math.random()),addEventListener(){},hidden:false},
 localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
 setTimeout:()=>1,clearTimeout(){},setInterval:()=>++intervalId,clearInterval(){},
 fetch:async(...args)=>{fetchCalls.push(args);return {ok:false,status:401,json:async()=>({detail:'Повторите вход'})}}});
 for (const script of scripts) vm.runInContext(script,context);
 return {context,nodes,fetchCalls,setNow(value){now=value},run:code=>vm.runInContext(code,context)};
}

function fakeSpeech() {
 const starts = [];
 class Recognition {
   start() { starts.push(this); }
   abort() { this.aborted = true; this.onend(); }
 }
 return { Recognition, starts };
}

function openVoiceRecord(e, button = '#voice-input') {
 e.run('$("#record-dialog").open = true; modalStack.push($("#record-dialog"))');
 e.nodes.get(button).click();
}

function checkSpeechEvents() {
 const { Recognition, starts } = fakeSpeech();
 const e = environment('', Recognition);
 openVoiceRecord(e);
 const [recognition] = starts;
 recognition.onstart();
 assert.equal(recognition.continuous, true);
 const result = (transcript, isFinal) => Object.assign([{ transcript }], { isFinal });
 const rest = result('таймер на минуту', true);
 recognition.onresult({ resultIndex: 0, results: [result('таймер на минуту', false)] });
 assert.equal(e.run('timer.interval'), null);
 recognition.onresult({ resultIndex: 0, results: [rest] });
 const interval = e.run('timer.interval');
 assert.ok(interval);
 recognition.onresult({ resultIndex: 0, results: [rest] });
 assert.equal(e.run('timer.interval'), interval, 'A repeated final result must not restart the timer');
 recognition.onresult({ resultIndex: 1, results: [rest, result('пауза', true)] });
 assert.equal(e.run('timer.paused'), true);

 const scheduled = [];
 e.context.setTimeout = callback => scheduled.push(callback);
 recognition.onend();
 scheduled.splice(0).forEach(callback => callback());
 assert.equal(starts.length, 1, 'A browser ending continuous recognition must not trigger a new microphone request');
 const button = e.nodes.get('#voice-input');
 assert.equal(button.attributes['aria-pressed'], 'false');
 assert.equal(button.dataset.listening, undefined);
 assert.match(e.nodes.get('#voice-status').textContent, /паузе.*продолжить голосом/);
 button.click();
 assert.equal(starts.length, 2, 'One tap resumes recognition');
 e.run('$("#record-dialog").open = false; voiceControls.sync()');
 assert.equal(starts[1].aborted, true);
 starts[1].onresult({ resultIndex: 0, results: [result('таймер на пять минут', true)] });
 assert.equal(e.run('timer.duration'), 60, 'A closed dialog must ignore late results');
}

function checkVoiceFallback() {
 const { Recognition, starts } = fakeSpeech();
 const storage = new Map();
 const e = environment('', Recognition, storage);
 openVoiceRecord(e);
 starts[0].onerror({ error: 'not-allowed' });
 starts[0].onend();
 assert.match(e.nodes.get('#voice-status').textContent, /Нет доступа/);
 assert.equal(e.nodes.get('#voice-keyboard').hidden, false);
 e.run('$("#voice-command").value = "таймер на полторы минуты"; $("#send-voice-command").click()');
 assert.equal(e.run('timer.duration'), 90);
 e.nodes.get('#voice-input').click();
 e.nodes.get('#voice-input').click();
 assert.equal(starts.length, 1, 'Reopening dictation after denial must not ask for access again');

 const next = environment('', Recognition, storage);
 next.run('state.tab = "workout"; state.draft = { id: "workout-1" }; $("#workout-voice-input").click()');
 assert.equal(next.nodes.get('#voice-keyboard').hidden, false);
 assert.equal(starts.length, 1, 'The keyboard preference survives a reload and applies to workout controls');
 assert.match(next.nodes.get('#workout-voice-method').textContent, /Включить микрофон/);
 next.nodes.get('#workout-voice-method').click();
 assert.equal(starts.length, 2);
 assert.equal(next.nodes.get('#voice-keyboard').hidden, true);
 starts[1].onstart();
 starts[1].onerror({ error: 'no-speech' });
 starts[1].onend();
 assert.equal(starts.length, 2);
 assert.equal(next.nodes.get('#voice-keyboard').hidden, false, 'A run without speech offers keyboard dictation');

 const direct = environment('', Recognition);
 openVoiceRecord(direct, '#voice-method');
 assert.equal(starts.length, 2, 'Choosing keyboard dictation directly never opens the site microphone');
 assert.equal(direct.nodes.get('#voice-keyboard').hidden, false);
 const unsupported = environment();
 openVoiceRecord(unsupported);
 assert.equal(unsupported.nodes.get('#voice-keyboard').hidden, false);
 assert.equal(unsupported.nodes.get('#voice-method').hidden, true);
}

function checkVoiceVisibility() {
 const { Recognition, starts } = fakeSpeech();
 const e = environment('', Recognition);
 openVoiceRecord(e);
 e.run('document.hidden = true; voiceControls.sync()');
 assert.equal(starts[0].aborted, undefined, 'A permission dialog can temporarily cover the page');
 e.run('document.hidden = false; voiceControls.sync()');
 starts[0].onstart();
 assert.equal(e.nodes.get('#voice-input').dataset.listening, 'true');
 e.run('document.hidden = true; voiceControls.sync()');
 assert.equal(starts[0].aborted, true, 'Active capture stops when the app is hidden');
 e.run('document.hidden = false; voiceControls.sync()');
 assert.equal(starts.length, 1, 'Returning to the app must not request the microphone');

 e.nodes.get('#voice-input').click();
 e.run('document.hidden = true; voiceControls.sync()');
 starts[1].onstart();
 assert.equal(starts[1].aborted, true, 'A grant delivered in the background cannot leave the microphone on');
 assert.equal(e.nodes.get('#voice-input').attributes['aria-pressed'], 'false');
}

async function checkAssistantConversation() {
 const { Recognition, starts } = fakeSpeech();
 const e = environment('', Recognition);
 const requests = [];
 let resolveReply;
 e.context.fetch = (url, options) => {
   assert.equal(url, '/api/assistant');
   requests.push(JSON.parse(options.body));
   return new Promise(resolve => {
     resolveReply = answer => resolve({ ok: true, json: async () => answer });
   });
 };
 e.run('voiceControls.configure(true); $("#assistant-sound").checked = false');
 openVoiceRecord(e);
 const say = (text) => starts.at(-1).onresult({results: [Object.assign([{transcript:text}], {isFinal:true})]});
 const settle = () => new Promise(resolve => setImmediate(resolve));
 say('Мне уже стоит отдыхать после этого упражнения?');
 assert.equal(starts[0].continuous, false);
 assert.ok(starts[0].aborted, 'The microphone is disconnected before a spoken reply');
 assert.equal(requests[0].message, 'Мне уже стоит отдыхать после этого упражнения?');
 resolveReply({ reply: 'Сколько длился подход?', actions: [] });
 await settle();
 assert.equal(e.run('timer.interval'), null);
 e.nodes.get('#voice-method').click();
 e.run('$("#voice-command").value = "Около минуты. Дай мне полторы перед следующим."; $("#send-voice-command").click()');
 assert.equal(requests[1].history[0].assistant, 'Сколько длился подход?');
 assert.ok(requests[1].context.exercises.includes('Жим лёжа'));
 resolveReply({reply:'',actions:[{type:'timer',seconds:90}]});
 await settle();
 assert.equal(e.run('timer.duration'), 90);
 assert.ok(e.run('timer.interval'));
 e.run('$("#voice-command").value = "Поставь на пять минут"; $("#send-voice-command").click()');
 e.run('$("#record-dialog").open = false; voiceControls.sync()');
 resolveReply({reply:'',actions:[{type:'timer',seconds:300}]});
 await settle();
 assert.equal(e.run('timer.duration'), 90, 'Late answers cannot act on a closed workout screen');
 assert.equal(starts.length, 1, 'The assistant never reopens the microphone automatically');
}

async function checkAssistantMicrophoneSession() {
 const track = {readyState:'live', enabled:true, stop(){this.readyState='ended'}};
 const stream = {getTracks:()=>[track], getAudioTracks:()=>[track]};
 let grants = 0;
 class Recorder {
   static isTypeSupported(type) { return type.startsWith('audio/ogg'); }
   start() { this.state = 'recording'; }
   stop() {
     this.state = 'inactive';
     this.ondataavailable({data:new Blob(['audio sample'])});
     this.onstop();
   }
 }
 const devices = {async getUserMedia(){grants++;return stream}};
 const e = environment('', undefined, new Map(), {devices, Recorder});
 const turns = [];
 e.context.fetch = async (url, options) => {
   if (url === '/api/assistant/transcribe') {
     assert.equal(options.body.type, 'audio/ogg;codecs=opus');
     return {ok:true,json:async()=>({text:'Как прошла моя тренировка?'})};
   }
   assert.equal(url, '/api/assistant');
   turns.push(JSON.parse(options.body));
   return {ok:true,json:async()=>({reply:'Давай обсудим подходы.',actions:[]})};
 };
 e.run('voiceControls.configure(true,"Gemini"); $("#assistant-sound").checked = false');
 openVoiceRecord(e);
 const mic = e.nodes.get('#voice-input');
 const settle = () => new Promise(resolve=>setImmediate(resolve));
 for (let i=0; i<2; i++) {
   if (i) mic.click();
   await settle();
   assert.equal(track.enabled,true);
   mic.click();
   await settle();
   assert.equal(track.enabled,false, 'The track stays muted between voice messages');
 }
 assert.equal(grants,1,'A second voice turn reuses the active microphone permission');
 assert.equal(turns[1].history[0].assistant,'Давай обсудим подходы.');
 e.nodes.get('#assistant-end').click();
 assert.equal(track.readyState,'ended','Ending the conversation releases the microphone');
 assert.equal(e.nodes.get('#assistant-chat').hidden,true);
}

(async()=>{
 checkSpeechEvents();
 checkVoiceFallback();
 checkVoiceVisibility();
 await checkAssistantConversation();
 await checkAssistantMicrophoneSession();
 const e=environment();
 assert.equal(e.nodes.get('#welcome').hidden,false);
 assert.equal(e.nodes.get('#voice-status').textContent, 'Диктовка с клавиатуры');
 const command = text => {
   e.context.transcript = text;
   return e.run('parseVoiceCommand(transcript)');
 };
 for (const [phrase, weight, reps] of [
   ['Жим лёжа 80 на 8', 80, 8],
   ['Ещё подход восемьдесят два с половиной на десять', 82.5, 10],
   ['Добавь подход 72,5 кг на 12 повторений', 72.5, 12],
   ['Ноль килограммов на двадцать один раз', 0, 21],
 ]) {
   const result = command(phrase);
   assert.equal(result.type, 'set', phrase);
   assert.equal(result.values.weight, weight, phrase);
   assert.equal(result.values.reps, reps, phrase);
 }
 for (const [phrase, seconds] of [['Таймер на минуту', 60], ['Отдых полторы минуты', 90],
   ['Запусти таймер на две минуты и тридцать секунд', 150], ['Таймер на 45 секунд', 45]]) {
   assert.equal(command(phrase).seconds, seconds, phrase);
 }
 assert.equal(command('Добавь ещё один подход').values, null);
 assert.equal(command('Поставь таймер на паузу').type, 'pause');
 assert.equal(command('Продолжи таймер').type, 'resume');
 assert.equal(command('Сбрось таймер').type, 'reset');
 assert.equal(e.run('resolveVoiceExercise(parseVoiceCommand("Выбери жим лежа"))'), 'Жим лёжа');
 assert.throws(() => e.run('resolveVoiceExercise(parseVoiceCommand("Выбери жим"))'), /Уточни упражнение/);
 for (const phrase of ['Минус пять на 3', '80 на 0', '80 на 2,5', '2001 на 3', 'Таймер на ноль секунд']) {
   assert.throws(() => command(phrase), undefined, phrase);
 }
 assert.equal(e.fetchCalls.length,0,'Landing must not fetch private data');
 assert.equal(e.run('filteredExercises([{exercise:"Жим лёжа"},{exercise:"Присед"}]," ЛЕЖА ").length'),1);
 assert.equal(e.run('filteredExercises([{exercise:"Присед"}],"жим").length'),0);
 assert.equal(e.run('dayKey(new Date("2026-11-21T22:30:00Z"))'),'2026-11-22');
 let summary=await e.run('demoApi("/api/summary",{})');
 assert.equal(summary.total_sessions,5);assert.equal(summary.week_sessions,2);assert.equal(summary.today,null);
 const options={body:JSON.stringify({exercise:'Подтягивания / узкий хват',entries:[{weight:0,reps:12}],request_id:'same-request'})};
 e.context.testOptions=options;
 assert.equal((await e.run('demoApi("/api/records",testOptions)')).added,1);
 assert.equal((await e.run('demoApi("/api/records",testOptions)')).duplicate,true);
 summary=await e.run('demoApi("/api/summary",{})');
 assert.equal(summary.total_sessions,6);assert.equal(summary.today.sets,1);assert.equal(summary.today.volume,0);
 const history=await e.run('demoApi("/api/history",{})');
 assert.equal(history[0].entries[0].exercise,'Подтягивания / узкий хват');
 const progress=await e.run('demoApi("/api/exercise/history?exercise="+encodeURIComponent("Подтягивания / узкий хват"),{})');
 assert.equal(progress.max_weight,0);assert.equal(progress.sessions.length,1);
 e.run('startTimer()');e.setNow(Date.UTC(2026,10,22,10,0,35));e.run('tickTimer()');
 assert.equal(e.nodes.get('#timer-display').textContent,'00:55');
 assert.equal(e.nodes.get('#rest-dock').hidden,false);
 assert.equal(e.nodes.get('#rest-remaining').textContent,'00:55');
 e.run('stopTimer()');e.setNow(Date.UTC(2026,10,22,10,1,0));e.run('startTimer(true)');
 assert.equal(e.nodes.get('#timer-display').textContent,'00:55');
 e.setNow(Date.UTC(2026,10,22,10,2,0));e.run('tickTimer()');
 assert.equal(e.nodes.get('#timer-display').textContent,'00:00');
 assert.equal(e.run('timer.interval'),null);
 assert.equal(e.nodes.get('#rest-dock').hidden,true);
 await assert.rejects(e.run('api("/api/summary")'),error=>error.status===401&&error.message==='Повторите вход');
 assert.equal(e.fetchCalls.at(-1)[1].headers['X-Telegram-Init-Data'],'');
 assert.ok(e.run('uuid()').match(/^[0-9a-f-]{36}$/));
 console.log('PASS: HTML references, landing, Russian voice commands, conversational assistant, microphone lifecycle and keyboard fallback, Moscow dates, demo save/history/progress, duplicate protection, bodyweight, timer pause/resume/background, API errors, UUID.');
})().catch(error=>{console.error(error);process.exitCode=1});
