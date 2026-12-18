const fs = require('node:fs');
const path = require('node:path').posix;
const assert = require('node:assert/strict');
const html = fs.readFileSync('index.html','utf8');
const markers = [...html.matchAll(/^"([^"\n]+)":function\(module,exports,require\)\{\r?$/gm)];
const bodies = new Map();
for(let i=0;i<markers.length-1;i++){
  const m=markers[i], next=markers[i+1];
  if(!m[1].startsWith('src/motor/') && m[1]!=='src/lagring.js') continue;
  const raw=html.slice(m.index+m[0].length,next.index);
  assert.match(raw, /\},\s*$/);
  bodies.set(m[1],raw.replace(/\},\s*$/,''));
}
const cache=new Map();
function load(id){
  if(cache.has(id)) return cache.get(id).exports;
  assert.ok(bodies.has(id),'Missing pure module '+id);
  const m={exports:{}}; cache.set(id,m);
  new Function('module','exports','require',bodies.get(id))(m,m.exports,s=>load(path.normalize(path.join(path.dirname(id),s))));
  return m.exports;
}
const motor = n=>load('src/motor/'+n+'.js');
const ob=motor('ob'), schema=motor('schema'), avtal=motor('avtal'), salary=motor('lonebas'), expenses=motor('utgifter'), tax=motor('skatt'), storage=load('src/lagring.js');
const date=s=>new Date(s+'T00:00:00Z');
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-8,actual+' != '+expected);
const test=(name,fn)=>{fn();console.log('PASS '+name);};
const rules=avtal.reglerFor({avtal:[{fran:'2000-01-01',typ:'unionen'}]});
test('OB ordinary weekday, night and weekend',()=>{
  near(ob.obForShift('FM',date('2026-10-05'),rules).totalOBHours,0);
  near(ob.obForShift('EM',date('2026-10-05'),rules)[600],4);
  const n=ob.obForShift('Natt',date('2026-10-05'),rules);
  near(n[600],2.2);near(n[400],7);
  near(ob.obForShift('Daghelg',date('2026-10-10'),rules)[300],12.2);
  const sun=ob.obForShift('Natthelg',date('2026-10-11'),rules);
  near(sun[300],5.2);near(sun[400],7);
});
test('Christmas, New Year and exact minute conversion',()=>{
  near(ob.obForShift('FM',date('2026-12-24'),rules)[150],7);
  near(ob.obForShift('EM',date('2026-12-31'),rules)[150],4);
  near(ob.tiersToKr({600:4,480:0,400:7,300:0,150:0},40000),4*40000/600+7*40000/400);
});
test('42-day rotation and explicit day override',()=>{
  for(let i=0;i<42;i++){
    const d=new Date(Date.UTC(2026,8,1+i));
    const later=new Date(d.getTime()+42*86400000);
    assert.equal(schema.baseShiftForDate(d,rules),schema.baseShiftForDate(later,rules));
  }
  assert.equal(schema.shiftForDate(date('2026-10-05'),{'2026-10-05':'VAB'},rules),'VAB');
});
test('salary revision preserves previous months',()=>{
  const s={lonHistory:[{from:'2026-01',amount:30000},{from:'2026-04',amount:31000}]};
  assert.equal(salary.fastLonForMonth(s,2026,2),30000);
  assert.equal(salary.fastLonForMonth(s,2026,3),31000);
  assert.equal(salary.fastLonForMonth(s,2027,0),31000);
});
test('quarterly bill and permanent versus one-time changes',()=>{
  const e=expenses.normalizeExpense({id:'synthetic',name:'Test',type:'recurring',startMonth:'2026-01',interval:3,amount:900});
  assert.equal(expenses.sumExpenses([e],'2026-01'),900);
  assert.equal(expenses.sumExpenses([e],'2026-02'),0);
  const changed=expenses.setPermanentAmount(e,'2026-04',1200);
  assert.equal(expenses.sumExpenses([changed],'2026-01'),900);
  assert.equal(expenses.sumExpenses([changed],'2026-04'),1200);
  assert.equal(expenses.sumExpenses([{...changed,overrides:{'2026-04':1000}}],'2026-04'),1000);
  assert.equal(expenses.sumExpenses([changed],'2026-07'),1200);
});
test('flat tax and separate one-off payment',()=>{
  near(tax.netForMonth(30000,2000,500,{taxMode:'flat',skatt:26},34,2026),24020);
});
test('legacy backup migration and malformed backup rejection',()=>{
  const legacy=storage.tolkaSakerhetskopia(JSON.stringify({settings:{fastLon:30000,startsaldoMonth:'2026-01'},familyExpenses:[{id:'a',name:'Test',amount:500}]}));
  assert.equal(salary.fastLonForMonth(legacy.settings,2026,0),30000);
  assert.equal(expenses.sumExpenses(legacy.familyExpenses,'2026-01'),500);
  for(const bad of [{settings:[]},{settings:{lonHistory:'bad'}},{settings:{lonHistory:[null]}},{settings:{},lindaHistory:[{from:'bad',amount:10}]},{settings:{},privateExpenses:{}}]){
    assert.throws(()=>storage.tolkaSakerhetskopia(JSON.stringify(bad)),/Säkerhetskopian|säkerhetskopia/);
  }
});

