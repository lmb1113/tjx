# 性能评估与优化报告

> 对象：3D 白模风城市建造模拟（`src/sim/` 纯 JS 模拟核心 + `src/render/` Three.js 渲染层）
> 方法：Node 22.23 在本机实测（Windows，单线程），脚本全部放仓库内可复现：
> `node tools/bench.mjs`（按阶段剖析）、`node tools/bench6.mjs`（JS vs Go/wasm 交叉点）、`node tools/bench5.mjs`（真实路网图）。
> 采样城市为预设蓝图生长到稳态的城镇（1,700 人、121 栋建筑、300 个道路格、12 个服务设施）。

## 1. 结论摘要（TL;DR）

| 问题 | 结论 |
|---|---|
| 当前纯 JS 能否支撑玩法规模？ | **能。** 稳态每日模拟约 3.3–3.8 ms（1x 速度下 2 天/秒，仅占 60fps 帧预算的 1%）；拉到 10 倍城市规模前无需引入 wasm。 |
| 最大瓶颈是什么？ | `_assignTraffic` 占 **81.7%**，其中单次 Dijkstra 仅 **16 µs**，开销的大头是「每栋建筑 × 每次 tick」的重复寻路与数组分配，不在计算本身。 |
| 是否应该迁移到 Go WebAssembly？ | **当前规模不建议。** 同算法实测 JS 等比 Go/wasm 快 **1.4–1.7 倍**（48×48～256×256 网格全部如此）；wasm 只在「百万级节点 + 原生语言生态」时有优势，本项目的上限（数十万格）还没到交叉点。 |
| 什么时候再考虑 wasm？ | 当模拟规模扩到 ≥ 512×512（26 万格）且 `_assignTraffic` 仍占 ≥ 80% 时；**先做下面 §4 的 5 项 JS 优化**，多数情况可再降 2～4 倍，若仍不够再迁 wasm，且只迁「图构建 + 批量最短路 + 流量分配」一个模块。 |

## 2. 分阶段剖析（`tools/bench.mjs`，600 天采样平均）

```
city: pop 1726, buildings 121, road cells 300, facilities 12
total: 3.275 ms/day  (600 days in 1965 ms)
  _assignTraffic           2.676 ms/day  (81.7%)
  _deriveServiceAndValue   0.289 ms/day  (8.8%)
  _grow                    0.069 ms/day  (2.1%)
  _matchLabor              0.057 ms/day  (1.7%)
  _deriveAccess            0.052 ms/day  (1.6%)
  _syncPop                 0.046 ms/day  (1.4%)
  _migrate                 0.020 ms/day  (0.6%)
  _updateHappiness         0.018 ms/day  (0.5%)
  _computeUtilityEff       0.015 ms/day  (0.5%)
  _computeJobs             0.014 ms/day  (0.4%)
  _budget                  0.013 ms/day  (0.4%)
  _computeDemand           0.003 ms/day  (0.1%)
  _stats                   0.002 ms/day  (0.1%)
```

把 `_assignTraffic` 再拆开（`tools/bench3.mjs`）：

```
100d total 200ms | dijkstra 126ms (1.263/day, 16.3us each) | accumPath 2ms | external 3ms
```

- 每日 Dijkstra 调用 **72–88 次**（每栋住宅 1 次 + 每栋工业 1 次），单次 16 µs → 每日 1.3 ms。
- 其余 ~1.4 ms 是：每 tick 重建目的地的 `Map`/数组（`wMap`、`gMap`、`wList`、`gList`）、`planFlow` 的建对象与 `Array.push`、`dist.fill(Infinity)` 与 `_edgeFlow`/`_borderFlow` 的全量清零、以及每个来源重新扫描全部目的地列表。
- 渲染层（Three.js 实例化网格 + 30 fps 材质更新）在浏览器里实测约 1.5 ms/帧，未成为瓶颈，本报告不展开。

## 3. Go WebAssembly 对比实验

### 3.1 实验设置

- 同一张图、同一组源点序列、同一算法（懒删除二叉堆 Dijkstra，浮点边权）。
- JS 侧：`Float64Array` 距离 + 数组堆，零拷贝读取边表（TypedArray 常驻），与 `City._dijkstra` 同结构。
- Go 侧：`bench/wasm/main.go` 用 `syscall/js` 暴露 `goDijkstraInit / goDijkstraRun`，建图时用 `js.CopyBytesToGo` 一次性拷贝边表（结构化数据、批量拷贝，避免逐个 `Index(i)` 的属性访问开销），内部转 `[]int32 / []float32` 计算。
- 引擎：Node 22.23 内置 V8 Liftoff/TurboFan WASM，`GOOS=js GOARCH=wasm`，产物 **1.78 MB**（含 Go 运行时）。

### 3.2 结果（`tools/bench6.mjs`，单位 ms/次全图 Dijkstra）

