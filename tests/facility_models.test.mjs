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

test('风电是单台风力发电机（不是一组多台）：单座塔筒 + 一副三叶叶轮，升级加高而不是叠加多台', async () => {
  const { FAC_BY_KEY } = await import('../src/sim/constants.js');
  const def = FAC_BY_KEY.CLEANPOWER;
  assert.equal(def.name, '风力发电机', '设施名应为「风力发电机」（单台）');
  assert.ok(!/风电场|发电场/.test(def.name + def.desc), '名称/描述不应再称“风电场/发电场”');
  assert.equal(def.size, 2, '占地 2×2');
  let prevTop = 0;
  for (let lv = 1; lv <= 3; lv++) {
    const g = getFacilityGeometry('CLEANPOWER', lv);
    const p = g.attributes.position;
    const top = facilityModelTop('CLEANPOWER', lv);
    const hubH = 18.6 + (lv - 1) * 3.8, bladeLen = 5.4 + (lv - 1) * 0.9;
    // ① 低段（塔基以上）只能有一座塔筒：y 3..8 内不应有远离塔轴的大构件（第二座塔 / 多台机组）
    let lowN = 0;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y >= 3 && y <= 8) {
        lowN++;
        assert.ok(Math.hypot(p.getX(i), p.getZ(i)) < 8.2, `L${lv} 塔身区段出现越界/第二座风机构件`);
      }
    }
    assert.ok(lowN > 100, `L${lv} 应有塔筒几何`);
    // ② 一副三叶叶轮：轮毂高度附近存在大量远离轮毂的叶片顶点（展开成片）
    let bladeN = 0, maxR = 0;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      const r = Math.hypot(p.getX(i) - 0.55, p.getZ(i) - 0.55);
      if (Math.abs(y - hubH) < bladeLen + 0.6 && r > 2.2) { bladeN++; if (r > maxR) maxR = r; }
    }
    assert.ok(bladeN > 100, `L${lv} 顶部应有展开的叶轮（叶片顶点 ${bladeN}）`);
    assert.ok(maxR > 2.2 + bladeLen * 0.55, `L${lv} 叶片应向外展开到轮毂外（最大半径 ${maxR.toFixed(2)}，叶片长 ${bladeLen}）`);
    // ③ 升级是同一台加高：每一级都更高
    if (lv > 1) assert.ok(top > prevTop + 3, `L${lv} 应比 L${lv - 1} 更高（${prevTop.toFixed(1)} → ${top.toFixed(1)}）`);
    prevTop = top;
  }
  const t1 = facilityModelTop('CLEANPOWER', 1), t3 = facilityModelTop('CLEANPOWER', 3);
  assert.ok(t3 - t1 >= 8, `3 级应明显高于 1 级（${t1.toFixed(1)} → ${t3.toFixed(1)}）`);
  // ④ 不越界
  for (let lv = 1; lv <= 3; lv++) assert.equal(facilityOutliers('CLEANPOWER', lv, 0.75).length, 0, `L${lv} 部件不应越出占地`);
});