const TL=motor('tidslinje'), now='2026-12-11';
const base={...motor('tillstand').DEFAULT_STATE,lonFacit:{'2026-12':{brutto:42000,skatt:10000}},timeline:TL.reconcile({},8450,now)};
const fixture={...base,privateExpenses:[14,17,21].map((dueDay,i)=>({id:'e'+i,type:'onetime',amount:[1200,900,2100][i],month:'2026-12',dueDay}))};
test('Payday, pre-payday balance and an isolated trial',()=>{
 const pristine=JSON.stringify(fixture),p=TL.plan(fixture,now);
 assert.equal(p.end,'2026-12-23');
 assert.deepEqual(p.events.map(x=>x.saldo),[7250,6350,4250,36250]);
 assert.equal(p.before,4250);
 const trial=TL.plan(fixture,now,0,{date:now,cost:6000});
 assert.equal(trial.low,-1750);assert.equal(trial.shortDay,'2026-12-21');
 assert.equal(trial.after,30250);assert.equal(JSON.stringify(fixture),pristine);
 assert.equal(TL.plan(fixture,now,30).end,'2027-01-09');
 assert.equal(TL.plan(fixture,now,90).end,'2027-03-10');
});
test('Settle once, undo and keep an already booked item out of projections',()=>{
 const row=TL.plan(fixture,now).events[0];
 const paid=TL.settle(fixture.timeline,row,'apply');
 assert.equal(paid.balance,7250);assert.equal(TL.settle(paid,row,'apply'),paid);
 assert.equal(TL.plan({...fixture,timeline:paid},now).before,4250);
 assert.equal(TL.settle(paid,row,'undo').balance,8450);
 const included=TL.settle(fixture.timeline,row,'included');
 assert.equal(TL.plan({...fixture,timeline:included},now).before,5450);
 const reset=TL.reconcile(paid,1000,now);
 assert.equal(TL.settle(reset,row,'undo').balance,1000);
 const copy=storage.tolkaSakerhetskopia(JSON.stringify({...fixture,timeline:paid}));
 assert.equal(TL.plan(copy,now).before,4250);
});
test('Undated debits are reserved, unknown deposits are not assumed',()=>{
 const state={...base,privateExpenses:[{type:'onetime',id:'a',month:'2026-12',amount:100.55}],extraIncomes:[{name:'Refund',id:1,kind:'net',amount:1100,month:'2026-12'}]};
 const p=TL.plan(state,now);
 assert.equal(p.before,8349.45);assert.equal(p.after,40349.45);assert.equal(p.unplaced.length,1);
 const days={'private:a':28,'income:1@2026-12':18};
 const q=TL.plan({...state,timeline:{...state.timeline,days}},now);
 assert.equal(q.before,9550);assert.equal(q.after,41550);
});
test('Family cash flow, expense schedules and salary use the monthly engine',()=>{
 const state={...base,lindaOverrides:{'2026-12':2000},familyExpenses:[{id:'home',name:'Home',amount:5500,type:'recurring',startMonth:'2026-12',dueDay:12,interval:3}],spendingByMonth:{'2026-12':300}};
 assert.equal(TL.plan(state,now).before,4650);
 const separate={...state,timeline:{...base.timeline,family:'transfer',days:{linda:16}}};
 const p=TL.plan(separate,now,90);
 assert.equal(p.events.filter(e=>e.kind==='family').length,1);
 assert.equal(p.before,4650);
 assert.equal(p.events.find(e=>e.id==='pay@2027-01').amount,Math.round(motor('prognos').monthNetResult(state,2027,0).netto*100)/100);
});
test('Clamp the day, carry across years and allow payroll exceptions',()=>{
 assert.equal(TL.dayOf('2028-02',31),'2028-02-29');
 assert.equal(TL.dayOf('2027-02',31),'2027-02-28');
 assert.equal(TL.payday({days:{'pay@2026-12':22}},'2026-12'),'2026-12-22');
 assert.equal(TL.payday({adjust:false},'2026-12'),'2026-12-25');
 assert.equal(TL.plan(fixture,'2026-12-24').opening,36250);
 assert.equal(TL.plan(fixture,'2026-12-24').end,'2027-01-25');
 assert.equal(TL.plan(fixture,'2026-12-23',0,{cost:2000,date:'2026-12-23'}).before,4250);
});
test('Undated items stay in the forecast after a month boundary',()=>{
 const s={...base,privateExpenses:[{type:'onetime',id:'a',month:'2026-12',amount:200}]};
 assert.equal(TL.plan(s,'2026-12-30').before,40250);
 assert.equal(TL.plan(s,'2027-01-02').before,40250);
});
test('Overtime spanning midnight rejects overlaps but allows adjacent entries',()=>{
 const entries=[{date:'2026-12-31',start:'22:00',end:'02:00'}];
 assert.equal(ob.overlaps(entries,'2027-01-01','00:30','02:30'),true);
 assert.equal(ob.overlaps(entries,'2027-01-01','02:00','03:00'),false);
 assert.equal(ob.overlaps(entries,'2026-12-31','22:00','02:00'),true);
 const hours=ob.overtimeForEntry('2026-12-05','07:00','09:00');
 assert.equal(hours.h72,2);assert.equal(hours.h94,0);
});
const planner=motor('planera'), model=motor('tillstand').DEFAULT_STATE;
const sandbox={...model,settings:{...model.settings,taxMode:'flat',skatt:30,semesterdagar:2},overrides:{'2026-12-29':'Natt','2026-12-30':'LEDIG','2026-12-31':'EM','2027-01-01':'LEDIG','2027-01-02':'FM','2027-01-03':'LEDIG'}};
test('Planner counts full days after nights, groups lost OB by payday and respects remaining leave',()=>{
 const first=planner.holiday(sandbox,'2026-12-30','2027-01-03',2)[0];
 assert.deepEqual([first.first,first.last,first.days],['2026-12-31','2027-01-03',4]);
 assert.deepEqual(first.months.map(x=>x.pay),['2027-01','2027-02']);
 near(first.net,first.ob*.7);
 const reduced={...sandbox,overrides:{...sandbox.overrides,'2026-09-10':'SEMESTER'}};
 assert.equal(planner.holiday(reduced,'2026-12-30','2027-01-03',2)[0].shifts.length,1);
 const full={...reduced,overrides:{...reduced.overrides,'2026-04-04':'SEMESTER'}};
 assert.equal(planner.holiday(full,'2026-12-30','2027-01-03',2).length,0);
});
test('A holiday crossing the leave year uses each allowance separately',()=>{
 const s={...sandbox,settings:{...sandbox.settings,semesterdagar:1},overrides:{'2027-03-30':'LEDIG','2027-03-31':'EM','2027-04-01':'FM'}};
 assert.equal(planner.holiday(s,'2027-03-31','2027-04-01',2)[0].days,2);
});
test('Planner keeps overtime, sick leave and VAB out of holidays',()=>{
 const s={...sandbox,overrides:{...sandbox.overrides,'2027-01-01':'VAB','2027-01-02':'SJUK'},overtimeEntries:[{date:'2026-12-30',start:'23:00',end:'02:00'}]};
 assert.equal(planner.holiday(s,'2026-12-30','2027-01-03',2).length,0);
});
test('Extra shifts respect both sides of a night, absence and existing overtime',()=>{
 const s={...sandbox,overrides:{...sandbox.overrides,'2026-12-31':'SEMESTER'}};
 assert.equal(planner.extras(s,'2026-12-30','2026-12-30').length,0);
 const free={...s,overrides:{...s.overrides,'2026-12-29':'LEDIG'}};
 assert.ok(planner.extras(free,'2026-12-30','2026-12-30').length>0);
 assert.equal(planner.extras(free,'2026-12-30','2026-12-30','night').length,0);
 const withOT={...free,overtimeEntries:[{date:'2026-12-30',start:'11:00',end:'19:00'}]};
 assert.equal(planner.extras(withOT,'2026-12-30','2026-12-30').length,0);
});
test('Extra pay matches payroll preview, payment lag, locked months and hourly sorting',()=>{
 const options=planner.extras(sandbox,'2027-01-01','2027-02-28','all',11,'rate');
 assert.ok(options.length>3);
 options.forEach((v,i)=>{
  if(i)assert.ok(options[i-1].rate>=v.rate);
  const old=motor('kalkyler').extrapass(sandbox,v.day,v.key);
  near(v.gross,old.brutto);near(v.net,old.netto);assert.equal(v.pay,old.utbetalas);
 });
 const instant={...sandbox,settings:{...sandbox.settings,rorligtEfterskott:false}};
 assert.equal(planner.payKey(instant,'2026-12-31'),'2026-12');
 const locked={...instant,lonFacit:{'2027-01':{brutto:45000,skatt:10000}}};
 assert.deepEqual(planner.extras(locked,'2027-01-01','2027-01-31'),[]);
 assert.deepEqual(planner.holiday(locked,'2027-01-01','2027-01-31',4),[]);
});
test('Compare rotations over 12 pay periods, reject invalid cycles and preserve all inputs',()=>{
 const saved=JSON.stringify(sandbox),c=planner.compare(sandbox,'2027-01');
 assert.equal(c.current.rows.length,12);assert.equal(c.other.rows[11].pay,'2028-01');
 let hours=0,kr=0;
 for(let m=0;m<12;m++){
  const r=ob.computeMonthOB(2027,m,{},40000,avtal.reglerFor(sandbox.settings));hours+=r.workedHours;kr+=r.kr;
 }
 near(c.current.hours,hours);near(c.current.ob,kr);
 near(c.delta,(c.other.ob-c.current.ob)*.7);
 assert.ok(planner.compare(sandbox,'2027-01',planner.sample,0,50000).delta>c.delta);
 const invalid=planner.sample.slice();invalid[34]='Natthelg';
 assert.ok(planner.compare(sandbox,'2027-01',invalid).error);
 planner.extras(sandbox,'2027-01-01','2027-12-31');planner.holiday(sandbox,'2027-01-01','2027-12-31',14);
 assert.equal(JSON.stringify(sandbox),saved);
});
const auto=motor('autopilot');
const bill=(id,amount,props={})=>expenses.normalizeExpense({id,name:id,amount,type:'recurring',startMonth:'2025-01',...props});
const anyKind=(state,kind,config={})=>auto.scan(state,now,config).filter(x=>x.kind===kind);
test('Autopilot compares real monthly totals through New Year without comparing to past months',()=>{
 const s={...base,lonFacit:{'2026-12':{brutto:48000,skatt:10000},'2027-01':{brutto:44000,skatt:11000},'2027-02':{brutto:44000,skatt:11000},'2027-03':{brutto:43001,skatt:11000},'2027-04':{brutto:20000,skatt:5000}}};
 const changes=anyKind(s,'income');
 assert.deepEqual(changes.map(r=>r.key),['2027-01']);
 assert.equal(changes[0].rows.length,2);
 assert.equal(changes[0].value.replace(/\D/g,''),'5000');
 assert.deepEqual(anyKind(s,'income',{income:500}).map(r=>r.key),['2027-01','2027-03']);
 assert.equal(anyKind(s,'income',{off:['income']}).length,0);
});
test('Autopilot identifies OB changes in a forecast and distinguishes extra income from salary',()=>{
 const util=motor("hjalpare");
 const s={...model,overrides:{...Object.fromEntries(util.daysInMonth(2026,11).map(d=>[util.dateKey(d),'LEDIG'])),'2026-11-07':'Natthelg'},extraIncomes:[{month:'2026-12',kind:'net',name:'Bonus',amount:5000}]};
 const jan=anyKind(s,'income').find(x=>x.key==='2027-01');
 assert.ok(jan.rows.some(([k])=>k.startsWith('OB')));
 assert.ok(jan.rows.some(([k])=>k==='Extra netto'));
});
test('Autopilot uses billing cadence, ignores temporary adjustments, and recognizes a paid invoice',()=>{
 const phone=bill('phone',300,{overrides:{'2026-12':600}}),quarter=bill('insurance',1800,{interval:3});
 const s={...base,privateExpenses:[phone,quarter]};
 assert.deepEqual(anyKind(s,'price'),[]);
 assert.deepEqual(anyKind(s,'bill').map(r=>r.key),['2027-01']);
 const paid={...s,timeline:{...s.timeline,paid:{'private:insurance@2027-01':{delta:0,amount:-1800}}}};
 assert.deepEqual(anyKind(paid,'bill'),[]);
 const raised={...s,privateExpenses:[expenses.setPermanentAmount(quarter,'2026-12',1980)]};
 assert.deepEqual(anyKind(raised,'bill'),[]);
 const prices=anyKind(raised,'price');assert.equal(prices.length,1);assert.equal(prices[0].key,'2027-01');
 assert.ok(prices[0].rows.some(([k,v])=>k.includes('förra året')&&v.includes('10')));
 assert.deepEqual(anyKind(raised,'price',{price:250}),[]);
});
test('Autopilot distinguishes the whole family bill from the personal budget',()=>{
 const s={...base,familyExpenses:[expenses.setPermanentAmount(bill('home',30000),'2026-12',35000)],lindaOverrides:{'2026-12':5000}};
 assert.ok(anyKind(s,'price')[0].rows[0][0].includes('Familjens hela'));
 assert.ok(!anyKind(s,'budget').some(x=>x.key==='2026-12'));
 const r=anyKind({...s,spendingByMonth:{'2026-12':3500}},'budget')[0];
 assert.equal(r.value.replace(/\D/g,''),'1500');
});
test('Autopilot uses final partial debt payment including fee and never assumes early termination pays off a debt',()=>{
 const item=bill('debt',1000,{skuld:{efter:'2026-11',kvar:1250,avgift:39}});
 const [last]=anyKind({...base,privateExpenses:[item]},'debt');
 assert.equal(last.key,'2027-01');assert.equal(last.value,'289 kr');
 assert.deepEqual(anyKind({...base,privateExpenses:[{...item,endMonth:'2026-12'}]},'debt'),[]);
 const quarterly={...item,skuld:{...item.skuld,kvar:250},interval:3};
 assert.ok(anyKind({...base,privateExpenses:[quarterly]},'debt')[0].body.includes('april 2027'));
});
test('Autopilot follows the confirmed balance, excludes expenses after payday, and keeps read markers stable',()=>{
 const s={...fixture,timeline:TL.reconcile({},1000,now)},copy=JSON.stringify(s);
 const [first]=anyKind(s,'cash');assert.equal(first.value.replace(/\D/g,''),'3200');
 assert.equal(anyKind(s,'cash',{seen:[first.code]})[0].code,first.code);
 assert.notEqual(anyKind({...s,timeline:TL.reconcile({},1200,now)},'cash')[0].code,first.code);
 assert.deepEqual(anyKind({...s,timeline:undefined},'cash'),[]);
 assert.deepEqual(anyKind({...s,timeline:TL.reconcile({},1000,'2026-08-01')},'cash'),[]);
 assert.deepEqual(anyKind({...s,privateExpenses:s.privateExpenses.map(x=>({...x,dueDay:24}))},'cash'),[]);
 assert.equal(JSON.stringify(s),copy);
});
test('Autopilot filters corrupted preferences and can be paused',()=>{
 assert.deepEqual(auto.settings({off:[false,'x'],seen:'not an array',income:0,price:{},bill:NaN}),auto.settings());
 assert.deepEqual(auto.scan(fixture,now,{off:Object.keys(auto.categories)}),[]);
});