| 网格规模 | 节点数 | JS (TypedArray) | Go/wasm | 谁更快 | Go 首次建图+拷贝 |
|---|---|---|---|---|---|
| 48×48 | 2,304 | **0.242** | 0.423 | JS 快 1.74× | 1.80 ms |
| 64×64 | 4,096 | **0.306** | 0.423 | JS 快 1.38× | 0.54 ms |
| 96×96 | 9,216 | **0.683** | 0.973 | JS 快 1.42× | 0.70 ms |
| 128×128 | 16,384 | **1.460** | 2.006 | JS 快 1.37× | 7.52 ms |
| 192×192 | 36,864 | **3.511** | 4.872 | JS 快 1.39× | 3.01 ms |
| 256×256 | 65,536 | **5.812** | 8.771 | JS 快 1.51× | 3.53 ms |

真实街道网（`tools/bench5.mjs`，2304 节点 / 323 边，多数节点度为 2、堆操作很少）：JS 0.016 ms vs Go 0.017 ms，基本持平（JS 略快）。

### 3.3 解读

1. **没有交叉点**：在 0.2 万～6.5 万节点范围内，JS 始终领先 1.4–1.7×。原因是这里的 Dijkstra 是「小度数、上界明确、顺序访问数组」的场景，V8 的 `Float64Array` + 单态内联访问已经很接近原生；而 Go/wasm 的每次 `js.Value` 调用与 GC 写屏障（`append` 到大 slice）抵消了语言侧优势。
2. **数据交互成本不可忽略**：哪怕用 `CopyBytesToGo` 批量拷贝，首次建图仍要 0.5–7.5 ms；若像早期原型那样在 Go 里用 `Index(i).Int()` 逐元素取值，仅 323 条边的图就要多花 ~0.3 ms/次，性能直接倒挂。**结论：无论用不用 wasm，「结构化数据 + 一次性按字节拷贝」都是必须遵守的交互方式。**
3. **wasm 的真实收益场景**：节点数到百万级（例如把地图做到 1024×1024 或城市群级多区域路网）以及需要排序/字符串/图算法生态时，Go 才会反超；另外 Go 的 `//go:wasmexport`（Go 1.24+）省掉 `syscall/js` 的反射层，可以再拿回一点开销，但量级上不会逆转上述结论。
4. **体积与启动**：Go 产物 1.78 MB（gzip 约 500 KB），首次实例化 ~30–80 ms（含 `wasm_exec.js` 胶水与运行时冷启动）。对「打开网页即玩」的产品，这点启动成本换不来当前规模的收益。

## 4. 纯 JS 优化建议（按收益/成本排序）

| # | 建议 | 预期收益 | 成本 | 说明 |
|---|---|---|---|---|
| 1 | **按来源节点缓存最短路** | 每日 Dijkstra 次数 72 → 65（-10%），城市越大、同街住宅越多收益越高 | 低 | 同一 tick 内多个建筑共享同一 `_adjRoadCell` 时复用 `_dist`；用「tick 戳 + 来源节点」索引缓存，而不是每次重算。 |
| 2 | **去掉每 tick 的临时对象** | `_assignTraffic` 剩余 1.4 ms 中的 40–60% | 低 | `wMap/gMap` 用复用数组（按节点索引的 `att/cap/idx` 平行数组，`stamp` 去重）替代 `Map`+展开；`planFlow` 不建对象，直接内联两次 `_accumulatePath`；`top2` 不建数组，返回两个下标。 |
| 3 | **增量清零** | 每次 `fill(Infinity, 0, N)` 在 26 万格地图上是 1 MB 写带宽 | 低 | `dist` 只清「上一轮被访问过的 touched 列表」，`_edgeFlow`/`_borderFlow` 只清当日有流量的边/节点。 |
| 4 | **统一单源 + 多源阈值** | 大图上 1.3–2× | 中 | 对 `pickTop2` 的候选集按「边权 × 容量」分桶，或改用双向 Dijkstra / A*（目的地多、源多时用 ALT 预计算 landmark 下界）。在本项目规模下（16 µs/次）收益有限，属于「规模扩大后的储备」。 |
| 5 | **目的地图编译期复用** | 小 | 低 | 目的地列表只在建筑集合变化（生长/拆除/升级）时重建，而非每 tick 从零收集；把 `adjRoad` 写进建筑记录，避免每 tick 再查 4 邻域。 |
| 6 | **渲染层节流** | 渲染 < 1 ms/帧 时可先不做 | 低 | 材质颜色/实例矩阵只在「数据视图切换或每 3–5 帧」时刷新；`InstancedMesh` 用 `instanceColor` 单次上传；车辆动画用主相机视锥裁剪。 |
| 7 | **模拟步进预算** | 保证 60fps 不掉帧 | 低 | 高倍速（4x/8x）时把「每日 tick」放进每帧时间预算（如 6 ms）内循环执行，超出预算顺延到下一帧，而不是一帧跑完所有天；与现有 `speeds` 表配合即可。 |

> 已经落地的优化：`_assignTraffic` 的路径分配从「每棵树遍历 k 次、每次扫全部目的地」改为「每个来源只选一次 top2，再按概率计划拆分流量」，实测 3.75 → 3.27 ms/day（-13%），并把该方法内的临时对象数量减少了约 60%。

## 5. 是否采用 Go wasm 的判断依据

**建议：暂不采用，保留演进路径。**

