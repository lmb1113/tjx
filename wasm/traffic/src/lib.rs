// 交通分配核心（Rust，no_std，零依赖，指针式线性内存接口）
//
// 设计：
//   - 所有大数组（CSR 邻接表、边表、单行方向、Dijkstra 工作区、流量输出）都放在 wasm 线性内存里，
//     JS 侧用同一块 WebAssembly.Memory 的 TypedArray 视图直接读写（零拷贝）。
//   - JS 在「路网拓扑变化」（修路/拆路/单行/红绿灯/车道）时调用 resetHeap() + 重新布局 + setGraph()；
//     每 tick 只写小数组（目的地/源点）与调用 assign()。
//   - 分组（group）：同一组源点共享一次 Dijkstra 结果（大城按街区聚合：mode=0 组首跑 Dijkstra 并选 top2，
//     mode=1 组员复用组首的 dist/reach/top2）——这是让百万人口大城每天只跑 ~100 次 Dijkstra 的关键。
//   - 导出：
//       resetHeap()                       重置堆指针（重新布局前调用）
//       alloc(size) -> ptr                线性内存分配（自动 memory.grow）
//       setGraph(...)                     登记图数组指针与工作区
//       dijkstra(src, curStamp) -> settled  单源 Dijkstra（写共享区 dist/stamp/pred）
//       assign(ctl)                       批量交通分配（见 ctl 布局）
//       route(src, dst, outPath, maxLen)  单次最短路 + 回溯路径（OD 车辆路径用；返回路径格数，0=不可达）
//       statsPtr()                        最近一次 assign 的汇总
#![no_std]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_: &PanicInfo) -> ! {
    loop {}
}

pub const BPR_K: f32 = 0.6;
pub const MAX_MIN: f32 = 14.0;
pub const MAX_UTIL: f32 = 3.0;
pub const TAU: f32 = 2.6;
pub const NODE_LIMIT: i32 = 65536;
const GRID: i32 = 256;

extern "C" {
    static __heap_base: u8;
}

static mut HEAP_BASE: usize = 0;
static mut HEAP_CUR: usize = 0;

#[no_mangle]
pub extern "C" fn resetHeap() {
    unsafe {
        if HEAP_BASE == 0 {
            HEAP_BASE = (&__heap_base as *const u8 as usize + 15) & !15;
        }
        HEAP_CUR = HEAP_BASE;
    }
}

#[no_mangle]
pub extern "C" fn alloc(size: u32) -> u32 {
    unsafe {
        if HEAP_BASE == 0 {
            HEAP_BASE = (&__heap_base as *const u8 as usize + 15) & !15;
            HEAP_CUR = HEAP_BASE;
        }
        let p = (HEAP_CUR + 15) & !15;
        let need = (p + size as usize + 15) & !15;
        let cur_pages = core::arch::wasm32::memory_size(0) * 65536;
        if need > cur_pages {
            let extra = (need - cur_pages + 65535) / 65536;
            if core::arch::wasm32::memory_grow(0, extra) == usize::MAX {
                return 0;
            }
        }
        HEAP_CUR = need;
        p as u32
    }
}

#[inline]
fn round_i(x: f32) -> i32 {
    if x >= 0.0 { (x + 0.5) as i32 } else { (x - 0.5) as i32 }
}

#[inline(always)]
unsafe fn can_travel(u: usize, v: usize, road_dir: *const u8) -> bool {
    if u >= NODE_LIMIT as usize || v >= NODE_LIMIT as usize {
        return true;
    }
    let d = *road_dir.add(u);
    if d == 0 {
        return true;
    }
    let dir: u8 = if v == u + 1 {
        2
    } else if v == u + 256 {
        4
    } else if v + 1 == u {
        8
    } else if v + 256 == u {
        1
    } else {
        0
    };
    dir == 0 || dir == d
}

// ---------------------------------------------------------------------------
// 图与工作区（指针常驻）
// ---------------------------------------------------------------------------
static mut NODES: usize = 0;
static mut EC: usize = 0;
static mut P_OFF: *const i32 = core::ptr::null();
static mut P_ADJN: *const i32 = core::ptr::null();
static mut P_ADJE: *const i32 = core::ptr::null();
static mut P_ETIME: *const f32 = core::ptr::null();
static mut P_ECAP: *const f32 = core::ptr::null();
static mut P_EA: *const i32 = core::ptr::null();
static mut P_EB: *const i32 = core::ptr::null();
static mut P_DIR: *const u8 = core::ptr::null();
static mut P_FLOW: *mut f32 = core::ptr::null_mut();
static mut P_DIST: *mut f32 = core::ptr::null_mut();
static mut P_STAMP: *mut i32 = core::ptr::null_mut();
static mut P_PE: *mut i32 = core::ptr::null_mut();
static mut P_PN: *mut i32 = core::ptr::null_mut();
static mut P_HK: *mut f32 = core::ptr::null_mut();
static mut P_HV: *mut i32 = core::ptr::null_mut();
static mut P_NEXT: *const i32 = core::ptr::null();
static mut P_DISTB: *const f32 = core::ptr::null();
static mut GRAPH_READY: bool = false;
static mut STAMP_ID: i32 = 0;