const chart=motor('diagram');
test('Daily curve excludes payday and keeps the starting balance separate',()=>{
 const plan=TL.plan(fixture,now),copy=JSON.stringify(plan);
 const days=chart.days(plan,true);
 assert.equal(days.length,13);
 assert.equal(days[0].value,8450);
 assert.deepEqual(days.at(-1),{date:'2026-12-22',value:plan.before,count:0});
 assert.equal(days.find(d=>d.date==='2026-12-14').value,7250);
 assert.equal(chart.days(plan,false).at(-1).value,36250);
 assert.equal(chart.days({...plan,today:plan.next.date},true).length,1);
 assert.deepEqual(chart.days({...plan,ready:false},true),[]);
 assert.equal(JSON.stringify(plan),copy);
});
test('Daily curve uses last posting of a day, carries negative balances and spans years',()=>{
 const plan=TL.plan(fixture,now,90,{date:'2026-12-14',cost:9000.5});
 const days=chart.days(plan,false);
 assert.equal(days.length,91);
 assert.deepEqual(days[4],{date:'2026-12-14',value:-1750.5,count:2});
 assert.equal(days[5].value,days[4].value);
 assert.equal(days.at(-1).value,plan.closing);
 assert.equal(days.at(-1).date,'2027-03-10');
});
test('Plot range covers constant, fractional and negative figures and includes zero for bars',()=>{
 for(const data of [[0],[1],[.1,.11],[-3,-.25],[-9000,800000],[35000,35000.01]]){
  for(const bars of [true,false]){
   const {ticks,low,high}=chart.scale(data,bars);
   assert.ok(Number.isFinite(low)&&Number.isFinite(high)&&low<high);
   assert.ok(data.every(n=>low<=n&&n<=high));
   assert.ok(!bars||ticks.includes(0));
  }
 }
});

