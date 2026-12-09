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
function environment(search='', SpeechRecognition) {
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
       setAttribute(){}, removeAttribute(){}, append(){}, replaceChildren(){},
     });
   }
   return nodes.get(selector);
 };
 let now=Date.UTC(2026,10,22,10); let intervalId=0;
 class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
 const storage=new Map(), fetchCalls=[];
 const context=vm.createContext({console,Date:Clock,Intl,Map,Set,Math,JSON,Number,String,URL,URLSearchParams,Uint8Array,Error,AbortController,
 crypto:require('node:crypto').webcrypto,
 navigator:{},location:{search,origin:'http://localhost',protocol:'http:'},window:{SpeechRecognition,Telegram:undefined,scrollTo(){},addEventListener(){}},
 document:{querySelector:node,querySelectorAll:()=>[],createElement:()=>node('created-'+Math.random()),createElementNS:()=>node('created-'+Math.random()),addEventListener(){},hidden:false},
 localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
 setTimeout:()=>1,clearTimeout(){},setInterval:()=>++intervalId,clearInterval(){},
 fetch:async(...args)=>{fetchCalls.push(args);return {ok:false,status:401,json:async()=>({detail:'Повторите вход'})}}});
 for (const script of scripts) vm.runInContext(script,context);
 return {context,nodes,fetchCalls,setNow(value){now=value},run:code=>vm.runInContext(code,context)};
}

function checkSpeechEvents() {
 let recognition;
 class Recognition {
   constructor() { recognition = this; }
   start() {}
   abort() { this.aborted = true; }
 }
 const e = environment('', Recognition);
 e.run('$("#record-dialog").open = true; modalStack.push($("#record-dialog")); $("#voice-input").click()');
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
 e.run('$("#record-dialog").open = false; voiceControls.sync()');
 assert.equal(recognition.aborted, true);
 recognition.onresult({ resultIndex: 2, results: [rest, result('пауза', true), result('таймер на пять минут', true)] });
 assert.equal(e.run('timer.duration'), 60, 'A closed dialog must ignore late results');
}

(async()=>{
 checkSpeechEvents();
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
 console.log('PASS: HTML references, landing, Russian voice commands and recognition events, Moscow dates, demo save/history/progress, duplicate protection, bodyweight, timer pause/resume/background, API errors, UUID.');
})().catch(error=>{console.error(error);process.exitCode=1});