#[allow(clippy::too_many_arguments)]
#[no_mangle]
pub unsafe extern "C" fn setGraph(
    nodes: i32,
    e_count: i32,
    off: *const i32,
    adj_n: *const i32,
    adj_e: *const i32,
    e_time: *const f32,
    e_cap: *const f32,
    e_a: *const i32,
    e_b: *const i32,
    road_dir: *const u8,
    edge_flow: *mut f32,
    dist: *mut f32,
    stamp: *mut i32,
    pred_edge: *mut i32,
    pred_node: *mut i32,
    heap_k: *mut f32,
    heap_v: *mut i32,
    next_edge: *const i32,
    dist_border: *const f32,
) {
    NODES = nodes as usize;
    EC = e_count as usize;
    P_OFF = off;
    P_ADJN = adj_n;
    P_ADJE = adj_e;
    P_ETIME = e_time;
    P_ECAP = e_cap;
    P_EA = e_a;
    P_EB = e_b;
    P_DIR = road_dir;
    P_FLOW = edge_flow;
    P_DIST = dist;
    P_STAMP = stamp;
    P_PE = pred_edge;
    P_PN = pred_node;
    P_HK = heap_k;
    P_HV = heap_v;
    P_NEXT = next_edge;
    P_DISTB = dist_border;
    GRAPH_READY = true;
}

#[inline(always)]
unsafe fn pop_heap(hk: *mut f32, hv: *mut i32, hn: &mut usize) -> (f32, i32) {
    let top_key = *hk.add(0);
    let top = *hv.add(0);
    *hn -= 1;
    let n = *hn;
    if n > 0 {
        let lk = *hk.add(n);
        let lv = *hv.add(n);
        let mut i: usize = 0;
        loop {
            let c = 2 * i + 1;
            if c >= n {
                break;
            }
            let mut cc = c;
            if c + 1 < n && *hk.add(c + 1) < *hk.add(cc) {
                cc = c + 1;
            }
            if *hk.add(cc) >= lk {
                break;
            }
            *hk.add(i) = *hk.add(cc);
            *hv.add(i) = *hv.add(cc);
            i = cc;
        }
        *hk.add(i) = lk;
        *hv.add(i) = lv;
    }
    (top_key, top)
}

#[inline(always)]
unsafe fn push_heap(hk: *mut f32, hv: *mut i32, hn: &mut usize, key: f32, val: i32) {
    let mut j = *hn;
    *hn = j + 1;
    while j > 0 {
        let par = (j - 1) >> 1;
        if *hk.add(par) <= key {
            break;
        }
        *hk.add(j) = *hk.add(par);
        *hv.add(j) = *hv.add(par);
        j = par;
    }
    *hk.add(j) = key;
    *hv.add(j) = val;
}

#[inline(always)]
unsafe fn edge_cost(ei: usize) -> f32 {
    let c = *P_FLOW.add(ei) / *P_ECAP.add(ei);
    let c2 = c * c;
    *P_ETIME.add(ei) * (1.0 + BPR_K * c2 * c2)
}

/// 单源 Dijkstra：dist（未可达 = f32::MAX）、stamp（= cur）、pred_edge / pred_node。返回 settled 数。
#[no_mangle]
pub unsafe extern "C" fn dijkstra(src: i32, cur_stamp: i32) -> i32 {
    if !GRAPH_READY {
        return 0;
    }
    // 只用 stamp 判定有效（cur_stamp 单调递增、永不复用）→ 无需整表清零
    *P_DIST.add(src as usize) = 0.0;
    *P_STAMP.add(src as usize) = cur_stamp;
    *P_PE.add(src as usize) = -1;
    *P_PN.add(src as usize) = -1;
    *P_HK.add(0) = 0.0;
    *P_HV.add(0) = src;
    let mut hn: usize = 1;
    let mut settled = 0i32;
    while hn > 0 {
        let (top_key, top) = pop_heap(P_HK, P_HV, &mut hn);
        let u = top as usize;
        if top_key > *P_DIST.add(u) {
            continue;
        }
        if top_key > MAX_MIN {
            break;
        }
        settled += 1;
        let s = *P_OFF.add(u) as usize;
        let e = *P_OFF.add(u + 1) as usize;
        for p in s..e {
            let v = *P_ADJN.add(p) as usize;
            if !can_travel(u, v, P_DIR) {
                continue;
            }
            let ei = *P_ADJE.add(p) as usize;
            let nd = top_key + edge_cost(ei);
            let fresh = *P_STAMP.add(v) != cur_stamp;
            if (fresh || nd < *P_DIST.add(v)) && nd <= MAX_MIN {
                *P_DIST.add(v) = nd;
                *P_STAMP.add(v) = cur_stamp;
                *P_PE.add(v) = ei as i32;
                *P_PN.add(v) = u as i32;
                push_heap(P_HK, P_HV, &mut hn, nd, v as i32);
            }
        }
    }
    settled
}