const table=motor('tabell35'), payroll=motor('prognos'), review=motor('nyheter');
test('SKVFS monthly table 35 column 1, interval edges, annual editions and high salaries',()=>{
 for(const [year,gross,expected] of [
  [2026,0,0],[2026,2000,0],[2026,2001,150],[2026,40000,8903],
  [2026,61200.75,17556],[2026,61201,17666],[2026,61400,17666],[2026,67200,20856],
  [2026,80000,27896],[2026,80001,28000],[2026,82401,29664],
  [2027,2100,0],[2027,2101,151],[2027,40000,8882],[2027,61200,17236],
  [2027,61201,17346],[2027,80000,27576],[2027,82401,28840],[2027,84201,30312]
 ]){
  assert.equal(table.lookup(gross,year),expected);
  assert.equal(tax.taxForMonth(gross,model.settings,year),expected);
 }
 for(const year of [2026,2027]){
  let last=0;
  for(let gross=1;gross<=85000;gross++){
   const t=table.lookup(gross,year);
   assert.ok(Number.isInteger(t)&&t>=last&&t<=gross);
   last=t;
  }
 }
 assert.equal(table.lookup(40000,2028),null);
 assert.match(tax.taxLabel(model.settings,2028),/Uppskattning/);
 assert.equal(tax.engangsProcentForArslon(2027,678000),34);
 assert.equal(tax.engangsProcentForArslon(2027,678001),54);
 near(tax.netForMonth(40000,1000,250,model.settings,34,2027),32028);
});
test('Custom tax settings survive upgrades and explicit estimate stays selected',()=>{
 const legacy={...model.settings,taxMode:'calc'};
 assert.equal(tax.taxMode(legacy),'table35');
 const manual={...legacy,tabellMarginal:30,tabellAvdrag:4000};
 assert.equal(tax.taxMode(manual),'estimate');
 near(tax.taxForMonth(40000,manual,2026),8000);
 near(tax.taxForMonth(40000,{...legacy,taxMode:'flat',skatt:22},2026),8800);
 near(tax.taxForMonth(40000,{...legacy,taxMode:'estimate'},2026),8970);
 const saved=storage.tolkaSakerhetskopia(JSON.stringify({...model,settings:manual}));
 assert.equal(tax.taxMode(saved.settings),'estimate');
});
test('Approved rates affect a single entry, including overnight, red days and cross-year pay',()=>{
 const entry={date:'2026-12-15',start:'22:15',end:'07:00',id:'mock'};
 assert.deepEqual(ob.overtimeForEntry(entry.date,entry.start,entry.end),{h94:1,h72:7.75,totalHours:8.75});
 assert.deepEqual(ob.overtimeForEntry(entry.date,entry.start,entry.end,'qualified'),{h94:0,h72:8.75,totalHours:8.75});
 assert.deepEqual(ob.overtimeForEntry('2026-12-25','08:00','12:00','simple'),{h94:4,h72:0,totalHours:4});
 const qualified={...entry,rate:'qualified'};
 const early={date:'2026-12-10',start:'10:00',end:'12:00',id:'early'};
 const old={...model,overtimeEntries:[entry,early]},approved={...model,overtimeEntries:[qualified,early]};
 const comparison=ob.ratePreview(entry,43200,'qualified');
 near(comparison.delta,140.43);
 const difference=40000/72-40000/94;
 near(payroll.monthNetResult(approved,2027,0).brutto-payroll.monthNetResult(old,2027,0).brutto,difference);
 near(payroll.monthNetResult(approved,2026,11).brutto,payroll.monthNetResult(old,2026,11).brutto);
 const rows=review.loneAvstamning(approved,2027,0,{h94:2,h72:8.75}).rows;
 assert.ok(rows.find(r=>r.id==='h94').ok&&rows.find(r=>r.id==='h72').ok);
 near(payroll.monthDayValues(approved,2026,11,40000)[14].ot,8.75*40000/72);
 near(review.wrappedYear(approved,2026,date('2027-01-02')).best.kr,8.75*40000/72);
 assert.ok(!entry.rate);
});
test('Lunch is a payout-month net deduction once only, never tax, expense or a change to gross',()=>{
 const key='2026-12',settings=salary.withLunch(model.settings,key,213.25);
 const extraIncomes=[{id:'m',name:'Test',month:key,kind:'net',amount:125}];
 for(const ref of [base,model]){
  const old={...ref,extraIncomes},s={...old,settings};
  const before=payroll.monthNetResult(old,2026,11),result=payroll.monthNetResult(s,2026,11);
  near(result.brutto,before.brutto);near(result.skatt,before.skatt);
  near(result.netto,before.netto-213.25);near(result.spar,before.spar-213.25);
  near(result.priv,before.priv);near(salary.lunchFor(settings,'2026-11'),0);
  near(payroll.monthNetResult(s,2027,0).netto,payroll.monthNetResult(old,2027,0).netto);
  const a=motor('arsskatt');
  near(a.skatteavrakning(s,2026).dragen,a.skatteavrakning(old,2026).dragen);
  const e=TL.rowsForMonth(s,key,now).find(r=>r.kind==='pay');
  near(e.amount,Math.round((result.netto-125)*100)/100);
  const check=review.loneAvstamning(s,2026,11,{lunch:213.25}).rows;
  assert.ok(check.find(r=>r.id==='lunch').ok);
  near(check.find(r=>r.id==='skatt').expected,payroll.monthNetResult(model,2026,11).skatt);
  near(check.find(r=>r.id==='netto').expected,payroll.monthNetResult(model,2026,11).netto-213.25);
 }
 const annual={...model,settings,lonFacit:{'2026':{brutto:500000,skatt:120000}}};
 near(review.wrappedYear(annual,2026,date('2027-01-02')).netto,379786.75);
 near(payroll.foregaendeAr(annual,2027).netto,379786.75);
 assert.equal(salary.lunchFor(salary.withLunch(settings,key,0),key),0);
 assert.equal(salary.lunchFor(settings,key),213.25);
});
test('Backup round-trip and rejection of invalid lunch amounts and rate modes',()=>{
 const s={...model,settings:salary.withLunch(model.settings,'2027-02',316.45),overtimeEntries:[{id:'a',date:'2026-12-12',start:'11:00',end:'14:30',rate:'simple'}]};
 const restore=state=>storage.tolkaSakerhetskopia(JSON.stringify(state)),restored=restore(s);
 assert.deepEqual(restored.overtimeEntries,s.overtimeEntries);near(salary.lunchFor(restored.settings,'2027-02'),316.45);
 assert.throws(()=>restore({...s,settings:{lunchByMonth:{'2026-01':-50}}}),/lunch/);
 assert.throws(()=>restore({...s,overtimeEntries:[{...s.overtimeEntries[0],rate:'invalid'}]}),/övertid/);
});
test('K943 requires a clear negative lunch row and is not assumed to be income tax',()=>{
 const start=html.indexOf('function parseSpec(raw)'),end=html.indexOf('function pdfRows(',start);
 assert.ok(start>0&&end>start);
 const parse=new Function(html.slice(start,end)+';return parseSpec')();
 const r=parse('9001 Tabellskatt -9 001,00\nK943 Avdrag lunch −320,50\nAtt utbetala 28 678,50');
 assert.equal(r.values.lunch,320.5);
 assert.equal(r.values.skatt,9001);
 assert.equal(r.values.netto,28678.50);
 assert.equal(parse('K943 Annat -329,00').values.lunch,undefined);
 assert.equal(parse('K943 Lunch 329,00').values.lunch,undefined);
});
test('OB is rounded for each rate and working day before monthly and annual totals',()=>{
 const settings={...model.settings,lonHistory:[{from:'2020-01',amount:39100}],avtal:[{fran:'2000-01-01',typ:'unionen'}]};
 const overrides=Object.fromEntries(Array.from({length:31},(_,i)=>['2026-10-'+String(i+1).padStart(2,'0'),'LEDIG']));
 for(const d of ['05','06','07','08'])overrides['2026-10-'+d]='EM';
 const s={...model,overrides,settings};
 const obPay=ob.computeMonthOB(2026,9,overrides,39100,avtal.reglerFor(settings));
 near(obPay.kr,4*260.67);
 near(obPay.byTier[600],obPay.kr);
 near(payroll.monthNetResult(s,2026,10).obKr,obPay.kr);
 near(payroll.monthDayValues(s,2026,9,39100).reduce((a,d)=>a+d.ob,0),obPay.kr);
});
test('Overtime preview distinguishes a weekday morning from a Saturday morning',()=>{
 const shift={date:'2026-12-04',start:'22:15',end:'06:45'};
 assert.equal(ob.ratePreview(shift,38000,'qualified').delta,0);
 assert.equal(ob.ratePreview({...shift,date:'2026-12-03'},38000,'qualified').delta,92.64);
 assert.equal(ob.ratePreview({...shift,start:'19:15'},38000,'qualified').delta,92.64);
});
