/* 敌人系统：可读的 1v3 房间枪战
   三种兵种共用一套状态机，差异全在 ENEMY_TYPES 的参数里。

   状态机（每个状态都有明确的"玩家能看见什么"）：
     idle    —— 站着，轻微呼吸浮动
     alert   —— 发现玩家，转身朝向，0.25s 后进入 chase
     chase   —— 朝玩家移动到理想距离，途中不攻击
     windup  —— 蓄力：身体发光 + 脚下红环收紧（这就是给玩家的反应窗口）
     strike  —— 开火 / 近战挥击，持续很短
     recover —— 后摇，不能攻击也不能移动
     dead    —— 倒地、淡出、从可命中列表移除

   设计原则（来自 Codex 的裁决）：
     1. 预警必须比攻击更醒目。玩家挨打要能说清"我为什么挨打"。
     2. 不同兵种的预警形状不同，看颜色就能判断该躲还是该打。
     3. 同屏最多 3 个，不做弹幕。 */

import * as THREE from 'three';
import { GLTFLoader } from '../lib/loaders/GLTFLoader.js';
import * as SkeletonUtils from '../lib/utils/SkeletonUtils.js';
/* 敌人脚步声（2026-11-10）：这个模块以前完全不碰音频 —— 敌人的枪声/蓄力声
   都是 main.js 在回调里播的。脚步声必须在"按位移累积步距"的那一行触发，
   所以只能在这里直接引 audio。 */
import * as audio from './audio.js';

/* ============================================================
   导航网格 + A*：只在"直线被挡"时才启用
   场地里到处是 1.0–1.15 米高、4–5 米长的掩体（中央腰墙、灌装线、柜台）。
   原来敌人只会「朝玩家直线走 + 撞墙后偏转 60/83°」，撞上这种长条掩体就在
   两端之间来回蹭：实测重型兵在 (-0.5,-2.2) 对着中央腰墙蹭了 30 秒，
   waveAlive 永远不清零 → 整局无法结束。这是比"敌人发呆"严重得多的死锁。
   网格 0.6m × 0.6m，用与移动完全相同的 blocked() 生成，避免"路径能走但实际撞墙"。
   ============================================================ */
const NAV = {
  cell: 0.6,
  /* 世界尺寸（米）：唯一来源是 setNavWorldSize(world.bounds.w, world.bounds.d)。
     ⚠️ 下面 w/h 是**列数/行数**，不是米 —— 历史上这里把 60/40 写死在 navBuild 里，
     地图一放大就会出现"网格只盖住旧房间"：新区域 navIndex() 一律返回 -1 →
     navPath() 返回 null → 敌人退回"朝玩家直走 + 撞墙偏转"，也就是本文件顶部注释
     记录的那个死锁（重型兵蹭墙 30 秒 → waveAlive 永不归零）。 */
  spanX: 0,        // 世界宽（x 向，米）；0 = 还没注入，navBuild 用旧尺寸兜底
  spanZ: 0,        // 世界深（z 向，米）
  minX: 0,         // 网格原点，navBuild 里按 -spanX/2 算
  minZ: 0,
  w: 0,            // 列数 ceil(spanX / cell)
  h: 0,            // 行数 ceil(spanZ / cell)
  grid: null,
  ready: false,
  colsRef: null
};

/* 由外部（main.js）在 buildWorld() 之后注入世界尺寸。
   允许重复调用；尺寸没变就什么都不做，变了就把旧网格作废、下次 update 重建。
   不传/传非法值 = 保持现状（不要静默改成别的尺寸，那样更难查）。 */
export function setNavWorldSize(w, d) {
  const nw = Number(w), nd = Number(d);
  if (!(nw > 0) || !(nd > 0)) return false;
  if (NAV.spanX === nw && NAV.spanZ === nd) return false;
  NAV.spanX = nw;
  NAV.spanZ = nd;
  NAV.ready = false;
  NAV.colsRef = null;
  return true;
}

/* 预热：把 A* 网格建在"点开始之后、刷第一波之前"，而不是等第一次 update 才建。
   地图 120×80 之后一次 navBuild 是 26 800 格 × ~260 colliders ≈ 7.05M 次 AABB，
   在 V8 里是几十 ms 量级 —— 放在开始遮罩"装载中…"的那一帧跑完，玩家看不到。
   **不分帧**：分帧会让开局前 N 帧 navPath 返回 null，敌人站着不动，
   而"敌人不动"和"卡在寻路"在 diag 里几乎分不出来，排查成本远高于几十 ms 的一次性开销。 */
export function warmNav(cols) {
  if (cols && cols.length) navBuild(cols);
  return navInfo();
}

/* 调试/验收用：把网格的真实规模一次性吐出来（P0 验收脚本 p0_bounds.cjs 靠它断言）。 */
export function navInfo() {
  return {
    cell: NAV.cell,
    spanX: NAV.spanX,
    spanZ: NAV.spanZ,
    minX: NAV.minX,
    minZ: NAV.minZ,
    cols: NAV.w,
    rows: NAV.h,
    cells: NAV.w * NAV.h,
    gridBytes: NAV.grid ? NAV.grid.byteLength : 0,
    ready: NAV.ready
  };
}

function navBuild(cols) {
  const cell = NAV.cell;
  /* 世界尺寸优先取 setNavWorldSize 注入的值；没注入时退回 60×40（= 地图放大前的
     唯一尺寸，行为与改动前完全一致，保证"零几何风险"的 P0-1 不改变任何现状）。 */
  const spanX = NAV.spanX > 0 ? NAV.spanX : 60;
  const spanZ = NAV.spanZ > 0 ? NAV.spanZ : 40;
  NAV.minX = -spanX / 2;
  NAV.minZ = -spanZ / 2;
  const w = Math.ceil(spanX / cell);
  const h = Math.ceil(spanZ / cell);
  const grid = new Uint8Array(w * h);
  for (let iz = 0; iz < h; iz += 1) {
    for (let ix = 0; ix < w; ix += 1) {
      const x = NAV.minX + (ix + 0.5) * cell;
      const z = NAV.minZ + (iz + 0.5) * cell;
      grid[iz * w + ix] = blocked(x, z, 0.55, cols) ? 1 : 0;
    }
  }
  NAV.w = w;
  NAV.h = h;
  NAV.grid = grid;
  NAV.ready = true;
  NAV.colsRef = cols;
}

function navIndex(x, z) {
  const ix = Math.floor((x - NAV.minX) / NAV.cell);
  const iz = Math.floor((z - NAV.minZ) / NAV.cell);
  if (ix < 0 || iz < 0 || ix >= NAV.w || iz >= NAV.h) return -1;
  return iz * NAV.w + ix;
}

function navNearestOpen(i, ringMax) {
  const w = NAV.w, h = NAV.h, grid = NAV.grid;
  const cx = i % w, cz = (i / w) | 0;
  for (let r = 1; r <= (ringMax || 8); r += 1) {
    for (let dz = -r; dz <= r; dz += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const ni = nz * w + nx;
        if (!grid[ni]) return ni;
      }
    }
  }
  return -1;
}

/* A* 的工作缓冲：6600 格 × (Float32×2 + Int32 + Uint8)。
   原来是每次调用都 new 一遍，4-6 个敌人每 650ms 各算一次 ≈ 每秒上百次 79KB 的短命分配，
   在 300fps 下会制造 minor GC 抖动（表现为偶发的 1-2 帧掉帧）。
   这里只按格子数分配一次，之后 fill 复位复用。
   每格 13 字节：g(f32) 4 + f(f32) 4 + from(i32) 4 + closed(u8) 1。
   现状（60×40 / cell 0.6）实测：100 列 × 67 行 = **6 700 格**，缓冲 **85.06 KiB**，
   加 grid 的 6.54 KiB 共 91.60 KiB。上面那句"6600 格 / 79KB"是错的：
   40/0.6 = 66.67 要向上取整成 67 行，且当时按 12 B/格算、漏了 closed 的 1 B。 */
const NAV_BUF = { n: 0, g: null, f: null, from: null, closed: null, heap: [] };
function navBuffers(n) {
  if (NAV_BUF.n !== n) {
    NAV_BUF.n = n;
    NAV_BUF.g = new Float32Array(n);
    NAV_BUF.f = new Float32Array(n);
    NAV_BUF.from = new Int32Array(n);
    NAV_BUF.closed = new Uint8Array(n);
    NAV_BUF.heap = [];
  }
  NAV_BUF.g.fill(Infinity);
  NAV_BUF.f.fill(Infinity);
  NAV_BUF.from.fill(-1);
  NAV_BUF.closed.fill(0);
  NAV_BUF.heap.length = 0;
  return NAV_BUF;
}

/* 8 邻接 A*（二叉堆）。6600 格规模，单个敌人重算一次 < 1ms。 */
function navPath(sx, sz, tx, tz) {
  if (!NAV.ready) return null;
  const w = NAV.w, h = NAV.h, grid = NAV.grid;
  let s = navIndex(sx, sz);
  let t = navIndex(tx, tz);
  if (s < 0 || t < 0) return null;
  if (grid[s]) s = navNearestOpen(s, 6);
  if (grid[t]) t = navNearestOpen(t, 6);
  if (s < 0 || t < 0) return null;
  if (s === t) return [{ x: tx, z: tz }];

  const buf = navBuffers(w * h);
  const g = buf.g, f = buf.f, from = buf.from, closed = buf.closed, heap = buf.heap;
  const tcx = t % w, tcz = (t / w) | 0;

  const push = (i) => {
    heap.push(i);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (f[heap[p]] <= f[heap[c]]) break;
      const tmp = heap[p]; heap[p] = heap[c]; heap[c] = tmp; c = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let c = 0;
      for (;;) {
        const l = c * 2 + 1, r = l + 1;
        let m = c;
        if (l < heap.length && f[heap[l]] < f[heap[m]]) m = l;
        if (r < heap.length && f[heap[r]] < f[heap[m]]) m = r;
        if (m === c) break;
        const tmp = heap[m]; heap[m] = heap[c]; heap[c] = tmp; c = m;
      }
    }
    return top;
  };

  g[s] = 0;
  f[s] = 0;
  push(s);
  let guard = 0;
  while (heap.length && guard < 12000) {
    guard += 1;
    const cur = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === t) break;
    const cx = cur % w, cz = (cur / w) | 0;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dz) continue;
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const ni = nz * w + nx;
        if (grid[ni] || closed[ni]) continue;
        /* 斜走不许切角，否则会从两根柱子之间"穿"过去 */
        if (dx && dz && (grid[cz * w + nx] || grid[nz * w + cx])) continue;
        const stepCost = (dx && dz) ? 1.4142 : 1;
        const ng = g[cur] + stepCost;
        if (ng < g[ni]) {
          g[ni] = ng;
          f[ni] = ng + Math.hypot(nx - tcx, nz - tcz);
          from[ni] = cur;
          push(ni);
        }
      }
    }
  }
  if (t !== s && from[t] < 0) return null;
  const pts = [];
  let cur = t;
  let hops = 0;
  while (cur !== s && cur >= 0 && hops < 4000) {
    hops += 1;
    pts.push({
      x: NAV.minX + ((cur % w) + 0.5) * NAV.cell,
      z: NAV.minZ + (((cur / w) | 0) + 0.5) * NAV.cell
    });
    cur = from[cur];
  }
  pts.reverse();
  return pts;
}


/* ---------------- 兵种参数 ---------------- */
export const ENEMY_TYPES = {
  rusher: {
    name: '冲锋兵',
    hp: 60,
    speed: 3.6,
    idealRange: 1.6,        // 想贴到这个距离
    tooClose: 0.9,
    attackRange: 2.2,
    windupMs: 450,          // 蓄力（能看到抬身）
    strikeMs: 180,
    recoverMs: 620,
    cooldownMs: 900,
    damage: 6,
    color: 0xdb9e33,        // 焦糖橙（铁律：只出现在敌人身上）
    eyeColor: 0xffb13b,     // 琥珀（铁律：永远发光）
    scale: 1.0,
    turnSpeed: 6.0,
    seeRange: 26,
    fovDeg: 140,
    gun: 'shotgun'
  },
  rifleman: {
    name: '步枪兵',
    hp: 70,
    speed: 2.3,
    idealRange: 10.5,       // 保持中距离；9.0 时它会为贴近而一直贴掩体边缘横向抽搐
    tooClose: 5.0,
    attackRange: 14.0,
    windupMs: 520,
    strikeMs: 120,
    recoverMs: 700,
    cooldownMs: 2000,
    damage: 4,
    color: 0xd39228,
    eyeColor: 0xffb13b,
    scale: 1.05,
    turnSpeed: 4.2,
    seeRange: 30,
    fovDeg: 120,
    ranged: true,
    gun: 'rifle'
  },
  heavy: {
    name: '奶罐重装兵',
    hp: 320,
    /* 装甲：正面 0.32 / 侧面 0.72 / 背面 1.20 倍率。
       它不是在拉长血条，是逼玩家换位 —— 正面硬打要 320 点，绕到后面省一半。 */
    armor: 120,
    frontDot: 0.50,
    frontBodyMul: 0.32,
    sideBodyMul: 0.72,
    rearBodyMul: 1.20,
    frontHeadMul: 0.45,
    sideHeadMul: 0.75,
    rearHeadMul: 1.00,
    brokenBodyMul: 1.15,
    speed: 1.15,
    idealRange: 6.5,
    tooClose: 3.5,
    attackRange: 9.5,
    windupMs: 820,
    strikeMs: 300,
    recoverMs: 950,
    cooldownMs: 1800,
    damage: 7,
    bursts: 3,
    color: 0xb4791f,
    eyeColor: 0xffb13b,
    scale: 1.30,
    turnSpeed: 1.6,
    seeRange: 34,
    fovDeg: 100,
    ranged: true,
    gun: 'lmg'
  },
  suppressor: {
    name: '压制手',
    hp: 90,
    speed: 1.6,
    idealRange: 14.0,
    tooClose: 9.0,
    attackRange: 24.0,
    windupMs: 620,
    strikeMs: 420,          // 长扫射
    recoverMs: 900,
    cooldownMs: 1800,
    damage: 4,
    bursts: 4,              // 一次扫射 4 发
    color: 0xc08521,
    eyeColor: 0xff8a1f,
    scale: 1.18,
    turnSpeed: 2.6,
    seeRange: 32,
    fovDeg: 110,
    ranged: true,
    gun: 'lmg'
  }
};

/* 每个兵种手里的枪：长度/口径/弹匣大小/持枪位置。
   敌人只靠发光的眼睛就是台灯，得有枪才有"封锁区"的意思。
   注意 z 必须比身体半径 0.36 更靠前，否则整把枪被肚子吞掉，只剩一个枪口露在外面。 */
/* 枪位（2026-11-10 改）：手臂按参考图改为**自然下垂**之后，枪不能再抱在胸前
   （否则枪浮在身体外面、手够不着）。现在挂在右手位置、枪身斜指向下前方，
   和参考图里那种"松松垂着"的姿态一致；开火时靠 gunKick 前推产生后坐。 */
const GUN_SPECS = {
  shotgun: { len: 0.62, bore: 0.034, mag: 0.5, x: 0.42, y: 0.99, z: -0.30, tilt: 0.30 },
  rifle: { len: 0.78, bore: 0.027, mag: 1.0, x: 0.43, y: 0.99, z: -0.32, tilt: 0.26 },
  lmg: { len: 0.88, bore: 0.033, mag: 1.2, drum: true, x: 0.44, y: 0.99, z: -0.34, tilt: 0.24 }
};

/* ---------------- 共享几何（省 draw call 和内存） ----------------
   身体按奶蛙三视图做：头身一体的梨形轮廓（粗腰、窄肩、圆头顶），
   没有脖子也没有犄角。
   肚皮不用"贴一个椭球"那种生硬做法，而是把米色烤进顶点色：
   正面权重 × 高度窗，交界处自然过渡，正面看就是参考图那块椭圆肚皮，
   侧面/背面完全没有多余的壳。 */
let GEO = null;
const BODY_GEO = new Map();

/* 轮廓细分：等高线性插值。
   之前用 Catmull-Rom，半径快速变化的段落会过冲，脖子下方鼓出一圈"肩线"，
   看起来像戴了围脖。19 个控制点已经很密，线性细分 3 段就够顺，
   而且保证半径严格单调、不会自交。 */
function smoothProfile(profile, samplesPerSeg) {
  const out = [];
  for (let i = 0; i < profile.length - 1; i += 1) {
    const p1 = profile[i];
    const p2 = profile[i + 1];
    for (let s = 0; s < samplesPerSeg; s += 1) {
      const t = s / samplesPerSeg;
      out.push(new THREE.Vector2(p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t));
    }
  }
  const last = profile[profile.length - 1];
  out.push(new THREE.Vector2(last[0], last[1]));
  return out;
}

/* 奶蛙正视剖面（对照 1223x917 三视图逐行扫描实测，乘以总高 2.07m）。
   玩家和敌人共用这一份：同一个物种，只是被污染之后拉长、烤黄。
   之前玩家模型用另一份"自己觉得好看"的剖面，结果完全不像奶蛙 —— 用户一眼就看出来了。 */
