// 场景验证：检查“玩家决策 -> 模拟反馈”的因果链
import { City } from '../src/sim/City.js';
import { applyPreset, PRESET } from '../src/sim/preset.js';
import { R_LOCAL, R_ARTERIAL, R_HIGHWAY, Z_R, Z_C, Z_I, FAC_BY_KEY } from '../src/sim/constants.js';

function fresh(days, mutate) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  if (mutate) mutate(c);
  for (let d = 0; d < days; d++) c.tickDay(1);
  return c;
}
function run(c, days) { for (let d = 0; d < days; d++) c.tickDay(1); }
const snap = (c) => `pop ${c.tot.pop.toFixed(0).padStart(5)} jobs ${c.tot.jobs.toFixed(0).padStart(3)} unemp ${(c.tot.unempRate*100).toFixed(0).padStart(2)}% ext ${(c.tot.extShare*100).toFixed(0).padStart(2)}% happy ${c.happiness.toFixed(0)} maxVT ${c.peak.maxVT.toFixed(2)} avgT ${c.peak.avgTime.toFixed(2)} dem R${c.demand.R.toFixed(0).padStart(4)} C${c.demand.C.toFixed(0).padStart(4)} I${c.demand.I.toFixed(0).padStart(4)} net ${c.finance.net.toFixed(0)}`;

function diff(name, days, mutate, extra) {
  const base = new City(20261231); base.generateTerrain(20261231); applyPreset(base);
  for (let d = 0; d < 160; d++) base.tickDay(1);
  const alt = new City(20261231); alt.generateTerrain(20261231); applyPreset(alt);
  for (let d = 0; d < 160; d++) alt.tickDay(1);
  mutate(alt);
  alt.dirty.graph = true;
  for (let d = 0; d < days; d++) { base.tickDay(1); alt.tickDay(1); }
  console.log(name);
  console.log('   基线 |', snap(base));
  console.log('   变动 |', snap(alt), extra ? extra(alt) : '');
}

// 1. 两条进城高速降级为支路 → 外部通勤岗位池缩小、进城道路拥堵
diff('1) 进城高速全部降级为支路', 40, (c) => {
  for (let i = 0; i < 48*48; i++) if (c.road[i] === R_HIGHWAY) c.setRoad(i % 48, (i / 48) | 0, R_LOCAL);
});
// 2. 只留东侧一个高速入口（拆掉南向 y=10 的一段）
diff('2) 切断高速 x 0..36,y=10（横轴封闭）', 40, (c) => {
  for (let x = 0; x <= 36; x++) if (c.road[x + 10*48] === R_HIGHWAY) c.setRoad(x, 10, 0);
});
// 3. 高税率
diff('3) 高税率 R18/C15/I15', 40, (c) => { c.setTax('R', 18); c.setTax('C', 15); c.setTax('I', 15); });
// 4. 新增无服务住宅区（贴近地图边缘，设施覆盖不到）
diff('4) 新增住宅区（远离所有服务设施）', 60, (c) => {
  for (let y = 2; y <= 7; y++) c.setRoad(10, y, R_LOCAL);
  for (let y = 2; y <= 7; y++) { c.setZone(11, y, Z_R); c.setZone(12, y, Z_R); c.setZone(9, y, Z_R); }
}, (c) => {
  let b = 0, z = 0;
  for (let y = 2; y <= 7; y++) for (let x = 9; x <= 12; x++) { const i = y*48+x; if (c.zone[i] === Z_R) { z++; if (c.bldLvl[i] > 0) b++; } }
  return `| 新区: 住宅格 ${z} 已建 ${b}`;
});
// 5. 商业区工业区化：把中心商业改划工业 → 污染靠近住宅、就业结构变化
diff('5) 把南侧大片住宅改划工业（污染源贴近住宅）', 60, (c) => {
  for (let y = 25; y <= 31; y++) for (let x = 25; x <= 31; x++) c.setZone(x, y, Z_I);
}, (c) => {
  const i = 28 + 28*48;
  return `| 新工业旁污染 ${c.pollutionIn[i].toFixed(2)}`;
});
