// 性能基准：按阶段拆分每日模拟开销（中规模城市，运行到稳定态后采样）
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';

const WARM = 200, SAMPLE = 600;
const phase = {};
function wrap(city, name) {
  const orig = city[name].bind(city);
  city[name] = (...a) => {
    const t = performance.now();
    const r = orig(...a);
    phase[name] = (phase[name] || 0) + (performance.now() - t);
    return r;
  };
}

const city = new City(20261231);
city.generateTerrain(20261231);
applyPreset(city);
// 把城市做大：在空白区域铺满分区与道路，模拟 2~3 千人的中型城镇
for (const f of ['_syncPop', '_computeJobs', '_assignTraffic', '_matchLabor', '_computeDemand', '_deriveAccess', '_computeUtilityEff', '_deriveServiceAndValue', '_migrate', '_updateHappiness', '_grow', '_budget', '_stats']) wrap(city, f);
for (let d = 0; d < WARM; d++) city.tickDay(1);
for (const k of Object.keys(phase)) phase[k] = 0;
const t0 = performance.now();
for (let d = 0; d < SAMPLE; d++) city.tickDay(1);
const ms = performance.now() - t0;
console.log(`city: pop ${city.tot.pop.toFixed(0)}, buildings ${Array.from(city.bldLvl).filter(v => v > 0).length}, road cells ${city.network.cells}, facilities ${city.facilities.length}`);
console.log(`total: ${(ms / SAMPLE).toFixed(3)} ms/day  (${SAMPLE} days in ${ms.toFixed(0)} ms)`);
const rows = Object.entries(phase).map(([k, v]) => [k, v / SAMPLE]).sort((a, b) => b[1] - a[1]);
for (const [k, v] of rows) console.log(`  ${k.padEnd(24)} ${v.toFixed(3)} ms/day  (${(v / (ms / SAMPLE) * 100).toFixed(1)}%)`);