const FROG_PROFILE = [
  [0.372, 0.828], [0.443, 0.878], [0.489, 0.941], [0.518, 0.995],
  [0.543, 1.055], [0.560, 1.190], [0.525, 1.3455], [0.479, 1.449],
  [0.407, 1.5525], [0.297, 1.656], [0.227, 1.7595], [0.196, 1.863],
  [0.193, 1.900], [0.178, 1.950], [0.147, 2.000], [0.102, 2.040],
  [0.062, 2.060], [0.0, 2.07]
];

/* ---------------- 奶蛙高模（阶段 1：几何圆润化） ----------------
   身体来自 assets/frog_body.glb，由 tools/build_frog.py 在 Blender 4.5 里重建：
     同一份实测剖面 -> 顶点级前后不对称变形（肚腩前顶/后背压平/前额外扩）
     -> Subdivision Surface 2 级 -> 局部加密后刻一条真嘴缝 -> 极点松弛
   9574 三角面（上限 10000），头顶 2.07m、最宽 1.14m，都是实测尺寸。
   掌和四指在 assets/frog_hand.glb：原点=掌心，指尖朝 -Z，掌面法线 ±Y，
   四指左右对称，所以左右手共用同一份几何。

   glb 的 COLOR_0 不存颜色，只存三个权重：
     R = 肚皮权重（front² × 纵向窗口 0.66~1.46，和旧实现同一公式）
     G = 顶点朝向正面的程度 0..1
     B = 归一化高度 0..1
   因为敌人每种兵体色不同（cfg.color / cfg.belly），颜色必须在运行时算，
   由 bodyGeoFromModel() 按 cfg 烤进 color 属性 —— 对外行为和旧 Lathe 完全一致。

   加载是异步的，而 getBodyGeo() 必须同步：
     · preloadFrogModel()  可选，在加载画面里 await 一下最稳（main.js 自己接）
     · 不接也能工作：第一次 getBodyGeo() 时后台预加载，完成后新刷出的敌人用高模，
       已在场的敌人保持旧几何不闪变；加载失败就永远走 Lathe，游戏不受影响。
------------------------------------------------------------------ */
export const FROG_MODEL_URLS = {
  body: 'assets/frog_body.glb',
  hand: 'assets/frog_hand.glb',
  leg: 'assets/frog_leg.glb'
};

const FROG_MODEL = {
  body: null,       // BufferGeometry（position / normal / uv / color=权重）
  hand: null,       // BufferGeometry（掌心在原点）
  leg: null,        // BufferGeometry（原点=髋关节，脚底在 -0.755）
  bodySkinned: null,    // 阶段 3：SkinnedMesh 模板（4 骨 root/spine/chest/head）
  legSkinnedL: null,    // 左上腿模板（3 骨 upperLeg_L/lowerLeg_L/foot_L）
  legSkinnedR: null,    // 右上腿模板（3 骨 _R）
  anchors: null,    // 眼窝/嘴的锚点（游戏坐标），来自 extras.frogAnchorsJSON
  ready: false,
  loading: null,
  error: null,
  tris: 0
};

/* 自动预加载开关：不想让它自己发请求就 setFrogAutoPreload(false) */
let FROG_AUTO_PRELOAD = true;
export function setFrogAutoPreload(v) {
  FROG_AUTO_PRELOAD = !!v;
}

export function frogModelReady() {
  return FROG_MODEL.ready;
}

/* 资产就绪回调：玩家模型只在启动时构建一次，而 glb 是异步的 ——
   如果 buildFrog() 早于 glb 完成，玩家就会停在 Lathe + 旧零件上。
   playerModel 用这个回调把已经在场景里的网格原地换掉（不新建对象，
   main.js 持有的 group/legs/arms 引用全部保持有效）。
   已经就绪时立即执行（同步），失败则不执行（一直用回退零件）。 */
const FROG_READY_CBS = [];
export function onFrogModelReady(cb) {
  if (typeof cb !== 'function') return;
  if (FROG_MODEL.ready) {
    try {
      cb();
    } catch (err) {
      console.warn('[奶蛙] onFrogModelReady 回调异常：', err);
    }
    return;
  }
  FROG_READY_CBS.push(cb);
}

export function frogModelInfo() {
  const p = FROG_MODEL.body && FROG_MODEL.body.attributes.position;
  return {
    ready: FROG_MODEL.ready,
    loading: !!FROG_MODEL.loading,
    error: FROG_MODEL.error ? String(FROG_MODEL.error.message || FROG_MODEL.error) : null,
    tris: FROG_MODEL.tris,
    vertices: p ? p.count : 0,
    hand: !!FROG_MODEL.hand
  };
}

function pickMeshGeo(gltf, want) {
  let hit = null;
  gltf.scene.traverse((o) => {
    if (!hit && o.isMesh && (!want || o.name === want || o.geometry.name === want)) {
      hit = o.geometry;
    }
  });
  if (!hit) {
    gltf.scene.traverse((o) => {
      if (!hit && o.isMesh) hit = o.geometry;
    });
  }
  return hit;
}

/**
 * 预加载奶蛙高模。可重复调用（同一份 Promise）。
 * @param {object} opts { baseUrl?:string }  glb 所在目录前缀，默认 'assets/'
 * @returns {Promise<boolean>} true=高模可用；false=失败，已自动回退 Lathe
 */
export function preloadFrogModel(opts = {}) {
  if (FROG_MODEL.ready) return Promise.resolve(true);
  if (FROG_MODEL.loading) return FROG_MODEL.loading;
  const base = opts.baseUrl || '';
  const loader = new GLTFLoader();
  const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));

  FROG_MODEL.loading = Promise.all([
    load(base + FROG_MODEL_URLS.body),
    /* 手和腿是可选件：它们挂了不该把身体一起拖下水 */
    load(base + FROG_MODEL_URLS.hand).catch(() => null),
    load(base + FROG_MODEL_URLS.leg).catch(() => null)
  ]).then(([bodyGltf, handGltf, legGltf]) => {
    const body = pickMeshGeo(bodyGltf, 'frog_body');
    if (!body) throw new Error('frog_body.glb 里没有 mesh');
    const hand = handGltf ? pickMeshGeo(handGltf, 'frog_hand') : null;
    const leg = legGltf ? pickMeshGeo(legGltf, 'frog_leg') : null;
    /* 锚点在 node 的 extras 里（Blender 自定义属性），GLTFLoader 会塞进 userData。
       拿不到就退回内置值，不影响功能。 */
    let anchors = null;
    bodyGltf.scene.traverse((o) => {
      const raw = o.userData && o.userData.frogAnchorsJSON;
      if (!anchors && typeof raw === 'string') {
        try {
          anchors = JSON.parse(raw);
        } catch (err) {
          console.warn('[奶蛙] frogAnchorsJSON 解析失败，使用内置锚点', err);
        }
      }
    });
    body.computeBoundingSphere();
    if (hand) hand.computeBoundingSphere();
    if (leg) leg.computeBoundingSphere();
    FROG_MODEL.body = body;
    FROG_MODEL.hand = hand || null;
    FROG_MODEL.leg = leg || null;
    FROG_MODEL.anchors = anchors || null;

    /* 阶段 3：留住 SkinnedMesh 模板（骨骼/蒙皮/形变的宿主）。
       注意这是**三个独立 Skeleton**：body 4 骨 + 每条腿 3 骨（腿骨自带根），
       按名去重共 10 根 —— qa 独立复核确认过，接线时要把腿骨挂到 body 的 root 下。 */
    let bodySkinned = null;
    bodyGltf.scene.traverse((o) => {
      if (!bodySkinned && o.isSkinnedMesh) bodySkinned = o;
    });
    let legSkinnedL = null;
    let legSkinnedR = null;
    if (legGltf) {
      legGltf.scene.traverse((o) => {
        if (!o.isSkinnedMesh) return;
        if (!legSkinnedL) legSkinnedL = o;
        else if (!legSkinnedR) legSkinnedR = o;
      });
    }
    FROG_MODEL.bodySkinned = bodySkinned;
    FROG_MODEL.legSkinnedL = legSkinnedL;
    FROG_MODEL.legSkinnedR = legSkinnedR;
    /* 阶段 3：克隆用的**整棵场景**模板（骨骼与蒙皮是兄弟节点，只克隆 mesh 会丢骨架） */
    FROG_MODEL.rigSceneBody = bodyGltf.scene;
    FROG_MODEL.rigSceneLeg = legGltf ? legGltf.scene : null;
    FROG_MODEL.tris = Math.round(
      ((body.index ? body.index.count : body.attributes.position.count) / 3)
    );
    /* 已缓存的 Lathe 几何必须清掉，否则同一个 key 永远命中旧几何 */
    BODY_GEO.clear();
    FROG_MODEL.ready = true;
    /* 通知已经在场景里的模型（玩家）换装 */
    for (const cb of FROG_READY_CBS.splice(0)) {
      try {
        cb();
      } catch (err) {
        console.warn('[奶蛙] onFrogModelReady 回调异常：', err);
      }
    }
    return true;
  }).catch((err) => {
    FROG_MODEL.error = err;
    console.warn('[奶蛙] glb 身体加载失败，回退 Lathe 几何：', err);
    return false;
  }).then((ok) => {
    FROG_MODEL.loading = null;
    return ok;
  });
  return FROG_MODEL.loading;
}

/** 手掌原型几何（掌 + 4 指）；glb 没就绪时返回 null。 */
export function getHandGeo() {
  return FROG_MODEL.ready ? FROG_MODEL.hand : null;
}

/** 腿原型几何（原点=髋关节，脚底 -0.755，脚掌深色在顶点色里）；没就绪返回 null。 */
export function getLegGeo() {
  return FROG_MODEL.ready ? FROG_MODEL.leg : null;
}

/* 眼睛/嘴的锚点：来自 glb 的 extras.frogAnchorsJSON（游戏坐标 x,y上,z后）。
   glb 没就绪时返回一份写死的默认值（数值取自 build_stats.json，和导出的一致），
   这样 Lathe 回退路径也能用同一套坐标放五官。 */
const FROG_ANCHORS_FALLBACK = {
  eyeL: [-0.1115, 1.9241, -0.2407],
  eyeR: [0.1115, 1.9241, -0.2407],
  eyeLSocket: [-0.1001, 1.9114, -0.2099],
  eyeRSocket: [0.1001, 1.9114, -0.2099],
  eyeRadius: 0.088,
  mouth: [0.0, 1.845, -0.2464],
  height: 2.07
};

export function getFrogAnchors() {
  return FROG_MODEL.anchors || FROG_ANCHORS_FALLBACK;
}

