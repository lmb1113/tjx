// 城市政策（参考《城市：天际线》的 Policies 系统）
//   纯数据 + 纯函数：不依赖 DOM / 渲染，可直接在 Node 里测。
//   政策是「全城级开关」：打开后每天按定义修改模拟参数（税率/需求/服务/通勤/污染…），
//   维护费按天计入预算；关闭后立刻恢复原状（不残留）。
//
//   设计原则：政策只改「系数 / 增量」，不改基础数据结构 —— 这样关掉就能完全回退，
//   存档只需要存一个 policies 位图（toJSON），不会污染既有存档字段。

/** 政策定义（order 决定面板里的展示顺序） */
export const POLICY_LIST = [
  {
    key: 'recycling', name: '垃圾分类回收', icon: '回', color: '#16a34a', cost: 600, upkeep: 60,
    group: '环境',
    desc: '强制分类与回收：垃圾产生量 −20%，可回收物带来少量收入（+2% 工商业税基）。',
    tip: '好处：垃圾清运压力明显下降；代价：每天维护费。',
  },
  {
    key: 'green', name: '绿色出行', icon: '绿', color: '#0ea5e9', cost: 500, upkeep: 50,
    group: '环境',
    desc: '补贴公交与慢行：公共交通分担率 +20%（相对），主干道拥堵带来的通勤时间惩罚 −15%。',
    tip: '适合已经有公交/地铁的城市；没有公交时几乎无效。',
  },
  {
    key: 'smoke', name: '禁烟令', icon: '禁', color: '#e8590c', cost: 300, upkeep: 20,
    group: '健康',
    desc: '室内公共场所全面禁烟：整体幸福度 +2，但酒吧/娱乐类商业需求 −5%。',
    tip: '便宜的“幸福度小补丁”，代价很小。',
  },
  {
    key: 'healthcare', name: '免费医疗', icon: '医', color: '#e03131', cost: 800, upkeep: 120,
    group: '健康',
    desc: '医疗全部免费：医疗覆盖效果 +15%，幸福度 +3；代价是医疗设施维护费 +25%。',
    tip: '人口多、医疗覆盖广时收益最大。',
  },
  {
    key: 'education', name: '教育普及', icon: '教', color: '#65a30d', cost: 700, upkeep: 110,
    group: '发展',
    desc: '义务教育与助学：教育覆盖效果 +20%，劳动力参与率 +2%，但高教岗位效率加成 +3%。',
    tip: '长期提升劳动力质量与就业率。',
  },
  {
    key: 'nightlife', name: '夜间经济', icon: '夜', color: '#8b5cf6', cost: 400, upkeep: 40,
    group: '发展',
    desc: '放宽夜间营业：商业需求 +8，夜间噪音 +10%；工业区附近不建议开。',
    tip: '刺激商业需求，但会略微增加噪声投诉。',
  },
  {
    key: 'tourism', name: '旅游推广', icon: '游', color: '#f59f00', cost: 900, upkeep: 90,
    group: '发展',
    desc: '城市营销与旅游推广：地价与商业吸引力提升（地价 +4），机场/港口带来的外部岗位 +15%。',
    tip: '有公园/地标/枢纽时收益更明显。',
  },
  {
    key: 'bigbusiness', name: '大企业优惠', icon: '企', color: '#0f766e', cost: 600, upkeep: 70,
    group: '财政',
    desc: '对大型企业减税让利：工业需求 +6、商业需求 +3，但工商业税收 −6%（税基略降）。',
    tip: '用少量税收换增长。',
  },
  {
    key: 'toll', name: '道路收费', icon: '收', color: '#64748b', cost: 200, upkeep: 10,
    group: '财政',
    desc: '快速路/高速设收费站：每天带来少量收入（按高速格数计），但通勤时间 +6%。',
    tip: '地广人稀时收益稳定。',
  },
  {
    key: 'powerSave', name: '节约用电', icon: '电', color: '#f0b429', cost: 300, upkeep: 15,
    group: '环境',
    desc: '公共照明与设备节电：电力需求 −10%，但幸福度 −1。',
    tip: '电不够用又没钱建电厂时的应急手段。',
  },
];