/// 查询：单次可达 + 选 top2 目的地（写入 out_d1/out_d2/out_t1/out_t2）。返回 reach 容量。
#[allow(clippy::too_many_arguments)]
unsafe fn pick_top2(
    w_n: usize,
    w_nodes: *const i32,
    w_att: *const f32,
    w_cap: *const f32,
    cur_stamp: i32,
) -> (f32, i32, i32, f32, f32) {
    let mut reach = 0.0f32;
    let mut b1 = -1i32;
    let mut b2 = -1i32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    for j in 0..w_n {
        let dn = *w_nodes.add(j) as usize;
        if *P_STAMP.add(dn) != cur_stamp {
            continue;
        }
        reach += *w_cap.add(j);
        let t = *P_DIST.add(dn);
        let util = if t > 0.01 {
            let u = TAU / t;
            if u > MAX_UTIL { MAX_UTIL } else { u }
        } else {
            1.0
        };
        let score = *w_att.add(j) * util;
        if score > s1 {
            b2 = b1;
            s2 = s1;
            b1 = j as i32;
            s1 = score;
        } else if score > s2 {
            b2 = j as i32;
            s2 = score;
        }
    }
    let t1 = if b1 >= 0 { *P_DIST.add(*w_nodes.add(b1 as usize) as usize) } else { 0.0 };
    let t2 = if b2 >= 0 { *P_DIST.add(*w_nodes.add(b2 as usize) as usize) } else { 0.0 };
    (reach, b1, b2, t1, t2)
}

/// 半径查询（供 JS 调试/备用）
#[no_mangle]
pub unsafe extern "C" fn reachNear(
    src: i32,
    r: i32,
    d_n: i32,
    d_nodes: *const i32,
    d_cap: *const f32,
) -> f32 {
    let sx = src % GRID;
    let sy = src / GRID;
    let mut sum = 0.0f32;
    for j in 0..(d_n as usize) {
        let nd = *d_nodes.add(j);
        let nx = nd % GRID;
        let ny = nd / GRID;
        let dx = if nx > sx { nx - sx } else { sx - nx };
        let dy = if ny > sy { ny - sy } else { sy - ny };
        if dx + dy <= r {
            sum += *d_cap.add(j);
        }
    }
    sum
}

// ---------------------------------------------------------------------------
// ctl 布局（i32 数组，长度 64）
// ---------------------------------------------------------------------------
//   [0]  w_n            [1]  w_nodes        [2]  w_att          [3]  w_cap
//   [4]  g_n            [5]  g_nodes        [6]  g_att
//   [7]  r_n            [8]  r_origin       [9]  r_transit      [10] r_commuters
//   [11] r_mode(u8 ptr) [12] r_out_reach    [13] r_out_d1       [14] r_out_d2
//   [15] r_out_t1       [16] r_out_t2
//   [17] i_n            [18] i_origin       [19] i_jobs         [20] i_mode(u8 ptr)
//   [21] i_out_d1       [22] i_out_d2       [23] i_out_t1       [24] i_out_t2
//   [25] c_n            [26] c_cells        [27] c_out_d1       [28] c_out_d2
//   [29] c_out_t1       [30] c_out_t2
//   [31] out_mod        [32] out_commute    [33] out_border
//   [34] od_max         [35] od_s           [36] od_d           [37] od_k
//   [38] od_a           [39] od_count
//   [40] relief(f32)    [41] per_conn(f32)
//   [42] start_stamp    [43] out_new_stamp
//   [44] out_stats(f32[8]: trips, tripTime, extTrips, inbound, goodsTrips, dijkstras, groupsR, groupsI)
// ---------------------------------------------------------------------------
static mut STATS: [f32; 8] = [0.0; 8];

#[no_mangle]
pub unsafe extern "C" fn statsPtr() -> *const f32 {
    STATS.as_ptr()
}

// ---------------------------------------------------------------------------
// 分帧分配状态机（大城一天 80ms+ 不能一帧全做 → JS 侧按帧预算调用 assignChunk 续跑）
//   assignBegin(ctl)：读指针、清零输出、置初始状态（phase=R, k=0）
//   assignChunk(ctl, max_k)：最多再处理 max_k 个源点；返回 1 = 全部完成（此时写 out_new_stamp / od_count），0 = 还有剩余
//   assign(ctl)：同步跑完（= assignBegin + 无限额续跑），测试/基准用
// ---------------------------------------------------------------------------
static mut CH_PHASE: i32 = 0;   // 0=R, 1=I, 2=C, 3=DONE
static mut CH_K: usize = 0;
static mut CH_STAMP: i32 = 0;
static mut CH_OD_N: i32 = 0;
static mut CH_SEED: u32 = 0x9e3779b9;
static mut CH_TRIPS: f32 = 0.0;
static mut CH_TRIP_TIME: f32 = 0.0;
static mut CH_EXT: f32 = 0.0;
static mut CH_GOODS: f32 = 0.0;
static mut CH_INBOUND: f32 = 0.0;
static mut CH_DIJ: f32 = 0.0;
static mut CH_GR: f32 = 0.0;
static mut CH_GI: f32 = 0.0;
static mut CH_G_REACH: f32 = 0.0;
static mut CH_G_B1: i32 = -1;
static mut CH_G_B2: i32 = -1;
static mut CH_G_T1: f32 = 0.0;
static mut CH_G_T2: f32 = 0.0;
static mut CH_G_STAMP: i32 = 0;
static mut CH_IG_B1: i32 = -1;
static mut CH_IG_B2: i32 = -1;
static mut CH_IG_T1: f32 = 0.0;
static mut CH_IG_T2: f32 = 0.0;
static mut CH_IG_STAMP: i32 = 0;

