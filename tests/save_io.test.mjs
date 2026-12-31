// 存档导入 / 导出：格式校验、导出对象结构、镜头状态记录、文件名
// 说明：这里用 App.prototype 上的纯逻辑方法（不构造 WebGL 场景）验证导入导出规则。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/core/App.js';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';

/** 复用 App 的原型方法（不跑构造函数，不依赖 DOM / Three 渲染器） */
const appProto = () => {
  const a = Object.create(App.prototype);
  a.city = new City(20261231);
  a.city.generateTerrain(20261231);
  a.viewMode = 'none';
  a._undo = []; a._redo = [];
  return a;
};
const withPreset = () => {
  const a = appProto();
  applyPreset(a.city);
  for (let i = 0; i < 40; i++) a.city.tickDay(1);
  return a;
};

test('导出对象：包含格式标识 / 元信息 / 城市数据 / 视图与镜头', () => {
  const a = withPreset();
  const obj = a.exportSaveObject();
  assert.equal(obj.format, 'modelforge-city-save');
  assert.equal(obj.version, 3);
  assert.ok(obj.savedAt && !isNaN(Date.parse(obj.savedAt)), 'savedAt 应是 ISO 时间');
  assert.ok(obj.meta, '应带 meta 摘要');
  assert.equal(obj.meta.day, Math.floor(a.city.day), 'meta.day 与城市天数一致');
  assert.equal(obj.meta.pop, Math.round(a.city.tot.pop), 'meta.pop 与人口一致');
  assert.equal(obj.meta.money, Math.round(a.city.money), 'meta.money 与资金一致');
  assert.equal(obj.meta.seed, a.city.seed);
  assert.ok(Array.isArray(obj.meta.bounds) && obj.meta.bounds.length === 4, 'meta.bounds 应给出已购范围');
  assert.ok(obj.city && obj.city.zone, '应带完整城市存档');
  assert.ok(Array.isArray(obj.city.zone) && obj.city.zone.length > 0, 'city.zone 应为数组（JSON 化后）');
  // 导出对象必须能 JSON 往返（可下载为文件再读回）
  const round = JSON.parse(JSON.stringify(obj));
  assert.equal(round.meta.day, obj.meta.day);
  assert.equal(round.city.zone.length, obj.city.zone.length);
});

