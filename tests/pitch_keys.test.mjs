// 相机俯仰键位：R = 俯视（相机升高、polar 减小），F = 仰视（相机降低、polar 增大）
// 纯逻辑验证：不构造渲染器，用 App.prototype._applyPitch + 最小桩（相机 / controls / city / _keys）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { App } from '../src/core/App.js';

function rig(polar0 = 0.82, dist = 80) {
  const a = Object.create(App.prototype);
  const cam = new THREE.PerspectiveCamera(42, 1.6, 1, 2000);
  const target = new THREE.Vector3(0, 0, 0);
  const sinPhi = Math.sin(polar0);
  cam.position.set(Math.sin(0.78) * dist * sinPhi, dist * Math.cos(polar0), Math.cos(0.78) * dist * sinPhi);
  cam.lookAt(target);
  a.camera = cam;
  a.city = { groundHeightAt: () => 0 };
  a._keys = new Set();
  a._qPitch = polar0;
  a._qPitchTgt = polar0;
  const getPolar = () => {
    const o = cam.position.clone().sub(target);
    return Math.acos(Math.max(-1, Math.min(1, o.y / (o.length() || 1))));
  };
  a.controls = {
    target,
    update() { cam.lookAt(target); return true; },
    getPolarAngle: getPolar,
  };
  return { a, cam, target, polar: getPolar };
}

const hold = (a, key, n = 60, dt = 0.05) => {
  a._keys.add(key);
  for (let i = 0; i < n; i++) a._applyPitch(dt);
  a._keys.delete(key);
};

test('俯仰键位：按住 R 相机升高（俯视，polar 减小），按住 F 相机降低（仰视，polar 增大）', () => {
  // R → 俯视：polar 减小到接近 PITCH.min（≈0.03），相机高度上升
  {
    const { a, cam, polar } = rig(0.82, 80);
    hold(a, 'r', 120);
    assert.ok(polar() < 0.5, `按住 R 应明显俯视（polar 0.82 → ${polar().toFixed(3)}）`);
    assert.ok(cam.position.y > 40, `俯视后相机升高到目标上方（y=${cam.position.y.toFixed(1)}）`);
    assert.ok(polar() >= 0.03 - 1e-6, '不会小于 PITCH.min');
  }
  // F → 仰视：polar 增大到接近 PITCH.max（≈1.9），相机低于（被抬升后的）观察目标，且低于初始高度
  {
    const { a, cam, target, polar } = rig(0.82, 80);
    const y0 = cam.position.y;
    hold(a, 'f', 160);
    assert.ok(polar() > Math.PI / 2 + 0.1, `按住 F 应明显仰视（polar 0.82 → ${polar().toFixed(3)}）`);
    assert.ok(polar() <= 1.9 + 1e-6, '不会大于 PITCH.max');
    assert.ok(cam.position.y < target.y, '仰视时相机低于观察目标（抬头看天际线）');
    assert.ok(cam.position.y < y0, '仰视后相机高度低于初始');
    assert.ok(cam.position.y >= 4 - 1e-6, '机位始终留在地面以上（camClear 净空）');
  }
});

test('俯仰键位：R 到达俯视上限后停住；F 到达仰视上限后停住；两键同时按相互抵消', () => {
  {
    const { a, polar } = rig(0.82, 80);
    hold(a, 'r', 400);
    const p1 = polar();
    hold(a, 'r', 200);
    assert.ok(Math.abs(polar() - p1) < 0.02, '俯视到达上限后不再变化');
  }
  {
    const { a, polar } = rig(0.82, 80);
    hold(a, 'f', 400);
    const p1 = polar();
    hold(a, 'f', 200);
    assert.ok(Math.abs(polar() - p1) < 0.02, '仰视到达上限后不再变化');
  }
  {
    const { a, polar } = rig(0.82, 80);
    const p0 = polar();
    a._keys.add('r'); a._keys.add('f');
    for (let i = 0; i < 60; i++) a._applyPitch(0.05);
    a._keys.delete('r'); a._keys.delete('f');
    assert.ok(Math.abs(polar() - p0) < 0.02, 'R 与 F 同时按住相互抵消');
  }
});
