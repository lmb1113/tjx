import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getVehicleGeometry, VEH_MODEL_KEYS, vehicleBounds } from '../src/render/vehModels.js';
import { VEHICLE_DEF } from '../src/sim/constants.js';

const EXPECT = ['car', 'hatch', 'taxi', 'pickup', 'van', 'bus', 'truck', 'dumpTruck', 'train', 'subway', 'ship', 'cargoShip', 'plane'];

test('车型模型库：覆盖全部 VEHICLE_DEF 车型，且几何体带顶点色/法线', () => {
  for (const k of EXPECT) {
    assert.ok(VEH_MODEL_KEYS.includes(k), `模型库应包含 ${k}`);
    assert.ok(VEHICLE_DEF[k], `VEHICLE_DEF 应包含 ${k}`);
    const g = getVehicleGeometry(k);
    assert.ok(g.attributes.position.count > 200, `${k} 应有足够部件（实际顶点 ${g.attributes.position.count}）`);
    assert.ok(g.attributes.color && g.attributes.normal, `${k} 应带顶点色与法线`);
  }
});

test('车型区分度：尺寸（长/高）与实际用途一致，客车/货车明显大于小客车', () => {
  const b = (k) => vehicleBounds(k);
  const car = b('car'), bus = b('bus'), truck = b('truck');
  assert.ok(bus.l > car.l * 1.35, `大客车应明显长于小轿车（${bus.l.toFixed(1)} vs ${car.l.toFixed(1)}）`);
  assert.ok(bus.h > car.h * 1.5, `大客车应明显高于小轿车（${bus.h.toFixed(1)} vs ${car.h.toFixed(1)}）`);
  assert.ok(truck.l > car.l * 1.3, `厢式货车应明显长于小轿车`);
  assert.ok(truck.h > car.h * 1.6, `厢式货车应明显高于小轿车`);
  // 皮卡比轿车长、两厢更短
  assert.ok(b('pickup').l > car.l, '皮卡应长于轿车');
  assert.ok(b('hatch').l < car.l, '两厢车应短于轿车');
  // 自卸车与厢式货车都是大车但造型不同（长/高接近、不得完全一样）
  assert.ok(Math.abs(b('dumpTruck').l - truck.l) > 0.05 || Math.abs(b('dumpTruck').h - truck.h) > 0.05);
  // 轨道/水运/航空的尺度
  assert.ok(b('train').l > car.l * 1.5);
  assert.ok(b('plane').w > car.w * 2.5, '飞机翼展应明显大于车宽');
});

test('细节零件：车身/车窗/轮胎/灯具都在几何里（按顶点色分布核对）', () => {
  for (const k of ['car', 'bus', 'truck']) {
    const g = getVehicleGeometry(k);
    const col = g.attributes.color;
    const tally = new Map();
    for (let i = 0; i < col.count; i++) {
      const key = [col.getX(i), col.getY(i), col.getZ(i)].map((v) => v.toFixed(2)).join(',');
      tally.set(key, (tally.get(key) || 0) + 1);
    }
    assert.ok(tally.size >= 6, `${k} 至少应有 6 种部件颜色（车身/玻璃/轮胎/轮毂/灯…），实际 ${tally.size}`);
    // 深色轮胎（近黑）与浅蓝灰玻璃、暖色车灯都应存在
    const hasDark = [...tally.keys()].some((c) => c.split(',').every((v) => +v < 0.3));
    const hasLight = [...tally.keys()].some((c) => c.split(',').map(Number).every((v) => v > 0.7));
    assert.ok(hasDark, `${k} 应有深色轮胎/底盘部件`);
    assert.ok(hasLight, `${k} 应有亮色车身/灯部件`);
  }
});

test('几何绕序与法线一致（法线朝向正确，光照不会发黑）', () => {
  for (const k of ['car', 'bus', 'truck', 'train', 'ship']) {
    const g = getVehicleGeometry(k);
    const pos = g.attributes.position, nrm = g.attributes.normal;
    let bad = 0, tot = 0;
    for (let i = 0; i < pos.count; i += 3) {
      const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
      const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
      const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const dot = (nx / nl) * nrm.getX(i) + (ny / nl) * nrm.getY(i) + (nz / nl) * nrm.getZ(i);
      tot++;
      if (dot < -0.05) bad++;
    }
    assert.ok(bad / tot < 0.02, `${k} 绕序与法线不一致三角占比应极小（实际 ${(bad / tot * 100).toFixed(1)}%）`);
  }
});