#[no_mangle]
pub unsafe extern "C" fn assignBegin(ctl: *const i32) -> i32 {
    if !GRAPH_READY {
        return -1;
    }
    let cf = |off: usize| *ctl.add(off);
    let out_mod = cf(31) as *mut f32;
    let out_commute = cf(32) as *mut f32;
    let out_border = cf(33) as *mut f32;
    let nl = if NODES < (NODE_LIMIT as usize) { NODES } else { NODE_LIMIT as usize };
    for i in 0..nl {
        *out_mod.add(i) = 0.0;
        *out_commute.add(i) = 0.0;
        *out_border.add(i) = 0.0;
    }
    CH_PHASE = 0;
    CH_K = 0;
    CH_STAMP = cf(42);
    CH_OD_N = 0;
    CH_SEED = 0x9e3779b9;
    CH_TRIPS = 0.0;
    CH_TRIP_TIME = 0.0;
    CH_EXT = 0.0;
    CH_GOODS = 0.0;
    CH_INBOUND = 0.0;
    CH_DIJ = 0.0;
    CH_GR = 0.0;
    CH_GI = 0.0;
    CH_G_REACH = 0.0;
    CH_G_B1 = -1;
    CH_G_B2 = -1;
    CH_G_T1 = 0.0;
    CH_G_T2 = 0.0;
    CH_G_STAMP = 0;
    CH_IG_B1 = -1;
    CH_IG_B2 = -1;
    CH_IG_T1 = 0.0;
    CH_IG_T2 = 0.0;
    CH_IG_STAMP = 0;
    0
}