/** key → 定义 */
export const POLICY_BY_KEY = {};
for (const p of POLICY_LIST) POLICY_BY_KEY[p.key] = p;

/** 默认全部关闭 */
export function defaultPolicies() {
  const o = {};
  for (const p of POLICY_LIST) o[p.key] = false;
  return o;
}

/** 规范化（补齐缺省 key、强制布尔）——读档/外部输入用，避免脏数据 */
export function normalizePolicies(src) {
  const out = defaultPolicies();
  if (!src || typeof src !== 'object') return out;
  for (const p of POLICY_LIST) if (p.key in src) out[p.key] = !!src[p.key];
  return out;
}

/**
 * 计算全部政策的合计效果（纯函数）。
 * 返回一个「系数包」，供 City 各处以乘法/加法叠加：
 *   { upkeep, taxMulC, taxMulI, trashGen, powerDem, happy, demand: {R,C,I}, service: {...},
 *     commute, transitShare, eduEff, healthEff, landBonus, nightNoise, tollIncome, ... }
 */
export function policyEffects(pol) {
  const on = (k) => !!(pol && pol[k]);
  const fx = {
    upkeep: 0,            // 每天额外维护费（$）
    happy: 0,             // 幸福度直接增减
    demandR: 0, demandC: 0, demandI: 0,
    trashGen: 1,          // 垃圾产生倍率
    powerDem: 1,          // 电力需求倍率
    commute: 1,           // 通勤时间倍率
    transitShare: 1,      // 公交分担率倍率
    eduEff: 1,            // 教育覆盖效果倍率
    healthEff: 1,         // 医疗覆盖效果倍率
    noise: 1,             // 噪声倍率
    landBonus: 0,         // 地价加成（点）
    taxMulC: 1, taxMulI: 1,
    tollPerCell: 0,       // 每格高速每天收入
    hubBonus: 1,          // 机场/港口外部岗位倍率
    laborShare: 0,        // 劳动力参与率加成（绝对值，如 0.02）
  };
  let any = false;
  for (const p of POLICY_LIST) {
    if (!on(p.key)) continue;
    any = true;
    fx.upkeep += p.upkeep;
    switch (p.key) {
      case 'recycling': fx.trashGen *= 0.8; fx.taxMulC *= 1.02; fx.taxMulI *= 1.02; break;
      case 'green': fx.transitShare *= 1.2; fx.commute *= 0.85; break;
      case 'smoke': fx.happy += 2; fx.demandC -= 5; break;
      case 'healthcare': fx.healthEff *= 1.15; fx.happy += 3; break;
      case 'education': fx.eduEff *= 1.2; fx.laborShare += 0.02; break;
      case 'nightlife': fx.demandC += 8; fx.noise *= 1.1; break;
      case 'tourism': fx.landBonus += 4; fx.hubBonus *= 1.15; break;
      case 'bigbusiness': fx.demandI += 6; fx.demandC += 3; fx.taxMulC *= 0.94; fx.taxMulI *= 0.94; break;
      case 'toll': fx.commute *= 1.06; fx.tollPerCell = 1.2; break;
      case 'powerSave': fx.powerDem *= 0.9; fx.happy -= 1; break;
    }
  }
  fx.any = any;
  return fx;
}

/** 某条政策是否可以开启 / 关闭（校验回调由 City 提供，纯函数保持简单） */
export function canTogglePolicy(city, key, next) {
  const p = POLICY_BY_KEY[key];
  if (!p) return { ok: false, reason: '未知政策' };
  const cur = !!(city.policies && city.policies[key]);
  if (cur === !!next) return { ok: false, reason: next ? '已经开启' : '本来就未开启' };
  if (next && !city.freeMode && city.money < p.cost) {
    return { ok: false, reason: `资金不足（开启需要 $${p.cost.toLocaleString('en-US')}）` };
  }
  return { ok: true };
}

/** 当前政策的文字摘要（面板底部/提示用）：返回 [{ key, name, on, cost, upkeep }] */
export function policySummary(city) {
  const pol = (city && city.policies) || {};
  return POLICY_LIST.map((p) => ({ key: p.key, name: p.name, on: !!pol[p.key], cost: p.cost, upkeep: p.upkeep }));
}
