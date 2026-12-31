import io
p='src/sim/constants.js'
s=io.open(p,encoding='utf-8').read()

start=s.index("// 服务设施")
end=s.index("// 每天每单位税基贡献")
new='''// 服务设施
// 字段：id/key/name/cov(服务类别)/cost/upkeep/radius/capacity/size/pollution/h/accent/desc
//  - cov 与 COV_KEYS 对应；新增类别自动进入覆盖场与公用事业面板
//  - 同级或跨级的叠加规则见 City._rebuildCoverage（同类取 max / 容量相加 / 特殊叠算）
//  - icon 为左栏图标上的单字，color 用作图标底色
export const FAC_DEF = [
  null,
  // ---------- 基础公用事业 ----------
  {
    id: 1, key: 'POWER', name: '燃煤电厂', short: '煤电', cov: 'power', icon: '电', color: 0x6b7280,
    cost: 26000, upkeep: 420, radius: 30, capacity: 6000, size: 3, pollution: 85, h: 7, accent: 0x9aa0a8,
    desc: '便宜的大容量电源（半径 30 格，6000 kW）。每居民 0.35、每岗位 0.45 kW；容量不足会限电。污染大（约 13 格），务必远离住宅。',
  },
  {
    id: 9, key: 'CLEANPOWER', name: '风力发电场', short: '风电', cov: 'power', icon: '风', color: 0x3b82f6,
    cost: 30000, upkeep: 300, radius: 24, capacity: 3200, size: 2, pollution: 0, h: 12, accent: 0x60a5fa,
    desc: '清洁电源（半径 24 格，3200 kW）：零污染、维护低，但占地小、单座容量有限，覆盖范围也比煤电小。适合放在住宅上风向或城区边缘。',
  },
  {
    id: 2, key: 'WATER', name: '水厂', short: '水厂', cov: 'water', icon: '水', color: 0x2563eb,
    cost: 12000, upkeep: 180, radius: 30, capacity: 9000, size: 2, pollution: 0, h: 4.6, accent: 0x7fa8d6,
    desc: '大范围供水（半径 30 格），容量 9000（每人 1.0、每岗位 0.7）。水是住宅/商业升级到 2 级以上的前提。',
  },
  {
    id: 10, key: 'WATERTOWER', name: '水塔', short: '水塔', cov: 'water', icon: '塔', color: 0x0ea5e9,
    cost: 6000, upkeep: 70, radius: 14, capacity: 2200, size: 1, pollution: 0, h: 9, accent: 0x38bdf8,
    desc: '1 格小占地、便宜（$6,000）的局部供水（半径 14 格，2200）：适合给新建小区临时补水，或补覆盖盲区。',
  },
  {
    id: 3, key: 'TRASH', name: '垃圾处理厂', short: '垃圾', cov: 'trash', icon: '垃', color: 0x78716c,
    cost: 11000, upkeep: 150, radius: 26, capacity: 9000, size: 2, pollution: 30, h: 4.0, accent: 0x9aa0a8,
    desc: '处理生活垃圾与工业废料（半径 26 格），容量 9000。轻微污染；覆盖不足会降低满意度与地价。',
  },
  {
    id: 11, key: 'RECYCLE', name: '回收中心', short: '回收', cov: 'trash', icon: '回', color: 0x16a34a,
    cost: 9000, upkeep: 170, radius: 18, capacity: 3600, size: 1, pollution: 4, h: 3.4, accent: 0x4ade80,
    desc: '1 格小占地、几乎无污染的回收站（半径 18 格，处理量 3600）：可补城区垃圾覆盖盲区，或给居民区旁边加一点“环保分”。',
  },
  // ---------- 医疗 / 治安 / 消防 ----------
  {
    id: 4, key: 'HEALTH', name: '社区诊所', short: '诊所', cov: 'health', icon: '医', color: 0xdc2626,
    cost: 14000, upkeep: 240, radius: 22, capacity: 12000, size: 2, pollution: 0, h: 5.2, accent: 0xc0392b,
    desc: '医疗覆盖（半径 22 格）：提升幸福度与地价。服务容量按人口计算，超负荷时覆盖效果按比例下降。',
  },
  {
    id: 12, key: 'HOSPITAL', name: '综合医院', short: '医院', cov: 'health', icon: '院', color: 0xb91c1c,
    cost: 34000, upkeep: 520, radius: 28, capacity: 30000, size: 3, pollution: 0, h: 10, accent: 0xef4444,
    desc: '大型医疗设施（半径 28 格，容量 30,000）：覆盖广、容量大，适合中大型城市作为医疗主力；造价与维护都较高。',
  },
  {
    id: 5, key: 'POLICE', name: '警察局', short: '警察', cov: 'police', icon: '警', color: 0x1d4ed8,
    cost: 13000, upkeep: 220, radius: 22, capacity: 12000, size: 2, pollution: 0, h: 5.6, accent: 0x2c5aa0,
    desc: '治安覆盖（半径 22 格）：提升幸福度与地价，是住宅/商业升级到 4 级的条件之一。',
  },
  {
    id: 13, key: 'POLICE_HQ', name: '公安分局', short: '分局', cov: 'police', icon: '局', color: 0x1e3a8a,
    cost: 26000, upkeep: 400, radius: 30, capacity: 26000, size: 3, pollution: 0, h: 8, accent: 0x3b82f6,
    desc: '大范围治安中心（半径 30 格，容量 26,000）：覆盖与容量约为警察局的两倍，适合片区中心或商业核心。',
  },
  {
    id: 6, key: 'FIRE', name: '消防站', short: '消防', cov: 'fire', icon: '消', color: 0xb91c1c,
    cost: 11000, upkeep: 180, radius: 20, capacity: 0, size: 2, pollution: 0, h: 4.8, accent: 0xc0392b,
    desc: '消防覆盖（半径 20 格）：提升安全感和地价，覆盖不足会拉低区域吸引力。',
  },
  {
    id: 14, key: 'FIRE_STATION', name: '特勤消防站', short: '特勤', cov: 'fire', icon: '勤', color: 0x7f1d1d,
    cost: 22000, upkeep: 340, radius: 30, capacity: 0, size: 3, pollution: 0, h: 6.5, accent: 0xf97316,
    desc: '特勤消防站（半径 30 格）：覆盖比普通消防站大一半，适合为大片城区与工业区提供消防保障。',
  },
  // ---------- 教育 ----------
  {
    id: 7, key: 'SCHOOL', name: '小学', short: '小学', cov: 'school', icon: '小', color: 0x4d7c0f,
    cost: 15000, upkeep: 260, radius: 24, capacity: 9000, size: 2, pollution: 0, h: 4.2, accent: 0x84cc16,
    desc: '基础教育覆盖（半径 24 格）：地价与满意度提升明显，是住宅/商业升到 3~4 级的关键条件。容量按人口计算。',
  },
  {
    id: 15, key: 'HIGH', name: '中学', short: '中学', cov: 'school', icon: '中', color: 0x3f6212,
    cost: 24000, upkeep: 380, radius: 28, capacity: 16000, size: 3, pollution: 0, h: 7, accent: 0xa3e635,
    desc: '中学（半径 28 格，容量 16,000）：更大范围的教育覆盖，可与小学叠加容量，支撑高密度城区。',
  },
  {
    id: 16, key: 'UNIVERSITY', name: '大学', short: '大学', cov: 'edu', icon: '大', color: 0x7c3aed,
    cost: 52000, upkeep: 720, radius: 34, capacity: 20000, size: 4, pollution: 0, h: 14, accent: 0xa78bfa,
    desc: '高等教育（半径 34 格）：显著提升周边地价与居民素质（劳动力参与率、岗位效率与升级吸引力），并大幅提升幸福度。适合放在城市中轴或新区核心。',
  },
  // ---------- 休闲 / 生态 ----------
  {
    id: 17, key: 'SPORTS', name: '体育馆', short: '体育', cov: 'leisure', icon: '体', color: 0xea580c,
    cost: 20000, upkeep: 280, radius: 22, capacity: 0, size: 3, pollution: 0, h: 5.4, accent: 0xf97316,
    desc: '休闲体育设施（半径 22 格）：提升幸福度、地价与住宅吸引力，可与公园/图书馆叠加。',
  },
  {
    id: 18, key: 'LIBRARY', name: '图书馆', short: '图书', cov: 'leisure', icon: '书', color: 0x854d0e,
    cost: 8000, upkeep: 120, radius: 16, capacity: 0, size: 1, pollution: 0, h: 3.6, accent: 0xeab308,
    desc: '1 格小占地、低维护（$8,000）：提升周边地价、幸福度与一点教育氛围（与公园叠加）。',
  },
  {
    id: 8, key: 'PARK', name: '公园', short: '公园', cov: 'park', icon: '园', color: 0x16a34a,
    cost: 4000, upkeep: 60, radius: 10, capacity: 0, size: 1, pollution: 0, h: 1.2, accent: 0x5a9e57,
    desc: '1 格小地块、低维护：显著提升周边地价、住宅吸引力与幸福度（半径 10 格）。',
  },
  {
    id: 19, key: 'PARK_LARGE', name: '中央公园', short: '央园', cov: 'park', icon: '央', color: 0x15803d,
    cost: 18000, upkeep: 260, radius: 24, capacity: 0, size: 3, pollution: 0, h: 1.6, accent: 0x22c55e,
    desc: '大型城市公园（半径 24 格）：覆盖广、园林体量大，是提升整片城区地价与幸福度的“绿心”。',
  },
  {
    id: 20, key: 'TREATMENT', name: '污水处理厂', short: '污水', cov: 'clean', icon: '净', color: 0x0f766e,
    cost: 30000, upkeep: 480, radius: 36, capacity: 0, size: 3, pollution: 10, h: 5.2, accent: 0x2dd4bf,
    desc: '环保设施（半径 36 格）：净化覆盖范围内的工业污染并提升地价与幸福度（“生态修复”类服务）。适合工业区与河岸附近。',
  },
];

export const FAC_BY_KEY = {};
for (const f of FAC_DEF) if (f) FAC_BY_KEY[f.key] = f;

// 需要在 sim 里做覆盖场计算的服务类型
export const COV_KEYS = ['power', 'water', 'trash', 'health', 'police', 'fire', 'school', 'park', 'leisure', 'edu', 'clean'];
export const COV_NAME = {
  power: '电力', water: '供水', trash: '垃圾处理', health: '医疗', police: '治安', fire: '消防',
  school: '教育', park: '公园', leisure: '休闲', edu: '高教', clean: '环保',
};
export const COV_ICON = {
  power: '电', water: '水', trash: '垃', health: '医', police: '警', fire: '消',
  school: '教', park: '园', leisure: '休', edu: '高', clean: '净',
};

// 覆盖强度叠加规则：max（取最强） / sum（容量门槛类设施可叠加）
export const FAC_CAP_KEYS = ['power', 'water', 'trash', 'school', 'health', 'police'];

'''
s=s[:start]+new+s[end:]
io.open(p,'w',encoding='utf-8').write(s)
print('constants ok')