/* 把 glb 的权重烤成顶点色。克隆一份再改，别动共享的源几何。 */
function bodyGeoFromModel(cfg) {
  const bellyHex = cfg.belly || 0xeadfc8;
  const key = 'glb|' + cfg.color + '|' + bellyHex;
  const cached = BODY_GEO.get(key);
  if (cached) return cached;
  const src = FROG_MODEL.body;
  if (!src) return null;

  const geo = src.clone();
  /* 阶段 3 起 glb 里带 morph target（呼吸）。在骨骼/形变接线完成之前，
     身体仍然是**普通 Mesh** —— 而普通 Mesh 没有 `morphTargetInfluences`，
     three 的渲染器会直接抛 "Cannot read properties of undefined (reading 'length')"。
     所以这里把 morphAttributes 摘掉；接线时改为 SkinnedMesh 再放开。 */
  if (geo.morphAttributes) geo.morphAttributes = {};
  /* glb 的 COLOR_0：R = 肚皮权重，**G = 爪掩码**（build_frog.py 2026-11-10 起），
     B = 归一化高度。G 原来是"正面权重"，但运行时只读 R，所以腾出来当爪掩码。
     参考图里手和脚明显比身体深一大截（暗灰橄榄），到掌/指这一段就该换色，
     否则三根手指和手臂同色，看起来还是"手臂尖端分了个叉"。 */
  const w = geo.attributes.color;
  if (!w) return null;
  const n = w.count;
  const colors = new Float32Array(n * 3);
  const bodyC = new THREE.Color(cfg.color);
  const bellyC = new THREE.Color(bellyHex);
  const clawHex = cfg.claw || 0x5a4a35;
  const clawC = new THREE.Color(clawHex);
  const tmp = new THREE.Color();
  for (let i = 0; i < n; i += 1) {
    if (w.getY(i) > 0.5) {
      tmp.copy(clawC);
    } else {
      const mix = Math.min(1, Math.max(0, w.getX(i))) * 0.94;
      tmp.copy(bodyC).lerp(bellyC, mix);
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  BODY_GEO.set(key, geo);
  return geo;
}

/**
 * 奶蛙身体几何。
 * @param {object} cfg { color, belly?, topY? }
 *   topY：把头顶在 topY 处收成圆顶 —— 第一人称身体用。相机在头内部，
 *         留着完整头顶的话低头会直接看穿"内部"（用户说的穿模就是这个）。
 */
export function getBodyGeo(cfg) {
  const topY = cfg.topY || 0;
  const bellyHex = cfg.belly || 0xeadfc8;
  const key = cfg.color + '|' + bellyHex + '|' + topY;
  if (BODY_GEO.has(key)) return BODY_GEO.get(key);

  /* 阶段 1：优先用 Blender 重建的 glb 身体（圆润、有真嘴缝）。
     · topY（第一人称截断身体）继续走 Lathe：那条路径要按 topY 动态裁剖面、
       再做斜肩收顶，glb 里没有这份数据，也不需要。
     · glb 还没就绪时顺手在后台预加载一次（不阻塞、不报错），
       加载完成后 BODY_GEO 会被清空，之后新生成的敌人自动用高模。 */
  if (!topY) {
    if (FROG_MODEL.ready) {
      const geo = bodyGeoFromModel(cfg);
      if (geo) return geo;
    } else if (FROG_AUTO_PRELOAD && !FROG_MODEL.loading && !FROG_MODEL.error) {
      preloadFrogModel();
    }
  }

  let profile = FROG_PROFILE;
  if (topY) {
    /* 保留 topY 以下的部分，再从末点用余弦收到轴上，形成圆润的肩顶 */
    profile = FROG_PROFILE.filter((p) => p[1] <= topY - 0.18);
    const last = profile[profile.length - 1];
    const steps = 5;
    for (let k = 1; k <= steps; k += 1) {
      const t = k / steps;
      const r = last[0] * Math.cos(t * Math.PI * 0.5);
      const y = last[1] + (topY - last[1]) * t;
      profile = profile.concat([[Math.max(0.001, r), y]]);
    }
  }

  const pts = smoothProfile(profile, 3);
  const geo = new THREE.LatheGeometry(pts, 40);

  /* Lathe 是严格的旋转对称体：正面和背面一样鼓，所以永远做不出"肚腩往前顶、后背平"。
     这里在顶点层做前后不对称位移，比换建模软件便宜，也比继续调剖面准。
     - 肚腩：y~1.12 前侧外顶 7.5cm，后背同时压平 2cm
     - 头：y~1.86 整体外扩，前额多鼓、后脑少一点 */
  const vb = geo.attributes.position;
  for (let i = 0; i < vb.count; i += 1) {
    const x = vb.getX(i);
    const y = vb.getY(i);
    const z = vb.getZ(i);
    const r = Math.hypot(x, z) || 1e-4;
    const front = Math.max(0, -z / r);
    const back = Math.max(0, z / r);
    const belly = Math.exp(-Math.pow((y - 1.12) / 0.24, 2));
    const head = Math.exp(-Math.pow((y - 1.86) / 0.15, 2));
    const grow = belly * (0.075 * front - 0.022 * back)
      + head * (0.055 * (0.55 + 0.45 * front) - 0.012 * back);
    const k = (r + grow) / r;
    /* 第一人称身体（topY）：把封口做成"前低后高的斜肩"。
       平顶从相机上方看就是一个大白盘贴脸；前侧压低 13cm 之后，
       低头看到的是有纵深的胸前斜坡，而不是一个圆盖。 */
    let ny = y;
    if (topY && y > topY - 0.28) {
      const w = Math.min(1, (y - (topY - 0.28)) / 0.28);
      ny = y - 0.13 * front * w * w;
    }
    vb.setXYZ(i, x * k, ny, z * k);
  }
  vb.needsUpdate = true;
  geo.computeVertexNormals();

  /* 顶点色烘焙肚皮：front = 顶点朝向正面的程度，wy = 纵向窗口 */
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const bodyC = new THREE.Color(cfg.color);
  const bellyC = new THREE.Color(bellyHex);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z) || 1e-4;
    const front = Math.max(0, Math.min(1, -z / r));                       // 1 = 正前
    const winLow = Math.max(0, Math.min(1, (y - 0.66) / 0.22));
    const winHigh = Math.max(0, Math.min(1, ((topY || 1.46) - y) / (topY ? 0.10 : 0.24)));
    const mix = Math.pow(front, 2.0) * winLow * winHigh;
    tmp.copy(bodyC).lerp(bellyC, mix * 0.94);
    /* 第一人称身体的顶部要压暗一点：那里正对天光，不加 AO 就是一大片过曝的白 */
    if (topY) {
      const ao = 1 - 0.20 * Math.max(0, Math.min(1, (y - (topY - 0.34)) / 0.34));
      tmp.multiplyScalar(ao);
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  BODY_GEO.set(key, geo);
  return geo;
}

export function getGeo() {
  if (GEO) return GEO;
  GEO = {
    head: new THREE.SphereGeometry(0.22, 12, 10),   // 只做命中判定，material 为不可见
    /* 眼球尺寸跟 glb 导出的 anchor.eyeRadius 对齐（0.088）：
       阶段 2 起眼窝是烧在身体上的浅碟，眼球必须填满碟口才不像贴上去的球。
       旧值 0.064 在连续曲面旁边看起来就是两颗黑米粒。 */
    eye: new THREE.SphereGeometry(0.088, 18, 16),
    pupil: new THREE.SphereGeometry(0.040, 14, 12),
    mouth: new THREE.BoxGeometry(0.230, 0.018, 0.020),
    toe: new THREE.SphereGeometry(0.045, 8, 6),
    lid: new THREE.SphereGeometry(0.092, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.34),
    finger: new THREE.CapsuleGeometry(0.024, 0.055, 3, 6),
    leg: new THREE.CapsuleGeometry(0.095, 0.30, 5, 12),
    foot: new THREE.SphereGeometry(1, 16, 12),
    ring: new THREE.RingGeometry(0.62, 0.86, 32),
    ringFill: new THREE.CircleGeometry(0.62, 28)
  };
  return GEO;
}

/* ============ 奶蛙材质工厂（阶段 2 P1：糖霜感 + 画质回退） ============

   为什么要有工厂而不是直接 new：
     高画质用 MeshPhysicalMaterial（clearcoat + sheen 做"半透糖霜"），
     手机上这两个 BRDF 项是实打实的着色器开销。低画质必须能退回
     MeshStandardMaterial —— 视觉差别只有高光形状，帧率差别是两位数的。

   用法（main.js 侧）：
     import { setFrogQuality, makeFrogMaterial } from './enemies.js';
     setFrogQuality(effectiveQuality() !== 'low');   // 初始化 + 画质切换时各调一次
     材质工厂会自动跟随；也可以显式 makeFrogMaterial('body', { high:false })。
   注意：切换只影响**之后新生成**的敌人，已在场的不换材质（避免运行中重编译着色器掉帧）。

   三个 kind：
     'body'  肚皮走顶点色，最需要糖霜感（半透 + 低对比高光）
     'skin'  手脚/眼睑：同色系实心，糖霜弱一点
     'eye'   湿亮（clearcoat 拉满、粗糙度很低）
     'limb'  深棕脚掌等：几乎不要糖霜，只要一点润
=================================================================== */
let FROG_HIGH_QUALITY = true;

export function setFrogQuality(high) {
  FROG_HIGH_QUALITY = !!high;
}

export function getFrogQuality() {
  return FROG_HIGH_QUALITY;
}

/**
 * @param {'body'|'skin'|'eye'|'limb'} kind
 * @param {object} opts { color, vertexColors, emissive, emissiveIntensity,
 *                        roughness, metalness, sheenColor, high }
 * @returns {THREE.MeshStandardMaterial|THREE.MeshPhysicalMaterial}
 */
export function makeFrogMaterial(kind = 'body', opts = {}) {
  const high = opts.high === undefined ? FROG_HIGH_QUALITY : !!opts.high;
  const p = {
    color: opts.color === undefined ? 0xffffff : opts.color,
    vertexColors: !!opts.vertexColors,
    roughness: opts.roughness === undefined ? 0.50 : opts.roughness,
    metalness: opts.metalness === undefined ? 0.02 : opts.metalness
  };
  if (opts.emissive !== undefined) p.emissive = opts.emissive;
  if (opts.emissiveIntensity !== undefined) p.emissiveIntensity = opts.emissiveIntensity;

  if (!high) {
    /* 低画质没有 clearcoat/sheen，只能靠 roughness 表达"软"。 */
    const m = new THREE.MeshStandardMaterial(p);
    if (kind === 'body') { m.roughness = 0.80; m.envMapIntensity = 0.3; }
    if (kind === 'skin') { m.roughness = 0.84; m.envMapIntensity = 0.28; }
    return m;
  }

  const mat = new THREE.MeshPhysicalMaterial(p);
  switch (kind) {
    case 'body':
      /* 用户 2026-11-10："奶蛙的质感是软软的"。参考图（3D 四视图）确实是
         **哑光软糖**：高光很宽、边缘几乎没有硬反光、整体像一块软塑/奶油。
         原来的配方（roughness 0.52 + clearcoat 0.26）读起来是"光面塑料球"。
         改法：
           · roughness 0.52 → 0.78：高光面变大、边变化 —— 这是"软"的第一来源；
           · clearcoat 0.26 → 0.06：去掉那层硬壳反射；
           · sheen 0.34 → 0.72、sheenRoughness 0.85：绒毛/糖霜感的边缘光，
             正好补回"哑光之后显得干"的问题；
           · envMapIntensity 0.35：不让环境贴图在肚皮上打出镜面斑点。 */
      mat.roughness = opts.roughness === undefined ? 0.78 : opts.roughness;
      mat.clearcoat = 0.06;
      mat.clearcoatRoughness = 0.88;
      mat.sheen = 0.72;
      mat.sheenRoughness = 0.85;
      mat.sheenColor = new THREE.Color(opts.sheenColor === undefined ? 0xfff3dc : opts.sheenColor);
      mat.envMapIntensity = 0.35;
      break;
    case 'skin':
      /* 手臂/腿：比身体更哑一点，参考图里四肢没有明显高光 */
      mat.clearcoat = 0.04;
      mat.clearcoatRoughness = 0.9;
      mat.sheen = 0.55;
      mat.sheenRoughness = 0.88;
      mat.envMapIntensity = 0.3;
      mat.sheenColor = new THREE.Color(opts.sheenColor === undefined ? 0xfff1d8 : opts.sheenColor);
      break;
    case 'eye':
      /* 眼球要"湿"：高 clearcoat + 低粗糙度，但别加 sheen（会糊一层雾） */
      mat.roughness = opts.roughness === undefined ? 0.20 : opts.roughness;
      mat.clearcoat = 0.9;
      mat.clearcoatRoughness = 0.10;
      break;
    case 'limb':
    default:
      mat.clearcoat = 0.10;
      mat.clearcoatRoughness = 0.7;
      break;
  }
  return mat;
}

/* 收集一只敌人身上所有需要跟着淡出的材质。
   MeshBasicMaterial 排除掉：枪口火光 / 脚下预警环这些是自发光贴片，
   自己有一套 opacity 动画（叠加混合），跟着淡会闪烁。 */
function collectFadeMaterials(group) {
  const set = new Set();
  group.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m || m.isMeshBasicMaterial) continue;
      set.add(m);
    }
  });
  return [...set];
}

/* ============ 阶段 3 调试接口（骨骼/形变验收用） ============

   qa-runner 的 `--stage3` 需要 6 个钩子才能自动断言，否则只能看渲染图。
   正式位置是 `window.__NAIWA_FPS_DEBUG__`（main.js，等 Lead 批 2 行），
   但为了不阻塞他写脚本，这里**自注册一个能力相同的全局**：

     window.__FROG_RIG_DEBUG__ = { rigEnabled, setAnimEnabled, setAnimTime,
                                   boneInfo, poseBBox, morphInfo, shadowProxyInfo }

   接线完成后 `makeFrogDebugHooks({ player, enemyMgr, shadowProxy })` 返回**同一组函数**
   （接上真实 rig 数据），Lead 一行 `Object.assign(__NAIWA_FPS_DEBUG__, …)` 即可。
   在那之前，这些接口读的是**已加载资产的骨架**（够验 #1/#2/#3，其余返回 null + reason），
   这样 qa 可以先把断言框架跑起来，不会因为等 main.js 而卡住。

   动画时钟也是这里：所有骨骼/morph 姿态都走 FROG_ANIM，不用 performance.now()，
   冻结后姿态可复现（qa 第 1 个钩子的全部意义）。 */
/* 骨骼驱动总开关：默认**关**（现网行为完全等于阶段 2）。
   qa 用 setFrogRigEnabled(true) 打开后，之后新生成的敌人/玩家才会挂 rig；
   这样在 Lead 批 main.js 之前不可能打坏现网。

   ⚠️ 用法约定（qa 移动端实测后定的，见 MODEL.md §22）：
   · **不要绑画质档**：rig 的代价只是"换 skinned shader program + 每顶点 8B 蒙皮属性"，
     不增 draw call、不增三角形（桌面 A/B delta 0，移动端同为 0 量级），低画质关掉并不会更快。
   · **整局生命周期内恒定**：运行中切换会走"重填"路径，而阶段 3 的三条缺陷全部出在这条路径上
     （已修并回归，但没必要反复走）。真要分设备，在开局前决定。
   · 开启顺序：**先敌人侧**（影子走 castShadow，天生同步）；**玩家侧等 shadowProxy 接线后**再开。 */
let FROG_RIG_ENABLED = false;

/* rig 开关变化回调：玩家模型是在启动时构建的（那时开关多半还没开），
   打开开关后必须**重填一次**才会有骨架。playerModel 用这个回调自动重填。 */
const FROG_RIG_TOGGLE_CBS = [];
export function onFrogRigEnabledChange(cb) {
  if (typeof cb === 'function') FROG_RIG_TOGGLE_CBS.push(cb);
}

export function setFrogRigEnabled(v) {
  const next = !!v;
  const changed = next !== FROG_RIG_ENABLED;
  FROG_RIG_ENABLED = next;
  if (changed) {
    for (const cb of FROG_RIG_TOGGLE_CBS) {
      try {
        cb(next);
      } catch (err) {
        console.warn('[奶蛙] rig 开关回调异常：', err);
      }
    }
  }
  return FROG_RIG_ENABLED;
}

const FROG_ANIM = { enabled: true, t: 0 };

export function setFrogAnimClock(enabled, t) {
  if (enabled !== undefined) FROG_ANIM.enabled = !!enabled;
  if (t !== undefined) FROG_ANIM.t = Number(t) || 0;
  return { enabled: FROG_ANIM.enabled, t: FROG_ANIM.t };
}

/* 资产级骨架信息：三个 Skeleton 各自独立（qa 独立复核出的 A 条），
   count 必须按**名字去重**，不能用 skeleton.bones.length 直接相加。 */
function assetSkeletons() {
  const list = [
    ['body', FROG_MODEL.bodySkinned],
    ['leg_L', FROG_MODEL.legSkinnedL],
    ['leg_R', FROG_MODEL.legSkinnedR]
  ];
  return list.filter(([, m]) => !!m && m.isSkinnedMesh);
}

/**
 * @param {object} opts { player, enemyMgr, shadowProxy } —— 全可选。
 *   传了就能读到真实运行中的 rig；不传就退化成资产级信息。
 *
 * ⚠️ 语义约定（qa 要求，防止假绿）：
 *   · `kind === 'asset'`（或省略）→ 读**已加载的资产模板**，返回 `source:'asset'`
 *   · `kind === 'player' | 'enemy[:n]'` → 只读**运行时 rig**，返回 `source:'rig'`
 *   · 运行时 rig 不存在时，**绝不回退到资产模板**，而是返回
 *     `{ available:false, reason:'rig disabled' | '<kind> rig not implemented', kind }`
 *   —— 否则"还没接线"会被断言 #1/#2 判成通过。
 *   所有返回值都是对象（不再有裸 null），qa 只需看 `available` / `source`。
 */
/* 运行时目标注册表：自注册的钩子没有 enemyMgr / player 引用，
   由 EnemyManager 构造和 buildFrog() 分别把实例写进来 —— 这样
   `window.__FROG_RIG_DEBUG__` 不用等 main.js 接线就能读到真实 rig。 */
const FROG_LIVE = { enemyMgr: null, player: null, shadowProxy: null };

export function registerFrogRigTargets(o = {}) {
  if (o.enemyMgr !== undefined) FROG_LIVE.enemyMgr = o.enemyMgr;
  if (o.player !== undefined) FROG_LIVE.player = o.player;
  if (o.shadowProxy !== undefined) FROG_LIVE.shadowProxy = o.shadowProxy;
  return { ...FROG_LIVE };
}

/* 每根骨相对 **rest** 的旋转角（qa #7 的判据要它：整角色 AABB 高度对腿摆不敏感，
   因为脚只抬 3.3mm、顶不动 2.07 的头顶 → "≤±6%" 会变成空断言）。
   同时给出 rest/当前四元数，qa 想自己算交叉验证也行。 */
export function frogPoseInfo(rig) {
  const out = [];
  const q = new THREE.Quaternion();
  for (const b of rig.bones) {
    const rest = (rig.restQ && rig.restQ.get(b.name)) || null;
    let angleRad = 0;
    if (rest) {
      q.copy(rest).invert().multiply(b.quaternion);
      angleRad = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
    }
    out.push({
      name: b.name,
      angleRad: +angleRad.toFixed(5),
      restQuat: rest ? [rest.x, rest.y, rest.z, rest.w].map((v) => +v.toFixed(5)) : null,
      quat: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w].map((v) => +v.toFixed(5))
    });
  }
  return out;
}

export function isFrogRigEnabled() {
  return FROG_RIG_ENABLED;
}

/* 玩家影子替身：**必须和身体共享同一个 Skeleton 对象**，否则玩家一动影子就停在 rest。
   main.js 只要一行：`const proxyBody = makeShadowProxy(playerFull, proxyMat); shadowProxy.add(proxyBody);`
   —— 把 bind() 封在这里，避免调用方手拼 bindMatrix（用错会让影子缩放错位）。 */
export function makeShadowProxy(parts, proxyMat) {
  /* ⚠️ 入口必须硬校验：qa 实测过"误传 rig 根 Group"时函数**不抛错**、
     返回一个没有 geometry/skeleton 的普通对象 → 接线"成功"但影子不显示，
     属于最难查的静默失败。宁可在这里抛。 */
  if (!parts || !parts.body) {
    throw new Error('makeShadowProxy: parts.body 缺失（要传 buildFrog() 的返回值，不是 group / rig）');
  }
  const body = parts.body;
  if (!body.geometry) {
    throw new Error('makeShadowProxy: parts.body 不是 Mesh（缺 geometry）');
  }
  const mat = proxyMat || new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  let proxy;
  if (body.isSkinnedMesh && body.skeleton) {
    proxy = new THREE.SkinnedMesh(body.geometry, mat);
    proxy.bind(body.skeleton, body.bindMatrix);
    /* bindMode 必须跟 body 一致：Attached / Detached 在"骨骼整体位移或缩放"
       （玩家 scale 变化、被推挤）时会不同步，而静止/纯旋转看不出来。 */
    proxy.bindMode = body.bindMode || 'attached';
  } else {
    proxy = new THREE.Mesh(body.geometry, mat);
  }
  proxy.castShadow = true;
  proxy.frustumCulled = false;
  proxy.name = 'frog_shadow_proxy';
  proxy.__proxyMesh = proxy;
  proxy.__bodyRef = body;
  return proxy;
}