/// 续跑：最多处理 max_k 个源点（R 阶段按 r_n 计数、I 阶段按 i_n、C 阶段按连接口数）。返回 1 = 完成。
#[no_mangle]
pub unsafe extern "C" fn assignChunk(ctl: *const i32, max_k: i32) -> i32 {
    if !GRAPH_READY {
        return -1;
    }
    let cf = |off: usize| *ctl.add(off);
    let w_n = cf(0) as usize;
    let w_nodes = cf(1) as *const i32;
    let w_att = cf(2) as *const f32;
    let w_cap = cf(3) as *const f32;
    let g_n = cf(4) as usize;
    let g_nodes = cf(5) as *const i32;
    let g_att = cf(6) as *const f32;
    let r_n = cf(7) as usize;
    let r_origin = cf(8) as *const i32;
    let r_transit = cf(9) as *const f32;
    let r_commuters = cf(10) as *const f32;
    let r_mode = cf(11) as *const u8;
    let r_out_reach = cf(12) as *mut f32;
    let r_out_d1 = cf(13) as *mut i32;
    let r_out_d2 = cf(14) as *mut i32;
    let r_out_t1 = cf(15) as *mut f32;
    let r_out_t2 = cf(16) as *mut f32;
    let i_n = cf(17) as usize;
    let i_origin = cf(18) as *const i32;
    let i_jobs = cf(19) as *const f32;
    let i_mode = cf(20) as *const u8;
    let i_out_d1 = cf(21) as *mut i32;
    let i_out_d2 = cf(22) as *mut i32;
    let i_out_t1 = cf(23) as *mut f32;
    let i_out_t2 = cf(24) as *mut f32;
    let c_n = cf(25) as usize;
    let c_cells = cf(26) as *const i32;
    let c_out_d1 = cf(27) as *mut i32;
    let c_out_d2 = cf(28) as *mut i32;
    let c_out_t1 = cf(29) as *mut f32;
    let c_out_t2 = cf(30) as *mut f32;
    let out_mod = cf(31) as *mut f32;
    let out_commute = cf(32) as *mut f32;
    let out_border = cf(33) as *mut f32;
    let od_max = cf(34) as usize;
    let od_s = cf(35) as *mut i32;
    let od_d = cf(36) as *mut i32;
    let od_k = cf(37) as *mut i32;
    let od_a = cf(38) as *mut f32;
    let od_count = cf(39) as *mut i32;
    let relief = f32::from_bits(cf(40) as u32);
    let per_conn = f32::from_bits(cf(41) as u32);
    let out_new_stamp = cf(43) as *mut i32;
    let out_stats = cf(44) as *mut f32;
    let r_anchor = cf(45) as *const i32;
    let flow = P_FLOW;
    let mut budget = if max_k <= 0 { i32::MAX } else { max_k };
    let mut od_n = CH_OD_N;
    let mut seed = CH_SEED;
    let mut stamp_id = CH_STAMP;
    let mut trips = CH_TRIPS;
    let mut trip_time = CH_TRIP_TIME;
    let mut ext_trips = CH_EXT;
    let mut goods_trips = CH_GOODS;
    let mut inbound = CH_INBOUND;
    let mut dij_count = CH_DIJ;
    let mut groups_r = CH_GR;
    let mut groups_i = CH_GI;

    // ---------- 1) 住宅源 ----------
    while CH_PHASE == 0 && CH_K < r_n && budget > 0 {
        let k = CH_K;
        let origin = *r_origin.add(k);
        let trans = *r_transit.add(k);
        let commuters = *r_commuters.add(k);
        let mode = *r_mode.add(k);
        if mode == 0 {
            groups_r += 1.0;
            if w_n > 0 {
                stamp_id += 1;
                CH_G_STAMP = stamp_id;
                dijkstra_inline(origin, stamp_id);
                dij_count += 1.0;
                let (reach, b1, b2, t1, t2) = pick_top2(w_n, w_nodes, w_att, w_cap, CH_G_STAMP);
                CH_G_REACH = reach;
                CH_G_B1 = b1;
                CH_G_B2 = b2;
                CH_G_T1 = t1;
                CH_G_T2 = t2;
            } else {
                // 没有岗位目的地也要算可达容量（=0）并清空 top2
                CH_G_REACH = 0.0;
                CH_G_B1 = -1;
                CH_G_B2 = -1;
                CH_G_T1 = 0.0;
                CH_G_T2 = 0.0;
            }
        }
        let g_reach = CH_G_REACH;
        let g_b1 = CH_G_B1;
        let g_b2 = CH_G_B2;
        let g_t1 = CH_G_T1;
        let g_t2 = CH_G_T2;
        let g_stamp = CH_G_STAMP;
        *r_out_reach.add(k) = g_reach;
        *r_out_d1.add(k) = g_b1;
        *r_out_d2.add(k) = g_b2;
        *r_out_t1.add(k) = g_t1;
        *r_out_t2.add(k) = g_t2;

        if trans > 0.01 && g_b1 >= 0 {
            let total = trans;
            let iters = round_i(total).clamp(2, 600);
            let amount = total / iters as f32;
            let n1 = plan_split(iters, 0.68, &mut seed);
            let n2 = iters - n1;
            let node1 = *w_nodes.add(g_b1 as usize);
            let car1 = amount * n1 as f32 * relief;
            accum_path(origin, node1, car1, true, flow, out_mod, out_commute, g_stamp);
            push_od(od_max, od_s, od_d, od_k, od_a, &mut od_n, &mut seed, origin, node1, *r_anchor.add(k), amount * n1 as f32);
            trip_time += g_t1 * amount * n1 as f32;
            trips += amount * n1 as f32;
            if n2 > 0 && g_b2 >= 0 {
                let node2 = *w_nodes.add(g_b2 as usize);
                let car2 = amount * n2 as f32 * relief;
                accum_path(origin, node2, car2, true, flow, out_mod, out_commute, g_stamp);
                push_od(od_max, od_s, od_d, od_k, od_a, &mut od_n, &mut seed, origin, node2, *r_anchor.add(k), amount * n2 as f32);
                trip_time += g_t2 * amount * n2 as f32;
                trips += amount * n2 as f32;
            }
        }
        let ext = commuters - trans;
        if ext > 0.01 && origin >= 0 && origin < NODE_LIMIT {
            let db = *P_DISTB.add(origin as usize);
            if db < 1e30 {
                accum_external(origin, ext, flow, out_mod, out_commute, out_border);
                push_od(od_max, od_s, od_d, od_k, od_a, &mut od_n, &mut seed, origin, -1, *r_anchor.add(k), ext);
                ext_trips += ext;
                trips += ext;
                trip_time += (db * 1.0 + 1.5) * ext;
            }
        }
        CH_K = k + 1;
        budget -= 1;
    }
    if CH_PHASE == 0 && CH_K >= r_n {
        CH_PHASE = 1;
        CH_K = 0;
    }

    // ---------- 2) 工业源：货运 ----------
    while CH_PHASE == 1 && CH_K < i_n && budget > 0 {
        let k = CH_K;
        let origin = *i_origin.add(k);
        let jobs = *i_jobs.add(k);
        let mode = *i_mode.add(k);
        if jobs <= 0.01 {
            *i_out_d1.add(k) = -1;
            *i_out_d2.add(k) = -1;
            *i_out_t1.add(k) = 0.0;
            *i_out_t2.add(k) = 0.0;
            CH_K = k + 1;
            budget -= 1;
            continue;
        }
        if mode == 0 {
            groups_i += 1.0;
            if g_n > 0 {
                stamp_id += 1;
                CH_IG_STAMP = stamp_id;
                dijkstra_inline(origin, stamp_id);
                dij_count += 1.0;
                let (_r, b1, b2, t1, t2) = pick_top2(g_n, g_nodes, g_att, w_cap, CH_IG_STAMP);
                CH_IG_B1 = b1;
                CH_IG_B2 = b2;
                CH_IG_T1 = t1;
                CH_IG_T2 = t2;
            } else {
                CH_IG_B1 = -1;
                CH_IG_B2 = -1;
                CH_IG_T1 = 0.0;
                CH_IG_T2 = 0.0;
            }
        }
        let ig_b1 = CH_IG_B1;
        let ig_b2 = CH_IG_B2;
        let ig_t1 = CH_IG_T1;
        let ig_t2 = CH_IG_T2;
        let ig_stamp = CH_IG_STAMP;
        *i_out_d1.add(k) = ig_b1;
        *i_out_d2.add(k) = ig_b2;
        *i_out_t1.add(k) = ig_t1;
        *i_out_t2.add(k) = ig_t2;
        if ig_b1 >= 0 {
            let g = jobs * 0.25;
            let iters = round_i(g).clamp(2, 600);
            let amount = g / iters as f32;
            let n1 = plan_split(iters, 0.65, &mut seed);
            let n2 = iters - n1;
            let node1 = *g_nodes.add(ig_b1 as usize);
            accum_path(origin, node1, amount * n1 as f32, false, flow, out_mod, out_commute, ig_stamp);
            push_od(od_max, od_s, od_d, od_k, od_a, &mut od_n, &mut seed, origin, node1, -1, amount * n1 as f32);
            trip_time += ig_t1 * amount * n1 as f32;
            trips += amount * n1 as f32;
            if n2 > 0 && ig_b2 >= 0 {
                let node2 = *g_nodes.add(ig_b2 as usize);
                accum_path(origin, node2, amount * n2 as f32, false, flow, out_mod, out_commute, ig_stamp);
                push_od(od_max, od_s, od_d, od_k, od_a, &mut od_n, &mut seed, origin, node2, -1, amount * n2 as f32);
                trip_time += ig_t2 * amount * n2 as f32;
                trips += amount * n2 as f32;
            }
            goods_trips += g;
        }
        CH_K = k + 1;
        budget -= 1;
    }
    if CH_PHASE == 1 && CH_K >= i_n {
        CH_PHASE = 2;
        CH_K = 0;
    }

    // ---------- 3) 外部进入（连接口 → 岗位） ----------
    let max_c = if c_n < 6 { c_n } else { 6 };
    if !(c_n > 0 && w_n > 0) {
        CH_PHASE = 3;
    }
    while CH_PHASE == 2 && CH_K < max_c && budget > 0 {
        let q = CH_K;
        let cc = *c_cells.add(q);
        stamp_id += 1;
        let st = stamp_id;
        dijkstra_inline(cc, st);
        dij_count += 1.0;
        let (_r, b1, b2, t1, t2) = pick_top2(w_n, w_nodes, w_att, w_cap, st);
        *c_out_d1.add(q) = b1;
        *c_out_d2.add(q) = b2;
        *c_out_t1.add(q) = t1;
        *c_out_t2.add(q) = t2;
        if b1 >= 0 {
            let total = per_conn;
            let iters = round_i(total).clamp(2, 600);
            let amount = total / iters as f32;
            let n1 = plan_split(iters, 0.7, &mut seed);
            let n2 = iters - n1;
            let node1 = *w_nodes.add(b1 as usize);
            accum_path(cc, node1, amount * n1 as f32, false, flow, out_mod, out_commute, st);
            push_od(od_max, od_s, od_d, od_k, od_a, &mut od_n, &mut seed, cc, node1, -2, amount * n1 as f32);
            trip_time += t1 * amount * n1 as f32;
            trips += amount * n1 as f32;
            inbound += amount * n1 as f32;
            if n2 > 0 && b2 >= 0 {
                let node2 = *w_nodes.add(b2 as usize);
                accum_path(cc, node2, amount * n2 as f32, false, flow, out_mod, out_commute, st);
                push_od(od_max, od_s, od_d, od_k, od_a, &mut od_n, &mut seed, cc, node2, -2, amount * n2 as f32);
                trip_time += t2 * amount * n2 as f32;
                trips += amount * n2 as f32;
                inbound += amount * n2 as f32;
            }
        }
        CH_K = q + 1;
        budget -= 1;
    }
    if CH_PHASE == 2 && CH_K >= max_c {
        CH_PHASE = 3;
    }

    // 回写状态
    CH_OD_N = od_n;
    CH_SEED = seed;
    CH_STAMP = stamp_id;
    CH_TRIPS = trips;
    CH_TRIP_TIME = trip_time;
    CH_EXT = ext_trips;
    CH_GOODS = goods_trips;
    CH_INBOUND = inbound;
    CH_DIJ = dij_count;
    CH_GR = groups_r;
    CH_GI = groups_i;

    if CH_PHASE < 3 {
        return 0; // 还有剩余，下次续跑
    }
    *od_count = od_n;
    *out_new_stamp = stamp_id;
    STAMP_ID = stamp_id;
    *out_stats.add(0) = trips;
    *out_stats.add(1) = trip_time;
    *out_stats.add(2) = ext_trips;
    *out_stats.add(3) = inbound;
    *out_stats.add(4) = goods_trips;
    *out_stats.add(5) = dij_count;
    *out_stats.add(6) = groups_r;
    *out_stats.add(7) = groups_i;
    1
}

