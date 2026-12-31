import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';

const city = new City(20261231);
city.generateTerrain(20261231);
applyPreset(city);
console.log('network', city.network.cells, 'edges', city.network.edges, 'comps', city.network.comps);

const t0 = performance.now();
let n = 0;
const total = 800;
for (let d = 0; d < total; d++) {
  city.tickDay(1);
  n++;
  if ((d + 1) % 20 === 0) {
    const t = city.tot, f = city.finance, u = city.util;
    console.log(
      `d${String(d + 1).padStart(3)} pop ${t.pop.toFixed(0).padStart(5)} dwell ${t.dwellers.toFixed(0).padStart(5)} jobs ${t.jobs.toFixed(0).padStart(4)} (C${t.jobsC.toFixed(0)} I${t.jobsI.toFixed(0)}) unemp ${(t.unempRate * 100).toFixed(0).padStart(2)}% ext ${(t.extShare * 100).toFixed(0).padStart(2)}% | dem R${city.demand.R.toFixed(0).padStart(4)} C${city.demand.C.toFixed(0).padStart(4)} I${city.demand.I.toFixed(0).padStart(4)} | hap ${city.happiness.toFixed(0)} | money ${(city.money / 1000).toFixed(0).padStart(4)}k net ${(f.net / 1000).toFixed(1).padStart(5)}k | capR ${t.rCapacity.toFixed(0)} capC ${t.cCapacity} capI ${t.iCapacity} | maxVT ${city.peak.maxVT.toFixed(2)} avgT ${city.peak.avgTime.toFixed(2)} | eff P${u.power.eff.toFixed(2)} W${u.water.eff.toFixed(2)} T${u.trash.eff.toFixed(2)} S${u.school.eff.toFixed(2)} | goods ${t.goodsRatio.toFixed(2)}`
    );
  }
}
const ms = performance.now() - t0;
console.log(`\n${n} days in ${ms.toFixed(0)} ms -> ${(ms / n).toFixed(2)} ms/day`);
let lv = [0, 0, 0, 0, 0];
for (let i = 0; i < city.bldLvl.length; i++) lv[city.bldLvl[i]]++;
console.log('levels', lv.slice(1).join('/'), 'facilities', city.facilities.length);