export function makeFrogDebugHooks(opts = {}) {
  const pick = (k) => (opts[k] !== undefined && opts[k] !== null ? opts[k] : FROG_LIVE[k]);

  /* reason 必须能一眼区分"忘了开开关"和"功能还没做"（qa 排查时的第一眼信息）：
       rig disabled                  → 开关没开
       player/enemy rig not implemented → 开关开着，但对应 rig 还没做出来 */
  const unavailable = (kind) => {
    const k = kind || 'asset';
    let reason;
    if (!FROG_RIG_ENABLED) {
      reason = 'rig disabled';
    } else if (k === 'player') {
      reason = 'player rig not implemented';
    } else {
      reason = 'enemy rig not implemented';
    }
    return { available: false, kind: k, reason, source: 'none', rigEnabled: FROG_RIG_ENABLED };
  };

  /* ---- kind 寻址（qa 要求：enemy:<id> 用**敌人 id**，与 spawnEnemy/getState 同一套）----
       'asset'          → 资产模板
       'player'         → 玩家 rig
       'enemy'          → 聚合：返回第一只**活着的** rig（另附 rigs 列表）
       'enemy:<id>'     → 按 id 精确取；尸体返回 'dead'（调用方转成 reason:'enemy dead'）
       'enemy:list'     → 可用 id 列表                                           */
  const liveList = () => {
    const mgr = pick('enemyMgr');
    return (mgr && mgr.list) || [];
  };
  const findEnemy = (id) => liveList().find((e) => Number(e.id) === Number(id)) || null;

  const rigOf = (kind) => {
    const k = kind || 'asset';
    if (k === 'player') {
      const pl = pick('player');
      return (pl && pl.rig) || null;
    }
    if (k === 'enemy' || k === 'enemy:list') {
      const e = liveList().find((x) => x.state !== 'dead' && x.rig);
      return (e && e.rig) || null;
    }
    if (k.startsWith('enemy:')) {
      const e = findEnemy(k.slice(6));
      if (!e) return null;
      if (e.state === 'dead') return 'dead';
      return e.rig || null;
    }
    return null;
  };

  /* 尸体/未找到要能区分，qa 绝不能测到尸体 */
  const rigOrReason = (kind) => {
    const r = rigOf(kind);
    if (r === 'dead') return { rig: null, res: { available: false, kind, reason: 'enemy dead', source: 'none', rigEnabled: FROG_RIG_ENABLED } };
    if (!r) return { rig: null, res: unavailable(kind) };
    return { rig: r, res: null };
  };

  const boneInfoFromRig = (rig, kind) => {
    /* 运行时同样**按名去重**：3 个 Skeleton 里 upperLeg_L 只算一次。
       （qa 提醒过：将来若腿骨与身体共享 spine，flatMap + length 会算错。） */
    const names = [...new Set(rig.bones.map((b) => b.name))];
    return {
      available: true,
      source: 'rig',
      kind,
      count: names.length,
      names,
      skinnedMeshes: rig.meshes.map((m) => ({
        name: m.name,
        verts: m.geometry.attributes.position.count,
        hasSkinIndex: !!m.geometry.attributes.skinIndex,
        hasSkinWeight: !!m.geometry.attributes.skinWeight
      })),
      attached: rig.attached.map((a) => ({ name: a.name, bone: a.bone.name }))
    };
  };

  return {
    rigEnabled: () => !!FROG_RIG_ENABLED,
    setFrogRigEnabled: (v) => setFrogRigEnabled(v),
    setAnimEnabled: (bool) => setFrogAnimClock(bool, undefined).enabled,
    setAnimTime: (t) => {
      setFrogAnimClock(undefined, t);
      for (const r of allRigs(opts)) updateFrogRig(r, 0);
      return FROG_ANIM.t;
    },
    boneInfo: (kind) => {
      const k = kind || 'asset';
      if (k === 'asset') {
        const sk = assetSkeletons();
        const names = [...new Set(sk.flatMap(([, m]) => m.skeleton.bones.map((b) => b.name)))];
        return {
          available: true,
          source: 'asset',
          kind: 'asset',
          count: names.length,
          names,
          skinnedMeshes: sk.map(([name, m]) => ({
            name,
            verts: m.geometry.attributes.position.count,
            hasSkinIndex: !!m.geometry.attributes.skinIndex,
            hasSkinWeight: !!m.geometry.attributes.skinWeight
          })),
          attached: []
        };
      }
      const { rig, res } = rigOrReason(k);
      if (res) return res;
      if (k === 'enemy' || k === 'enemy:list') {
        /* 聚合：先给一份"第一只"的完整信息（方便老断言直接读），再附 rigs 列表 */
        const base = boneInfoFromRig(rig, 'enemy');
        const rigs = liveList()
          .filter((e) => e.state !== 'dead' && e.rig)
          .map((e) => ({
            id: e.id,
            type: e.type,
            count: [...new Set(e.rig.bones.map((b) => b.name))].length
          }));
        return { ...base, aggregate: true, rigs };
      }
      return boneInfoFromRig(rig, k);
    },
    /* qa #7 的新判据：每根骨相对 rest 的旋转角 */
    poseInfo: (kind) => {
      const { rig, res } = rigOrReason(kind);
      if (res) return res;
      return { available: true, source: 'rig', kind, bones: frogPoseInfo(rig) };
    },
    /* 网格审计：qa 抓过"玩家 body 渲染两份"（重填时旧 Mesh 没移除），
       这里直接数一遍 player 子树里的 4976 顶点网格，方便回归。 */
    meshAudit: () => {
      const pl = pick('player');
      if (!pl || !pl.group) return { available: false, reason: 'player not built' };
      let plain = 0;
      let skinned = 0;
      let total = 0;
      let eyeMeshes = 0;
      pl.group.traverse((o) => {
        if (!o.isMesh) return;
        total += 1;
        const n = o.geometry && o.geometry.attributes.position
          ? o.geometry.attributes.position.count
          : 0;
        if (n === 4976) {
          if (o.isSkinnedMesh) skinned += 1;
          else plain += 1;
        }
        /* 眼睛/瞳孔/眼睑/高光是否还在（qa 抓的 ON→OFF 丢 headGroup 那条） */
        let p = o.parent;
        while (p && p !== pl.group) {
          if (p.name === 'eyeGroup') {
            eyeMeshes += 1;
            break;
          }
          p = p.parent;
        }
      });
      return { available: true, bodyPlain: plain, bodySkinned: skinned, eyeMeshes, meshes: total };
    },
    /* qa 要的"可用 id 列表"，免得靠猜 */
    rigList: () => ({
      available: !!FROG_RIG_ENABLED,
      rigEnabled: FROG_RIG_ENABLED,
      source: FROG_RIG_ENABLED ? 'rig' : 'none',
      reason: FROG_RIG_ENABLED ? null : 'rig disabled',
      player: !!(pick('player') && pick('player').rig),
      enemies: liveList()
        .filter((e) => e.state !== 'dead')
        .map((e) => ({ id: e.id, type: e.type, hasRig: !!e.rig }))
    }),
    poseBBox: (kind, part) => {
      const { rig, res } = rigOrReason(kind);
      if (res) return { ...res, part: part || 'all' };
      if (!rig.poseBBox) return { ...unavailable(kind), part: part || 'all' };
      return { available: true, source: 'rig', kind, part: part || 'all', ...rig.poseBBox(part) };
    },
    morphInfo: (kind) => {
      const k = kind || 'asset';
      const isAsset = k === 'asset';
      if (isAsset) {
        const rigless = null;
        void rigless;
      }
      const got = isAsset ? { rig: null, res: null } : rigOrReason(k);
      if (got.res) return got.res;
      const rig = got.rig;
      const meshes = isAsset ? assetSkeletons().map(([, m]) => m) : rig.meshes;
      const out = [];
      for (const m of meshes) {
        const infl = m.morphTargetInfluences;
        if (!infl) continue;
        const dict = m.morphTargetDictionary || {};
        const geo = m.geometry;
        const morph = (geo.morphAttributes && geo.morphAttributes.position) || [];
        morph.forEach((attr, i) => {
          let peak = 0;
          const rel = !!geo.morphTargetsRelative;
          const base = geo.attributes.position;
          for (let v = 0; v < attr.count; v += 1) {
            const dx = rel ? attr.getX(v) : attr.getX(v) - base.getX(v);
            const dy = rel ? attr.getY(v) : attr.getY(v) - base.getY(v);
            const dz = rel ? attr.getZ(v) : attr.getZ(v) - base.getZ(v);
            const d = Math.hypot(dx, dy, dz);
            if (d > peak) peak = d;
          }
          const name = Object.keys(dict).find((key) => dict[key] === i) || ('morph' + i);
          out.push({ name, influences: infl[i], min: 0, max: +(peak * 1000).toFixed(2) });
        });
      }
      return {
        available: true,
        source: isAsset ? 'asset' : 'rig',
        kind: k,
        morphs: out
      };
    },
    shadowProxyInfo: () => {
      const p = pick('shadowProxy');
      if (!p) return { available: false, reason: 'shadowProxy not wired' };
      const proxyMesh = p.__proxyMesh || null;
      const pl = pick('player');
      const body = pl && pl.body;
      const proxySkel = (proxyMesh && proxyMesh.skeleton) || null;
      const bodySkel = (body && body.skeleton) || null;
      return {
        available: true,
        skinned: !!(proxyMesh && proxyMesh.isSkinnedMesh),
        boneCount: proxySkel ? proxySkel.bones.length : 0,
        geometrySameAsBody: !!(proxyMesh && body && proxyMesh.geometry === body.geometry),
        /* qa 要求：必须是**同一个 Skeleton 对象**，不是"参数相同" */
        sameSkeletonAsBody: !!(proxySkel && bodySkel && proxySkel === bodySkel),
        /* bindMode 必须与 body 一致：Attached vs Detached 在"骨骼整体位移/缩放"
           （玩家 scale 变化、被推挤）时会不同步，而静止/纯旋转看不出来。
           makeShadowProxy 里已经复制了 body.bindMode，这里把它暴露出来直接断言，
           不必靠"改 scale 试"来发现。 */
        bindMode: proxyMesh ? proxyMesh.bindMode : null,
        bodyBindMode: body ? body.bindMode : null,
        sameBindMode: !!(proxyMesh && body && proxyMesh.bindMode === body.bindMode),
        sameBindMatrix: !!(proxyMesh && body && proxyMesh.bindMatrix && body.bindMatrix
          && proxyMesh.bindMatrix.equals(body.bindMatrix))
      };
    }
  };
}

function allRigs(opts) {
  const out = [];
  const pl = (opts && opts.player) || FROG_LIVE.player;
  const mgr = (opts && opts.enemyMgr) || FROG_LIVE.enemyMgr;
  if (pl && pl.rig) out.push(pl.rig);
  for (const e of ((mgr && mgr.list) || [])) {
    if (e.rig) out.push(e.rig);
  }
  return out;
}

/* 骨骼驱动：morph（呼吸）+ 极轻的骨摆动。时钟走 FROG_ANIM，可冻结/指定。
   接线阶段会在这里加 walk 相位；现在只做呼吸，保证 setAnimTime(t) 有确定性输出。 */
export function updateFrogRig(rig, dtMs) {
  if (!rig) return;
  if (FROG_ANIM.enabled) FROG_ANIM.t += (dtMs || 0) / 1000;
  const t = FROG_ANIM.t;

  /* ---- 走路相位（才是 #8a/#8c 的意义所在：腿真的在动）----
     qa 之前测到"腿完全不动、脚底恒 0"，就是因为这里只推了 morph。
     摆幅 0.10rad 是刻意的：腿长 0.755m，弧高 = 0.755×(1−cos0.10) ≈ 3.8mm，
     落在 qa 的 8c 上限（+12mm）之内，而且**向上抬**所以不会穿地（8a）。 */
  const WALK_PERIOD = 0.9;          // 秒
  const ph = (t / WALK_PERIOD) * Math.PI * 2;
  const SWING = 0.10;
  const byName = (n) => rig.bones.find((b) => b.name === n) || null;
  const AXIS_X = new THREE.Vector3(1, 0, 0);
  const AXIS_Y = new THREE.Vector3(0, 1, 0);
  const AXIS_Z = new THREE.Vector3(0, 0, 1);
  const _q = new THREE.Quaternion();
  /* 在静止四元数上叠加绕局部轴的增量（见 rig.restQ 的注释） */
  const poseBone = (bone, axis, angle) => {
    if (!bone) return;
    const rest = rig.restQ && rig.restQ.get(bone.name);
    if (rest) {
      bone.quaternion.copy(rest).multiply(_q.setFromAxisAngle(axis, angle));
    } else {
      bone.quaternion.setFromAxisAngle(axis, angle);
    }
  };
  for (const side of ['_L', '_R']) {
    const sgn = side === '_L' ? 1 : -1;
    const s = Math.sin(ph) * sgn;
    const up = byName('upperLeg' + side);
    const low = byName('lowerLeg' + side);
    const ft = byName('foot' + side);
    const knee = Math.max(0, -s) * 0.42;
    poseBone(up, AXIS_X, s * SWING);
    poseBone(low, AXIS_X, knee);
    poseBone(ft, AXIS_X, -(s * SWING + knee));
  }
  /* 躯干轻微反向摆（读起来像走路，而不是滑行） */
  poseBone(rig.chest, AXIS_Y, Math.sin(ph) * 0.05);
  poseBone(rig.spine, AXIS_Z, Math.cos(ph) * 0.02);

  /* ---- 呼吸 morph：t=0 必须 influence=0（qa 的 rest 定义）---- */
  for (const m of rig.meshes) {
    const infl = m.morphTargetInfluences;
    if (!infl || !infl.length) continue;
    const dict = m.morphTargetDictionary || {};
    const key = Object.keys(dict).find((k) => /breath/i.test(k)) || null;
    const idx = key !== null ? dict[key] : 0;
    if (idx === undefined || idx === null) continue;
    const v = 0.5 - 0.5 * Math.cos((t / 3.2) * Math.PI * 2);
    infl[idx] = v;
  }
  if (rig.root) {
    /* 骨盆微浮动同样 t=0 归零（1−cos 而不是 sin） */
    const s = 0.5 - 0.5 * Math.cos((t / 3.2) * Math.PI * 2);
    rig.root.position.z = -s * 0.0012;   // 0.12cm，仅模型空间微动
  }
}

/* 自注册（见本段开头说明）：qa 可以先跑断言框架，不必等 main.js。 */
if (typeof window !== 'undefined') {
  try {
    window.__FROG_RIG_DEBUG__ = makeFrogDebugHooks({});
  } catch (err) {
    console.warn('[奶蛙] 自注册 __FROG_RIG_DEBUG__ 失败', err);
  }
}

let _uid = 1;

/* ============ 阶段 3：每敌一套骨骼 rig（默认关闭，setFrogRigEnabled(true) 打开） ============

   资产事实（qa 独立复核）：一只角色是 **3 个独立 Skeleton** —— body 4 骨、每条腿 3 骨，
   腿骨**自带根**。所以这里必须：
     ① `SkeletonUtils.clone()` 克隆整棵场景（骨骼 + 蒙皮 + skeleton 一起），每敌独立；
     ② 克隆后把 `upperLeg_L/R` 用 `Object3D.attach()` **重挂到 body 的 `root` 骨下**
        （不重挂的话转身/位移时腿会留在原地）；
     ③ 几何按 cfg 重新烤顶点色，但**保留 morph**（呼吸）。
   返回的 rig 供 `updateFrogRig()` 驱动、供调试钩子读。 */