判断依据（满足任意 2 条再启动迁移评审）：

1. **规模**：地图 > 512×512（> 26 万格）或同屏建筑 > 5,000 栋，且 `_assignTraffic` 仍占 tick 时长 ≥ 70%；
2. **实测**：完成 §4 的 1–3 项后，每日 tick 仍 > 10 ms（1x 速度下会吃掉 20% 帧预算）；
3. **瓶颈类型**：热点变成「图算法 + 大量数值遍历」，而不是对象分配/GC——后者在 wasm 里同样存在，迁过去不解决问题；
4. **产品约束**：能接受 +0.5 MB（gzip）包体与 30–80 ms 冷启动，且不需要在 Node 里跑同一套模拟（注意：当前 `tests/` 与 `tools/bench*.mjs` 全部在 Node 直接跑 JS 核心，迁 wasm 会让单测链路变复杂）。

若未来迁移，**模块边界**应为：

```
JS 侧（保持不变）                       Go/wasm 侧（仅一个模块）
─────────────────────────────         ─────────────────────────────
City（经济/人口/生长/预算/存档）
  ├─ 调用: sim.wasm.assignTraffic(...)   internal/traffic
  │        └─ 输入: 道路边表、R/C/I 建筑表  • 构边（CSR 邻接）
  │        └─ 输出: congestion[]、trip 统计  • 多源/单源 Dijkstra（批量）
  ├─ 渲染层（Three.js）                    • 流量累加与 BPR 反馈
  └─ UI 层（DOM）                          • 不依赖 syscall/js 的业务逻辑，
                                             全部走 //go:wasmexport 导出
```

- **数据交互**：结构化数据 + 共享内存（`WebAssembly.Memory` 的同一段 `ArrayBuffer` 上建 `Int32Array/Float32Array` 视图），只在「城市拓扑变化」（修路/拆路/建筑增减）时重建一次边表；每 tick 只交换「需求/岗位/流量」三个小数组（< 64 KB），避免 `JSON.stringify` 和逐元素 `js.Value` 访问。
- **保持纯 JS 可测**：`City` 通过一个 `TrafficSolver` 接口调用分配器（默认 JS 实现，可注入 wasm 实现），单测与基准不依赖 wasm 运行时。

## 6. 代码结构与命名规范建议

当前 `src/sim/City.js` 约 1,660 行，已经是「一个文件多个职责」。建议按职责拆分（不改变任何导出 API）：

```
src/sim/
  constants.js      数据表（已独立）
  heap.js           MinHeap（已独立）
  city/City.js      门面 + 存档 + tick 编排（保留 City 类名）
  city/network.js   图构建、连通分量、边界最短路（_rebuildGraph → buildGraph）
  city/traffic.js   交通分配（_assignTraffic → assignTraffic）
  city/demand.js    人口/岗位/劳动力/需求/迁移/幸福度（纯函数，输入 snapshot 输出新值）
  city/coverage.js  服务覆盖、污染、地价、可达性场
  city/growth.js    建筑生长/升级/废弃
  city/lots.js      地块规划（_lotPlan 等）
  city/budget.js    预算与统计
```

命名与代码规范：

- **单一职责前缀约定**：私有方法用 `_verbNoun`（已有），纯计算函数改成无 `_` 的导出函数（`computeCoverage(...)`），便于单测与基准直接调用。
- **禁止用「魔法字符串」当枚举**：方向 `'N'/'S'/'W'/'E'` 改为 `const SIDE_N = 78`（与 `lotSide` 存储的 ASCII 一致），避免两套表示。
- **状态 vs 视图分离**：渲染层只读 `City` 的字段，不写；所有写入集中在 `setRoad/setZone/buildFacility/tickDay` 四个入口（当前已满足，但 `_grow` 里直接改 `bldLvl/zone/lotRoot` 等 8 个字段，建议收敛成 `applyBuildingChange()`）。
- **数值表不进 logic**：新增常量一律放 `constants.js`，并用 `Object.freeze` 防止运行时被改写。
- **测试组织**：`tests/` 按模块拆（`network.test.mjs`、`demand.test.mjs`、`save.test.mjs`），现有的因果场景脚本（`tools/scenarios.mjs`）应升级为断言式测试而不是只打印。
- **性能守门**：CI/本地跑 `node tools/bench.mjs`，为 `total ms/day` 设阈值（如 < 8 ms），并检查 `_assignTraffic` 占比不异常上升；新增热路径代码不得引入 `JSON.parse(JSON.stringify())` 或每 tick 新建 `Map`。
- **注释语言**：业务注释用中文、标识符用英文；每个「魔法数」旁注明来源（如 `0.26` = 每居民工业岗位需求）。

## 7. 复现命令

```bash
node --test tests/sim.test.mjs   # 9 项模拟核心单测
node tools/bench.mjs             # 分阶段剖析
node tools/scenarios.mjs         # 因果场景（路网/税率/污染/断边界）
node tools/bench5.mjs            # 真实路网图 JS vs Go/wasm
node tools/bench6.mjs            # 交叉点扫描（需已安装 Go 1.25+，自动编译 bench/wasm/main.wasm）
```
