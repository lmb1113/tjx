import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getFacilityGeometry, facilityModelTop, facilityModelVerts, facilityOutliers, FAC_MODEL_KEYS,
} from '../src/render/facModels.js';
import { FAC_DEF, FAC_MAX_LV, CELL } from '../src/sim/constants.js';

const facs = FAC_DEF.filter((d) => d && d.id);

test('设施模型库：25 种设施 × 3 个等级全部有独立程序化几何（带顶点色/法线）', () => {
  assert.equal(facs.length, 25);
  for (const d of facs) {
    assert.ok(FAC_MODEL_KEYS.includes(d.key), `缺少 ${d.key} 的建模函数`);
    for (let lv = 1; lv <= FAC_MAX_LV; lv++) {
      const g = getFacilityGeometry(d.key, lv);
      assert.ok(g, `${d.key} L${lv} 应有几何`);
      assert.ok(g.attributes.position.count > 300, `${d.key} L${lv} 部件过少（顶点 ${g.attributes.position.count}）`);
      assert.ok(g.attributes.color && g.attributes.normal, `${d.key} L${lv} 应带顶点色与法线`);
    }
    assert.equal(FAC_MAX_LV, 3);
  }
});

test('设施模型：升级后体量/高度/部件数单调上升（体量感随等级增强）', () => {
  for (const d of facs) {
    const t1 = facilityModelTop(d.key, 1), t2 = facilityModelTop(d.key, 2), t3 = facilityModelTop(d.key, 3);
    const v1 = facilityModelVerts(d.key, 1), v2 = facilityModelVerts(d.key, 2), v3 = facilityModelVerts(d.key, 3);
    assert.ok(t1 > 1.5, `${d.key} 1 级应有可见高度（${t1}）`);
    assert.ok(t3 >= t1 - 0.01, `${d.key} 3 级不应矮于 1 级（${t1} → ${t3}）`);
    assert.ok(v3 > v1, `${d.key} 3 级应有更多部件（${v1} → ${v3}）`);
    assert.ok(v2 >= v1, `${d.key} 2 级部件数不应少于 1 级（${v1} → ${v2}）`);
    // 升级差异：至少 2 级或 3 级的体量/部件数有一项明显更大（不是简单换色）
    assert.ok(t3 > t1 * 1.08 || v3 > v1 * 1.15, `${d.key} 升级后应体现扩建（高 ${t1.toFixed(1)}→${t3.toFixed(1)}，顶点 ${v1}→${v3}）`);
  }
});

test('设施模型：所有部件落在占地范围内、不出现负高度（不会压到相邻格/陷进地面）', () => {
  let bad = 0;
  const msg = [];
  for (const d of facs) {
    for (let lv = 1; lv <= FAC_MAX_LV; lv++) {
      const out = facilityOutliers(d.key, lv, 0.75);
      if (out.length) {
        bad += out.length;
        msg.push(`${d.key} L${lv}: ${out.slice(0, 2).map((q) => `(${q.x},${q.z}) mx=${q.mx} my=${q.my}`).join(' ')}`);
      }
      // 占地以 size*CELL 为边长；最高点不应离谱（防止参数错位造成巨大几何）
      const top = facilityModelTop(d.key, lv);
      const lim = d.size * CELL + 26;
      if (top > lim) { bad++; msg.push(`${d.key} L${lv} top=${top} 超出 ${lim}`); }
    }
  }
  assert.equal(bad, 0, '越界/异常部件：' + msg.join(' | '));
});

test('设施模型：几何缓存复用（同 key+lv 返回同一对象），未知 key 返回 null', () => {
  const a = getFacilityGeometry('POWER', 2);
  const b = getFacilityGeometry('POWER', 2);
  assert.equal(a, b, '同等级同设施应复用缓存几何');
  assert.notEqual(getFacilityGeometry('POWER', 1), getFacilityGeometry('POWER', 2), '不同等级应为不同几何');
  assert.equal(getFacilityGeometry('NO_SUCH_FACILITY', 1), null);
});