/* 骨架几何：和 bodyGeoFromModel 同样烤色，但**不摘 morph**（这条路径会走 SkinnedMesh） */
function bodyGeoForRig(cfg) {
  const bellyHex = cfg.belly || 0xeadfc8;
  const key = 'rig|' + cfg.color + '|' + bellyHex;
  const cached = BODY_GEO.get(key);
  if (cached) return cached;
  const src = FROG_MODEL.body;
  if (!src) return null;
  const geo = src.clone();
  const w = geo.attributes.color;
  if (!w) return null;
  const n = w.count;
  const colors = new Float32Array(n * 3);
  const bodyC = new THREE.Color(cfg.color);
  const bellyC = new THREE.Color(bellyHex);
  const tmp = new THREE.Color();
  for (let i = 0; i < n; i += 1) {
    const mix = Math.min(1, Math.max(0, w.getX(i))) * 0.94;
    tmp.copy(bodyC).lerp(bellyC, mix);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  BODY_GEO.set(key, geo);
  return geo;
}

function findSkinned(root) {
  const out = [];
  root.traverse((o) => {
    if (o.isSkinnedMesh) out.push(o);
  });
  return out;
}

/**
 * 给一只敌人做独立骨架。
 * @returns {null|{root, bones, meshes, attached, poseBBox, head, chest}}
 */
export function makeEnemyRig(cfg) {
  if (!FROG_RIG_ENABLED) return null;
  const bodyTpl = FROG_MODEL.rigSceneBody;
  const legTpl = FROG_MODEL.rigSceneLeg;
  if (!bodyTpl) return null;

  const bodyRootObj = SkeletonUtils.clone(bodyTpl);
  const bodyMesh = findSkinned(bodyRootObj)[0];
  if (!bodyMesh) return null;
  const bakedGeo = bodyGeoForRig(cfg);
  if (bakedGeo) {
    bodyMesh.geometry = bakedGeo;
    /* 关键：**用单位矩阵重绑**。
       导出器给 mesh 节点的 matrixWorld 里带了一点（~0.1°）残余旋转，
       默认 bindMatrix 取的是那个矩阵，静置蒙皮就会偏离模型空间 1mm 量级
       （实测 z 差 1.02mm，qa 的 #13 门槛是 1mm）。
       几何本身与骨骼都在同一个 Y-up 模型空间里，单位 bindMatrix 才是正确语义。 */
    bodyMesh.position.set(0, 0, 0);
    bodyMesh.quaternion.identity();
    bodyMesh.scale.set(1, 1, 1);
    bodyMesh.updateMatrixWorld(true);
    bodyMesh.bind(bodyMesh.skeleton, new THREE.Matrix4());
  }
  bodyMesh.frustumCulled = false;   // 蒙皮后包围球会随姿势失效，宁可不剔

  const holder = new THREE.Group();
  holder.name = 'frog_rig';
  holder.add(bodyRootObj);

  const bones = [...bodyMesh.skeleton.bones];
  const boneByName = (n) => bones.find((b) => b.name === n) || null;

  /* 腿：克隆整棵腿场景，把每条腿的 upperLeg 挂到 body 的 root 骨下 */
  const legMeshes = [];
  if (legTpl) {
    const legRootObj = SkeletonUtils.clone(legTpl);
    holder.add(legRootObj);
    for (const m of findSkinned(legRootObj)) {
      const isLeft = /_l$/i.test(m.name) || m.skeleton.bones.some((b) => /_L$/.test(b.name));
      const sx = isLeft ? -1 : 1;
      /* 腿骨架原点=髋：整棵腿（armature 节点）搬到 (±0.125, 0.755, 0) */
      const armNode = m.parent && m.parent !== legRootObj ? m.parent : m;
      armNode.position.set(sx * 0.125, 0.755, 0);
      m.frustumCulled = false;
      legMeshes.push(m);
      for (const b of m.skeleton.bones) bones.push(b);
    }
  }

  holder.updateMatrixWorld(true);

  /* 静止四元数要在**任何动画之前**采：腿骨在静止姿态就带 180° 翻转换向
     （骨 Y 指向下），直接写 rotation.x 会覆盖这层朝向（实测腿翻上去、脚底 y 到 640mm）。 */
  const restQ = new Map();
  for (const b of bones) restQ.set(b.name, b.quaternion.clone());

  /* ② 腿骨重挂到 root（qa #14） */
  const rootBone = boneByName('root');
  if (rootBone) {
    for (const b of bones) {
      if (/^upperLeg_/.test(b.name) && b.parent !== rootBone) rootBone.attach(b);
    }
    holder.updateMatrixWorld(true);
  }

  const rig = {
    root: rootBone,
    head: boneByName('head'),
    chest: boneByName('chest'),
    bones,
    meshes: [bodyMesh, ...legMeshes],
    attached: [],
    holder,
    /* 每根骨的**静止四元数**：腿骨在静止姿态就带 180° 翻转换向（骨 Y 指向下），
       直接写 rotation.x 会把这层朝向整个覆盖掉 —— 实测腿直接翻上去、
       脚底 y 跑到 640mm。所有动画都必须在静止四元数上**叠加增量**。 */
    restQ,
    poseBBox(part) {
      const pick = (!part || part === 'all')
        ? rig.meshes
        : part === 'body' ? [bodyMesh] : legMeshes;
      const box = new THREE.Box3();
      const v = new THREE.Vector3();
      const bodyInv = new THREE.Matrix4().copy(bodyMesh.matrixWorld).invert();
      for (const m of pick) {
        const g = m.geometry;
        if (m.isSkinnedMesh && typeof m.applyBoneTransform === 'function') {
          /* **不要**乘 matrixWorld：节点链里带着导出器的 ~0.1° 残余旋转，
             乘上去会让 2.070 变成 2.0712、0.5439 变成 0.5481（1.2mm / 4.2mm），
             而几何本身与静态表是完全一致的。
             applyBoneTransform 返回的是**绑定空间（= 模型空间）**坐标，直接可比。 */
          const attr = g.attributes.position;
          /* 腿是独立 mesh（绑定空间原点=髋），要搬到角色的模型空间 */
          const rel = m === bodyMesh
            ? null
            : new THREE.Matrix4().copy(bodyInv).multiply(m.matrixWorld);
          /* morph 也要算进去（qa 的 #6 判据是"含形变的包围盒"）：
             applyBoneTransform 只做蒙皮，不含 morph。 */
          const infl = m.morphTargetInfluences || null;
          const morphs = (g.morphAttributes && g.morphAttributes.position) || [];
          const relMorph = !!g.morphTargetsRelative;
          for (let i = 0; i < attr.count; i += 1) {
            v.fromBufferAttribute(attr, i);
            if (infl && morphs.length) {
              for (let k = 0; k < morphs.length; k += 1) {
                const w = infl[k] || 0;
                if (!w) continue;
                const a = morphs[k];
                const dx = relMorph ? a.getX(i) : a.getX(i) - v.x;
                const dy = relMorph ? a.getY(i) : a.getY(i) - v.y;
                const dz = relMorph ? a.getZ(i) : a.getZ(i) - v.z;
                v.x += dx * w;
                v.y += dy * w;
                v.z += dz * w;
              }
            }
            m.applyBoneTransform(i, v);
            if (rel) v.applyMatrix4(rel);
            box.expandByPoint(v);
          }
        } else {
          g.computeBoundingBox();
          box.union(g.boundingBox);
        }
      }
      /* 世界坐标照旧给一份（qa 说过不必用 Box3.setFromObject 的语义，
         这里自己按 matrixWorld 算），qa 若要比"同姿态不同对象"用它。 */
      const worldBox = new THREE.Box3().copy(box);
      const ref = rig.holder || bodyMesh;
      if (ref && ref.matrixWorld) worldBox.applyMatrix4(ref.matrixWorld);

      return {
        min: [box.min.x, box.min.y, box.min.z],
        max: [box.max.x, box.max.y, box.max.z],
        /* local* 与 min/max 同义（绑定空间 = 模型空间），保留字段名兼容 qa 的读取 */
        localMin: [box.min.x, box.min.y, box.min.z],
        localMax: [box.max.x, box.max.y, box.max.z],
        worldMin: [worldBox.min.x, worldBox.min.y, worldBox.min.z],
        worldMax: [worldBox.max.x, worldBox.max.y, worldBox.max.z]
      };
    }
  };
  return rig;
}

/* 眼球/眼睑几何按半径缓存：半径来自 glb 的 anchor.eyeRadius，
   以后调眼睛大小只改 build_frog.py，这边自动跟着变。 */
const EYE_GEO_CACHE = new Map();
const LID_GEO_CACHE = new Map();
function frogEyeGeo(r) {
  const k = r.toFixed(4);
  let g = EYE_GEO_CACHE.get(k);
  if (!g) {
    g = new THREE.SphereGeometry(r, 18, 16);
    EYE_GEO_CACHE.set(k, g);
  }
  return g;
}
/* 上眼睑 = 一个球冠（不是整球），扣在眼球上方 */
function frogLidGeo(r) {
  const k = r.toFixed(4);
  let g = LID_GEO_CACHE.get(k);
  if (!g) {
    g = new THREE.SphereGeometry(r, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.36);
    LID_GEO_CACHE.set(k, g);
  }
  return g;
}
/* 瞳孔单独一份、面数高一点：它比眼球更凸，18 段的球在近看会露出多边形轮廓 */
const PUPIL_GEO_CACHE = new Map();
function frogPupilGeo(r) {
  const k = r.toFixed(4);
  let g = PUPIL_GEO_CACHE.get(k);
  if (!g) {
    g = new THREE.SphereGeometry(r, 28, 18);
    PUPIL_GEO_CACHE.set(k, g);
  }
  return g;
}

/* ---------------- 绕障参数 ----------------
   STUCK_MS：多久没实质位移就判定「卡住了」。0.35s 够短，玩家看不到明显的原地抽搐；
   够长，不会因为贴着墙慢慢蹭而被误判。
   ESCAPE_ANGLES：脱困时的偏转角候选（相对目标方向的弧度）。从小的开始试，
   先试"擦着墙走"，都不行才试大角度绕行，最后才后退——后退是最不像 AI 的动作。 */
const STUCK_MS = 350;
const DETOUR_ANGLES = [1.05, 1.45];   // 绕障时先斜 60°，再斜 83°
const ESCAPE_ANGLES = [0.45, -0.45, 0.9, -0.9, 1.35, -1.35, 1.9, -1.9];

export class EnemyManager {
  /**
   * @param {THREE.Scene} scene
   * @param {Array} colliders 世界碰撞体（暂时用来做简单避障）
   * @param {Object} hooks { onPlayerHit(damage, fromPos, typeName), onEnemyDeath(enemy), onEnemyShoot(enemy) }
   */
  constructor(scene, colliders, hooks = {}) {
    this.scene = scene;
    this.colliders = colliders || [];
    this.hooks = hooks;
    this.list = [];
    this.hittables = [];      // 每次重建给 weapon 的射线用
    this.group = new THREE.Group();
    this.group.name = 'enemies';
    scene.add(this.group);
    /* 阶段 3：把自己登记进调试注册表 —— 自注册的 __FROG_RIG_DEBUG__ 没有 main.js 的引用，
       靠这里拿到 enemyMgr 才能读真实 rig（否则只会报 'enemy rig not implemented'）。 */
    registerFrogRigTargets({ enemyMgr: this });

    /* 曳光池：敌人开火必须看得见子弹从哪来。
       每发一条 0.35 秒的线段，池子复用，避免 GC。 */
    this.tracers = [];
    /* 2026-11-10：敌人不再持枪，改成**眼睛发射线**（用户建议）。
       所以这条"曳光"现在画的是光束：半径从 0.010 加到 0.028，
       颜色偏琥珀白，并走加色混合 —— 看上去像一束从眼睛里射出的光。 */
    const tracerGeo = new THREE.CylinderGeometry(0.019, 0.013, 1, 6, 1, true);
    for (let i = 0; i < 24; i += 1) {
      const m = new THREE.Mesh(tracerGeo, new THREE.MeshBasicMaterial({
        color: 0xffd28a, transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending
      }));
      m.visible = false;
      m.userData.life = 0;
      scene.add(m);
      this.tracers.push(m);
    }
    this._tracerIdx = 0;

    /* 击杀爆浆粒子池：40 个焦糖碎块，够用且不 GC */
    this.gibs = [];
    this.buildGibs();
  }

  get aliveCount() {
    return this.list.filter(e => e.state !== 'dead').length;
  }

  spawn(type, x, z, yaw = 0) {
    const cfg = ENEMY_TYPES[type];
    if (!cfg) throw new Error('未知兵种: ' + type);
    const G = getGeo();

    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = yaw;

    /* 材质统一走 makeFrogMaterial()：高画质 MeshPhysical（clearcoat+sheen=糖霜），
       低画质自动退回 MeshStandard。setFrogQuality() 在 main.js 里按画质调一次即可。 */
    const matBody = makeFrogMaterial('body', {
      color: 0xffffff, vertexColors: true, emissive: cfg.color, emissiveIntensity: 0.0
    });
    const matLimb = makeFrogMaterial('limb', { color: 0x4b4230, roughness: 0.8, metalness: 0.04 });
    /* 眼睛：琥珀色 + 自发光（铁律）。颜色必须走 cfg.eyeColor ——
       四个兵种都声明了 eyeColor 但之前没人读，硬编码的 0x7ab356 是绿灯，
       和"敌人琥珀色发光"这条设定直接冲突（阶段 2 P0 顺手修正）。 */
    const eyeHex = cfg.eyeColor || 0xffb13b;
    const matEye = makeFrogMaterial('eye', {
      color: eyeHex,
      emissive: eyeHex,
      emissiveIntensity: 1.05,
      metalness: 0.0
    });
    const matPupil = makeFrogMaterial('eye', { color: 0x14181a, roughness: 0.32, metalness: 0.1 });
    /* 眼窝暗环那层假球删掉了：阶段 2 起眼窝是烧在身体上的真凹面，
       那颗球完全埋在头里，纯属多一次 draw call。 */
    const matLid = makeFrogMaterial('skin', { color: cfg.color, roughness: 0.6, metalness: 0.02 });
    /* 腿和手臂用实色皮肤材质：matBody 走顶点色，而胶囊几何没有 color 属性，
       套上去只会渲成一片白灰 —— 这是"腿看起来假"的直接原因之一。 */
    /* 用户 2026-11-10："奶蛙发光太亮了"。
       根因是**粗糙度不一致**：身体 0.78（软哑光），而腿/手臂还是 0.58 ——
       圆柱形的腿把高光集中在一条竖带上，暗场景里就亮得像自己发光。
       现在两者统一到 0.80，并给 skin 也补上 sheen（与 body 同一套"软"配方）。 */
    const matSkin = makeFrogMaterial('skin', { color: cfg.color, roughness: 0.80, metalness: 0.02 });
    /* 腿 glb 的脚掌深色是烤在顶点色里的压暗系数，所以要开 vertexColors */
    const matSkinVC = makeFrogMaterial('skin', {
      color: cfg.color, vertexColors: true, roughness: 0.80, metalness: 0.02
    });

    /* 身体：阶段 3 打开 rig 时用**每敌独立骨架**的 SkinnedMesh（自带蒙皮 + 呼吸 morph）；
       否则还是普通 Mesh + 现成顶点色（阶段 2 行为）。 */
    let rig = null;
    if (FROG_RIG_ENABLED) {
      try {
        rig = makeEnemyRig(cfg);
      } catch (err) {
        console.warn('[奶蛙] rig 创建失败，退回静态几何：', err);
        rig = null;
      }
    }
    let body;
    if (rig) {
      g.add(rig.holder);
      body = rig.meshes[0];
      body.material = matBody;
      body.castShadow = true;
      body.receiveShadow = true;
      body.userData.part = 'body';
      for (let i = 1; i < rig.meshes.length; i += 1) {
        const lm = rig.meshes[i];
        lm.material = matSkinVC;
        lm.castShadow = true;
        lm.receiveShadow = true;
        lm.userData.part = 'leg';
      }
    } else {
      body = new THREE.Mesh(getBodyGeo(cfg), matBody);
      body.position.y = 0;
      body.castShadow = true;
      body.receiveShadow = true;
      body.userData.part = 'body';
      g.add(body);
    }

    /* 头部命中区：不渲染、只给射线用（colorWrite=false 所以画不出来） */
    const headGeo = new THREE.Mesh(G.head, new THREE.MeshBasicMaterial({
      colorWrite: false, depthWrite: false
    }));
    headGeo.position.set(0, 1.90, -0.02);
    headGeo.userData.part = 'head';
    g.add(headGeo);

    /* 腿与脚：阶段 2 P2 换成 glb 原型（短粗腿 + 膝 + 踝 + 扁长脚掌 + 三趾，一体成形）。
       脚掌的深色不是材质，是 glb 里烤的压暗系数（COLOR_0 灰度 × cfg.color），
       所以一只腿 glb 同时服务焦糖敌人和奶黄玩家。
       glb 没就绪时退回旧的四段拼装（胶囊 + 球），不至于没人腿。 */
    const legProto = getLegGeo();
    for (const sx of [-1, 1]) {
      if (rig) break;          // rig 自带两条蒙皮腿，不要再叠静态腿
      if (legProto) {
        const leg = new THREE.Mesh(legProto, matSkinVC);
        /* 参考图 shi dsh-image-gen/_user_ref_6x.png：奶蛙的腿是**短粗的肉桩**，
           脚是深色的宽扁椭圆 —— 不是两根细竹竿。
           glb 腿是给"瘦长原型"做的，这里横向放大 1.85 倍变成肉感粗腿，
           高度保持 1.0（一旦缩短，身体下沿 0.828 就会和腿顶脱开、露出空档），
           脚底仍在 -0.755，落在 y=0。 */
        /* 比例修正（用户 2026-11-10："起码不要违和"）：参考图的腿只占全高 ~1/6，
           而 0.755 的腿 + 2.07 的身体 = 36%，看起来是"一颗球放在两根筷子上"。
           腿缩到 0.40 倍（≈0.30 m），髋关节同步降到 0.35；身体整体下移 0.42
           （见本函数末尾的 BODY_DROP 循环），脚底仍然落在 0.048 ≈ 地面。 */
        leg.position.set(sx * 0.135, 0.350, 0);
        leg.scale.set(1.06, 0.40, 1.06);
        leg.castShadow = true;
        leg.receiveShadow = true;
        leg.userData.part = 'leg';
        g.add(leg);
        continue;
      }
      const hip = new THREE.Mesh(G.foot, matSkin);
      hip.scale.setScalar(0.110);
      hip.position.set(sx * 0.125, 0.755, 0);
      hip.castShadow = true;
      g.add(hip);

      const thigh = new THREE.Mesh(G.leg, matSkin);
      thigh.position.set(sx * 0.145, 0.545, 0);
      thigh.castShadow = true;
      g.add(thigh);

      const knee = new THREE.Mesh(G.foot, matSkin);
      knee.scale.setScalar(0.083);
      knee.position.set(sx * 0.145, 0.300, 0);
      g.add(knee);

      const shin = new THREE.Mesh(G.leg, matSkin);
      shin.scale.set(0.86, 0.60, 0.86);
      shin.position.set(sx * 0.145, 0.185, 0);
      shin.castShadow = true;
      g.add(shin);

      const foot = new THREE.Mesh(G.foot, matLimb);
      /* 参考图的脚是"深色宽鞋"：横向 2.4 倍、纵向压到 1/3 */
      foot.scale.set(0.150, 0.052, 0.190);
      foot.position.set(sx * 0.155, 0.052, -0.052);
      foot.castShadow = true;
      foot.userData.part = 'leg';   // 不参与 BODY_DROP
      g.add(foot);

      for (let t = -1; t <= 1; t += 1) {
        const toe = new THREE.Mesh(G.toe, matLimb);
        toe.scale.set(0.9, 0.5, 1.35);
        toe.position.set(sx * 0.145 + t * 0.050, 0.038, -0.152);
        toe.userData.part = 'leg';
        g.add(toe);
      }
    }


    /* 眼睛：眼窝和眉弓已经烧进 glb 身体（浅碟 + 眉弓），这里只把球坐进窝里。
       球心直接用 glb extras 导出的 anchor.eyeR / eyeL（世界坐标），
       所以以后调眼距/眼高只改 build_frog.py 一处，代码不用跟着改。
       颜色铁律不变：敌人 matEye 走 cfg 色 + 自发光，玩家在 playerModel.js 里不发光。 */
    const A = getFrogAnchors();
    const eyeR = A.eyeRadius || 0.066;
    const eyeGeo = frogEyeGeo(eyeR);
    const pupilGeo = frogPupilGeo(eyeR * 0.56);
    /* 眼组：rig 打开时整组 attach 到 head 骨（qa #2 的白名单：眼组 → head）。
       不开 rig 时它就是 g 下的一个普通 Group，行为与阶段 2 一致。 */
    const eyeGroup = new THREE.Group();
    eyeGroup.name = 'eyeGroup';
    eyeGroup.position.set(0, 0, 0);
    g.add(eyeGroup);
    for (const sx of [-1, 1]) {
      const c = A[sx < 0 ? 'eyeL' : 'eyeR'] || [sx * 0.1166, 1.9354, -0.1475];
      /* 眼球的"看点"方向：基本朝前，只带一点点外张。
         不能用"从身体中轴指向眼球"那个方向 —— 它含 40° 的外偏，
         瞳孔会被推到虹膜外缘（第一版就是这样，黑眼珠贴着眼角）。 */
      const dir = new THREE.Vector3(sx * 0.18, 0, -1).normalize();

      const eye = new THREE.Mesh(eyeGeo, matEye);
      eye.position.set(c[0], c[1], c[2]);
      eye.userData.part = 'head';
      eyeGroup.add(eye);

      /* 上眼睑：球冠扣在眼球上方。没有眼睑的眼球永远是"贴上去的玻璃球"。 */
      const lid = new THREE.Mesh(frogLidGeo(eyeR * 1.05), matLid);
      lid.position.set(c[0], c[1] + 0.002, c[2] + eyeR * 0.04);
      lid.castShadow = false;
      eyeGroup.add(lid);

      /* 瞳孔：压扁的黑球贴在虹膜前面，露出约 0.46r 的深色圆 */
      const pupil = new THREE.Mesh(pupilGeo, matPupil);
      pupil.scale.z = 0.80;
      pupil.position.set(
        c[0] + dir.x * eyeR * 0.62,
        c[1] - 0.002,
        c[2] + dir.z * eyeR * 0.62
      );
      eyeGroup.add(pupil);
    }

    /* rig 打开时把**眼组挂到 head 骨**（qa #2 的白名单：eyeGroup → head）。
       Object3D.attach() 保世界变换 ⇒ 静置位置不变，`attached` 里如实上报供 qa 核对。
       挂在骨下之后，"点头"时眼睛跟着动，也不会跨帧漂移（局部矩阵恒定）。 */
    if (rig && rig.head) {
      g.updateMatrixWorld(true);
      rig.head.attach(eyeGroup);
      rig.attached.push({ name: 'eyeGroup', bone: rig.head, obj: eyeGroup });
    }

    /* 嘴：阶段 1 起 glb 身体自带一条几何嘴缝（Subdivision 之后刻进去的真凹缝），
       就不要再贴盒子了 —— 盒子会盖住缝。glb 没加载成功时退回原来那条浅色横线。 */
    if (!frogModelReady()) {
      const mouth = new THREE.Mesh(G.mouth, new THREE.MeshStandardMaterial({ color: 0xf7ead0, roughness: 0.78 }));
      mouth.position.set(0, 1.840, -0.180);
      g.add(mouth);
    }

    /* 精英的护甲件：正面一整块甲片、背后两枚焦糖阀。
       不看血条也能从轮廓读出"正面是甲、背面是弱点"。 */
    if (cfg.armor) {
      const matPlate = new THREE.MeshStandardMaterial({ color: 0x7c8794, roughness: 0.42, metalness: 0.65 });
      const matValve = new THREE.MeshStandardMaterial({ color: 0xff9c33, emissive: 0xff7a1a, emissiveIntensity: 1.4, roughness: 0.45 });
      /* 胸甲用圆柱的一段弧面包住前胸，而不是往脸上拍一块方板 ——
         方板从任何角度看都像贴纸，弧面才读得出"护甲"两个字。 */
      const plate = new THREE.Mesh(
        new THREE.CylinderGeometry(0.58, 0.56, 0.62, 18, 1, true, Math.PI * 0.60, Math.PI * 0.80),
        matPlate
      );
      plate.position.set(0, 1.02, 0);
      plate.castShadow = true;
      plate.material.side = THREE.DoubleSide;
      g.add(plate);
      const collar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.50, 0.54, 0.16, 18, 1, true, Math.PI * 0.55, Math.PI * 0.90),
        matPlate
      );
      collar.position.set(0, 1.42, 0);
      collar.material.side = THREE.DoubleSide;
      collar.castShadow = true;
      g.add(collar);
      for (const sx of [-1, 1]) {
        const valve = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), matValve);
        valve.position.set(sx * 0.20, 1.20, 0.58);
        g.add(valve);
      }
      /* rig 打开时护甲三件挂到 chest 骨（qa #2 白名单：护甲 → chest），
         挂完之后胸甲会跟着胸腔一起前倾，而不是留在原地穿模。 */
      if (rig && rig.chest) {
        g.updateMatrixWorld(true);
        for (const [engName, obj] of [['armorPlate', plate], ['armorCollar', collar]]) {
          rig.chest.attach(obj);
          rig.attached.push({ name: engName, bone: rig.chest, obj });
        }
        let vi = 0;
        for (const child of [...g.children]) {
          if (child.isMesh && child.material === matValve) {
            rig.chest.attach(child);
            rig.attached.push({ name: 'armorValve' + vi, bone: rig.chest, obj: child });
            vi += 1;
          }
        }
      }
    }

    // 枪 + 抱着枪的两条短手臂
    const gunRig = this.buildGun(g, cfg, matBody);

    // 脚下预警环（平时隐藏）
    const ring = new THREE.Mesh(G.ring, new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0,
      side: THREE.DoubleSide, depthWrite: false
    }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    g.add(ring);

    const ringFill = new THREE.Mesh(G.ringFill, new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0,
      depthWrite: false
    }));
    ringFill.rotation.x = -Math.PI / 2;
    ringFill.position.y = 0.018;
    g.add(ringFill);

    /* ---- 体型比例：上身整体下移（2026-11-10）----
       参考图（用户发的 3D 四视图）里身体几乎坐到地上，腿只露一小截。
       腿已缩到 0.40 倍（见上面的 leg.scale），这里把所有**非腿**部件
       （身体 / 眼睛组 / 嘴 / 护甲 / 护甲领 / 奶阀 / 光环 / 枪）一起下移同样的量，
       保证眼睛还长在脸上、枪还挂在手上、光环还套在脚下。
       必须放在**所有 g.add 之后**执行 —— 第一次写在 toe 循环后面，
       结果眼睛/嘴/枪在那之后才创建，没被移动，实拍成了"眼睛飘在半空"。 */
    const BODY_DROP = 0.42;
    for (const c of g.children.slice()) {
      if (c.userData && c.userData.part === 'leg') continue;
      c.position.y -= BODY_DROP;
    }


    g.scale.setScalar(cfg.scale);
    this.group.add(g);

    const e = {
      id: _uid++,
      type,
      cfg,
      group: g,
      body, head: headGeo, ring, ringFill,
      rig,
      gunRig,
      matBody, matEye,
      hp: cfg.hp,
      maxHp: cfg.hp,
      armor: cfg.armor || 0,
      pos: new THREE.Vector3(x, 0, z),
      vel: new THREE.Vector3(),
      yaw,
      state: 'idle',
      stateT: 0,
      cooldown: 0,
      flash: 0,
      deadT: 0,
      burstLeft: 0,
      burstT: 0,
      breathe: Math.random() * Math.PI * 2,
      scale: cfg.scale,
      radius: 0.42 * cfg.scale
    };
    this.list.push(e);
    this.rebuildHittables();
    return e;
  }

  /* 敌人得是"拿着枪的奶蛙"，只靠眼睛发光就是台灯。
     奶蛙没有手指，所以做成短胖手臂抱住枪身；枪口朝 -z（模型正面）。
     返回的 rig 用来开火后坐 + 枪口火光。 */
  buildGun(g, cfg, matArmSource) {
    const GF = getGeo();
    const spec = GUN_SPECS[cfg.gun] || GUN_SPECS.rifle;
    const matGun = new THREE.MeshStandardMaterial({ color: 0x2c333a, roughness: 0.5, metalness: 0.55 });
    const matTrim = new THREE.MeshStandardMaterial({ color: 0x5b6672, roughness: 0.62, metalness: 0.35 });
    /* 手臂必须和身体**分色**。同色同粗糙度时，两条手臂贴着肚皮，
       视觉上就是"两坨从身上鼓出来的肉"（第一版实拍就是这样）。
       压到 0.74 亮度 + 提高粗糙度，读成"袖套/护臂"，轮廓立刻分得开。 */
    const matArm = makeFrogMaterial('skin', {
      color: new THREE.Color(cfg.color).multiplyScalar(0.74).getHex(),
      roughness: 0.74, metalness: 0.08
    });
    /* 手跟身体同色系，只压暗一点：浅米色肉丸子在焦糖身上太跳，像贴了两个球 */
    const matHand = makeFrogMaterial('skin', {
      color: new THREE.Color(cfg.color).multiplyScalar(0.78),
      roughness: 0.66, metalness: 0.08
    });

    const L = spec.len;
    const gun = new THREE.Group();
    gun.position.set(spec.x, spec.y, spec.z);
    gun.rotation.y = spec.tilt;

    const recv = new THREE.Mesh(new THREE.BoxGeometry(0.086, 0.112, L * 0.52), matGun);
    recv.castShadow = true;
    gun.add(recv);

    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.02, L * 0.34), matTrim);
    rail.position.set(0, 0.066, -L * 0.02);
    gun.add(rail);

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(spec.bore, spec.bore, L * 0.46, 8), matGun);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = -L * 0.48;
    gun.add(barrel);

    const brake = new THREE.Mesh(new THREE.CylinderGeometry(spec.bore * 1.6, spec.bore * 1.6, 0.05, 8), matTrim);
    brake.rotation.x = Math.PI / 2;
    brake.position.z = -L * 0.70;
    gun.add(brake);

    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.10 + spec.mag * 0.10, 0.085), matGun);
    mag.position.set(0, -0.055 - spec.mag * 0.05, -L * 0.06);
    mag.rotation.x = 0.14;
    gun.add(mag);

    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.085, L * 0.24), matTrim);
    stock.position.z = L * 0.34;
    gun.add(stock);

    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.14, 0.06), matGun);
    grip.position.set(0, -0.085, L * 0.13);
    gun.add(grip);

    if (spec.drum) {
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.055, 12), matTrim);
      drum.rotation.z = Math.PI / 2;
      drum.position.set(0.07, -0.03, -L * 0.12);
      gun.add(drum);
    }

    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, -L * 0.74);
    gun.add(muzzle);
    /* 眼睛射线：枪整体隐藏（保留对象引用，免得改动伤害/曳光那些下游代码），
       把"枪口"锚点挪到眼睛高度 —— 光束、火光、命中判定都从这里出发。 */
    gun.visible = false;
    muzzle.position.set(0, 1.52, -0.18);
    gun.position.set(0, 0, 0);

    /* 枪口火光：开火那一瞬亮一下。没有它，玩家看不出"这一枪是谁打的"。 */
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffcf8a, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const flash = new THREE.Mesh(new THREE.SphereGeometry(spec.bore * 2.8, 8, 6), flashMat);
    flash.position.copy(muzzle.position);
    gun.add(flash);

    g.add(gun);

    /* 手臂：肩 → 握把 / 肩 → 护木 */
    const limb = (a, b, r) => {
      const dir = new THREE.Vector3().subVectors(b, a);
      const len = Math.max(dir.length() - r * 1.4, 0.04);
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 8), matArm);
      m.position.copy(a).addScaledVector(dir, 0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      m.castShadow = true;
      return m;
    };
    /* 肩点必须落在**躯干体表之外**。躯干半径表（FROG_PROFILE，enemies.js:394）
       在 y≈1.25 处的半径是 0.55 —— 旧肩点 (0.365, 1.30, -0.02) 到轴心只有
       0.37，整个埋在肚子里，所以玩家看到的是一根"从肚皮里长出来的棍子"。
       现在把肩点推到前侧体表外（半径 √(0.30²+0.50²)=0.58 > 0.55），
       手臂从胸前自然伸出，抱枪的姿势才成立。 */
    const shoulderR = new THREE.Vector3(0.40, 1.38, -0.28);
    const gripW = new THREE.Vector3(spec.x + 0.03, spec.y - 0.10, spec.z + L * 0.12);
    const shoulderL = new THREE.Vector3(-0.385, 1.36, -0.26);
    const foreW = new THREE.Vector3(spec.x - 0.015, spec.y - 0.01, spec.z - L * 0.24);
    /* 手臂改成**两段**：肩 → 肘 → 手。
       旧版是一根直杆从肩连到枪——奶蛙躯干是梨形，肩点在 x=±0.36 已经贴着
       身体表面，直杆没有肘、也没有肩球遮住接缝，玩家看到的就是
       "一根棍子从身体里穿出来"（用户 2026-11-10 原话）。
       现在上臂短、前臂长，中间留一个明显的折角，四个关节各加一颗球盖住接缝。 */
    /* 参考图的手臂是**一整根短粗的肉臂**，没有肘、没有肩球、没有分节。
       上一版拆成"上臂+前臂+4 颗关节球"，实拍出来是一串香肠/机械臂
       （用户 2026-11-10："手和腿怎么一堆圆柱体"）。
       改回单段：肩前 → 手，粗 0.086，末端一个圆拳。 */
    /* 手臂只有两段细杆；手由下面的 placeHand() 负责（它有 glb 掌+四指，
       没 glb 时退回球+三指），这里不要再叠第二个"拳头"，
       否则同一只手上会同时出现球和三指（实拍就是这样，还报过 matLimb 未定义）。 */
    /* glb 身体现在**自带两条手臂几何**（tools/build_frog.py 的 loft_limb，沿臂骨放样），
       并且被 body_weight_co() 分到了 shoulder/upperArm/foreArm 骨权重 —— 也就是真蒙皮。
       所以这里只在 glb 没就绪（身体退回 Lathe）时才补 Capsule，否则会出现四条手臂。
       手仍然是单独的：placeHand() 用 frog_hand.glb 的掌+四指。 */
    if (!FROG_MODEL.ready) {
      g.add(limb(shoulderR, gripW, 0.052));
      g.add(limb(shoulderL, foreW, 0.050));
    }

    /* 手：glb 里有一只"掌 + 四指"的原型（阶段 1 重做，旧版是三根胶囊贴在球上）。
       掌心在原点、指尖朝 -Z、掌面法线 ±Y；抱枪时绕 X 压 -0.5rad，
       指尖就朝前下方扣在枪身上。glb 没就绪时保留旧的球 + 三指，不至于空手。 */
    const handProto = getHandGeo();
    const placeHand = (pos, scale) => {
      if (handProto) {
        const h = new THREE.Mesh(handProto, matHand);
        h.position.copy(pos);
        h.rotation.set(-0.5, 0, 0);
        h.scale.setScalar(scale);
        h.castShadow = true;
        g.add(h);
        return h;
      }
      const palmR = 0.082 * (scale / 0.95);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(palmR, 10, 8), matHand);
      ball.position.copy(pos);
      ball.castShadow = true;
      g.add(ball);
      for (let i = -1; i <= 1; i += 1) {
        const f = new THREE.Mesh(GF.finger, matHand);
        f.position.set(pos.x + i * 0.042, pos.y + 0.022, pos.z - palmR * 0.72);
        f.rotation.x = Math.PI / 2.1;
        f.castShadow = true;
        g.add(f);
      }
      return ball;
    };
    /* 手已经长在身体 mesh 上（build_frog.py 的 FINGER_PATHS_*，三趾深色爪）。
       glb 就绪时再贴 placeHand 会在同一只手上叠出一个球/一张掌，所以只在
       身体退回 Lathe（glb 没加载成功）时才补。 */
    if (!FROG_MODEL.ready) {
      placeHand(gripW, 0.95);
      placeHand(foreW, 0.90);
    }

    return { gun, muzzle, flash, flashMat, baseZ: spec.z, baseRotX: 0, kick: 0 };
  }

  /* 给 weapon 的射线用的可命中对象列表（死的、淡出的不参与） */
  /* ---------- 击杀爆浆：焦糖碎块 ---------- */
  buildGibs() {
    const geo = new THREE.BoxGeometry(0.13, 0.13, 0.13);
    for (let i = 0; i < 40; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xdb9e33, roughness: 0.55, metalness: 0.0,
        emissive: 0xff7a1a, emissiveIntensity: 1.15, transparent: false
      });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.castShadow = false;
      m.userData.life = 0;
      m.userData.vx = 0;
      m.userData.vy = 0;
      m.userData.vz = 0;
      m.userData.rot = 0;
      this.scene.add(m);
      this.gibs.push(m);
    }
  }

  burstGibs(e, part) {
    const cx = e.pos.x;
    const cy = part === 'head' ? 1.28 : 0.82;
    const cz = e.pos.z;
    const n = part === 'head' ? 16 : 11;
    for (let i = 0; i < n; i++) {
      const g = this.gibs.find(o => o.userData.life <= 0);
      if (!g) break;
      const a = Math.random() * Math.PI * 2;
      const sp = 1.5 + Math.random() * 2.4;
      g.position.set(
        cx + (Math.random() - 0.5) * 0.36,
        cy + (Math.random() - 0.5) * 0.42,
        cz + (Math.random() - 0.5) * 0.36
      );
      g.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      g.userData.vx = Math.cos(a) * sp;
      g.userData.vz = Math.sin(a) * sp;
      g.userData.vy = 2.0 + Math.random() * 2.2;
      g.userData.rot = (Math.random() - 0.5) * 16;
      g.userData.life = 1;
      g.scale.setScalar(0.65 + Math.random() * 0.95);
      g.material.opacity = 1;
      g.material.transparent = false;
      g.visible = true;
    }
  }

  updateGibs(dt) {
    for (const g of this.gibs) {
      if (g.userData.life <= 0) continue;
      g.userData.vy -= 15 * dt;
      g.position.x += g.userData.vx * dt;
      g.position.y += g.userData.vy * dt;
      g.position.z += g.userData.vz * dt;
      g.rotation.x += g.userData.rot * dt;
      g.rotation.z += g.userData.rot * 0.7 * dt;
      if (g.position.y < 0.06) {
        g.position.y = 0.06;
        g.userData.vy = 0;
        g.userData.vx *= 0.68;
        g.userData.vz *= 0.68;
        g.userData.rot *= 0.5;
      }
      g.userData.life -= dt / 2.1;
      if (g.userData.life < 0.55) {
        g.material.transparent = true;
        g.material.opacity = Math.max(0, g.userData.life / 0.55);
      }
      if (g.userData.life <= 0) {
        g.visible = false;
        g.userData.life = 0;
      }
    }
  }

  rebuildHittables() {
    const arr = [];
    for (const e of this.list) {
      if (e.state === 'dead') continue;
      for (const m of [e.body, e.head, e.group.children.find(c => c.userData.part === 'head')]) {
        if (m && m.isMesh && !arr.includes(m)) {
          m.userData.enemy = e;
          arr.push(m);
        }
      }
    }
    this.hittables = arr;
    return arr;
  }

  /* weapon 射线打中了敌人 */
  applyHit(mesh, part, damage, point) {
    const e = mesh.userData.enemy;
    if (!e || e.state === 'dead') return { killed: false, enemy: null };

    /* ---- 装甲结算：先看这一枪打在正面、侧面还是背面 ---- */
    let dmg = damage;
    if (e.cfg.armor) {
      let dot = 1;
      if (point) {
        const fx = -Math.sin(e.yaw);
        const fz = -Math.cos(e.yaw);
        const dx = point.x - e.pos.x;
        const dz = point.z - e.pos.z;
        const len = Math.hypot(dx, dz) || 1e-4;
        dot = (dx / len) * fx + (dz / len) * fz;
      }
      const cfg = e.cfg;
      const front = dot >= cfg.frontDot;
      const rear = dot <= -cfg.frontDot;
      if (part === 'head') {
        /* 头部不吃装甲值，只吃朝向系数（正面爆头也要多打几枪） */
        dmg *= front ? cfg.frontHeadMul : (rear ? cfg.rearHeadMul : cfg.sideHeadMul);
      } else if (e.armor > 0) {
        const mul = front ? cfg.frontBodyMul : (rear ? cfg.rearBodyMul : cfg.sideBodyMul);
        if (mul < 1) {
          /* 打在装甲上：一部分伤害转去啃装甲值 */
          e.armor = Math.max(0, e.armor - dmg * (1 - mul) * 1.6);
          if (e.armor <= 0) e.flash = 1.4;   // 破甲那一下闪得更狠
        }
        dmg *= mul;
      } else {
        dmg *= cfg.brokenBodyMul;
      }
    }
    e.hp -= dmg;
    e.flash = 1;
    e.stateT = Math.max(e.stateT, 0);
    if (e.state === 'idle' || e.state === 'alert') {
      e.state = 'chase';
      e.stateT = 0;
    }
    if (e.hp <= 0) {
      this.kill(e, part);
      return { killed: true, enemy: e, part };
    }
    return { killed: false, enemy: e, part };
  }

  kill(e, part) {
    this.burstGibs(e, part);
    e.hp = 0;
    e.state = 'dead';
    e.stateT = 0;
    e.deadT = 0;
    e.ring.material.opacity = 0;
    e.ringFill.material.opacity = 0;
    e.matEye.emissiveIntensity = 0.15;
    this.rebuildHittables();
    if (this.hooks.onEnemyDeath) this.hooks.onEnemyDeath(e);
  }

  /* ---------- 每帧 ---------- */
  update(dt, dtMs, player, colliders) {
    const cols = colliders || this.colliders;
    /* 玩家的骨骼/呼吸也在这里驱动 —— main.js 已经每帧调 EnemyManager.update，
       所以玩家 rig **不需要 main.js 再加一行**。 */
    if (FROG_LIVE.player && FROG_LIVE.player.rig) {
      updateFrogRig(FROG_LIVE.player.rig, dtMs);
    }
    /* 碰撞盒不变就只建一次网格（world.colliders 数组引用稳定） */
    if (NAV.colsRef !== cols || !NAV.ready) navBuild(cols);

    this.updateGibs(dt);

    /* 曳光衰减：每帧统一推进一次，不放在敌人循环里 */
    for (const tr of this.tracers) {
      if (!tr.visible) continue;
      tr.userData.life -= dtMs / 320;
      if (tr.userData.life <= 0) {
        tr.visible = false;
        tr.material.opacity = 0;
      } else {
        tr.material.opacity = tr.userData.life * 0.9;
      }
    }
    for (const e of this.list) {
      e.stateT += dtMs;
      if (e.cooldown > 0) e.cooldown -= dtMs;
      if (e.flash > 0) e.flash = Math.max(0, e.flash - dtMs / 140);

      // 受击闪白
      const fl = e.flash;
      const windGlow = e.state === 'windup' ? 2.4 : 0;   /* 蓄力时整个身体亮起来 = 最直观的预警 */
      /* 停电（第 5 波）：眼睛亮到 4.05、身体给一点微弱自发光 ——
         暗处的敌人变成一对浮动的琥珀色眼睛，这是"信息缺失"桥段的核心读法。 */
      const bo = this.blackout || 0;
      e.matBody.emissiveIntensity = Math.max(windGlow, fl * 1.6, bo * 0.18);
      if (e.matEye) e.matEye.emissiveIntensity = 1.05 + bo * 1.55;

      if (e.state === 'dead') {
        e.deadT += dtMs;
        const t = Math.min(1, e.deadT / 520);
        e.group.rotation.z = t * (Math.PI / 2) * 0.92;
        e.group.position.y = -t * 0.28;
        const fade = Math.max(0, 1 - Math.max(0, e.deadT - 1600) / 900);
        /* 淡出必须覆盖**整只**敌人。旧版只写死 [matBody, matEye]，
           结果 1600~2600ms 之间身体已透明、腿/手/瞳孔/眼睑/脚掌还是实心的，
           看起来像"一堆零件悬在半空"（qa-runner 用 opacity 采样抓到过）。
           这里在第一次进 dead 分支时把 group 里所有非 Basic 材质收集成表，
           之后每帧只改表里的 opacity（不做每帧 traverse）。 */
        if (!e.fadeMats) e.fadeMats = collectFadeMaterials(e.group);
        for (const m of e.fadeMats) {
          m.transparent = true;
          m.opacity = fade;
        }
        if (fade <= 0.01 && e.group.visible) e.group.visible = false;
        continue;
      }

      // 呼吸浮动
      e.breathe += dt * 2.2;
      /* 阶段 3：rig 打开时由骨骼 + morph 做呼吸，group 就不再整体上下浮，
         否则两套动作叠加会变成"上下抖 + 肚皮鼓"的双份呼吸。 */
      /* ---- 行走动画（用户 2026-11-10："没有行走的动作，只是平移"）----
         没有 rig 的时候，用 group 的「弹跳 + 侧摆」表达步态：
         相位由**实际位移**推进而不是时间，所以站着不动不会原地踏步，
         走一步和跑三步的节奏也天然不同（旧版只有 sin(breathe) 的 1.8cm 呼吸浮动，
         看起来就是一只贴地滑行的纸片）。 */
      const pvx = e.pos.x - (e.prevX === undefined ? e.pos.x : e.prevX);
      const pvz = e.pos.z - (e.prevZ === undefined ? e.pos.z : e.prevZ);
      e.prevX = e.pos.x; e.prevZ = e.pos.z;
      const moved = Math.hypot(pvx, pvz);
      e.walk = (e.walk || 0) + moved * 7.4;
      /* ---- 脚步声（2026-11-10，用户："没有脚步声，没法听声辨位"）----
         按**实际位移**累积步距，每走一步播一次带方位的脚步（audio.enemyStep 里
         算距离衰减 + 左右声像 + 距离低通）。这样"听声辨位"才成立：
         玩家能从声音的左右声道差判断敌人在哪一侧，从闷/亮判断远近。
         重甲步伐 1.15 m、冲锋兵 0.72 m —— 快兵更密、压迫感更强。 */
      e.stepDist = (e.stepDist || 0) + moved;
      const stride = e.type === 'heavy' ? 1.15 : (e.type === 'rusher' ? 0.72 : 0.88);
      if (e.stepDist >= stride) {
        e.stepDist = 0;
        audio.enemyStep(e.pos, { x: player.pos.x, z: player.pos.z, yaw: player.yaw }, e.type);
      }
      const stepS = Math.sin(e.walk);
      /* 速度归一化：16ms 一帧走 2m/s ≈ 0.032m，×40 后刚好到 1 */
      const gait = Math.min(1, moved * 40);
      const bobY = Math.abs(stepS) * 0.058 * gait;
      if (e.rig) {
        updateFrogRig(e.rig, dtMs);
      } else {
        e.group.position.y = bobY + Math.sin(e.breathe) * 0.010;
      }
      /* 左右摆胯：奶蛙是宽底梨形，这个角度的侧摆读起来最像"走"而不是"抖" */
      e.group.rotation.z = stepS * 0.062 * gait;
      e.group.position.x = e.pos.x;
      e.group.position.z = e.pos.z;

      const dx = player.pos.x - e.pos.x;
      const dz = player.pos.z - e.pos.z;
      const dist = Math.hypot(dx, dz);
      /* 模型正面朝 -z（眼睛在 z 负方向），所以朝向角用 atan2(-dx, -dz) */
      const dirYaw = Math.atan2(-dx, -dz);

      const canSee = dist <= e.cfg.seeRange;
      const facing = Math.abs(wrapAngle(dirYaw - e.yaw)) < (e.cfg.fovDeg * Math.PI / 180) / 2;
      /* 背后也要有感知：只用视野锥判定的话，侧后方的敌人会一直发着呆站在那。
         12 米内一律视为听到脚步，强制进入警觉。 */
      const aware = canSee && (facing || dist < 12 || e.state !== 'idle');

      switch (e.state) {
        case 'idle':
          if (aware) { e.state = 'alert'; e.stateT = 0; }
          break;

        case 'alert':
          e.yaw = turnToward(e.yaw, dirYaw, e.cfg.turnSpeed * dt);
          if (e.stateT > 260) { e.state = 'chase'; e.stateT = 0; }
          break;

        case 'chase': {
          e.yaw = turnToward(e.yaw, dirYaw, e.cfg.turnSpeed * dt);
          /* 停电（第 5 波）：用户实测反馈"停电的时候奶蛙不要站在一个地方不动，
             玩家很难找，发出点动静吧"。
             两个改动：
               ① 站定距离压到 55%（远兵也会贴上来，不再是黑暗里的固定靶）；
               ② 叠加一条缓慢的**侧向摆动**，让它们一直在动 —— 侧移是 0.55 m 幅度、
                  周期约 3.4 s，配合脚步声就能被听见方位。 */
          const bo = this.blackout || 0;
          const want = e.cfg.idealRange * (1 - 0.45 * bo);
          let moveDir = 0;
          if (dist > want + 0.6) moveDir = 1;
          else if (dist < want - 0.6) moveDir = -1;
          let strafe = 0;
          if (bo > 0.35) {
            e.strafeT = (e.strafeT || 0) + dt;
            strafe = Math.sin(e.strafeT * 1.85 + (e.id || 0) * 1.7) * 0.85 * bo;
          }

          /* 走位方向与面向分离：要靠近时先问路径，直线被掩体挡住就沿 A* 走。
             以前只有"撞墙后偏 60/83°"，撞上 4-5 米长的中央腰墙会来回蹭到死。 */
          let moveYaw = e.yaw;
          if (moveDir > 0) {
            const steer = this.navSteer(e, player, dirYaw);
            if (steer != null) moveYaw = steer;
          }

          /* 移动与开火解耦：以前是 cooldown > 0 就整段不动，冷却 900-1800ms 里
             敌人像钉子一样钉在原地，rusher 永远拉不到 2.2m 的近战距离。
             现在冷却期只降速，不静止。 */
          if (e.wallMode > 0) {
            /* 连续卡死两次以上就不再"偏一下继续撞"，改成沿墙横走 0.9 秒。
               西翼隔墙有 3.5 米门洞，直线追击会一直顶着墙，必须真的沿墙走到门口。 */
            e.wallMode -= dtMs;
            const wd = e.wallDir || 1;
            const wstep = e.cfg.speed * 0.85 * dt;
            const nx = e.pos.x + Math.cos(e.yaw) * wd * wstep;
            const nz = e.pos.z - Math.sin(e.yaw) * wd * wstep;
            if (!blocked(nx, nz, e.radius, cols)) {
              e.pos.x = nx;
              e.pos.z = nz;
            } else {
              e.wallDir = -wd;
            }
          } else if (moveDir !== 0) {
            const sp = e.cfg.speed * (moveDir > 0 ? 1 : 0.8) * (e.cooldown > 0 ? 0.5 : 1);
            const step = sp * dt;
            const moved = this.stepEnemy(e, step * moveDir, cols, dist, moveYaw);
            /* 卡死检测：连续 STUCK_MS 几乎没位移，就换一条脱困路线 */
            e.stuckMs = (e.stuckMs || 0) + dtMs;
            if (moved > 0.0006) { e.stuckMs = 0; e.stuckTries = 0; }
            if (e.stuckMs >= STUCK_MS) {
              this.unstick(e, step, cols, dist, player);
              e.stuckMs = 0;
              e.stuckTries = (e.stuckTries || 0) + 1;
              if (e.stuckTries >= 2) {
                e.wallMode = 2500;
                e.wallDir = e.detourSide || 1;
                e.stuckTries = 0;
              }
            }
          } else {
            e.stuckMs = 0;
            /* 停电时即使"站定"也要侧移：这一步是用户那条反馈的正解 ——
               暗处看不见敌人，如果它们一动不动，玩家只能靠瞎猜。
               侧移速度压到 55%，并照常做碰撞检查（不穿墙）。 */
            if (strafe) {
              const sx = Math.cos(e.yaw) * strafe * e.cfg.speed * dt * 0.55;
              const sz = -Math.sin(e.yaw) * strafe * e.cfg.speed * dt * 0.55;
              const nx = e.pos.x + sx;
              const nz = e.pos.z + sz;
              if (!blocked(nx, nz, e.radius, cols)) {
                e.pos.x = nx;
                e.pos.z = nz;
              }
            }
          }

          /* 互相排斥：三个敌人不许叠成一坨，不然看起来像一只巨型怪物 */
          for (const o of this.list) {
            if (o === e || o.state === 'dead') continue;
            const ox = e.pos.x - o.pos.x;
            const oz = e.pos.z - o.pos.z;
            const od = Math.hypot(ox, oz);
            const minD = e.radius + o.radius + 0.12;
            if (od > 0.0001 && od < minD) {
              const push = (minD - od) * 0.5;
              const px = e.pos.x + (ox / od) * push;
              const pz = e.pos.z + (oz / od) * push;
              if (!blocked(px, pz, e.radius, cols)) { e.pos.x = px; e.pos.z = pz; }
            }
          }

          const canAttack = this.countAttackers() < 2;
          if (canAttack && dist <= e.cfg.attackRange && e.cooldown <= 0) {
            e.state = 'windup';
            e.stateT = 0;
            e.burstLeft = e.cfg.bursts || 1;
            if (this.hooks.onEnemyWindup) this.hooks.onEnemyWindup(e, player);
          }
          break;
        }

        case 'windup': {
          e.yaw = turnToward(e.yaw, dirYaw, e.cfg.turnSpeed * 0.5 * dt);
          const p = Math.min(1, e.stateT / e.cfg.windupMs);
          // 红环收紧：越接近出手越小越亮
          e.ring.material.opacity = 0.55 + p * 0.45;
          e.ring.material.color.setHex(0xff3b1f);
          e.ring.scale.setScalar(2.8 - p * 1.5);
          e.ringFill.material.opacity = 0.12 + p * 0.34;
          e.ringFill.material.color.setHex(0xff3b1f);
          e.ringFill.scale.setScalar(2.8 - p * 1.5);
          if (e.stateT >= e.cfg.windupMs) {
            e.state = 'strike';
            e.stateT = 0;
            e.burstT = 0;
            this.fireOnce(e, player, dist);
          }
          break;
        }

        case 'strike': {
          e.ring.material.opacity = 0;
          e.ringFill.material.opacity = 0;
          // 压制手是连发
          if (e.cfg.bursts && e.burstLeft > 1) {
            e.burstT += dtMs;
            if (e.burstT >= e.cfg.strikeMs / e.cfg.bursts) {
              e.burstT = 0;
              e.burstLeft -= 1;
              this.fireOnce(e, player, dist);
            }
          }
          if (e.stateT >= e.cfg.strikeMs) {
            e.state = 'recover';
            e.stateT = 0;
            e.cooldown = e.cfg.cooldownMs;
          }
          break;
        }

        case 'recover':
          e.ring.material.opacity = 0;
          e.ringFill.material.opacity = 0;
          /* 后摇期间允许半速挪位：步枪兵以前在后摇里钉死，
             加上蓄力/开火，一局有一半时间是不动的，实战看起来就是"炮台"。
             给它 55% 速度，玩家看到的是"打完一枪换位置"。 */
          if (dist > e.cfg.idealRange + 0.6) {
            this.stepEnemy(e, e.cfg.speed * 0.55 * dt, cols, dist);
          } else if (dist < e.cfg.idealRange - 0.6) {
            this.stepEnemy(e, -e.cfg.speed * 0.55 * dt, cols, dist);
          }
          if (e.stateT >= e.cfg.recoverMs) { e.state = 'chase'; e.stateT = 0; }
          break;
      }

      /* 枪口后坐与火光衰减 */
      if (e.gunRig) {
        const rig = e.gunRig;
        if (rig.kick > 0) {
          rig.kick = Math.max(0, rig.kick - dt * 5.5);
          rig.gun.position.z = rig.baseZ + rig.kick * 0.055;
          rig.gun.rotation.x = rig.kick * 0.09;
          rig.flashMat.opacity = rig.kick > 0.3 ? (rig.kick - 0.3) * 1.3 : 0;
          rig.flash.scale.setScalar(0.8 + rig.kick * 0.6);
        } else if (rig.flashMat.opacity !== 0) {
          rig.flashMat.opacity = 0;
          rig.gun.position.z = rig.baseZ;
          rig.gun.rotation.x = 0;
        }
      }

      e.group.rotation.y = e.yaw;
    }
  }

  fireOnce(e, player, dist) {
    if (this.hooks.onEnemyShoot) this.hooks.onEnemyShoot(e);
    /* 枪口火光 + 后坐：不打这一下，玩家只听到远处"砰"，看不出是谁开的 */
    if (e.gunRig) e.gunRig.kick = 1;

    /* 先算这一枪中不中，再画曳光 —— 视觉必须和判定一致，
       不然玩家会看到"子弹明明打中我却没掉血"或者反过来。 */
    const dx = player.pos.x - e.pos.x;
    const dz = player.pos.z - e.pos.z;
    const aimYaw = Math.atan2(-dx, -dz);
    const off = Math.abs(wrapAngle(aimYaw - e.yaw));
    const inCone = off < 0.42;                         // 约 24°

    /* 视线遮挡：枪口高度 → 玩家眼睛高度，逐个碰撞盒做线段求交。
       实心柱子和整面墙必须挡住子弹，矮掩体只在玩家蹲下时才挡得住 ——
       这正好让"蹲下换掩体"变成有效战术，而不是纯装饰动作。 */
    /* 眼睛高度（体级下移 0.42 之后，眼在 1.51 左右）—— 射线从眼睛出发 */
    const muzzleY = 1.51 * e.scale;
    const eyeY = player.pos.y;                         // player.pos.y 就是眼睛高度
    const cols = this.colliders || [];
    let sightBlocked = false;
    let blockT = 1;
    for (const c of cols) {
      if (segmentHitsBox(e.pos.x, muzzleY, e.pos.z, player.pos.x, eyeY, player.pos.z, c)) {
        sightBlocked = true;
        break;
      }
    }

    let hit;
    if (e.cfg.ranged) {
      hit = inCone && dist <= e.cfg.attackRange && !sightBlocked;
      /* 距离越远越容易打偏：不加这一条，步枪兵在 14m 外是必中的，
         站着不动的玩家 6 秒掉一半血，读起来像"重生了就输"。 */
      if (hit && dist > 8) hit = Math.random() < 1 - (dist - 8) * 0.03;
    } else {
      hit = dist <= e.cfg.attackRange + 0.5 && !sightBlocked;   // 近战也必须真的能碰到
    }

    const from = new THREE.Vector3(e.pos.x, muzzleY, e.pos.z);
    const to = new THREE.Vector3(player.pos.x, player.pos.y - 0.25, player.pos.z);
    /* 双眼各一条光束（用户 2026-11-10："奶蛙双眼发射光线，一只眼睛一条光线，要对准"）。
       眼睛的半间距按模型锚点 eyeL/eyeR 的 x = ±0.1166、缩放到当前体型；
       两条线都**指向同一个终点**（玩家胸口），所以是收敛的，读起来就是"双眼对焦"。 */
    const eyeHalf = 0.1166 * (e.scale || 1);
    const rgx = Math.cos(e.yaw) * eyeHalf;
    const rgz = -Math.sin(e.yaw) * eyeHalf;
    e._eyeFromL = e._eyeFromL || new THREE.Vector3();
    e._eyeFromR = e._eyeFromR || new THREE.Vector3();
    e._eyeFromL.set(from.x + rgx, from.y, from.z + rgz);
    e._eyeFromR.set(from.x - rgx, from.y, from.z - rgz);
    if (sightBlocked) {
      /* 被墙挡住：曳光打在自己面前的障碍物上，让玩家看到"这枪打在掩体上" */
      const dirx = to.x - from.x;
      const dirz = to.z - from.z;
      const len = Math.max(0.1, Math.hypot(dirx, dirz));
      to.set(from.x + dirx * 0.35, from.y - 0.06, from.z + dirz * 0.35);
      if (len < 0.2) to.copy(from);
    } else if (!hit) {
      /* 打偏就往旁边偏出去，让玩家看到"子弹擦过" */
      to.x += (Math.random() - 0.5) * 2.6;
      to.z += (Math.random() - 0.5) * 2.6;
      to.y += (Math.random() - 0.5) * 0.9;
    }
    /* 两条光束（左右眼各一），起点不同、终点相同 */
    this.spawnTracer(e._eyeFromL, to);
    this.spawnTracer(e._eyeFromR, to);

    /* 开火 = 眼睛闪光：这是"射线从眼睛出来"的视觉闭环，
       没有它玩家只会看到一条凭空出现的光。 */
    if (e.matEye) {
      e.matEye.emissiveIntensity = 5.0;
      setTimeout(() => {
        if (e.matEye) e.matEye.emissiveIntensity = 1.05 + (this.blackout || 0) * 1.55;
      }, 130);
    }

    if (hit && this.hooks.onPlayerHit) {
      this.hooks.onPlayerHit(e.cfg.damage, e.pos, e.cfg.name);
    }
  }

  /** 画一条从敌人到目标的曳光（池子复用） */
  spawnTracer(from, to) {
    const len = from.distanceTo(to);
    if (len < 0.1) return;
    const t = this.tracers[this._tracerIdx];
    this._tracerIdx = (this._tracerIdx + 1) % this.tracers.length;
    const dir = new THREE.Vector3().subVectors(to, from).normalize();
    t.position.copy(from).addScaledVector(dir, len * 0.5);
    t.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    t.scale.set(1, len, 1);
    t.material.opacity = 0.9;
    t.visible = true;
    t.userData.life = 1;
  }

  /**
   * 沿 A* 路径走：返回"这一帧应该朝哪个 yaw 走"，不需要绕路时返回 null。
   * 每 650ms 或玩家移动超过 2.5m 才重算，避免每帧 4 个敌人狂算 A*。
   */
  navSteer(e, player, dirYaw) {
    const now = performance.now();
    const stale = (now - (e.navAt || 0) > 650)
      || !e.navPath
      || Math.hypot((e.navGoalX || 0) - player.pos.x, (e.navGoalZ || 0) - player.pos.z) > 2.5;
    if (stale) {
      e.navPath = navPath(e.pos.x, e.pos.z, player.pos.x, player.pos.z);
      e.navAt = now;
      e.navGoalX = player.pos.x;
      e.navGoalZ = player.pos.z;
      e.navI = 0;
    }
    const path = e.navPath;
    if (!path || path.length === 0) return null;
    let k = e.navI || 0;
    while (k < path.length - 1 && Math.hypot(path[k].x - e.pos.x, path[k].z - e.pos.z) < 0.9) k += 1;
    e.navI = k;
    const wp = path[k];
    if (!wp) return null;
    const wdx = wp.x - e.pos.x;
    const wdz = wp.z - e.pos.z;
    if (Math.hypot(wdx, wdz) < 0.05) return null;
    const wYaw = Math.atan2(-wdx, -wdz);
    let diff = wYaw - dirYaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    /* 差别小于 17° 就照直走，别为了路径浪费转向时间 */
    if (Math.abs(diff) < 0.30) return null;
    return wYaw;
  }

  /**
   * 朝 yaw 方向走一步，撞墙就拆成单轴滑动。
   * 返回实际位移长度（米），调用方靠它判断是不是被卡住了。
   * 为什么拆轴：斜着走被挡时，两个分量里通常只有一个真的被墙挡住，
   * 整步丢弃会让敌人贴着墙角彻底停住（实战里 rusher 就是这么死在柱子角上的）。
   * @param {object} e 敌人
   * @param {number} step 带符号步长（正=靠近，负=后退）
   * @param {Array} cols 碰撞盒
   * @param {number} dist 与玩家距离
   */
  stepEnemy(e, step, cols, dist, moveYaw) {
    const x0 = e.pos.x, z0 = e.pos.z;
    /* 模型正面朝 -z（眼睛在 z 负侧），所以"往前走"是 (-sin, -cos)。
       这里曾经写成 (+sin, +cos)，等于所有敌人都在朝背离玩家的方向退，
       实测就是"三个敌人站在 7 米外不动/越走越远"。
       moveYaw 是走位方向（可以不同于面向 e.yaw）：沿路径绕障时敌人会侧身走。 */
    const yaw = (moveYaw == null) ? e.yaw : moveYaw;
    const dxFull = -Math.sin(yaw) * step;
    const dzFull = -Math.cos(yaw) * step;
    const mag = Math.hypot(dxFull, dzFull);
    if (mag < 1e-7) return 0;

    if (!blocked(e.pos.x + dxFull, e.pos.z + dzFull, e.radius, cols)) {
      e.pos.x += dxFull;
      e.pos.z += dzFull;
      e.detourSide = 0;
      return Math.hypot(e.pos.x - x0, e.pos.z - z0);
    }
    /* 绕障：正前方被挡就先斜着走一步，像人侧身绕过桌子。
       只做单轴滑动的话，碰到"目标正前方横着一道长墙"几乎不动 ——
       实测两个步枪兵被中央掩体钉在 z≈-2.05，1.2 秒只挪 0.02 米，看起来就是站桩。
       侧向选择记在 e.detourSide 里，避免左右反复横跳抖在原地。 */
    const ux = dxFull / mag;
    const uz = dzFull / mag;
    const sides = e.detourSide ? [e.detourSide, -e.detourSide] : [1, -1];
    for (const a of DETOUR_ANGLES) {
      for (const s of sides) {
        const ca = Math.cos(a * s);
        const sa = Math.sin(a * s);
        const dx = (ux * ca - uz * sa) * mag;
        const dz = (ux * sa + uz * ca) * mag;
        if (!blocked(e.pos.x + dx, e.pos.z + dz, e.radius, cols)) {
          e.pos.x += dx;
          e.pos.z += dz;
          e.detourSide = s;
          return Math.hypot(e.pos.x - x0, e.pos.z - z0);
        }
      }
    }
    /* 斜着也走不了（墙角），退回单轴滑动兜底 */
    if (Math.abs(dxFull) > 1e-6 && !blocked(e.pos.x + dxFull, e.pos.z, e.radius, cols)) {
      e.pos.x += dxFull;
      return Math.hypot(e.pos.x - x0, e.pos.z - z0);
    }
    if (Math.abs(dzFull) > 1e-6 && !blocked(e.pos.x, e.pos.z + dzFull, e.radius, cols)) {
      e.pos.z += dzFull;
      return Math.hypot(e.pos.x - x0, e.pos.z - z0);
    }
    return 0;
  }

  /**
   * 卡死脱困：按 ESCAPE_ANGLES 依次偏转试探，挑第一个能走且离玩家更近的方向。
   * 偏转基准是"朝玩家的方向"，不是朝怪自己脸的方向 —— 免得它一边绕障一边原地打转。
   */
  unstick(e, step, cols, dist, player) {
    const mag = Math.max(Math.abs(step), 0.06);
    const sign = dist > e.cfg.idealRange ? 1 : -1;
    /* 朝玩家的水平方向（单位向量）；模型正面朝 -z，所以 forward = (-sin, -cos) */
    const toX = -Math.sin(e.yaw) * sign;
    const toZ = -Math.cos(e.yaw) * sign;
    const base = Math.atan2(toX, toZ);
    const px0 = player ? player.pos.x : 0;
    const pz0 = player ? player.pos.z : 0;

    let best = null;
    for (const off of ESCAPE_ANGLES) {
      for (const s of [1, -1]) {
        const a = base + off * s;
        const nx = e.pos.x + Math.sin(a) * mag;
        const nz = e.pos.z + Math.cos(a) * mag;
        if (blocked(nx, nz, e.radius, cols)) continue;
        /* 收益 = 走完之后离玩家多近；只按步长挑会选到贴墙原地蹭 */
        const score = Math.hypot(nx - px0, nz - pz0);
        if (!best || score < best.score) best = { nx, nz, score };
      }
      if (best) break;   // 偏转最小的那一档已经能走，就不再往大角度找
    }
    if (best) {
      e.pos.x = best.nx;
      e.pos.z = best.nz;
      return;
    }
    /* 四面都堵：站到最近的合法点（沿 8 方向外扩找），否则就认了 */
    for (let r = 0.4; r <= 2.4; r += 0.4) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const px = e.pos.x + Math.cos(a) * r;
        const pz = e.pos.z + Math.sin(a) * r;
        if (!blocked(px, pz, e.radius, cols)) { e.pos.x = px; e.pos.z = pz; return; }
      }
    }
  }

  /** 正在蓄力或开火的敌人数（用来限制同时攻击数，避免被三面夹击） */
  countAttackers() {
    let n = 0;
    for (const e of this.list) {
      if (e.state === 'windup' || e.state === 'strike') n += 1;
    }
    return n;
  }

  reset() {
    for (const g of this.gibs) { g.visible = false; g.userData.life = 0; }
    for (const tr of this.tracers) { tr.visible = false; tr.material.opacity = 0; }
    for (const e of this.list) {
      this.group.remove(e.group);
      /* 所有材质都要 dispose（一个敌人现在有十几份材质：身体/眼/瞳/眼睑/腿/手/护甲/枪…） */
      const mats = e.fadeMats || collectFadeMaterials(e.group);
      for (const m of mats) m.dispose();
    }
    this.list = [];
    this.hittables = [];
  }

  getState() {
    return this.list.map(e => ({
      id: e.id, type: e.type, hp: e.hp, maxHp: e.maxHp,
      state: e.state, dist: 0,
      x: +e.pos.x.toFixed(2), z: +e.pos.z.toFixed(2)
    }));
  }
}