test('存档文件名：城市名 + 日期 + 天数，非法字符被替换', () => {
  const a = withPreset();
  a.ui = { cityName: '临江/新城: A*?' };
  const obj = a.exportSaveObject();
  const name = a._saveFileName(obj);
  assert.ok(name.endsWith('.json'), '应以 .json 结尾');
  assert.ok(!/[\\/:*?"<>|\s]/.test(name), `文件名不应含非法字符：${name}`);
  assert.ok(name.includes('d' + obj.meta.day), '应包含天数标记');
  assert.ok(name.includes('临江'), '应包含城市名（清洗后）');
});

test('导入校验：合法包装 / 裸 city / 旧版；非法输入给出明确原因', () => {
  const a = appProto();
  // 合法包装
  let v = a.validateSaveObject({ city: { zone: [], road: [], terrain: [] } });
  assert.equal(v.ok, true);
  assert.ok(v.city && v.wrapper);
  // 裸 city 对象（未包装）
  v = a.validateSaveObject({ zone: [1, 0], road: [0, 0], terrain: [0, 0] });
  assert.equal(v.ok, true, '裸 city 对象也应被接受');
  // null / 非对象
  assert.equal(a.validateSaveObject(null).ok, false);
  assert.equal(a.validateSaveObject('hello').ok, false);
  assert.equal(a.validateSaveObject(42).ok, false);
  // 无关 JSON
  const g = a.validateSaveObject({ foo: 1 });
  assert.equal(g.ok, false);
  assert.match(g.reason, /不是城市存档/);
  // zone 类型错误
  const bad = a.validateSaveObject({ zone: 'oops', road: [], terrain: [] });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /zone/);
});

test('导入文本：非法 JSON / 无关 JSON 被拒绝，合法存档可读入并恢复天数与资金', () => {
  const a = withPreset();
  const obj = JSON.parse(JSON.stringify(a.exportSaveObject()));
  const text = JSON.stringify(obj);
  // 用一个新 App 原型实例导入
  const b = appProto();
  b.ui = { toast() {}, setCityName() {}, hideWelcome() {}, refreshAll() {}, drawMinimap() {} };
  b.world = { rebuildAll() {} };
  b.setViewMode = () => {};
  b.focusOnOwned = () => {};
  b._cameraState = () => null;
  b._applyCameraState = () => false;
  const r1 = b.importSaveText('{bad json');
  assert.equal(r1.ok, false, '非法 JSON 应被拒绝');
  const r2 = b.importSaveText(JSON.stringify({ city: { foo: 1 } }));
  assert.equal(r2.ok, false, '无关 JSON 应被拒绝');
  const r3 = b.importSaveText(text, { persist: false });
  assert.equal(r3.ok, true, '合法存档应导入成功：' + (r3.reason || ''));
  assert.equal(Math.floor(b.city.day), obj.meta.day, '导入后天数一致');
  assert.equal(Math.round(b.city.tot.pop), obj.meta.pop, '导入后人口一致');
  assert.equal(Math.round(b.city.money), obj.meta.money, '导入后资金一致');
  assert.ok(Array.from(b.city.bldLvl).some((v) => v > 0), '导入后建筑仍在');
});

test('导出→导入 往返：城市核心状态（天数/资金/人口/分区/建筑/已购地块）保持一致', () => {
  const a = withPreset();
  // 买一块地，验证地块拥有状态也能往返
  a.city.freeMode = false; a.city.money = 500000;
  const bought = a.city.buyParcel(3);
  assert.equal(bought.ok, true, '应能买地：' + (bought.reason || ''));
  for (let i = 0; i < 5; i++) a.city.tickDay(1);
  const obj = JSON.parse(JSON.stringify(a.exportSaveObject()));

  const b = appProto();
  b.ui = { toast() {}, setCityName() {}, hideWelcome() {}, refreshAll() {}, drawMinimap() {} };
  b.world = { rebuildAll() {} };
  b.setViewMode = () => {};
  b.focusOnOwned = () => {};
  b._cameraState = () => null;
  b._applyCameraState = () => false;
  const r = b.importSaveText(JSON.stringify(obj), { persist: false });
  assert.equal(r.ok, true);

  assert.equal(b.city.seed, a.city.seed, '种子一致');
  assert.equal(Math.floor(b.city.day), Math.floor(a.city.day), '天数一致');
  assert.equal(Math.round(b.city.money), Math.round(a.city.money), '资金一致');
  assert.equal(Math.round(b.city.tot.pop), Math.round(a.city.tot.pop), '人口一致');
  assert.equal(b.city.parcelsOwned, a.city.parcelsOwned, '已购地块数一致');
  assert.equal(b.city.parcelsOwned, 10, '初始 9 + 买 1 = 10');
  let zb = 0, bb = 0;
  for (let i = 0; i < a.city.zone.length; i++) if (a.city.zone[i]) zb++;
  for (let i = 0; i < a.city.bldLvl.length; i++) if (a.city.bldLvl[i]) bb++;
  let zb2 = 0, bb2 = 0;
  for (let i = 0; i < b.city.zone.length; i++) if (b.city.zone[i]) zb2++;
  for (let i = 0; i < b.city.bldLvl.length; i++) if (b.city.bldLvl[i]) bb2++;
  assert.equal(zb2, zb, '分区格数一致');
  assert.equal(bb2, bb, '建筑数一致');
  // 继续模拟一天不报错
  b.city.tickDay(1);
  assert.ok(b.city.tot.pop >= 0);
});

test('镜头状态：记录后可还原（方位角/极角/距离/目标点）', () => {
  const a = appProto();
  a.controls = {
    target: { x: 10, y: 0, z: -20, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    minDistance: 26, maxDistance: 1300,
    update() {},
  };
  a.camera = { position: { x: 40, y: 60, z: 30, set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
  const st = a._cameraState();
  assert.ok(st && isFinite(st.dist) && st.dist > 0, '应记录到有效距离');
  assert.ok(isFinite(st.phi) && isFinite(st.az), '应记录极角与方位角');
  // 打乱镜头，再还原
  a.controls.target.set(0, 0, 0);
  a.camera.position.set(1, 1, 1);
  const ok = a._applyCameraState(st);
  assert.equal(ok, true);
  assert.ok(Math.abs(a.controls.target.x - 10) < 1e-6 && Math.abs(a.controls.target.z + 20) < 1e-6, '目标点应还原');
  const dx = a.camera.position.x - 10, dy = a.camera.position.y - 0, dz = a.camera.position.z + 20;
  assert.ok(Math.abs(Math.hypot(dx, dy, dz) - st.dist) < 1e-3, '相机距离应还原');
  // 非法镜头状态应被拒绝（调用方回退到已购范围中心）
  assert.equal(a._applyCameraState(null), false);
  assert.equal(a._applyCameraState({ tx: NaN, dist: 100 }), false);
});
