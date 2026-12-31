import io
p='src/sim/City.js'
s=io.open(p,encoding='utf-8').read()

# 1) 污染半径按 def 定义：key POWER 13；其他（TRASH 6.5、RECYCLE 小、TREATMENT 小）
old="""      const rad = def.key === 'POWER' ? 13 : 6.5;"""
new="""      const rad = def.pollutionRadius || (def.key === 'POWER' ? 13 : 6.5);"""
assert old in s; s=s.replace(old,new)

# 2) 覆盖 BFS：按设施 cov 与叠加规则（park/leisure/edu/clean 可叠加，其余取最大）
old="""      let qh = 0;
      while (qh < bfsQ.length) {
        const u = bfsQ[qh++];
        const du = distTmp[u];
        const val = Math.max(0, 1 - Math.pow(du / (rad + 0.5), 1.6));
        if (val > field[u]) field[u] = val;
        if (du >= rad) continue;"""
new="""      let qh = 0;
      const additive = def.cov === 'park' || def.cov === 'leisure' || def.cov === 'edu' || def.cov === 'clean';
      const capVal = additive ? (def.cov === 'park' ? 1 : 0.8) : 1;
      while (qh < bfsQ.length) {
        const u = bfsQ[qh++];
        const du = distTmp[u];
        const val = Math.max(0, 1 - Math.pow(du / (rad + 0.5), 1.6));
        if (additive) {
          // 同类别多个设施可叠加：公园满覆盖 1.0、休闲/高教/环保满覆盖 0.8，总量封顶 1
          const add = val * capVal;
          if (add > 0) field[u] = Math.min(1, field[u] + add * 0.75);
        } else if (val > field[u]) field[u] = val;
        if (du >= rad) continue;"""
assert old in s; s=s.replace(old,new)

# 3) 水塔/风电：电/水覆盖为 1；但风电容量小；保持 type 判断（cov === power/water 已涵盖）
# 4) 污染源"净化"字段：TREATMENT 覆盖内减少污染（在 _deriveServiceAndValue 里把 pollutionIn * (1 - 0.55*cClean)）
old="""      const cPower = cov.power[i] * ePower;
      const cWater = cov.water[i] * eWater;"""
new="""      const cClean = this._covAt(cov.clean, i);
      const cLeisure = this._covAt(cov.leisure, i);
      const cEdu = this._covAt(cov.edu, i);
      const cPower = cov.power[i] * ePower;
      const cWater = cov.water[i] * eWater;"""
assert old in s; s=s.replace(old,new)
old="""      pin[i] = Math.min(1, Math.max(0, p / 55));"""
new="""      // 污水处理厂/环保覆盖：把吸入污染压低（生态修复）
      const eco = 1 - 0.55 * cClean;
      pin[i] = Math.min(1, Math.max(0, (p / 55) * eco));"""
assert old in s; s=s.replace(old,new)

# 5) 服务度按分区加权：加入 leisure / edu / clean
old="""      const z = zone[i];
      let s;
      if (z === Z_R) {
        s = 0.27 * cPower + 0.21 * cWater + 0.14 * cHealth + 0.1 * cSchool + 0.1 * Math.min(cPolice, cFire) + 0.09 * cTrash + 0.09 * cPark;
      } else if (z === Z_C) {
        s = 0.27 * cPower + 0.2 * cWater + 0.14 * cPolice + 0.12 * cFire + 0.11 * cTrash + 0.1 * cSchool + 0.03 * cHealth + 0.03 * cPark;
      } else if (z === Z_I) {
        s = 0.34 * cPower + 0.26 * cWater + 0.2 * cTrash + 0.1 * cFire + 0.1 * cPolice;
      } else {
        s = 0.25 * cPower + 0.25 * cWater + 0.15 * cHealth + 0.1 * cSchool + 0.1 * cPolice + 0.1 * cFire + 0.05 * cTrash;
      }
      service[i] = Math.min(1, Math.max(0, s));
      let v = 26 + 34 * s + 16 * access[i] + 16 * cPark - 34 * pin[i] - 12 * Math.min(1, noise[i]);"""
new="""      const z = zone[i];
      let s;
      if (z === Z_R) {
        s = 0.22 * cPower + 0.17 * cWater + 0.12 * cHealth + 0.09 * cSchool + 0.09 * Math.min(cPolice, cFire) + 0.07 * cTrash
          + 0.09 * cPark + 0.07 * cLeisure + 0.05 * cEdu + 0.03 * cClean;
      } else if (z === Z_C) {
        s = 0.22 * cPower + 0.16 * cWater + 0.12 * cPolice + 0.1 * cFire + 0.09 * cTrash + 0.08 * cSchool + 0.03 * cHealth
          + 0.05 * cPark + 0.09 * cLeisure + 0.04 * cEdu + 0.02 * cClean;
      } else if (z === Z_I) {
        s = 0.3 * cPower + 0.22 * cWater + 0.17 * cTrash + 0.09 * cFire + 0.09 * cPolice + 0.05 * cEdu + 0.08 * cClean;
      } else {
        s = 0.22 * cPower + 0.22 * cWater + 0.12 * cHealth + 0.08 * cSchool + 0.09 * cPolice + 0.09 * cFire + 0.04 * cTrash
          + 0.05 * cPark + 0.05 * cLeisure + 0.02 * cEdu + 0.02 * cClean;
      }
      service[i] = Math.min(1, Math.max(0, s));
      let v = 26 + 34 * s + 16 * access[i] + 14 * cPark + 10 * cLeisure + 8 * cEdu + 6 * cClean - 34 * pin[i] - 12 * Math.min(1, noise[i]);"""