/// 同步跑完一次分配（= assignBegin + 无限额续跑）：测试 / 基准 / 小地图用
#[no_mangle]
pub unsafe extern "C" fn assign(ctl: *const i32) -> i32 {
    let rc = assignBegin(ctl);
    if rc != 0 {
        return rc;
    }
    let mut done = 0;
    while done == 0 {
        done = assignChunk(ctl, 0);
        if done < 0 {
            return done;
        }
    }
    if done == 1 { 0 } else { done }
}

/// 自由流 A*（供 OD 车辆路径）：不做 MAX_MIN 截断、到达 dst 即停
unsafe fn dijkstra_free(src: i32, cur_stamp: i32, dst: i32) {
    // 只用 stamp 判定有效（cur_stamp 单调递增、永不复用）→ 无需整表清零
    *P_DIST.add(src as usize) = 0.0;
    *P_STAMP.add(src as usize) = cur_stamp;
    *P_PE.add(src as usize) = -1;
    *P_PN.add(src as usize) = -1;
    *P_HK.add(0) = 0.0;
    *P_HV.add(0) = src;
    let mut hn: usize = 1;
    let dx_dst = dst % GRID;
    let dy_dst = dst / GRID;
    while hn > 0 {
        let (top_key, top) = pop_heap(P_HK, P_HV, &mut hn);
        let u = top as usize;
        let du = *P_DIST.add(u);
        // 堆键 = g + h(u)：若比当前 g(u)+h(u) 大 → 旧条目（已更优），跳过
        let ux = u as i32 % GRID;
        let uy = u as i32 / GRID;
        let hu = ((if ux > dx_dst { ux - dx_dst } else { dx_dst - ux }) + (if uy > dy_dst { uy - dy_dst } else { dy_dst - uy })) as f32 * 0.06;
        if top_key > du + hu + 1e-4 {
            continue;
        }
        if top == dst {
            break;
        }
        let s = *P_OFF.add(u) as usize;
        let e = *P_OFF.add(u + 1) as usize;
        for p in s..e {
            let v = *P_ADJN.add(p) as usize;
            if !can_travel(u, v, P_DIR) {
                continue;
            }
            let ei = *P_ADJE.add(p) as usize;
            let nd = du + *P_ETIME.add(ei);
            let fresh = *P_STAMP.add(v) != cur_stamp;
            if fresh || nd < *P_DIST.add(v) {
                *P_DIST.add(v) = nd;
                *P_STAMP.add(v) = cur_stamp;
                *P_PE.add(v) = ei as i32;
                *P_PN.add(v) = u as i32;
                let vx = v as i32 % GRID;
                let vy = v as i32 / GRID;
                let h = ((if vx > dx_dst { vx - dx_dst } else { dx_dst - vx }) + (if vy > dy_dst { vy - dy_dst } else { dy_dst - vy })) as f32 * 0.06;
                push_heap(P_HK, P_HV, &mut hn, nd + h, v as i32);
            }
        }
    }
}