/* ---------------- 工具 ---------------- */
function wrapAngle(a) {
  return ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
}

function turnToward(cur, target, maxStep) {
  const d = wrapAngle(target - cur);
  if (Math.abs(d) <= maxStep) return target;
  return cur + Math.sign(d) * maxStep;
}

/* 3D 线段与 AABB 求交（slab 法）。
   敌人开火前必须确认"我这条线路上没有墙"：以前只判距离和夹角，
   隔着实心柱子和整面墙也能打中玩家，看起来就是子弹穿墙。 */
function segmentHitsBox(ax, ay, az, bx, by, bz, c) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  let tmin = 0;
  let tmax = 1;
  const axes = [
    [ax, dx, c.minX, c.maxX],
    [ay, dy, c.minY, c.maxY],
    [az, dz, c.minZ, c.maxZ]
  ];
  for (const [a, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-9) {
      if (a < lo || a > hi) return false;
    } else {
      let t1 = (lo - a) / d;
      let t2 = (hi - a) / d;
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return false;
    }
  }
  return true;
}

function blocked(x, z, r, cols) {
  for (const c of cols) {
    if (x > c.minX - r && x < c.maxX + r && z > c.minZ - r && z < c.maxZ + r) {
      // 只在人身体的高度范围才算挡（矮掩体不挡行走视线）
      if (c.maxY > 0.35) return true;
    }
  }
  return false;
}