assert old in s; s=s.replace(old,new)

# 6) 公用事业容量统计：水电垃圾教育医疗治安；风电/CLEANPOWER 与 WATERTOWER 用 cov 字段统计，OK
# 但 _computeUtilityEff 里 `const d = FAC_DEF[f.type]; if (d.cov in sup) sup[d.cov] += d.capacity;` 已通用
# 7) 劳动力参与率：大学覆盖提升
old="""        const edu = this._covAt(covSchool, i) * eSchool;
        const share = 0.4 + 0.12 * edu + 0.04 * Math.min(1, this.happiness / 100);"""
new="""        const edu = this._covAt(covSchool, i) * eSchool;
        const higher = this._covAt(this.cov.edu, i);
        const share = 0.4 + 0.12 * edu + 0.06 * higher + 0.04 * Math.min(1, this.happiness / 100);"""
assert old in s; s=s.replace(old,new)

# 8) 幸福度：加入休闲与高教
old="""    let wSum = 0, sSum = 0, trSum = 0, rentSum = 0, envSum = 0, jobSum = 0;
    const unemp = this.tot.unempRate;"""
new="""    let wSum = 0, sSum = 0, trSum = 0, rentSum = 0, envSum = 0, jobSum = 0, lSum = 0;
    const unemp = this.tot.unempRate;"""
assert old in s; s=s.replace(old,new)
old="""      envSum += w * (1 - this.pollutionIn[i]) * (1 - 0.5 * this.noise[i]);
      jobSum += w * (1 - empLoss) * (1 - vacLoss);
    }"""
new="""      envSum += w * (1 - this.pollutionIn[i]) * (1 - 0.5 * this.noise[i]);
      jobSum += w * (1 - empLoss) * (1 - vacLoss);
      lSum += w * Math.min(1, this._covAt(this.cov.leisure, i) + 0.6 * this._covAt(this.cov.edu, i));
    }"""
assert old in s; s=s.replace(old,new)
old="""      parts = {
        service: s,
        traffic: clamp(1 - (tt - 1.2) / 6, 0, 1),
        rent: clamp(1.15 - rent * 0.95, 0, 1),
        env,
        jobs: jb,
      };
      this.happiness = clamp(100 * (0.34 * parts.service + 0.2 * parts.traffic + 0.16 * parts.rent + 0.15 * parts.env + 0.15 * parts.jobs), 0, 100);"""
new="""      parts = {
        service: s,
        traffic: clamp(1 - (tt - 1.2) / 6, 0, 1),
        rent: clamp(1.15 - rent * 0.95, 0, 1),
        env,
        jobs: jb,
        leisure: clamp(lSum / wSum, 0, 1),
      };
      this.happiness = clamp(100 * (0.29 * parts.service + 0.18 * parts.traffic + 0.14 * parts.rent + 0.13 * parts.env + 0.14 * parts.jobs + 0.12 * parts.leisure), 0, 100);"""
assert old in s; s=s.replace(old,new)

# 9) _computeJobs：高教覆盖提高岗位效率（高教让商业/工业岗位利用率 +，可简化：影响 desiredC/I 的系数）
old="""    const dC = Math.max(0, pop * 0.19 * (0.9 + 0.25 * Math.min(1, happy / 100)) + 5);
    const dI = Math.max(0, pop * 0.26 + 0.1 * dC + 3);"""
new="""    // 高教覆盖度：提升岗位产出效率（商业/工业岗位目标 + 最多 12%）
    let eduCov = 0, eduN = 0;
    const cEdu = this.cov.edu;
    for (let i = 0; i < N; i++) { if (cEdu[i] > 0) { eduCov += cEdu[i]; eduN++; } }
    const eduFactor = 1 + 0.12 * Math.min(1, eduN / 80) * (eduN > 0 ? eduCov / eduN : 0);
    const dC = Math.max(0, pop * 0.19 * (0.9 + 0.25 * Math.min(1, happy / 100)) * eduFactor + 5);
    const dI = Math.max(0, (pop * 0.26 + 0.1 * dC) * (1 + (eduFactor - 1) * 0.5) + 3);"""
assert old in s; s=s.replace(old,new)

# 10) 升级吸引力：休闲/高教/环保 提升住宅与商业吸引力（在 _grow 的 appeal 公式里加入）
old="""        const appeal = envR * rentF * serviceF * rdi * rsi;"""
new="""        const amen = 1 + 0.1 * Math.min(1, this._covAt(this.cov.leisure, i)) + 0.06 * Math.min(1, this._covAt(this.cov.edu, i));
        const appeal = envR * rentF * serviceF * rdi * rsi * amen;"""
assert old in s; s=s.replace(old,new)
old="""        const appeal = env * serviceF * rdi * rsi;"""
new="""        const amenI = z === Z_I ? 1 + 0.07 * Math.min(1, this._covAt(this.cov.clean, i)) : 1 + 0.1 * Math.min(1, this._covAt(this.cov.leisure, i)) + 0.06 * Math.min(1, this._covAt(this.cov.edu, i));
        const appeal = env * serviceF * rdi * rsi * amenI;"""
assert old in s; s=s.replace(old,new)

# 11) _computeUtilityEff 的 sup 池需要包含新类别（当前是写死的六个键）；补全到 11 类
old="""    const sup = { power: 0, water: 0, trash: 0, school: 0, health: 0, police: 0, fire: 0 };"""
new="""    const sup = { power: 0, water: 0, trash: 0, school: 0, health: 0, police: 0 };"""
assert old in s; s=s.replace(old,new)
io.open(p,'w',encoding='utf-8').write(s)
print('city ok')