/// 单源 Dijkstra（内部版）
unsafe fn dijkstra_inline(src: i32, cur_stamp: i32) {
    dijkstra_lim(src, cur_stamp, MAX_MIN);
}

unsafe fn dijkstra_lim(src: i32, cur_stamp: i32, max_min: f32) {
    // 只用 stamp 判定有效（cur_stamp 单调递增、永不复用）→ 无需整表清零
    *P_DIST.add(src as usize) = 0.0;
    *P_STAMP.add(src as usize) = cur_stamp;
    *P_PE.add(src as usize) = -1;
    *P_PN.add(src as usize) = -1;
    *P_HK.add(0) = 0.0;
    *P_HV.add(0) = src;
    let mut hn: usize = 1;
    while hn > 0 {
        let (top_key, top) = pop_heap(P_HK, P_HV, &mut hn);
        let u = top as usize;
        if top_key > *P_DIST.add(u) {
            continue;
        }
        if top_key > max_min {
            break;
        }
        let s = *P_OFF.add(u) as usize;
        let e = *P_OFF.add(u + 1) as usize;
        for p in s..e {
            let v = *P_ADJN.add(p) as usize;
            if !can_travel(u, v, P_DIR) {
                continue;
            }
            let ei = *P_ADJE.add(p) as usize;
            let nd = top_key + edge_cost(ei);
            let fresh = *P_STAMP.add(v) != cur_stamp;
            if (fresh || nd < *P_DIST.add(v)) && nd <= max_min {
                *P_DIST.add(v) = nd;
                *P_STAMP.add(v) = cur_stamp;
                *P_PE.add(v) = ei as i32;
                *P_PN.add(v) = u as i32;
                push_heap(P_HK, P_HV, &mut hn, nd, v as i32);
            }
        }
    }
}

