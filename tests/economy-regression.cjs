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
