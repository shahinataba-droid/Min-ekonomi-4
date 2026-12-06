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