/// 最短路 + 路径回溯（供 OD 车辆路径）：返回路径节点数（0 = 不可达），写入 outPath（节点编号，src→dst）。
#[no_mangle]
pub unsafe extern "C" fn route(src: i32, dst: i32, out_path: *mut i32, max_len: i32) -> i32 {
    if !GRAPH_READY {
        return 0;
    }
    if src == dst {
        *out_path = src;
        return 1;
    }
    let cur = STAMP_ID + 1;
    STAMP_ID = cur;
    dijkstra_free(src, cur, dst);
    if *P_STAMP.add(dst as usize) != cur {
        return 0;
    }
    let mut tmp = [0i32; 512];
    let mut cnt = 0usize;
    let mut node = dst;
    while node >= 0 && cnt < 512 {
        tmp[cnt] = node;
        cnt += 1;
        node = *P_PN.add(node as usize);
        if node == src {
            tmp[cnt] = src;
            cnt += 1;
            break;
        }
    }
    let n_out = if (cnt as i32) > max_len { max_len as usize } else { cnt };
    // 反序写入
    for i in 0..n_out {
        *out_path.add(i) = tmp[cnt - 1 - i];
    }
    n_out as i32
}

#[allow(clippy::too_many_arguments)]
unsafe fn accum_path(
    src: i32,
    node: i32,
    amount: f32,
    mark: bool,
    flow: *mut f32,
    mod_flow: *mut f32,
    commute_flow: *mut f32,
    stamp_id: i32,
) {
    let mut cur_node = node;
    let mut guard = 0;
    while cur_node != src && guard < 400 {
        guard += 1;
        if *P_STAMP.add(cur_node as usize) != stamp_id {
            break;
        }
        let e = *P_PE.add(cur_node as usize);
        if e < 0 {
            break;
        }
        *flow.add(e as usize) += amount;
        if cur_node < NODE_LIMIT {
            *mod_flow.add(cur_node as usize) += amount;
            if mark {
                *commute_flow.add(cur_node as usize) += amount;
            }
        }
        cur_node = *P_PN.add(cur_node as usize);
    }
    if src < NODE_LIMIT {
        *mod_flow.add(src as usize) += amount;
        if mark {
            *commute_flow.add(src as usize) += amount;
        }
    }
}

unsafe fn accum_external(
    src: i32,
    amount: f32,
    flow: *mut f32,
    mod_flow: *mut f32,
    commute_flow: *mut f32,
    border_flow: *mut f32,
) {
    let mut cur = src;
    let mut guard = 0;
    while guard < 400 {
        guard += 1;
        let e = *P_NEXT.add(cur as usize);
        if e < 0 {
            break;
        }
        *flow.add(e as usize) += amount;
        *mod_flow.add(cur as usize) += amount;
        *commute_flow.add(cur as usize) += amount;
        let a = *P_EA.add(e as usize);
        let b = *P_EB.add(e as usize);
        let nxt = if a == cur { b } else { a };
        cur = nxt;
        if cur < 0 || cur >= NODES as i32 {
            return;
        }
    }
    if cur >= 0 && cur < NODE_LIMIT {
        *mod_flow.add(cur as usize) += amount;
        *commute_flow.add(cur as usize) += amount;
    }
    *border_flow.add(src as usize) += amount;
}

#[inline(always)]
unsafe fn plan_split(iters: i32, p1: f32, seed: &mut u32) -> i32 {
    let half = iters / 2;
    let odd = iters - half;
    let mut m = 0i32;
    for _ in 0..odd {
        *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let r = (*seed >> 8) as f32 / 16777216.0;
        if r < p1 {
            m += 1;
        }
    }
    half + m
}

#[allow(clippy::too_many_arguments)]
unsafe fn push_od(
    od_max: usize,
    od_s: *mut i32,
    od_d: *mut i32,
    od_k: *mut i32,
    od_a: *mut f32,
    od_n: &mut i32,
    seed: &mut u32,
    s: i32,
    d: i32,
    k: i32,
    amt: f32,
) {
    if (*od_n as usize) >= od_max {
        return;
    }
    *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
    let r = (*seed >> 8) as f32 / 16777216.0;
    let p = 0.55 + amt * 0.12;
    if amt > 0.0 && r > if p > 1.0 { 1.0 } else { p } {
        return;
    }
    let idx = *od_n as usize;
    *od_s.add(idx) = s;
    *od_d.add(idx) = d;
    *od_k.add(idx) = k;
    *od_a.add(idx) = amt;
    *od_n += 1;
}
