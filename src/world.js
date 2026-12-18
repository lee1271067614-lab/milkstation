/* 灰盒世界：120×80 米的「焦糖灌装车间」（P0-2 放大地图）。

   ── 这一版和上一版的区别（P0-2）──────────────────────────────
   尺寸 60×40 → 120×80（x 是东西向、z 是南北向，面积 4×）。
   三条 lane **东西向并排**，靠 z 方向推进：
     L1 西 · 灌装线   x∈[-60,-20]  传送带贯穿 + 0.65 m 托盘阵（low 最密，教学蹲）
     L2 中 · 储罐区   x∈[-20, 20]  双立罐 + 管廊（mid 多：蹲下躲、站起打）
     L3 东 · 冷库码头 x∈[ 20, 60]  货架 1.2/2.4 两层 + 3.45 m 吊装平台
   南北：出生大厅在 z≈+33，行政楼/高台在 z≈-36，中间是推进区。
   两条隔墙 x=±20 各留 **一个 6 m 交叉口 + 一个 2.5 m 真 choke point**
   （2.5 m 是按标准修正后的窄口；标准门 1.25 m、最小走廊 2.0 m。
    上一版 8.5 m 的断口不是 choke point，是交叉口。）

   台阶按业界量级重做：**单级 0.15 m / 踏面 0.25 m**（Unity 0.10/0.15、
   Unreal 0.15/0.25、现实 7×11 in）。上一版 0.45×1.3 是标准量的 3–4.5 倍，
   视觉上是"跨上去"而不是"走上去"。高台 1.35 m = 9 级，平台 3.45 m = 23 级。

   ── 掩体密度（P0-2 的主体工作，`_qa/diag54_cover.cjs` 是硬指标）────
   实测（离线复刻 diag54 算法，150 个 8×8 格）：
     空格子 0/150 = 0%   最长通视 33.8 m（门限 45）
     可蹲掩体 2.87 / 100 m²（low 2.16 / mid 0.71 / high 0.23）
   做法不是"堆密度"，是**按格子反推**：先铺有意义的元素，再逐格检查
   "这个 8×8 格里有没有 low/mid"，没有就在本 lane 的气质里补一块；
   最后按 diag54 的 8 方向射线找超过门限的通视，在**那条射线**中段补一块。
   高掩体（≥1.8 m）只用在结构上（外墙/隔墙/储罐/货架立柱），不拿来凑数。

   ── 两个工程决定（沿用上一版）────────────────────────────────
   1) 坐标全部数据驱动（TABLE 里一行一个部件），手写 300 个 addBox 会失控。
   2) 同材质静态几何合并成一个 mesh；碰撞仍用逐块 AABB（colliders）；
      能站上去的面单独记到 floors，由 player/enemy 读。
*/
import * as THREE from 'three';
import { RoundedBoxGeometry } from '../lib/RoundedBoxGeometry.js';
import { FEEL, IS_TOUCH } from './config.js';
import { mergeGeometries } from '../lib/utils/BufferGeometryUtils.js';

/* ============================================================
   分区几何底账（纯数据：没有任何 mesh / 光源 / draw call / DOM）
   ------------------------------------------------------------------
   给 main.js 的战区轮换当唯一事实来源：
   敌人只允许落在这些区间内，main.js 用 stepBlockX + enemyMinZ 做硬夹取，
   所以"敌人被刷到台上/平台上"这种事在数据层就不可能发生。
   数值全部抄自下面的 box(...) 调用 —— 改地图必须同步改这里。
   ============================================================ */
export const ZONE_MAP = {
  /* 北侧高台台面：box(30, DECK_Y, 7, 0, ·, -36.5) → z∈[-40,-33]、x∈[-15,15] */
  deckZ: [-40.0, -33.0],
  /* 九级台阶：0.25 m 踏面，从 z=-33 向南铺到 -30.75 */
  stepZ: [-33.0, -30.75],
  /* 台面 x∈[-15,15]，台阶 x∈[-8,8]（宽 16）→ 整个高台结构占 ±15 */
  stepBlockX: 15.2,
  /* 敌人能站的最北 z：最低一级台阶（0.15 m）前沿 -30.75 再留余量。
     依据：敌人 y 恒为 0（enemies.js），blocked() 拒绝一切 maxY>0.35 的盒子，
     而台面 maxY 1.35、二级以上台阶 0.45+ → 对敌人永久不可通行；
     只有 0.15 / 0.30 两级不挡（它们也踩不上去，因为 y 锁 0）。 */
  enemyMinZ: -30.4,
  /* 高台**前沿不装护栏**（上一版 z=-12.1 那道护栏 solid=false：挡玩家子弹、
     不挡敌人视线 = 单向掩体，等于把台面做成"能上不能打"的废位）。
     现在只在两侧 x=±15 留护栏，前沿是全开的装卸口 —— 站上去能俯射，
     也一定挨得住下面的 3D 弹道（enemies.js 的 muzzleY 1.32×scale → 玩家眼高）。 */
  railZ: -33.0,
  railY: [1.35, 2.35],
  /* 两翼隔墙 x=±20；每道墙一个 6 m 交叉口 + 一个 2.5 m choke point */
  wingWallX: 20.0,
  doorsWest: [[1.0, 7.0], [-14.25, -11.75]],
  doorsEast: [[-4.0, 2.0], [18.0, 20.5]],
  /* 中央两座 4.2 米方罐（绕柱的全部来源）与腰部掩体 [x, z, w, d] */
  tankX: 6.5,
  tankZ: -5.0,
  tankHalf: 2.1,
  waist: [[0, -1.2, 5.0, 0.9], [0, -9.4, 5.0, 0.9], [0, 10, 30, 0.9], [-15, -18, 0.9, 10]],
  /* 房间尺寸，和 buildWorld 里的 ROOM_W / ROOM_D 同源 */
  roomW: 120,
  roomD: 80
};

const ROOM_W = 120, ROOM_D = 80, ROOM_H = 8;
const DECK_Y = 1.35;     // 北侧高台
const PLAT_Y = 3.45;     // 东侧吊装平台（23 级 × 0.15）

/* ============================================================
   掩体表（P0-2 补密度用）
   ------------------------------------------------------------------
   格式 [x, z, kind]；kind 决定尺寸/材质/可蹲档位：
     pallet   3.2 × 0.65 × 2.6  低  托盘堆（L1 教学蹲：蹲下过、站起被打）
     crate    1.9 × 0.95 × 1.9  低  奶箱堆
     crib     4.6 × 1.05 × 2.0  低  奶箱排（横向掩体）
     rackwall 1.0 × 1.15 × 5.0  低  货架背板（纵向掩体）
     tub      2.4 × 1.45 × 2.4  中  奶桶架（蹲下全隐藏）
     stall    3.6 × 1.60 × 3.6  中  灌装工位
   排布原则：**每个 8×8 格至少一个 low/mid**，lane 气质不同（L1 low 最密、
   L2 mid 多、L3 混合），高掩体不参与补密度。
   ============================================================ */
const COVER_KIND = {
  pallet:   { w: 3.2, h: 0.65, d: 2.6, mat: 'pallet' },
  crate:    { w: 1.9, h: 0.95, d: 1.9, mat: 'crate' },
  crib:     { w: 4.6, h: 1.05, d: 2.0, mat: 'rack' },
  rackwall: { w: 1.0, h: 1.15, d: 5.0, mat: 'rack' },
  tub:      { w: 2.4, h: 1.45, d: 2.4, mat: 'steel' },
  stall:    { w: 3.6, h: 1.60, d: 3.6, mat: 'steel' }
};

/* L1 西 · 灌装线：50 个，low 为主（教学蹲） */
const COVERS_WEST = [
  [-55.72, -35.73, 'pallet'], [-55.72, -26.39, 'pallet'], [-55.72, -21.25, 'pallet'],
  [-57.32, -11.91, 'pallet'], [-57.32, -3.97, 'pallet'], [-54.32, 5.17, 'pallet'],
  [-57.12, 10.71, 'pallet'], [-54.12, 18.55, 'pallet'], [-57.32, 29.09, 'pallet'],
  [-53.52, 36.33, 'pallet'], [-46.16, -35.73, 'pallet'], [-49.36, -27.79, 'pallet'],
  [-46.36, -18.65, 'pallet'], [-49.36, -10.61, 'pallet'], [-47.76, -0.77, 'pallet'],
  [-49.36, 5.27, 'pallet'], [-45.56, 12.51, 'pallet'], [-49.96, 19.25, 'pallet'],
  [-47.16, 29.99, 'pallet'], [-48.36, 33.53, 'pallet'], [-41.2, -36.93, 'pallet'],
  [-38.2, -29.09, 'pallet'], [-41.4, -18.55, 'pallet'], [-39.2, -9.71, 'pallet'],
  [-39.8, -0.77, 'pallet'], [-39.2, 6.17, 'pallet'], [-40.4, 9.71, 'pallet'],
  [-37.4, 18.25, 'pallet'], [-42.2, 29.39, 'pallet'], [-39.8, 32.53, 'pallet'],
  [-29.64, -35.13, 'pallet'], [-34.04, -28.39, 'pallet'], [-31.24, -17.65, 'pallet'],
  [-32.44, -14.11, 'pallet'], [-31.84, -0.77, 'pallet'], [-34.24, 5.57, 'pallet'],
  [-31.84, 15.11, 'pallet'], [-28.64, 19.85, 'pallet'], [-28.64, 27.79, 'pallet'],
  [-35.04, 35.73, 'pallet'], [-23.88, -32.53, 'pallet'], [-26.28, -26.19, 'pallet'],
  [-26.28, -18.25, 'pallet'], [-23.88, -8.71, 'pallet'], [-22.48, -2.77, 'pallet'],
  [-27.08, 3.97, 'pallet'], [-27.08, 11.91, 'pallet'], [-23.88, 19.85, 'pallet'],
  [-23.88, 27.79, 'pallet'], [-23.88, 35.73, 'pallet']
];

/* L2 中 · 储罐区：47 个，mid（tub/stall）为主 —— 这里要"蹲下躲、站起打" */
const COVERS_MID = [
  [-17.52, -35.73, 'tub'], [-15.92, -30.99, 'tub'], [-12.72, -19.85, 'tub'],
  [-12.92, -14.51, 'tub'], [-12.92, -6.57, 'tub'], [-15.92, 3.97, 'tub'],
  [-15.92, 13.31, 'tub'], [-15.92, 21.25, 'tub'], [-15.92, 26.39, 'tub'],
  [-14.32, 35.73, 'tub'], [-10.96, -25.19, 'tub'], [-7.96, -19.85, 'tub'],
  [-7.96, -11.91, 'tub'], [-10.16, -4.57, 'tub'], [-7.96, 2.57, 'tub'],
  [-6.56, 13.11, 'tub'], [-9.56, 19.85, 'tub'], [-9.36, 26.59, 'tub'],
  [-6.36, 34.43, 'tub'], [0, -26.39, 'tub'], [0, -21.25, 'tub'], [1.6, -11.91, 'tub'],
  [2.2, -3.37, 'crate'], [1.4, 5.17, 'tub'], [0, 15.11, 'tub'], [1.6, 18.55, 'tub'],
  [-1.6, 29.09, 'tub'], [2.2, 36.33, 'tub'], [6.36, -27.79, 'tub'],
  [9.36, -18.65, 'tub'], [6.56, -13.11, 'tub'], [10.16, -3.37, 'tub'],
  [6.36, 5.27, 'tub'], [10.16, 12.51, 'tub'], [5.76, 19.25, 'tub'],
  [8.56, 29.99, 'tub'], [5.56, 37.33, 'tub'], [17.52, -37.03, 'tub'],
  [17.52, -29.09, 'tub'], [14.32, -18.55, 'tub'], [13.72, -12.51, 'tub'],
  [13.72, -4.57, 'tub'], [16.52, 6.17, 'tub'], [13.52, 13.51, 'tub'],
  [13.52, 21.45, 'tub'], [13.52, 29.39, 'tub'], [15.92, 32.53, 'tub']
];

/* L3 东 · 冷库码头：50 个，crib（横向奶箱排）+ 少量 tub */
const COVERS_EAST = [
  [26.08, -35.13, 'crib'], [24.48, -25.59, 'crib'], [24.48, -17.65, 'crib'],
  [23.28, -14.11, 'crib'], [26.28, -5.57, 'crib'], [23.88, 0.77, 'crib'],
  [23.88, 15.11, 'crib'], [27.08, 19.85, 'crib'], [27.08, 27.79, 'crib'],
  [23.88, 35.73, 'crib'], [31.24, -37.93, 'crib'], [34.24, -29.39, 'crib'],
  [29.44, -18.25, 'crib'], [31.84, -8.71, 'crib'], [35.04, -3.97, 'crib'],
  [35.04, 3.97, 'crib'], [34.84, 9.31, 'crib'], [34.84, 17.25, 'crib'],
  [28.84, 30.39, 'crib'], [31.84, 37.13, 'crib'], [36.6, -35.73, 'crib'],
  [36.8, -25.19, 'crib'], [43, -19.85, 'crib'], [42.8, -14.51, 'crib'],
  [42.8, -6.57, 'crib'], [36.8, 6.57, 'crib'], [39.8, 11.91, 'crib'],
  [39.8, 21.25, 'crib'], [39.8, 26.39, 'crib'], [41.4, 35.73, 'crib'],
  [44.56, -35.73, 'crib'], [44.76, -25.19, 'crib'], [44.76, -17.25, 'crib'],
  [47.76, -10.51, 'crib'], [47.76, -5.37, 'crib'], [47.76, 0.77, 'tub'],
  [49.36, 11.91, 'crib'], [46.16, 19.85, 'crib'], [49.16, 28.99, 'crib'],
  [46.36, 34.53, 'crib'], [55.72, -35.73, 'crib'], [55.72, -26.39, 'crib'],
  [55.72, -21.25, 'crib'], [54.12, -11.91, 'crib'], [54.12, -3.97, 'crib'],
  [54.12, 5.27, 'crib'], [54.32, 10.71, 'crib'], [54.12, 21.15, 'crib'],
  [54.12, 29.09, 'crib'], [53.52, 35.13, 'crib']
];

/* 按射线反推补的 26 块（把 >门限 的通视打断；全部 low/mid，没有 high） */
const COVERS_REPAIR = [
  [-41.4, 26.2, 'crate'], [-37.6, -25.6, 'crib'], [-33.5, -11.1, 'crate'],
  [-36.8, -1.6, 'crate'], [-47, 18.3, 'crate'], [-37.1, 29.4, 'crate'],
  [-25.5, -12.7, 'crate'], [-30.3, 6.7, 'crate'], [-32.6, 19.4, 'crate'],
  [-17.5, -11.1, 'crate'], [-42.8, -1.6, 'crate'], [-46.1, 27, 'crate'],
  [-40.3, 23.9, 'crate'], [-41.5, -12.7, 'crate'], [-23.1, 10.3, 'crate'],
  [-34, 22, 'crib'], [-34.6, 29.4, 'crate'], [-36.3, 15.3, 'crib'],
  [-34, 25.6, 'crib'], [-22.4, -12.7, 'crate'], [16.7, -12.3, 'crate'],
  [17.5, -19.4, 'crate'], [39, -14.9, 'crate'], [39, -7, 'crate'],
  [41.4, -8.9, 'crate'], [39.7, -11.9, 'crib']
];

/* ============================================================
   art pass 第 1 步：程序化可平铺贴图（2026-11-10）
   ------------------------------------------------------------
   这个项目原本**零贴图**（`_qa` 之外没有任何 png/jpg/hdr），所有表面都是
   MeshStandardMaterial 纯色 —— 那就是 blockout（灰盒）的样子。这里用 Canvas
   现场生成可平铺纹理，不引入任何外部资源文件，也不增加一个 draw call
   （材质数量不变，只是多了 map）。

   三条约定，决定了它不会破坏已有配色：
   1) 贴图只负责「表面起伏 + 结构线」，亮度压在 0.72–0.95 的灰白区间；
      颜色仍由 material.color 决定 → 结果 = 原色 × 细节，配色一点不变。
   2) 一律**无缝**：噪声格点用取模 wrap 采样，结构线画在贴到边缘的位置，
      平铺时不会出接缝。
   3) 贴图密度按**世界尺度**（`TEX_METERS` 米一铺）。`box()` 里会按每个面的
      实际尺寸缩放 UV —— 否则 6 m 的墙和 0.5 m 的箱子会显示同样大的噪声，
      视觉尺度立刻穿帮（这是 blockout 转 art pass 最常踩的坑）。
   ============================================================ */
const TEX_METERS = 2.0;

/* 周期性 value noise：格点取模 wrap → 左右/上下边缘天然接得上 */
function tileNoiseCanvas(size, cells, seed, lo, hi) {
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const rnd = (x, y) => {
    const n = Math.sin((x * 127.1 + y * 311.7 + seed) * 43758.5453) * 43758.5453;
    return n - Math.floor(n);
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      const x0 = Math.floor(fx) % cells, y0 = Math.floor(fy) % cells;
      const x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells;
      const tx = smooth(fx - Math.floor(fx)), ty = smooth(fy - Math.floor(fy));
      const v = (rnd(x0, y0) * (1 - tx) + rnd(x1, y0) * tx) * (1 - ty)
              + (rnd(x0, y1) * (1 - tx) + rnd(x1, y1) * tx) * ty;
      const g8 = Math.round(lo + v * (hi - lo));
      const i = (y * size + x) * 4;
      img.data[i] = g8; img.data[i + 1] = g8; img.data[i + 2] = g8; img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return { canvas: c, ctx: g, size };
}

function makeSurfaceTexture(kind) {
  const big = kind === 'floor' || kind === 'wall';
  const size = big ? 512 : 256;
  const base = {
    /* 亮度区间（lo, hi）：越窄越"干净"。第一版墙面 168–214 斑驳过头，
       看着像脏墙而不是工业涂装，所以墙面收窄到 200–228。 */
    floor: [190, 236], wall: [200, 228], cover: [178, 220],
    crate: [172, 214], deck: [166, 208], tank: [180, 228],
    steel: [190, 240], belt: [140, 190]
  }[kind] || [180, 224];
  const { canvas, ctx } = tileNoiseCanvas(size, kind === 'floor' ? 18 : 12, kind.length * 37.7, base[0], base[1]);

  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = '#8f8f8f';
  ctx.fillStyle = '#8f8f8f';
  if (kind === 'floor') {
    /* 工业地坪：2×2 块铺砖分缝。第一版太淡（0.5 / 2px）几乎看不见，
       实测截图确认后加到 0.75 / 3px。 */
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 3;
    const step = size / 2;
    for (let i = 0; i <= 2; i += 1) {
      ctx.beginPath(); ctx.moveTo(i * step, 0); ctx.lineTo(i * step, size); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * step); ctx.lineTo(size, i * step); ctx.stroke();
    }
  } else if (kind === 'wall') {
    /* 墙面：横向钢衬板接缝，每 1/4 高一缝。第一版 0.5 太重，
       会跟噪声叠成"脏墙"，降到 0.32 只留结构线。 */
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 2;
    for (let i = 0; i <= 4; i += 1) {
      const y = (i * size) / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
    }
  } else if (kind === 'tank') {
    /* 罐体：竖向卷板条纹 */
    ctx.lineWidth = 3;
    for (let i = 0; i < 4; i += 1) {
      const x = (i * size) / 4 + size / 8;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
    }
  } else if (kind === 'crate') {
    /* 木箱：横向木纹（深浅交替） */
    ctx.globalAlpha = 0.28;
    for (let i = 0; i < 9; i += 1) {
      const y = (i * size) / 9 + (i % 2) * 3;
      ctx.fillRect(0, y, size, 3);
    }
  } else if (kind === 'belt') {
    /* 传送带：密集横向胶条 */
    ctx.globalAlpha = 0.42;
    for (let i = 0; i < 16; i += 1) ctx.fillRect(0, (i * size) / 16, size, size / 48);
  } else if (kind === 'steel') {
    /* 钢件：细划痕（斜向） */
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = 1;
    for (let i = 0; i < 26; i += 1) {
      const y = (i * size) / 26;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y + size / 6); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  const tex = toTex(canvas, true);
  return tex;
}

/* 统一的纹理包装：albedo 走 sRGB，roughness/metalness 这类**数据贴图不能**走 sRGB
   （走了等于把线性值当颜色解码，表面的粗糙度会整体偏亮、金属高光发白）。 */
function toTex(canvas, srgb) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ============================================================
   art pass 第 3 步 · 第二项：粗糙度打包（Codex 与 Claude 都把它排第二）
   ------------------------------------------------------------
   做法：**所有材质共用一张** 512 的粗糙度图。`material.roughness` 控基准值，
   `roughnessMap` 只做"这个表面哪里更粗糙"的乘数 —— 所以 8 个材质只多 **1 张**纹理。
   图是双频叠加：低频斑块（磨损/油渍）+ 高频颗粒（表面颗粒感），
   否则单一噪声看起来只是"脏"，没有"这块被磨过"的读法。
   three.js 从 **G 通道**读 roughness、**B 通道**读 metalness；灰度图两通道同值，
   所以金属件可以复用同一张当 metalnessMap，木箱/地面这种非金属件不许挂。
   ============================================================ */
function makeRoughTexture() {
  const base = tileNoiseCanvas(512, 6, 13.7, 150, 245);    // 低频：斑块
  const fine = tileNoiseCanvas(512, 26, 47.1, 190, 255);   // 高频：颗粒
  const ctx = base.ctx;
  ctx.globalAlpha = 0.42;
  ctx.drawImage(fine.canvas, 0, 0);
  ctx.globalAlpha = 1;
  return toTex(base.canvas, false);   // 数据贴图，不设 sRGB
}

/* ============================================================
   art pass 第 3 步 · 第五项：法线贴图（从高度图 Sobel 求导）
   ------------------------------------------------------------
   Codex 的视觉评审把"法线"排在第二档（视觉提升中高、代价中高），
   原因是要给每个材质单独渲一张。这里用**按类共用 2 张**压掉这个代价：
     · metal   —— 高频颗粒 + 更强强度（钢材/罐体的轧制纹理）
     · concrete —— 中频颗粒（墙面/地面的粗糙感）
   强度压得很低（normalScale 0.32 / 0.30），因为我们的几何是平面 box，
   法线做太强会变成"油亮的塑料"，反而不如没有。
   数据贴图，同样**不设 sRGB**。
   ============================================================ */
function makeNormalTexture(kind) {
  const size = 256;
  const cells = kind === 'metal' ? 30 : 20;
  const h = tileNoiseCanvas(size, cells, kind === 'metal' ? 7.3 : 19.1, 110, 200);
  const src = h.ctx.getImageData(0, 0, size, size).data;
  const mask = size - 1;
  const height = (x, y) => src[(((y & mask) * size) + (x & mask)) * 4] / 255;
  const out = document.createElement('canvas');
  out.width = size; out.height = size;
  const g = out.getContext('2d');
  const img = g.createImageData(size, size);
  const STR = kind === 'metal' ? 2.2 : 1.4;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (height(x + 1, y) - height(x - 1, y)) * STR;
      const dy = (height(x, y + 1) - height(x, y - 1)) * STR;
      const nx = -dx, ny = -dy, nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      const i = (y * size + x) * 4;
      img.data[i] = Math.round((nx / len * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round((nz / len * 0.5 + 0.5) * 255);
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return toTex(out, false);
}

/* 按每个面的真实尺寸缩放 UV：BoxGeometry 的 UV 是 6 个面各 0–1，
   面的顺序是 +x,−x,+y,−y,+z,−z，每面 4 个顶点。 */
function scaleBoxUV(g, w, h, d) {
  const uv = g.attributes.uv;
  if (!uv || uv.count < 24) return;
  const span = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f += 1) {
    const su = span[f][0] / TEX_METERS;
    const sv = span[f][1] / TEX_METERS;
    for (let k = 0; k < 4; k += 1) {
      const i = f * 4 + k;
      uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
    }
  }
  uv.needsUpdate = true;
}

/* ============================================================
   art pass 第 3 步 · 第一项：顶点 AO / 接触暗部（2026-11-10）
   ------------------------------------------------------------
   按 Codex 的性价比排序，这一项是"视觉提升高 / 手机代价极低"的第一名：
   只给几何加一个 `color` 顶点属性，**不新增 draw call、不新增贴图、不新增材质**，
   代价是每个顶点多 12 字节。
   做法：箱体底部压暗到 0.62、顶部 1.0（`pow(t, 0.6)` 过渡），左右边缘再压 14% ——
   方块交界处就有了"接触暗部"，不再是均匀平板。
   注意：材质一旦开 `vertexColors`，**所有走该材质的几何都必须带 color 属性**，
   否则 shader 拿不到 attribute 会渲染异常 —— 所以 `bake()` 里有一道兜底。
   ============================================================ */
function paintVertexColor(g, v) {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) { col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

function applyVertexAO(g, w, h, d) {
  const pos = g.attributes.position;
  const n = pos.count;
  const col = new Float32Array(n * 3);
  const LO = 0.62, HI = 1.0;
  const halfH = Math.max(1e-6, h / 2);
  const halfW = Math.max(1e-6, w / 2);
  for (let i = 0; i < n; i += 1) {
    const t = Math.min(1, Math.max(0, (pos.getY(i) + halfH) / (2 * halfH)));  // 0 底 → 1 顶
    const edge = Math.min(1, Math.abs(pos.getX(i)) / halfW);
    const v = (LO + (HI - LO) * Math.pow(t, 0.6)) * (0.86 + 0.14 * edge);
    col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

export function buildWorld() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1c2733);
  /* 雾：房间从 72 m 对角线涨到 144 m，远端必须落在 far 之内。
     90 / 240 让最远角（144 m）保留约 1/3 的雾化 —— 有纵深但不糊成灰板。 */
  /* 环境反射（art pass 第 3 步 · 第四项，替代 Codex 建议里的 SSAO/PMREM）
     ------------------------------------------------------------------
     Codex 的视觉评审提了「PMREM/RoomEnvironment + scene.environmentIntensity 0.65–0.75」
     和「GTAO/SSAO 半径 0.35–0.55、强度 0.8–1.1」。**后者做不了**：
     这个项目的 lib/ 只有 three 核心 + BufferGeometryUtils/GLTFLoader/SkeletonUtils，
     没有 EffectComposer / SSAOPass / RoomEnvironment；引进来要 6 个 examples 文件，
     并且 SSAO 自己就要 3–4 个全屏 pass —— 手机上这是最贵的一类效果。
     所以改用**零 pass** 的替代：一张程序化 equirect 贴图直接当 scene.environment，
     让金属（罐体/钢材）能反射出"头顶暖光、四周暗房间"，不再是死平的纯色。
     代价：1 张 256×128，不新增 draw call、不新增 postprocessing。 */
  function makeEnvTexture() {
    const w = 256, h = 128;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.00, '#4a3a24');   // 顶部：暖（天花板灯区）
    grad.addColorStop(0.32, '#252b33');
    grad.addColorStop(0.62, '#151a20');
    grad.addColorStop(1.00, '#090c10');   // 底部：暗地面
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    /* 顶部几块柔和灯斑，方向大致对应 6 盏吊灯所在的 lane */
    const spots = [[0.5, 0.18, '#ffb457', 46], [0.14, 0.22, '#2fc8da', 30], [0.86, 0.22, '#6fd7ff', 30]];
    for (const [u, v, col, r] of spots) {
      const rg = g.createRadialGradient(u * w, v * h, 0, u * w, v * h, r);
      rg.addColorStop(0, col);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = rg;
      g.fillRect(u * w - r, v * h - r, r * 2, r * 2);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
  /* ============================================================
     光晕（画质提升第一项，2026-11-10）
     ------------------------------------------------------------
     项目里没有 postprocessing（lib/ 只有 three 核心 + 3 个工具），
     所以不能用 bloom。这里用最便宜的替代：一张 Canvas 径向渐变贴图 +
     AdditiveBlending 的 Sprite，贴在每盏吊灯的位置 —— 让"灯在发光"成立。
     代价：+6 draw call、+1 张纹理；**不需要任何后处理管线**。
     ============================================================ */
  function makeGlowTexture() {
    const size = 128;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const g = c.getContext('2d');
    const rg = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    rg.addColorStop(0.00, 'rgba(255,255,255,1)');
    rg.addColorStop(0.22, 'rgba(255,255,255,0.55)');
    rg.addColorStop(0.52, 'rgba(255,255,255,0.14)');
    rg.addColorStop(1.00, 'rgba(255,255,255,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
  const GLOW_TEX = makeGlowTexture();
  const glowSprites = [];
  function addGlow(x, y, z, color, size) {
    const mat = new THREE.SpriteMaterial({
      map: GLOW_TEX, color, blending: THREE.AdditiveBlending,
      depthWrite: false, transparent: true, opacity: 0.85, fog: false
    });
    const sp = new THREE.Sprite(mat);
    sp.position.set(x, y, z);
    sp.scale.set(size, size, 1);
    scene.add(sp);
    glowSprites.push(sp);
    return sp;
  }

  scene.environment = makeEnvTexture();
  scene.environmentIntensity = 0.55;   // 从 0.7 起试，配合半球光 1.1（过亮就先降这里）

  /* 雾色从 0x121a22 提到 0x1c2733、起点 90→110：
     diag59 的去饱和测量显示平视死黑 43.5%、抬头 73%，主因就是这层暗雾
     在 90 m 处就开始把中远景压成纯黑（房间对角 144 m）。 */
  scene.fog = new THREE.Fog(0x1c2733, 110, 260);

  const colliders = [];   // 挡移动的 AABB
  const solids = [];      // 挡子弹的面
  const floors = [];      // {minX,maxX,minZ,maxZ,top} 能站上去的平面

  /* ---------- 材质 ---------- */
  /* 共享 albedo：wall 纹理被 墙/天花板/传送带 三处复用。
     原来三处各 new 一次 = 3 张纹理；共用一个对象只算 1 张。
     这是为了给法线贴图腾预算（纹理已用 16/17，见 ART_PASS.md §六）。 */
  const WALL_TEX = makeSurfaceTexture('wall');
  /* 木箱与台面共用一张（都是板材纹理）。加标牌后纹理到了 18 张、
     超过 Codex 给的 17 张上限，这一处共享把预算拉回 17。 */
  const BOARD_TEX = makeSurfaceTexture('deck');

  /* 法线：按类共用 2 张（metal / concrete），不给每个材质单独哄一张 */
  const NRM_METAL = makeNormalTexture('metal');
  const NRM_CONC  = makeNormalTexture('concrete');

  /* 粗糙度图：8 个材质共用同一张（只多 1 张纹理，见 makeRoughTexture 的注释） */
  const ROUGH_MAP = makeRoughTexture();

  /* 材质加了程序化贴图（art pass 第 1 步）。贴图是灰白噪声 + 结构线，
     颜色仍由 color 决定 → 结果 = 原色 × 细节，配色不变、draw call 不变。 */
  const matFloor = new THREE.MeshStandardMaterial({ color: 0x424a55, roughness: 0.78, metalness: 0.06, map: makeSurfaceTexture('floor') });
  const matWall  = new THREE.MeshStandardMaterial({ color: 0x4e5866, roughness: 0.86, metalness: 0.02, map: WALL_TEX , roughnessMap: ROUGH_MAP, normalMap: NRM_CONC, normalScale: new THREE.Vector2(0.28, 0.28), vertexColors: true });
  /* 天花板：8 m 高、灯挂在 6.4 —— 点光从下往上打不到 8 m 的顶面。
     diag59 的灰度测量证明这一点：抬头截图里 71.8% 的像素是纯黑 (0,0,0)。
     解法不是加灯，而是给它一点自发光当"环境反光"（工业厂房顶棚本来就有散射光）。 */
  const matCeil  = new THREE.MeshStandardMaterial({
    color: 0x333b44, roughness: 0.92, map: WALL_TEX,
    /* emissive 0.85 + **暗底色**。diag59 实测：0.9 时抬头死黑 5.2%（能看清），
       0.65 时飙到 53.1%（看不清）—— 不是线性可调，中间值不存在。
       所以要保住抬头可读性就回 0.85；同时把 color 从 0x3a4450 压到 0x333b44，
       让顶面读作"深色顶棚被环境光照亮"而不是"自己发白"，
       缓解 Claude 指出的"顶面比灯还亮 = 塑料感"。
       取舍：可玩性 > 观感真实（抬头看不清结构会让玩家迷路，顶面略亮只是不好看）。 */
    emissive: 0x1a222c, emissiveIntensity: 0.85
  });
  const matCover = new THREE.MeshStandardMaterial({ color: 0x59636f, roughness: 0.55, metalness: 0.35, map: makeSurfaceTexture('cover') , roughnessMap: ROUGH_MAP, metalnessMap: ROUGH_MAP, normalMap: NRM_METAL, normalScale: new THREE.Vector2(0.34, 0.34), vertexColors: true });
  const matCrate = new THREE.MeshStandardMaterial({ color: 0x7a6444, roughness: 0.72, metalness: 0.12, map: BOARD_TEX , roughnessMap: ROUGH_MAP, normalMap: NRM_CONC, normalScale: new THREE.Vector2(0.28, 0.28), vertexColors: true });
  const matDeck  = new THREE.MeshStandardMaterial({ color: 0x36414d, roughness: 0.7, metalness: 0.2, map: BOARD_TEX , roughnessMap: ROUGH_MAP, normalMap: NRM_CONC, normalScale: new THREE.Vector2(0.28, 0.28), vertexColors: true });
  const matTank  = new THREE.MeshStandardMaterial({ color: 0x8a5a2a, roughness: 0.42, metalness: 0.55, map: makeSurfaceTexture('tank') , roughnessMap: ROUGH_MAP, metalnessMap: ROUGH_MAP, normalMap: NRM_METAL, normalScale: new THREE.Vector2(0.34, 0.34), vertexColors: true });
  const matSteel = new THREE.MeshStandardMaterial({ color: 0x707c8a, roughness: 0.38, metalness: 0.7, map: makeSurfaceTexture('steel') , roughnessMap: ROUGH_MAP, metalnessMap: ROUGH_MAP, normalMap: NRM_METAL, normalScale: new THREE.Vector2(0.34, 0.34), vertexColors: true });

  /* 掩体配色分层（2026-11-10 用户原话："一堆莫名其妙的立方体"）：
     全图 80% 的垂直遮挡是同一材质、同一灰度的 box，玩家读不出"这是什么东西"。
     这里只换 color、**复用现有 map 实例**（纹理数不变、draw call +2），
     让托盘/木箱 = 暖木色、货架/箍 = 冷深钢，方块堆立刻有了材料节奏。 */
  const matPallet = new THREE.MeshStandardMaterial({ color: 0x9a7245, roughness: 0.85, metalness: 0.03, map: BOARD_TEX, roughnessMap: ROUGH_MAP, normalMap: NRM_CONC, normalScale: new THREE.Vector2(0.30, 0.30), vertexColors: true });
  const matRack   = new THREE.MeshStandardMaterial({ color: 0x333c45, roughness: 0.44, metalness: 0.66, map: matSteel.map, roughnessMap: ROUGH_MAP, metalnessMap: ROUGH_MAP, normalMap: NRM_METAL, normalScale: new THREE.Vector2(0.34, 0.34), vertexColors: true });  /* 焦糖罐：暖橙金属，是全场唯一的大面积暖色，一眼就能当地标 */
  const matBelt  = new THREE.MeshStandardMaterial({ color: 0x24292f, roughness: 0.85, metalness: 0.15, map: WALL_TEX , roughnessMap: ROUGH_MAP, normalMap: NRM_CONC, normalScale: new THREE.Vector2(0.28, 0.28), vertexColors: true });
  /* 地面/天花板是一整块 PlaneGeometry（UV 0–1），平铺次数必须显式给；
     箱子走 scaleBoxUV 按真实尺寸缩放，不需要设 repeat。 */
  matFloor.map.repeat.set(Math.round(ROOM_W / TEX_METERS), Math.round(ROOM_D / TEX_METERS));
  matCeil.map.repeat.set(Math.round(ROOM_W / TEX_METERS), Math.round(ROOM_D / TEX_METERS));
  const matNeon  = new THREE.MeshStandardMaterial({
    color: 0x18c8d8, emissive: 0x0fb6c8, emissiveIntensity: 2.4, roughness: 0.4
  });
  const matAmber = new THREE.MeshStandardMaterial({
    color: 0xffa63a, emissive: 0xff8a1a, emissiveIntensity: 2.0, roughness: 0.5
  });
  const matCool  = new THREE.MeshStandardMaterial({
    color: 0x6fd7ff, emissive: 0x2fa8c8, emissiveIntensity: 1.6, roughness: 0.5
  });
  /* ⚠️ 必须在 placeCovers 之前定义：placeCovers 依赖它决定圆柱段数，
     而 placeCovers 在文件里出现得比 art pass 早。放后面会直接抛
     `Cannot access LOW_SPEC before initialization`（已栽过一次）。
     ⚠️ 2026-12-19：原来这里自己重判了一遍 `ontouchstart / maxTouchPoints`，
     绕过了 config.js 的 IS_TOUCH —— 于是即使 ?ui=desktop 强制键鼠，
     世界几何仍然按手机档降级（圆柱段数砍半、背面剔除、浮尘 720→240）。
     桌面版必须读 IS_TOUCH 这个唯一真值。 */
  const LOW_SPEC = IS_TOUCH;
  const MATS = { floor: matFloor, wall: matWall, ceil: matCeil, cover: matCover, crate: matCrate, deck: matDeck, tank: matTank, steel: matSteel, belt: matBelt, neon: matNeon, amber: matAmber, cool: matCool, pallet: matPallet, rack: matRack };

  /* ---------- 批处理 ---------- */
  const batches = new Map();
  function bake(geo, mat) {
    /* 兜底：材质开了 vertexColors，任何没带 color 属性的几何在这里补全白。
       box()/cyl() 自己会写更精细的值，这一行只是为了不漏掉手写的几何
       （例如吊管那个裸 CylinderGeometry）—— 漏一个整批就会渲染异常。 */
    if (!geo.attributes.color) paintVertexColor(geo, 1.0);
    if (!batches.has(mat)) batches.set(mat, []);
    batches.get(mat).push(geo);
  }
  function box(w, h, d, x, y, z, mat, solid = true, rotY = 0, walkable = false, round = 0) {
    /* round > 0 会走 RoundedBoxGeometry 生成**倒角**。
       ⚠️ **目前所有调用点都传 0（不启用）** —— 试过一轮，代价吃不消：
       ① 面数从 96,534 涨到 177,630（掩体 12 面/块 → 96 面/块）；
       ② 它天生 non-indexed，和 BoxGeometry 混在同一材质批次会触发
          mergeGeometries 整批失败（贴图从 17 掉到 16、diag56 报错）。
       已经加了 toNonIndexed() 统一，但面数代价仍然过大。
       要用的话：只给**少数几个近景大件**（比如中央台面）单独开，别碰 placeCovers。
    */
    /* round > 0 时用 RoundedBoxGeometry 生成**倒角**：这是"盒子感"最主要的来源——
       真实的工业件没有绝对锐利的 90° 边缘，哪怕是新做的钢板也有 2–3 mm 的倒角。
       代价：面数从 12 涨到 ~96/块；因为按材质合并，draw call 不变。
       RoundedBoxGeometry 的 UV 是按面投影自己算的，所以**跳过 scaleBoxUV**（否则会二次拉伸）。 */
    const raw = round > 0
      ? new RoundedBoxGeometry(w, h, d, 2, Math.min(round, Math.min(w, h, d) * 0.35))
      : new THREE.BoxGeometry(w, h, d);
    /* **必须统一成 non-indexed**：RoundedBoxGeometry 天生没有 index，BoxGeometry 有；
       同一材质批次里混着两种，BufferGeometryUtils.mergeGeometries 会整批失败
       （实测：贴图从 17 掉到 14、diag56 报 4 条 merge 错误、diag54 的 zeroErrors 变 false）。
       代价只是 BoxGeometry 的顶点数 ×3（12 面 24 → 36 顶点），可忽略。 */
    /* 只在真的用圆角时才转 non-indexed：全部 round=0 时若也转，
       所有 BoxGeometry 的顶点数会 ×3（显存白涨），实测还会丢 1 张贴图。 */
    const g = (round > 0 && raw.index) ? raw.toNonIndexed() : raw;
    if (round <= 0) scaleBoxUV(g, w, h, d);
    /* 顶点 AO：底部压暗、边缘压一点，制造接触暗部（不新增 draw call / 贴图） */
    applyVertexAO(g, w, h, d);
    if (rotY) g.rotateY(rotY);
    g.translate(x, y, z);
    bake(g, mat);
    if (solid) {
      colliders.push({
        minX: Math.min(x - w / 2, x + w / 2), maxX: Math.max(x - w / 2, x + w / 2),
        minZ: Math.min(z - d / 2, z + d / 2), maxZ: Math.max(z - d / 2, z + d / 2),
        minY: y - h / 2, maxY: y + h / 2
      });
    }
    if (walkable) {
      floors.push({
        minX: x - w / 2, maxX: x + w / 2,
        minZ: z - d / 2, maxZ: z + d / 2,
        top: y + h / 2
      });
    }
  }
  function cyl(r, h, x, y, z, mat, seg = 20) {
    const g = new THREE.CylinderGeometry(r, r, h, seg, 1);
    g.translate(x, y, z);
    bake(g, mat);
  }
  /* 掩体表 → 实体。kind 决定尺寸、材质与**形体**，一处定义整张图共用 */
  function placeCovers(list) {
    for (const [x, z, kind] of list) {
      const k = COVER_KIND[kind];
      if (!k) continue;
      /* 矮掩体（≤0.75 m）**登记成可站面**：用户 2026-11-10 报"低矮物体跳不上去"。
         FPS 里"能跳上矮箱子"是基础期待；不登记的话玩家跳到一半会被当墙挡住
         （player.js 里 >0.55 的体块按墙算），落地时 floors 里又找不到它，
         于是直接穿回地面 —— 看起来就是"跳不上去"。
         高掩体（奶桶架 1.45 / 货架 2.3）不登记，那是掩体不是台阶。 */
      const standable = k.h <= 0.75;

      if (kind === 'tub') {
        /* 圆桶：**唯一不是盒子的掩体**，也是数量最多的一类（全图 60+ 个，
           占玩家视野里垂直遮挡的八成）。用户 2026-11-10 的原话是
           "场景还是太难看了，一堆莫名其妙的立方体" —— 指的主要就是这些
           2.4 m 见方的灰方块。
           改法：圆柱 + 两道箍 + 顶盖。占地、高度、碰撞盒（仍是 k.w × k.d 的
           AABB）全不变，玩家操作手感一点没动，但一眼就能读成"桶"而不是"方块"。
           段数 14（低画质 10）：一个桶 14×4 + 2×28 + 56 ≈ 168 面，60 个约 1 万面，
           在 145k 的预算里可以接受；低画质只到 100 面/个。 */
        const r = Math.min(k.w, k.d) * 0.5 - 0.02;
        const seg = LOW_SPEC ? 10 : 14;
        cyl(r, k.h, x, k.h / 2, z, MATS.steel, seg);
        for (const hy of [k.h * 0.30, k.h * 0.68]) {
          const g = new THREE.CylinderGeometry(r + 0.045, r + 0.045, 0.10, seg, 1, true);
          g.translate(x, hy, z);
          bake(g, MATS.rack);
        }
        const lid = new THREE.CylinderGeometry(r + 0.075, r + 0.075, 0.07, seg);
        lid.translate(x, k.h + 0.035, z);
        bake(lid, MATS.rack);
        colliders.push({
          minX: x - k.w / 2, maxX: x + k.w / 2,
          minZ: z - k.d / 2, maxZ: z + k.d / 2,
          minY: 0, maxY: k.h
        });
        continue;
      }

      box(k.w, k.h, k.d, x, k.h / 2, z, MATS[k.mat], true, 0, standable);

      /* 矮托盘/木箱：不做压边（0.65 m 的件在眼里只是台阶），但**必须打断顶面**。
         它们宽 3.2 × 2.6，是玩家正前方最大的一个平面，纯色一眼就是"一块板"。
         3 条横向板缝 + 2 条垫木，成本 5 块 × 12 面，50 个托盘总共 +3k 面。 */
      if (k.h < 1.0) {
        const n = kind === 'pallet' ? 3 : 1;
        for (let i = 1; i <= n; i += 1) {
          box(k.w - 0.06, 0.03, 0.05, x, k.h + 0.015, z - k.d / 2 + (k.d * i) / (n + 1), MATS.rack, false);
        }
        if (kind === 'pallet') {
          for (const t of [-1, 1]) {
            box(0.16, 0.09, k.d - 0.24, x + t * (k.w / 2 - 0.12), k.h + 0.045, z, MATS.rack, false);
          }
        }
        continue;
      }

      /* 顶部压边：四面各一条比主体宽 12 cm 的薄板。
         纯色盒子之所以读起来"莫名其妙"，是因为它**没有任何尺寸参照物** ——
         没有接缝、没有比它更小的构件。加一圈压边之后，视线立刻能判断
         "这是一台有结构的设备/一排骨架"。全部 solid=false，碰撞盒不变。 */
      const capY = k.h + 0.025;
      box(k.w + 0.12, 0.05, 0.12, x, capY, z - k.d / 2 + 0.06, MATS.rack, false);
      box(k.w + 0.12, 0.05, 0.12, x, capY, z + k.d / 2 - 0.06, MATS.rack, false);
      box(0.12, 0.05, k.d - 0.12, x - k.w / 2 + 0.06, capY, z, MATS.rack, false);
      box(0.12, 0.05, k.d - 0.12, x + k.w / 2 - 0.06, capY, z, MATS.rack, false);

      if (kind === 'crib') {
        /* 奶桶架：本意是"横排的奶管架"。顶上横 5 根橙铜圆管，
           从任何角度都能看出这是"装管子的架子"。 */
        const n = 5;
        for (let i = 0; i < n; i += 1) {
          const t = (i + 0.5) / n;
          const g = new THREE.CylinderGeometry(0.13, 0.13, k.d - 0.12, LOW_SPEC ? 8 : 12, 1);
          g.rotateX(Math.PI / 2);
          g.translate(x + (t - 0.5) * (k.w - 0.5), k.h + 0.13, z);
          bake(g, MATS.tank);
        }
      } else if (kind === 'rackwall') {
        /* 靠墙架：3 根立柱 + 顶部横梁，读成"货架"而不是"半截墙" */
        for (const t of [0.08, 0.5, 0.92]) {
          for (const zz of [-1, 1]) {
            box(0.11, k.h + 0.55, 0.11, x - k.w / 2 + t * k.w, (k.h + 0.55) / 2, z + zz * (k.d / 2 - 0.08), MATS.rack, false);
          }
        }
      } else if (kind === 'stall') {
        /* 摊位：四根细立柱 + 一块悬空顶棚 → 有"棚"的空间感 */
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            box(0.10, k.h + 0.9, 0.10, x + sx * (k.w / 2 - 0.12), (k.h + 0.9) / 2, z + sz * (k.d / 2 - 0.12), MATS.rack, false);
          }
        }
        box(k.w + 0.34, 0.08, k.d + 0.34, x, k.h + 0.94, z, MATS.cover, false);
      }
    }
  }

  /* ---------- 房间壳体 ---------- */
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W, ROOM_D), matFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  floor.userData.wall = true;
  scene.add(floor);
  solids.push(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W, ROOM_D), matCeil);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = ROOM_H;
  ceil.userData.wall = true;
  scene.add(ceil);
  solids.push(ceil);

  box(ROOM_W, ROOM_H, 0.6, 0, ROOM_H / 2, -ROOM_D / 2, matWall);
  box(ROOM_W, ROOM_H, 0.6, 0, ROOM_H / 2,  ROOM_D / 2, matWall);
  box(0.6, ROOM_H, ROOM_D, -ROOM_W / 2, ROOM_H / 2, 0, matWall);
  box(0.6, ROOM_H, ROOM_D,  ROOM_W / 2, ROOM_H / 2, 0, matWall);

  /* ============================================================
     三条 lane 的隔墙（x = ±20）
     ------------------------------------------------------------------
     choke point 的学术定义是"没有替代路径的窄口"。上一版 8.5 m 的断口
     宽到可以直接当交叉口走 —— 它不是 choke，是两个 lane 的交汇。
     这一版每道墙两处开口，功能分开：
       6 m 交叉口：日常换线、绕后走这里（宽，不卡敌人寻路）
       2.5 m choke：贴着"必须去"的点旁边，过不过、什么时候过是决策
     ============================================================ */
  /* 西墙：交叉口 z∈[1,7]，choke z∈[-14.25,-11.75] */
  box(0.7, ROOM_H, 25.75, -20, ROOM_H / 2, -27.125, matWall);
  box(0.7, ROOM_H, 12.75, -20, ROOM_H / 2, -5.375, matWall);
  box(0.7, ROOM_H, 33, -20, ROOM_H / 2, 23.5, matWall);
  /* 东墙：交叉口 z∈[-4,2]，choke z∈[18,20.5] */
  box(0.7, ROOM_H, 36, 20, ROOM_H / 2, -22, matWall);
  box(0.7, ROOM_H, 16, 20, ROOM_H / 2, 10, matWall);
  box(0.7, ROOM_H, 19.5, 20, ROOM_H / 2, 30.25, matWall);

  /* 地面分区：三条 lane 各压一块暗色底纹，把"战场"标出来（solid=false） */
  box(38, 0.04, 74, -40, 0.02, 0, matDeck, false);
  box(38, 0.04, 74, 0, 0.02, -6, matDeck, false);
  box(38, 0.04, 74, 40, 0.02, 0, matDeck, false);

  /* ============================================================
     中央 · 双储罐区（L2）
     两座 4.2 米见方的焦糖立罐左右各一，中间 8.8 米通道。
     核心道具在 (0,-5) —— 正好在两罐之间的过道里，绕柱是这张图的核心动作。
     ============================================================ */
  for (const sx of [-1, 1]) {
    const tx = sx * 6.5;
    /* 倒角 0.10 m：这是全图最大的近景件（4.2×7.4×4.2），距玩家常年在 3–10 m，
       直角边是"盒子感"最刺眼的地方。代价 84 面/座，两座共 +168 面，可以忽略。
       ⚠️ 别学上一轮给**全部掩体**开倒角（面数 96k→177k），只给近景大件开。 */
    box(4.2, 7.4, 4.2, tx, 3.7, -5.0, matTank, true, 0, false, 0.10);
    cyl(2.00, 0.5, tx, 7.55, -5.0, matSteel, 22);
    cyl(2.05, 0.55, tx, 0.30, -5.0, matSteel, 22);
    box(2.6, 0.13, 0.10, tx, 4.60, -2.86, matAmber, false);
    box(2.6, 0.13, 0.10, tx, 2.40, -2.86, matAmber, false);
    box(2.6, 0.13, 0.10, tx, 4.60, -7.14, matAmber, false);
    box(2.6, 0.13, 0.10, tx, 2.40, -7.14, matAmber, false);
    /* 罐间连接管：横跨 8.8 米通道，从下面过要低头 —— 视觉上的"门框" */
    box(9.0, 0.5, 0.5, 0, 6.4, -5.0, matSteel, false);
  }
  /* 腰部掩体：罐子南北各一段，绕柱时不至于全程裸奔 */
  box(5.0, 1.15, 0.9, 0, 0.575, -1.2, matCover);
  box(5.0, 1.15, 0.9, 0, 0.575, -9.4, matCover);
  /* 管廊基座：横跨 L2 的一整条 1.15 m 矮墙 —— 它把 35 m 通视切成两半 */
  box(30, 1.15, 0.9, 0, 0.575, 10, matCover);
  box(0.9, 1.15, 10, -15, 0.575, -18, matCover);

  /* ============================================================
     西翼 · 灌装线（L1）
     30 米长传送带 + 四台灌装机。0.65 m 托盘阵最密 —— 这里是"教学蹲"：
     蹲下（眼高 1.05）能贴托盘移动，站起（1.68）就把上半身交给对面。
     ============================================================ */
  box(30.0, 1.0, 2.2, -40.0, 0.5, -4.0, matBelt);
  box(30.0, 0.06, 0.16, -40.0, 1.03, -3.1, matNeon, false);
  box(30.0, 0.06, 0.16, -40.0, 1.03, -4.9, matNeon, false);
  for (const fx of [-52.0, -44.0, -36.0, -28.0]) {
    box(2.2, 1.6, 2.2, fx, 0.8, -14.0, matSteel);
    box(2.6, 0.22, 2.6, fx, 1.7, -14.0, matAmber, false);
  }

  /* ============================================================
     东翼 · 冷库码头（L3）
     两组货架（1.2 / 1.95 / 2.7 三层横板，中间能穿视）+ 冷库 L 形隔断
     + 3.45 m 吊装平台（23 级 × 0.15 从西侧上）。
     ============================================================ */
  for (const sz of [-14.0, 14.0]) {
    for (let k = 0; k < 3; k += 1) {
      box(0.16, 2.3, 3.2, 30.0, 1.15, sz, matSteel);
      box(0.16, 2.3, 3.2, 35.0, 1.15, sz, matSteel);
      box(5.2, 0.14, 3.2, 32.5, 0.7 + k * 0.75, sz, matCrate);
    }
  }
  box(6.0, 0.1, 0.25, 32.5, 4.2, -14.0, matCool, false);
  box(6.0, 0.1, 0.25, 32.5, 4.2, 14.0, matCool, false);
  /* 冷库 L 形隔断：把东北角夹成一个"蹲人"的死角，视线短 */
  box(0.7, ROOM_H, 18.0, 40.0, ROOM_H / 2, -31.0, matWall);
  box(0.7, ROOM_H, 20.0, 50.0, ROOM_H / 2, -22.0, matWall);

  /* 吊装平台：10 宽（x 50..60）× 5 深（z -2.5..2.5），顶面 3.45。
     刻意只做 5 m 深、且临 lane 一侧不装护栏 —— 敌人枪口 1.39 m 到你眼睛
     5.13 m 是**真 3D 线段**（enemies.js fireOnce），退到台中间就会被台板
     挡住，站在前沿就能被下面的 3D 弹道打到：这不是无敌点，
     是"只能从西侧楼梯上、另一侧必须有被打的窗口"（DESIGN_MAP §四）。 */
  box(10.0, 0.30, 5.0, 55.0, PLAT_Y - 0.15, 0.0, matDeck, true, 0, true);
  for (let k = 1; k <= 23; k += 1) {
    const h = PLAT_Y * k / 23;
    box(4.0, h, 0.25, 48.0, h / 2, 8.25 - 0.25 * (k - 1), matDeck, true, 0, true);
  }

  /* ============================================================
     北侧 · 装卸高台（1.35 m，九级 × 0.15 / 踏面 0.25）
     站上来能俯射中央，但前沿没有护栏 —— 收益和风险都在明面上。
     护栏只在两侧（x=±15），因为前沿的 solid=false 护栏会变成
     "挡自己子弹、不挡敌人视线"的单向掩体（上一版的 F5）。
     ============================================================ */
  box(30.0, DECK_Y, 7.0, 0, DECK_Y / 2, -36.5, matDeck, true, 0, true, 0.06);
  for (let k = 1; k <= 9; k += 1) {
    const h = 0.15 * k;
    box(16.0, h, 0.25, 0, h / 2, -30.875 - 0.25 * (k - 1), matDeck, true, 0, true);
  }
  box(0.18, 1.0, 7.0, -15.0, DECK_Y + 0.5, -36.5, matSteel, false);
  box(0.18, 1.0, 7.0,  15.0, DECK_Y + 0.5, -36.5, matSteel, false);
  box(30.0, 0.08, 0.08, 0, DECK_Y + 1.02, -33.0, matAmber, false);

  /* ============================================================
     南侧 · 出货大厅（出生区，三岔口）
     柜台挡腰线，两条 lane 的入口在这里分开；两个撤离口在 x=±13.5, z=17。
     ============================================================ */
  /* 出生区柜台离玩家不到 2 m，倒角 0.04 就能让边缘吃到一条高光 —— 这是
     "近景精细、远处省面"的典型用法：只有这 5 件开，掩体其余 150 块一律不开。 */
  box(7.0, 1.1, 0.9, 0, 0.55, 33.0, matCover, true, 0, false, 0.04);
  box(2.4, 1.1, 2.4, -10.0, 0.55, 34.0, matCover, true, 0, false, 0.04);
  box(2.4, 1.1, 2.4,  10.0, 0.55, 34.0, matCover, true, 0, false, 0.04);
  box(3.4, 1.0, 0.8, -6.0, 0.5, 28.0, matCover, true, 0, false, 0.04);
  box(3.4, 1.0, 0.8,  6.0, 0.5, 28.0, matCover, true, 0, false, 0.04);
  box(1.9, 1.9, 1.9, -30.0, 0.95, 34.0, matCrate, true, 0.26);
  box(1.5, 1.5, 1.5, -28.9, 2.65, 34.4, matCrate, true, -0.34);
  box(1.9, 1.9, 1.9,  30.0, 0.95, 34.0, matCrate, true, -0.26);
  box(1.5, 1.5, 1.5,  28.9, 2.65, 34.4, matCrate, true, 0.34);

  /* ============================================================
     掩体（P0-2）：三条 lane 各一张表 + 26 块视线补墙
     高台上的 5 个奶箱堆也在里面 —— 台面本身不算可蹲掩体（diag54 口径），
     所以台上必须另有东西可蹲，否则"上了台没处躲"。
     ============================================================ */
  placeCovers(COVERS_WEST);
  placeCovers(COVERS_MID);
  placeCovers(COVERS_EAST);
  placeCovers(COVERS_REPAIR);
  for (const [x, z] of [[-11, -37.5], [0, -37.5], [11, -37.5], [-11, -34.5], [11, -34.5]]) {
    box(1.9, 0.95, 1.9, x, DECK_Y + 0.475, z, matCrate, true, 0, false, 0.05);
  }
  box(2.4, 1.45, 2.4, 56.0, PLAT_Y + 0.725, 0.0, matSteel);

  /* ---------- 天花板吊管：纯装饰，但把 8 米高的空腔切碎 ---------- */
  for (let i = 0; i < 8; i += 1) {
    const z = -35 + i * 10.0;
    const g = new THREE.CylinderGeometry(0.24, 0.24, 112, 10, 1);
    g.rotateZ(Math.PI / 2);
    g.translate(0, ROOM_H - 0.9, z);
    bake(g, matSteel);
  }

  /* ---------- 四面墙上沿的灯带：给纵深一个距离参照 ---------- */
  box(ROOM_W - 1.2, 0.1, 0.1, 0, ROOM_H - 0.7, -ROOM_D / 2 + 0.4, matNeon, false);
  box(ROOM_W - 1.2, 0.1, 0.1, 0, ROOM_H - 0.7,  ROOM_D / 2 - 0.4, matNeon, false);
  box(0.1, 0.1, ROOM_D - 1.2, -ROOM_W / 2 + 0.4, ROOM_H - 0.7, 0, matNeon, false);
  box(0.1, 0.1, ROOM_D - 1.2,  ROOM_W / 2 - 0.4, ROOM_H - 0.7, 0, matNeon, false);

  /* ============================================================
     art pass 第 5 步：近景曲面道具（2026-11-10）
     ------------------------------------------------------------
     用户的原话是「场景的建模太无味了，一点特色都没有」。诊断：这张图除了
     13 件倒角大件，**全是轴对齐的盒子** —— 墙、掩体、柜台、货架、罐体、横梁。
     盒子本身没错（工业厂房就是盒子），错的是**没有一个圆的东西、没有一个斜的东西**。
     COD 那种工业内景的"信息密度"，一半就来自这些：桶、管、阀、轮、斜撑、地面积屑。

     Codex 的规矩是"只保留能解释空间功能的道具"（ART_PASS §三 第 1 条），
     所以这里每一样都回答一个问题：
       · 奶桶       —— 灌装线的**产品**在哪？地上为什么会有撒出来的奶粉？
       · 弯头/立管  —— 那两根顶棚方管**往哪去**？（原来整条管线没有任何分支）
       · 手轮/法兰  —— 这套管线**谁在操作**？停机牌上写的"压力 ≥2.0"拧的是哪个阀？
       · 斜撑       —— 7.4 m 的罐**凭什么立着**？底环上那 4 根斜撑就是答案
       · 碎屑       —— 这里**多久没人打扫**？（叙事：刚有人跑掉）
       · 周转筐/消防栓箱 —— 墙角**平时放什么**？

     为什么用曲面：直角是建模软件的默认值，圆和斜是"有人设计过"。
     同样的材质、同样的 0 张新贴图，圆的剪影在画面上第一眼就能和盒子分开 ——
     这是最便宜的区别度，也是这一步唯一的目的。

     硬约束（一条都不能破）：
       · 材质只用文件里已有的 13 个（ART_PASS §一：表外不许新建材质），
         所以这里**没有 new MeshStandardMaterial**；
       · 0 张新贴图（17/17 已满）—— 全段没有一个 new CanvasTexture / TextureLoader；
       · 一律 solid=false → colliders 仍是 263；
       · 一律走 bake() 合并，且只往**合并循环之前就已经存在**的批次里塞
         （steel/tank/crate/deck/cover/belt/wall）→ draw call +0；
       · 圆柱 8–12 段、圆环 3×8–12 段，单件 ≤300 面，全段实测 +10,792 面（预算 15k）。
     坐标一律写死常量（不用随机）：同一张图每次跑出来一样，便于 A/B 截图对比。
     ============================================================ */

  /* ---- 5.0 几个基本单元 ----------------------------------------
     box() 只会绕 Y 转，做不了「斜撑」也做不了「横卧的桶」，所以下面这几个
     更小的工具。它们只做四件事：造几何 → 按真实尺寸缩 UV → 写顶点色 → bake()。
     **不进 colliders / solids / floors**，所以对玩法零影响。 */
  const _vA = new THREE.Vector3(), _vB = new THREE.Vector3(), _vD = new THREE.Vector3();
  const _q = new THREE.Quaternion(), _UP = new THREE.Vector3(0, 1, 0);

  /* 两点之间的方杆：斜撑 / 手轮辐条 / 断掉的支腿全靠它 */
  function strut(x1, y1, z1, x2, y2, z2, w, mat) {
    _vA.set(x1, y1, z1); _vB.set(x2, y2, z2);
    _vD.subVectors(_vB, _vA);
    const len = _vD.length();
    if (len < 1e-4) return;
    _vD.normalize();
    const g = new THREE.BoxGeometry(w, len, w);
    scaleBoxUV(g, w, len, w);
    applyVertexAO(g, w, len, w);
    _q.setFromUnitVectors(_UP, _vD);
    g.applyQuaternion(_q);
    g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
    bake(g, mat);
  }
  /* 圆盘 / 矮圆柱：法兰、瓶盖、奶粉痕、阀体都是它。axis 是轴向 */
  function disc(r, h, x, y, z, mat, seg = 10, axis = 'y') {
    const g = new THREE.CylinderGeometry(r, r, h, seg, 1);
    if (axis === 'x') g.rotateZ(Math.PI / 2);
    else if (axis === 'z') g.rotateX(Math.PI / 2);
    g.translate(x, y, z);
    bake(g, mat);
  }
  /* 圆环：奶桶箍（水平）/ 手轮外圈。3 段管壁 × 8–12 段环向 = 48–72 面 */
  function hoop(R, t, x, y, z, mat, axis = 'y', seg = 10) {
    const g = new THREE.TorusGeometry(R, t, 3, seg);
    if (axis === 'y') g.rotateX(Math.PI / 2);        // 箍住竖直轴 → 躺在 XZ 平面
    else if (axis === 'x') g.rotateY(Math.PI / 2);   // 箍住水平轴 → 站在 YZ 平面
    g.translate(x, y, z);
    bake(g, mat);
  }
  /* 手轮：外圈 + 3 根辐条 + 轮毂。三辐是工业阀门手轮的本色，
     斜视角下比四辐更容易读出"这是个能拧的轮子"。axis = 轮辐面的法线方向 */
  function handwheel(R, x, y, z, mat, axis = 'x') {
    hoop(R, 0.032, x, y, z, mat, axis, 12);
    disc(0.055, 0.10, x, y, z, mat, 8, axis);
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      if (axis === 'x') strut(x, y, z, x, y + Math.cos(a) * R, z + Math.sin(a) * R, 0.028, mat);
      else strut(x, y, z, x + Math.cos(a) * R, y + Math.sin(a) * R, z, 0.028, mat);
    }
  }
  /* 局部坐标里的薄板 → 返回几何，供"整体旋转后再摆位"的复合道具复用 */
  function mkBox(w, h, d, lx, ly, lz, ao) {
    const g = new THREE.BoxGeometry(w, h, d);
    scaleBoxUV(g, w, h, d);
    if (ao !== false) applyVertexAO(g, w, h, d);
    g.translate(lx, ly, lz);
    return g;
  }
  /* 把一组局部零件整体绕 Y 转、再摆到世界坐标、逐件 bake */
  function placeGroup(parts, mat, x, y, z, rotY) {
    for (const g of parts) {
      if (rotY) g.rotateY(rotY);
      g.translate(x, y, z);
      bake(g, mat);
    }
  }

  /* ---- 5.1 奶桶（12 立 + 8 倒）------------------------------
     奶站的核心道具，也是"这里在生产什么"的唯一答案。
     尺寸按 40 L 不锈钢奶桶：桶身 0.78、总高 1.09（比实物略大，0.7 m 的桶
     在 3 m 外只剩一个点）。桶身 12 段不是"圆"，是**看得出是圆的棱柱** ——
     现实的奶桶就是卷板焊接的，段数给多了反而像塑料瓶。
     两道箍的意义不只是装饰：躺倒的桶靠箍 + 收口颈读出朝向，否则在地上像根管子。
     摆放分两类：
       · 立着的全部**贴着实体面**（传送带北面 / 灌装机南面 / 罐体侧面 / 柜台侧面）。
         玩家半径 0.35 m 撞不进实体，所以贴面 0.3 m 内的东西**永远不会被人穿过去**。
       · 躺倒的放在过道里，它们是"碎屑"，被踩过去也不违和（和上一批散落物同规格）。 */
  function addMilkCan(x, z, lyingYaw) {
    const parts = [];
    const P = (g) => parts.push(g);
    /* 桶身（上宽下窄）+ 收口肩 + 桶颈 + 盖，全部共轴；桶身中心放在 y=0，
       立着时整体上移 0.39、躺倒时绕桶心转，两种姿态共用同一套零件 */
    P(new THREE.CylinderGeometry(0.270, 0.235, 0.78, 12, 1));
    P(new THREE.CylinderGeometry(0.130, 0.270, 0.16, 12, 1).translate(0, 0.47, 0));
    P(new THREE.CylinderGeometry(0.112, 0.112, 0.10, 8, 1).translate(0, 0.60, 0));
    P(new THREE.CylinderGeometry(0.132, 0.132, 0.05, 8, 1).translate(0, 0.675, 0));
    for (const hy of [-0.19, 0.23]) {
      const g = new THREE.TorusGeometry(0.272, 0.022, 3, 8);
      g.rotateX(Math.PI / 2);
      P(g.translate(0, hy, 0));
    }
    const lying = lyingYaw !== undefined;
    for (const g of parts) {
      if (lying) {
        /* 躺倒：轴从 +Y 扳到 -X，再按 yaw 转；中心抬到箍半径 0.294 才真的贴地。
           先沿轴向平移半长（0.3375）把**支点搬到桶心** —— 否则桶会整根朝一侧伸出
           1.07 m，坐标表里的 (x,z) 就只是它的一端，摆位时最容易捅进掩体。 */
        g.rotateZ(Math.PI / 2);
        g.translate(0.3375, 0, 0);
        g.rotateY(lyingYaw);
        g.translate(x, 0.294, z);
      } else {
        g.translate(x, 0.39, z);
      }
      bake(g, matTank);
    }
  }
  /* 立着：[x, z]。全部贴实体面，见上面的说明。
     ⚠️ 双罐西侧**放不下**：罐面 -8.6 与奶桶架 -8.96 之间只有 0.36 m（见 COVERS_MID），
     一个半径 0.30 的桶塞不进去，所以那一个改放罐体**北面**（-6.5, -7.4）。
     坐标全部按 263 个 collider 的 AABB 复算过一遍，没有一处插进实体。 */
  for (const [cx, cz] of [
    [-52.45, -5.45], [-42.40, -5.45], [-33.60, -5.45], [-26.60, -5.45],   // 贴传送带北面
    [-44.60, -12.55], [-36.60, -12.55],                                   // 贴 2/3 号灌装机南面
    [-6.50, -7.40], [8.95, -5.70],                                        // 贴双罐外侧面
    [39.35, -27.60], [39.35, -31.50],                                     // 贴东翼冷库隔断西面
    [-11.90, 33.40], [2.40, 32.20]                                        // 南厅柜台旁
  ]) addMilkCan(cx, cz);
  /* 倒地：[x, z, yaw]，yaw 各不相同，否则一排桶像被码过 */
  for (const [cx, cz, cy] of [
    [-39.80, -6.80, 0.55], [-30.60, -6.90, -0.35], [-47.40, -7.10, 1.10],
    [-9.70, -6.90, 2.40], [3.60, 31.60, 0.20], [36.20, 12.50, 0.80],
    [-7.00, 26.40, -0.90], [11.00, 31.40, 0.70]
  ]) addMilkCan(cx, cz, cy);

  /* ---- 5.2 顶棚管线的立管（法兰 + 90° 弯头 + 立管）-------------
     先读清事实：x=-40 那两根"方管"（pz=-9 / pz=+7，各 68 m）在 z∈[-27,25] 上是
     **重叠的同一段**，合起来是一条 z 从 -43 到 +41 的长管，两头直接穿出南北墙外
     （墙在 ±40）。x=40 的两根（64 m）同理，而且北段整体埋在冷库隔断里。
     所以它**不断在半空，而是没有任何分支** —— 一条悬在 7.1 m 的直棍，
     正是"看不出这地方在运转"的原因。
     这里在管线上加 3 处向上的分支，用的是工业管线最标准的收头语言：
       管箍法兰（方→圆的转接）→ 90° 弯头 → 立管顶进顶棚。
     弯头姿态：基准 torus 弧在 XY 平面（A 端切向 +Y、B 端切向 -X），
     先绕 Z 转 π 让 A 端变成"从下方接立管"，再绕 Y ±π/2 把弧扳到 YZ 平面。
     这样竖直端永远比水平端高一个 R，立管只会向上 —— 不会像"忘了翻面"那样
     从弯头里往下冒出一截。 */
  function addPipeRiser(x, z0, bodySign, R = 0.34, tube = 0.115) {
    disc(0.30, 0.10, x, 7.10, z0 + bodySign * 0.05, matSteel, 12, 'z');   // 管箍法兰
    const e = new THREE.TorusGeometry(R, tube, 3, 8, Math.PI / 2);
    e.rotateZ(Math.PI);
    e.rotateY(bodySign > 0 ? -Math.PI / 2 : Math.PI / 2);
    e.translate(x, 7.10 + R, z0);
    bake(e, matSteel);
    const rz = z0 - bodySign * R;                 // 立管中心线 z
    const y0 = 7.10 + R;                          // 弯头竖直端高度
    disc(tube, ROOM_H - 0.10 - y0, x, (y0 + ROOM_H - 0.10) / 2, rz, matSteel, 8, 'y');
  }
  /* 三处立管的 z 特意选在 20 / -20 / 30：天花板吊管每 10 m 一根（z=-35,-25,…25），
     立管落在两根之间，抬头时不会和吊管糊成一团"从吊管里长出来的管子" */
  addPipeRiser(-40, 20, -1);
  addPipeRiser(-40, -20, 1);
  addPipeRiser(40, 30, -1, 0.30, 0.10);
  /* 两处 U 形膨胀弯（180° 半圆）：管线长 68 m，工业上必然有热胀补偿弯。
     挂在 6.3 m，纯剪影 —— 抬头时才看得见，正好补"顶棚只有几根直梁"的空。 */
  function addULoop(x, z0, R = 0.45, tube = 0.115) {
    const yTop = 6.30;
    const u = new THREE.TorusGeometry(R, tube, 3, 10, Math.PI);
    u.rotateZ(Math.PI);
    u.rotateY(-Math.PI / 2);
    u.translate(x, yTop, z0);
    bake(u, matSteel);
    for (const zz of [z0 - R, z0 + R]) {
      disc(tube, 7.10 - yTop, x, (7.10 + yTop) / 2, zz, matSteel, 8, 'y');
    }
  }
  addULoop(-40, -16);
  addULoop(-40, 18);

  /* ---- 5.3 墙面工艺立管（弯头 + 手轮 + 上下法兰）---------------
     "这地方在运转"最强的信号不是管子，是**手轮** —— 只有人能拧的东西
     才证明有班次、有操作规程、有那块"压力 ≥2.0 立即停机"的牌子。
     手轮放 1.55 m：操作高度，也是平视时正对视线的高度，在 8 m 外能看清。
     立管一律贴墙：墙是实体，玩家撞不进去，所以**不可能穿过手轮**（这条比放
     在走道中间安全得多，上一批散落物就没法保证这一点）。 */
  function addWallRiser(x, z, wallDirX) {
    const R = 0.20, tube = 0.105;
    disc(0.20, 0.10, x, 0.07, z, matSteel, 10, 'y');             // 落地法兰
    disc(tube, 2.90, x, 1.50, z, matSteel, 8, 'y');              // 立管
    disc(0.185, 0.08, x, 1.10, z, matSteel, 10, 'y');            // 中段法兰
    /* 手轮凸出墙面的距离要**小于 0.35 m（玩家半径）**：墙把人挡在 0.35 m 外，
       所以 0.22 m 的手轮永远不可能被"穿过肩膀"；再往外就会穿模。 */
    disc(0.075, 0.26, x - wallDirX * 0.10, 1.55, z, matSteel, 8, 'x');
    handwheel(0.24, x - wallDirX * 0.22, 1.55, z, matSteel, 'x');
    /* 顶部 90° 弯头：基准弧 A=(R,0) 竖直端 / B=(0,R) 水平端（切向 -X）。
       A 必须落在立管轴线上，所以整体平移 +wallDirX*R；墙在 +x 侧时绕 Y 转 π 镜像，
       水平端就变成朝 +X 出去。R=0.20 已经够它越过 0.10 m 的墙皮钻进墙里。 */
    const e = new THREE.TorusGeometry(R, tube, 3, 8, Math.PI / 2);
    if (wallDirX > 0) e.rotateY(Math.PI);
    e.translate(x + wallDirX * R, 2.90, z);
    bake(e, matSteel);
    /* 入墙法兰：墙面上的圆形穿墙套管，说明"这根管子是穿墙进设备间的" */
    disc(0.15, 0.09, x + wallDirX * 0.06, 2.90 + R, z, matSteel, 10, 'x');
  }
  /* [x, z, wallDirX]：wallDirX=+1 表示墙在 +x 侧 */
  addWallRiser(-59.60, -14.0, -1);    // 西外墙
  addWallRiser(-59.60, 14.0, -1);
  addWallRiser(59.60, -9.0, 1);       // 东外墙
  addWallRiser(-20.45, 16.0, 1);      // 西翼隔墙（朝西翼一侧）

  /* ---- 5.4 储罐检修阀（法兰 + 阀体 + 手轮）--------------------
     放在 2.30 m：**在玩家头顶以上**。这是刻意的高度 —— 罐体贴面 0.5 m 内是
     玩家半径进不去的，但手轮本身要凸出 0.5 m，放 1.5 m 高就会被"穿过肩膀"。
     2.30 m 足够高，也仍然是抬一次头就能看清的位置。 */
  for (const sx of [-1, 1]) {
    const faceX = sx * 4.4;          // 罐的通道侧面（8.8 m 过道那一侧）
    const out = -sx;                 // 朝过道
    disc(0.34, 0.10, faceX + out * 0.05, 2.30, -5.0, matSteel, 12, 'x');   // 法兰
    disc(0.13, 0.34, faceX + out * 0.25, 2.30, -5.0, matSteel, 8, 'x');    // 阀体
    handwheel(0.30, faceX + out * 0.48, 2.30, -5.0, matSteel, 'x');        // 手轮
  }

  /* ---- 5.5 灌装机手轮（4 台各一个）----------------------------
     灌装机是这片空间唯一"在干活"的机器，但原来只是一块 2.2 m 的钢方块。
     手轮贴在它南面 1.30 m：机器本身是实体，玩家贴到 0.35 m 就停了，
     而手轮只凸出 0.34 m —— 正好落在玩家的不可达区间里，零穿模。 */
  for (const fx of [-52.0, -44.0, -36.0, -28.0]) {
    disc(0.30, 0.09, fx, 1.30, -12.86, matSteel, 12, 'z');       // 法兰
    disc(0.10, 0.22, fx, 1.30, -12.72, matSteel, 8, 'z');        // 阀体
    handwheel(0.26, fx, 1.30, -12.55, matSteel, 'z');            // 手轮
  }

  /* ---- 5.6 斜撑 / 斜切护板（打破"全是直角"）-------------------
     四类斜件，每一类都贴着一个**实体**，所以永远不会被人穿过：
       · 罐体四角 45° 斜撑：7.4 m 的罐靠 4 根斜撑站在底环上（0→1.35 m），
         斜度 1.34:1.35 ≈ 45°，这是"直角"和"斜"反差最大的一处
       · 灌装机斜切顶盖：钢盖做成 9° 斜面，冲水能流下去（1.85→2.25 m）
       · 矮墙斜顶压顶：15° 铺满顶面，南高北低 —— 这些矮墙是全场最长的几条横线，
         把头上一格从矩形改成斜面，比再加十个桶更能破"盒子感"
       · 南厅柜台同款压顶（柜台是玩家第一眼看到的最大件） */
  /* 罐体斜撑：脚在罐体对角外侧 0.95 m，顶在罐体竖棱 1.35 m 高（45°） */
  for (const [bx, bz, tx, tz] of [
    [-9.55, -8.05, -8.60, -7.10], [-9.55, -1.95, -8.60, -2.90],
    [-3.45, -8.05, -4.40, -7.10], [-3.45, -1.95, -4.40, -2.90],
    [9.55, -8.05, 8.60, -7.10], [9.55, -1.95, 8.60, -2.90],
    [3.45, -8.05, 4.40, -7.10], [3.45, -1.95, 4.40, -2.90]
  ]) strut(bx, 0.0, bz, tx, 1.35, tz, 0.11, matSteel);
  /* 灌装机斜切顶盖：绕 X 轴 0.16 rad，北高南低（水往走道那侧流） */
  for (const fx of [-52.0, -44.0, -36.0, -28.0]) {
    const g = mkBox(2.50, 0.06, 2.50, 0, 0, 0, true);
    g.rotateX(0.16);
    g.translate(fx, 2.05, -14.0);
    bake(g, matSteel);
  }
  /* 斜顶压顶（coping）：把几道**最长的横线**从矩形改成斜面。
     做法是把一块板按 15° 铺满整条墙顶：南边比北边高 0.24 m，正好盖住顶面，
     两端都落在墙顶上（不存在"斜板一头悬空"）。
     ⚠️ 顶面只加 0.24 m：加到 0.6 m 以上会变成"看起来能藏头、实际挡不住"的假掩体。 */
  for (const [bx, bz, bw, bd, topY] of [
    [0, 10.0, 30.0, 0.9, 1.15],     // 中央管廊基座（全场最长的一道矮墙）
    [0, -1.2, 5.0, 0.9, 1.15],
    [0, -9.4, 5.0, 0.9, 1.15],
    [0, 33.0, 7.0, 0.9, 1.10],      // 南厅长柜台
    [-6.0, 28.0, 3.4, 0.8, 1.00],
    [6.0, 28.0, 3.4, 0.8, 1.00]
  ]) {
    const tilt = 0.26;
    const len = bd / Math.cos(tilt);
    const g = mkBox(bw, 0.05, len, 0, 0, 0, false);
    g.rotateX(-tilt);
    /* 北边缘正好落在墙顶（再嵌进去 0.02，避免共面 z-fighting），南边缘抬高 0.24 */
    g.translate(bx, topY + Math.sin(tilt) * len / 2 - 0.02, bz);
    bake(g, matCover);
  }

  /* ---- 5.7 地面碎屑（瓶盖 / 撒了的奶粉 / 抹布 / 断托盘条）-------
     全部 y ≤ 0.05：比脚踝低，玩家踩过去只有"地面不干净"的读法，没有穿模问题。
     ⚠️ 奶粉痕的"偏白"是靠**顶点色提亮**做出来的（matSteel × 1.45），
     不是新建材质 —— ART_PASS §一 规定表外不许新建材质，17 张贴图也满了。 */
  for (const [cx, cz] of [
    [-46.0, -8.2], [-45.2, -7.6], [-43.6, -8.6], [-50.2, -2.3],
    [-38.6, -2.3], [-34.8, -7.4], [-1.6, -6.4], [0.8, -3.0],
    [-3.8, -3.2], [2.6, -7.2], [-4.0, 30.6], [-2.2, 35.6],
    [3.2, 29.8], [5.4, 34.2], [-12.4, 30.4], [12.2, 30.6],
    [0.8, 35.8], [28.4, 3.0], [33.2, 6.6], [37.2, -2.4],
    [41.0, 6.4], [30.6, -6.0], [44.4, 2.2], [-6.2, 22.4]
  ]) disc(0.045, 0.022, cx, 0.012, cz, matSteel, 6, 'y');
  /* 洒出来的奶粉：薄扁圆盘 + 顶点色提亮，压在暖光地面上是全场最亮的一处"脏" */
  for (const [cx, cz, cr] of [
    [-42.6, -7.6, 0.44], [-31.4, -8.0, 0.30], [-9.2, -8.9, 0.36],
    [1.2, 30.2, 0.42], [-11.0, 31.6, 0.33], [31.2, 2.0, 0.38], [37.4, -9.2, 0.34]
  ]) {
    const g = new THREE.CylinderGeometry(cr, cr * 0.86, 0.014, 12, 1);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3).fill(1.45);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.translate(cx, 0.008, cz);
    bake(g, matSteel);
  }
  /* 抹布（薄片微转）与断掉的托盘条 */
  for (const [cx, cz, cy] of [
    [-45.4, -13.4, 0.5], [-37.5, -13.2, -0.3], [-10.6, 30.8, 1.1],
    [10.9, 30.6, -0.7], [32.6, 6.6, 0.3], [-2.6, 26.6, 1.4]
  ]) {
    const g = mkBox(0.44, 0.012, 0.34, 0, 0, 0, false);
    g.rotateY(cy);
    g.translate(cx, 0.014, cz);
    bake(g, matBelt);
  }
  for (const [cx, cz, cy] of [
    [-46.8, -6.1, 0.35], [-37.2, -6.05, -0.2], [-29.0, -6.2, 0.9],
    [-53.4, -6.4, -0.5], [-44.0, -10.4, 0.15], [-31.4, -10.2, -0.7],
    [26.2, 7.0, 0.4], [37.0, 12.6, -0.3], [33.8, -18.6, 0.5], [26.4, -10.4, -0.6],
    [-1.0, -12.4, 0.6], [4.2, 17.0, 0.2]
  ]) {
    const g = mkBox(0.86, 0.055, 0.13, 0, 0, 0, false);
    g.rotateY(cy);
    g.translate(cx, 0.030, cz);
    bake(g, matCrate);
  }

  /* ---- 5.8 墙角的周转筐（3 叠 × 3 层）--------------------------
     薄壁 = 4 片侧板 + 1 片底板（5 个 12 面的盒子），看得见"筐是空的"；
     用实心盒子堆就不成立。每层错 0.09–0.14 rad —— 人码筐就是这么码的，
     正着叠反而像货架；全部贴墙（墙是实体，玩家进不去）。 */
  function addBasketStack(x, z, baseYaw) {
    const W = 0.62, D = 0.44, H = 0.32, t = 0.035;
    for (let lvl = 0; lvl < 3; lvl += 1) {
      const y = 0.02 + lvl * H;
      const yaw = baseYaw + (lvl === 0 ? 0 : (lvl % 2 ? 0.11 : -0.09));
      const parts = [
        mkBox(W, t, D, 0, 0.01, 0, true),                       // 底板
        mkBox(W, H, t, 0, H / 2, -(D - t) / 2, true),           // 北壁
        mkBox(W, H, t, 0, H / 2, (D - t) / 2, true),            // 南壁
        mkBox(t, H, D - 2 * t, -(W - t) / 2, H / 2, 0, true),   // 西壁
        mkBox(t, H, D - 2 * t, (W - t) / 2, H / 2, 0, true)     // 东壁
      ];
      placeGroup(parts, matCrate, x, y, z, yaw);
    }
  }
  addBasketStack(-59.00, 22.00, 0.10);    // 西外墙墙角
  addBasketStack(-20.95, -22.00, -0.14);  // 西翼隔墙根
  addBasketStack(20.95, -8.00, 0.18);     // 东翼隔墙根

  /* ---- 5.9 墙面消防栓箱（3 处）--------------------------------
     工业内景最"真实"的一类墙饰：它必须贴在**人能走到的地方**（否则没意义），
     也必须薄于 0.30 m —— 墙把玩家挡在 0.35 m 外，所以 0.28 m 的箱体
     永远不可能被穿过去。圆盘是水带卷盘，方箱+圆盘一起才读得出"消防"。 */
  function addFireBox(x, z, wallDirX) {
    const w = 0.72, h = 0.92, dep = 0.28;
    const cx = x + wallDirX * dep / 2;
    box(dep, h, w, cx, 1.35, z, matTank, false);                 // 箱体（旧漆红棕）
    box(0.03, h - 0.14, w - 0.14, x + wallDirX * (dep + 0.01), 1.35, z, matSteel, false);  // 门面
    disc(0.16, 0.04, x + wallDirX * (dep + 0.04), 1.35, z, matSteel, 12, 'x');  // 卷盘
    disc(0.05, 0.06, x + wallDirX * (dep + 0.02), 1.35, z, matSteel, 8, 'x');   // 盘芯
    box(0.06, 0.10, 0.06, x + wallDirX * (dep + 0.02), 1.35 + h / 2 - 0.10, z, matSteel, false);
  }
  addFireBox(-59.70, -6.00, 1);    // 西外墙（+x 朝房间）
  addFireBox(-59.70, 30.00, 1);
  addFireBox(59.70, 8.00, -1);     // 东外墙

  /* ---------- 合并 ---------- */
  matWall.userData.hitMat = 'stone';
  matCover.userData.hitMat = 'stone';
  matCrate.userData.hitMat = 'wood';
  matDeck.userData.hitMat = 'wood';
  matSteel.userData.hitMat = 'steel';
  matBelt.userData.hitMat = 'soft';
  matNeon.userData.hitMat = 'soft';
  matAmber.userData.hitMat = 'soft';
  matCool.userData.hitMat = 'steel';

  /* ⚠️ 2026-11-10 修的重大结构 bug：合并循环**必须能被调用多次**。
     真实情况是：art pass 第 2 步（吊灯实体/天花板钢梁/工艺管线/警示黄线/冷库门框）、
     第 3 步（管道支架/桁架节点板/吊牌/罐体爬梯/排水格栅）和 28 件散落物，
     全部 `bake()` 在**这个循环之后**——它们只推进了 batches 这个 Map，
     从来没有被合并成 mesh、没有进 scene。
     实测代价：整张图只有 25 个 mesh / 约 1.5 万面，`matHazard` 批次根本不存在。
     玩家看到的世界因此少了所有"有来源的光"和工艺细节 —— 这也是"场景无味"的一半原因。
     修法不是把循环挪走（那 1500 件顺序会全变，基线整体换挡），而是把循环包成函数，
     在**所有 bake 结束之后**再 flush 一次；第二次只做视觉，不往 solids 里塞
     （否则子弹会打到吊灯/钢梁/地面碎屑上，改变既有射线判定与 diag45 的分材质结果）。 */
  function flushBatches(visualOnly) {
    for (const [mat, list] of batches) {
      /* 混批保护（2026-11-10）：RoundedBoxGeometry **天生 non-indexed**（它构造函数里
         就把 index 置 null 了），BoxGeometry 有 index。mergeGeometries 遇到同一批里
         索引状态不一致会整批返回 null —— 后果是这一整套材质（贴图/形状）整块消失。
         上一轮倒角翻车就翻在这里。现在只在**确实混了**的批次里把有 index 的转成
         non-indexed，其余批次原样（不白涨顶点）。 */
      let merged;
      if (list.some((g) => !g.index) && list.some((g) => g.index)) {
        const conv = list.map((g) => (g.index ? g.toNonIndexed() : g));
        merged = mergeGeometries(conv, false);
        conv.forEach((g, i) => { if (g !== list[i]) g.dispose(); });
      } else {
        merged = mergeGeometries(list, false);
      }
      if (!merged) {
        /* merge 失败（理论上不该发生）也要释放源几何，否则显存泄漏。
           Claude 审查 2026-11-10 指出的这条，之前是直接 continue 漏掉。 */
        list.forEach((g) => g.dispose());
        continue;
      }
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.wall = true;
      mesh.userData.hitMat = (mat.userData && mat.userData.hitMat) || 'stone';
      scene.add(mesh);
      if (!visualOnly) solids.push(mesh);
      list.forEach((g) => g.dispose());
    }
    batches.clear();
  }
  flushBatches(false);

  /* ---------- 灯光：冷暖分区，玩家靠色温就知道自己在哪一翼 ---------- */
  /* 半球光 1.1→1.8：补暗部（diag59 实测死黑比例过高，暖色点光降 30% 之后
     暗部没有别的光源接住）。 */
  const hemi = new THREE.HemisphereLight(0x9fc4dc, 0x323b44, 1.8);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xdceaff, 3.2);
  key.position.set(24, 40, 20);
  key.castShadow = true;
  /* 手机上的阴影贴图别开 2048：中低端机每帧多算一遍 2048² 的深度图是压垮帧率的第一根稻草。
     ⚠️ 2026-12-19：原来这里自己重判了一遍触摸（绕过了 IS_TOUCH），
     触摸屏笔记本上桌面浏览器也被降成 1024。改读 IS_TOUCH 唯一真值。 */
  const shadowSize = IS_TOUCH ? 1024 : 2048;
  key.shadow.mapSize.set(shadowSize, shadowSize);
  /* 阴影相机要罩住 120×80：x 向 ±62、z 向 ±42（按最大边一刀切会白白浪费
     z 方向的精度）。代价是 2048 贴图摊到 124 m → 6 cm/texel（原来 2.9 cm），
     阴影会比原来糊 —— P0 接受，P2 做垂直层时再按需要拆成两张。 */
  key.shadow.camera.left = -62;
  key.shadow.camera.right = 62;
  key.shadow.camera.top = 42;
  key.shadow.camera.bottom = -42;
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 170;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.02;
  scene.add(key);

  /* ---------- 背光 / 轮廓光（2026-11-10，学世界渲染大赛的三点光照） ----------
     参考：Blender Artists 上那篇《The Atmospheric Railway》的返工笔记 ——
     它把"画面平"归因于只有环境光 + 主光，补了 fill 与 rim 之后层次才出来；
     同一条建议在 r/blender 的竞赛点评里被反复提到："Don't be afraid to use more light:
     多个不同色温的光源，否则阴影会是死黑块"。
     我们已有的：key（暖白，左上偏前）+ hemi（天蓝补光）+ 6 盏分区点光。
     缺的是**从背后打过来的冷光** —— 它负责把箱子、罐体、敌人的边缘从背景里剥出来，
     而且给暗部注入冷色，正好与调色的"暗部偏青蓝"同一个方向、互相加强。
     代价：多一盏 DirectionalLight = 所有材质多一次方向光计算；**不投影**（不跑阴影通道）。
     low 档在 main.js 的 applyQuality 里关掉它（手机上优先保帧率）。 */
  const rim = new THREE.DirectionalLight(0x6fa6d6, 1.45);
  rim.position.set(-52, 30, -46);   // 从西侧偏上、朝北打：主光在东南，两侧色温正好对立
  rim.castShadow = false;
  scene.add(rim);

  /* 点光：4 → 6。地图 4 倍面积后，原来 4 盏的 30–40 m 半径会在三翼之间留黑带 */
  /* 点光强度整体 ×0.70（Codex 视觉评审：原值橙色过曝、暗部死黑）。
     配套 toneMappingExposure 1.05→0.95，半球光保持 1.1 负责补亮暗部。 */
  const warm = new THREE.PointLight(0xffa63a, 154, 80, 2);      // 中央焦糖区
  warm.position.set(0, 6.5, -5);
  scene.add(warm);
  const westL = new THREE.PointLight(0x35c5d2, 133, 76, 2);     // 西翼灌装线（北段）
  westL.position.set(-40, 5.5, -22);
  scene.add(westL);
  const westS = new THREE.PointLight(0x35c5d2, 119, 70, 2);     // 西翼灌装线（南段）
  westS.position.set(-40, 5.5, 20);
  scene.add(westS);
  const east = new THREE.PointLight(0x6fd7ff, 126, 72, 2);      // 东翼冷库
  east.position.set(34, 5.5, -14);
  scene.add(east);
  const eastS = new THREE.PointLight(0x6fd7ff, 112, 70, 2);     // 东翼码头
  eastS.position.set(40, 5.5, 22);
  scene.add(eastS);
  const north = new THREE.PointLight(0xffd08a, 105, 64, 2);     // 北侧高台
  north.position.set(0, 6.5, -34);
  scene.add(north);

  /* ---------- 靶子：放在东翼冷库，出生后往东走就能试枪 ---------- */
  const targets = [];
  const targetPositions = [
    { x: 36.0, z: 2.5 },
    { x: 39.0, z: 2.5 },
    { x: 42.0, z: 2.5 }
  ];

  const matTgtBody = new THREE.MeshStandardMaterial({ color: 0x6b7787, roughness: 0.62, metalness: 0.18 });
  const matTgtHead = new THREE.MeshStandardMaterial({ color: 0x8b96a4, roughness: 0.55, metalness: 0.22, emissive: 0x1a2026, emissiveIntensity: 0.5 });
  const geoStand = new THREE.CylinderGeometry(0.09, 0.11, 1.1, 12);
  const matStand = new THREE.MeshStandardMaterial({ color: 0x4a525c, roughness: 0.55, metalness: 0.6 });
  const geoBody = new THREE.CapsuleGeometry(0.34, 0.72, 6, 14);
  const geoHead = new THREE.SphereGeometry(0.24, 20, 16);

  targetPositions.forEach((p, i) => {
    const group = new THREE.Group();
    group.position.set(p.x, 0, p.z);

    const stand = new THREE.Mesh(geoStand, matStand);
    stand.position.y = 0.55;
    stand.castShadow = true;
    group.add(stand);

    const body = new THREE.Mesh(geoBody, matTgtBody.clone());
    body.position.y = 1.18;
    body.castShadow = true;
    body.userData.part = 'body';
    group.add(body);

    const head = new THREE.Mesh(geoHead, matTgtHead.clone());
    head.position.y = 1.86;
    head.castShadow = true;
    head.userData.part = 'head';
    group.add(head);

    scene.add(group);
    targets.push({
      id: i, group, body, head,
      hp: FEEL.targetHp, alive: true, respawnAt: 0, hitFlash: 0,
      baseBodyColor: 0x6b7787
    });
  });

  /* ============================================================
     art pass 第 2 步：让「光」和「结构」有来源（2026-11-10）
     ------------------------------------------------------------
     现状问题：6 个 PointLight 悬在空中，玩家看到的是"某处有橙光"，
     却看不见灯在哪；天花板是一块纯色板，墙面没有工艺管线。
     这一步补的都是**纯装饰**：
       · 一律 `solid = false` → 不产生任何 collider，
         所以掩体密度 / 视线预算 / A* 网格**一个数都不变**（diag54 原样通过）；
       · 一律走 `box() → bake()` → 合并进现有材质批次，draw call 只增 1
         （新增了一个"警示黄"材质，其余复用 steel/neon/amber/cool）。
     ============================================================ */

  /* 警示黄：地面上那条"别越线"的涂装线。单独一个材质是因为
     它不能带 emissive（带了整条地线会自己发光，像霓虹而不是油漆）。 */
  /* ⚠️ 贴图必须复用 BOARD_TEX（= matDeck 那张 deck 贴图），不能 new 一张：
     纹理预算是 17 张封顶，这里每 new 一次就多一张。上一版这个批次因为
     "合并循环在它之前"根本没渲染，所以从来没人发现它偷偷多占了一张 ——
     修完 flush 之后 textures 立刻从 17 跳到 18，就是这一行。 */
  const matHazard = new THREE.MeshStandardMaterial({ color: 0xb0902e, roughness: 0.82, metalness: 0.05, map: BOARD_TEX, vertexColors: true });

  /* --- 吊灯：吊杆 + 灯罩 + 发光面，让每个 PointLight 都有实体 --- */
  function lightFixture(x, y, z, glowMat) {
    box(0.10, 1.0, 0.10, x, y + 0.62, z, matSteel, false);   // 吊杆
    box(1.6, 0.26, 1.6, x, y, z, matSteel, false);           // 灯罩
    box(1.25, 0.07, 1.25, x, y - 0.16, z, glowMat, false);   // 发光面
  }
  /* 光晕：半径 7–9 m，比灯罩大一圈，才能读出"光在空气里扩散" */
  addGlow(0, 6.3, -5, 0xffb45a, 9.0);
  addGlow(-40, 5.9, -22, 0x53d7e6, 7.5);
  addGlow(-40, 5.9, 20, 0x53d7e6, 7.5);
  addGlow(34, 5.9, -14, 0x8fe2ff, 7.5);
  addGlow(40, 5.9, 22, 0x8fe2ff, 7.5);
  addGlow(0, 6.7, -34, 0xffd08a, 7.0);
  lightFixture(0, 6.4, -5, matAmber);        // 中央焦糖区（暖橙）
  lightFixture(-40, 6.0, -22, matNeon);      // 西翼灌装线北段（青）
  lightFixture(-40, 6.0, 20, matNeon);       // 西翼灌装线南段
  lightFixture(34, 6.0, -14, matCool);       // 东翼冷库（冷蓝）
  lightFixture(40, 6.0, 22, matCool);        // 东翼码头
  lightFixture(0, 6.8, -34, matAmber);       // 北侧高台（暖黄）

  /* ============================================================
     art pass 第 4 步：体积光柱 + 浮尘（2026-11-10）
     ------------------------------------------------------------
     6 盏灯现在有实体、有光晕，但**光在空气里留下的痕迹**是零 ——
     画面读起来还是"几个亮点"，而不是"一个满地粉尘的灌装车间"。
     COD 那种工业内景的质感，一大半来自这两样：godray + 悬浮微粒。
     项目里没有后处理管线，所以全部零外部资源实现：
       · 光柱：每盏灯一根**开口圆柱**（上窄下宽），顶点带 alpha，
         灯口亮、落地淡到 0，加色混合后就是一束光。6 根合并成 1 个
         mesh → 只 +1 draw call；纹理 0 张（vertex color 出颜色）。
       · 浮尘：THREE.Points，复用已有 GLOW_TEX，漂移在 updateAtmosphere()
         里按 dt 积分（不占 CPU 大头的 700 个点）。
     手机端（LOW_SPEC）把柱子段数和尘点数砍半，并关掉背面。
     ============================================================ */

  /* 灯位 = lightFixture() 的入参，rTop/rBot 是光柱上下半径，a 是顶部不透明度。
     柱子**不做碰撞、不挡视线、不进 solids** —— 纯视觉。 */
  const LAMP_SHAFTS = [
    { x: 0,   y: 6.4, z: -5,  color: 0xffb45a, rTop: 0.62, rBot: 3.60, a: 0.185 },
    { x: -40, y: 6.0, z: -22, color: 0x6fe3f2, rTop: 0.55, rBot: 3.10, a: 0.150 },
    { x: -40, y: 6.0, z: 20,  color: 0x6fe3f2, rTop: 0.55, rBot: 3.10, a: 0.150 },
    { x: 34,  y: 6.0, z: -14, color: 0x9fe8ff, rTop: 0.55, rBot: 3.10, a: 0.145 },
    { x: 40,  y: 6.0, z: 22,  color: 0x9fe8ff, rTop: 0.55, rBot: 3.10, a: 0.145 },
    { x: 0,   y: 6.8, z: -34, color: 0xffd08a, rTop: 0.60, rBot: 3.40, a: 0.165 }
  ];
  const shaftPieces = [];
  const SHAFT_SEG_R = LOW_SPEC ? 10 : 18;
  const SHAFT_SEG_H = LOW_SPEC ? 2 : 3;
  /* 多层同心壳：单层圆锥的侧影是一条**硬直边**，加色混合后像一块塑料片。
     但层数少了（试过 3 层）会在锥面上留下"三圈台阶"——层数 × 每层透明度才是
     平滑的径向衰减。现在取 6 层：中心（在全部层里）= 权重和 1.70，越往外只剩
     内层 → 0.62 → 0.42 → …，从灯口到侧影是一条连续过渡。
     ⚠️ 外壳别放太大（曾用 ×2.00，底部半径 7.2 m）：站在灯下会占满整个视野，
     变成一层均匀的雾，反而把对比度洗掉，光束形状也读不出来。
     面数：6 层 × 6 灯 × 18×3×2 = 3.9k（比 3 层 × 20×5×2 的 3.6k 基本不涨，
     因为同时把环向/纵向段数降下来了）。 */
  const SHAFT_SHELLS = LOW_SPEC
    ? [{ k: 1.00, a: 0.72 }, { k: 1.32, a: 0.30 }, { k: 1.72, a: 0.10 }]
    : [
      { k: 1.00, a: 0.62 }, { k: 1.12, a: 0.42 }, { k: 1.26, a: 0.28 },
      { k: 1.42, a: 0.18 }, { k: 1.60, a: 0.12 }, { k: 1.80, a: 0.08 }
    ];
  for (const L of LAMP_SHAFTS) {
    const h = L.y - 0.12;
    const c = new THREE.Color(L.color);
    for (const S of SHAFT_SHELLS) {
      const g = new THREE.CylinderGeometry(L.rTop * S.k, L.rBot * S.k, h, SHAFT_SEG_R, SHAFT_SEG_H, true).toNonIndexed();
      const pos = g.attributes.position;
      /* **alpha 必须走 itemSize=4 的 vertex color**：three 见到 color 有 4 个分量
         才会启用 USE_COLOR_ALPHA，additive 混合下才真的"从亮到无"。 */
      const col = new Float32Array(pos.count * 4);
      for (let i = 0; i < pos.count; i += 1) {
        const t = Math.min(1, Math.max(0, pos.getY(i) / h + 0.5));   // 0=地面 1=灯口
        col[i * 4 + 0] = c.r;
        col[i * 4 + 1] = c.g;
        col[i * 4 + 2] = c.b;
        col[i * 4 + 3] = Math.pow(t, 1.7) * L.a * S.a;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 4));
      g.translate(L.x, h / 2, L.z);
      shaftPieces.push(g);
    }
  }
  const shaftGeo = mergeGeometries(shaftPieces, false);
  shaftPieces.forEach((g) => g.dispose());
  if (shaftGeo) {
    const shaftMesh = new THREE.Mesh(shaftGeo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, side: LOW_SPEC ? THREE.FrontSide : THREE.DoubleSide, fog: false
    }));
    shaftMesh.name = 'lightShafts';
    shaftMesh.frustumCulled = false;   // 光柱横跨整个房间，按包围球剔除没意义
    shaftMesh.renderOrder = 3;
    scene.add(shaftMesh);
  }

  /* --- 浮尘：整间厂房飘着的干奶粉粉尘 --- */
  const DUST_N = LOW_SPEC ? 240 : 720;
  const dustGeo = new THREE.BufferGeometry();
  const dustPos = new Float32Array(DUST_N * 3);
  const dustSpd = new Float32Array(DUST_N);
  const dustPhase = new Float32Array(DUST_N);
  for (let i = 0; i < DUST_N; i += 1) {
    dustPos[i * 3 + 0] = (Math.random() - 0.5) * (ROOM_W - 6);
    /* 高度用 pow 偏下：粉尘是"地上的货撒出来的"，低处密、高处稀 ——
       均匀分布会让天花板区域出现一堆亮点，读起来像星空而不是车间。 */
    dustPos[i * 3 + 1] = 0.35 + Math.pow(Math.random(), 1.7) * (ROOM_H - 1.6);
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * (ROOM_D - 6);
    dustSpd[i] = 0.05 + Math.random() * 0.17;      // 上浮速度 m/s
    dustPhase[i] = Math.random() * Math.PI * 2;    // 横向摆动相位
  }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustMat = new THREE.PointsMaterial({
    map: GLOW_TEX, color: 0xffe2b4, size: LOW_SPEC ? 0.13 : 0.11,
    sizeAttenuation: true, transparent: true, opacity: LOW_SPEC ? 0.34 : 0.46,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false
  });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  dustPoints.name = 'dust';
  dustPoints.frustumCulled = false;
  dustPoints.renderOrder = 4;
  scene.add(dustPoints);

  /* 每帧调用（main.js 的 frameStep 末尾）。dt 秒、tSec 秒。 */
  function updateAtmosphere(dt, tSec) {
    if (!(dt > 0)) return;
    const p = dustGeo.attributes.position.array;
    for (let i = 0; i < DUST_N; i += 1) {
      const i3 = i * 3;
      p[i3 + 1] += dustSpd[i] * dt;
      p[i3 + 0] += Math.sin(tSec * 0.32 + dustPhase[i]) * dt * 0.10;
      if (p[i3 + 1] > ROOM_H - 0.5) p[i3 + 1] = 0.35;   // 到顶回落，不下沉
    }
    dustGeo.attributes.position.needsUpdate = true;
  }

  /* --- 天花板横梁：16 m 一道，让顶部有纵深而不是一块黑板 --- */
  for (let bz = -32; bz <= 32; bz += 16) {
    box(116, 0.32, 0.44, 0, 7.75, bz, matSteel, false);
  }
  /* 纵向主梁两道，和横梁交叉成网格 */
  for (const bx of [-38, 38]) {
    box(0.44, 0.30, 76, bx, 7.55, 0, matSteel, false);
  }

  /* --- 工艺管线：沿两条 lane 纵向走两根方管（钢结构方管很常见，
     用 box 而不是圆柱，省一次几何类型与 UV 处理） --- */
  for (const pz of [-9, 7]) {
    box(0.36, 0.36, 68, -40, 7.1, pz, matSteel, false);
  }
  for (const pz of [-6, 10]) {
    box(0.32, 0.32, 64, 40, 7.1, pz, matSteel, false);
  }

  /* --- 地面警示线：中线两侧各一条，横向贯穿整图。
     窄、薄、贴地（y=0.015），不挡人也挡不了子弹。 --- */
  for (const lx of [-10.5, 10.5]) {
    box(0.24, 0.03, 76, lx, 0.015, 0, matHazard, false);
  }

  /* --- 冷库门框：东翼 L3 的两道隔断入口加一圈不锈钢包边，
     让"这里是个门"在视觉上成立（choke point 需要视觉标记） --- */
  for (const dz of [-4, 12]) {
    box(0.30, 2.6, 0.30, 21.2, 1.3, dz, matSteel, false);
    box(0.30, 2.6, 0.30, 28.8, 1.3, dz, matSteel, false);
    box(7.9, 0.26, 0.34, 25, 2.55, dz, matSteel, false);
  }

  /* ============================================================
     art pass 第 3 步 · 第三项：功能道具（2026-11-10）
     ------------------------------------------------------------
     Codex 的原则："只保留能解释空间功能的道具，不要装饰件。"
     所以这里每一样都在回答一个问题：
       · 管道支架 —— 那两根悬空方管**凭什么浮着**？
       · 桁架节点 —— 梁和梁**怎么接**？
       · 标牌     —— 玩家**怎么知道这是哪条 lane**？
       · 罐体爬梯 —— 7.4 m 高的罐**怎么维护**？
       · 排水格栅 —— 灌装线的地面**为什么是湿的**？
     全部 solid=false、全部走 box()→bake()，所以 collider 与 draw call 都不变。
     ============================================================ */
  /* 管道支架：每 13 m 一个「竖向吊架 + 托板」 */
  for (const pz of [-9, 7]) {
    for (let bx = -52; bx <= 52; bx += 13) {
      box(0.14, 1.0, 0.14, bx, 7.55, pz, matSteel, false);
      box(0.50, 0.10, 0.50, bx, 7.02, pz, matSteel, false);
    }
  }
  /* 桁架节点板：纵横梁交接处（16 m 一道 × 两道纵梁） */
  for (const bz of [-32, -16, 0, 16, 32]) {
    for (const bx of [-38, 38]) {
      box(0.90, 0.50, 0.90, bx, 7.58, bz, matSteel, false);
    }
  }
  /* 吊牌：放在总管下方，给三条 lane 一个"这是哪"的视觉锚。
     **牌面颜色 = 该 lane 的分区色**（这是 wayfinding 的色彩编码层）：
       西翼青(neon) / 东翼冷蓝(cool) / 中央暖橙(amber)。
     来源：Level Design Book《Wayfinding》+ GDC Shaver——路径首先靠**光的布置**暗示，
     颜色是第二通道；但颜色**不能是唯一线索**（1/12 男性有色觉缺陷），
     所以牌面同时还是一块有实体轮廓的吊牌，靠形状也能认。 */
  for (const [sx, sz, mat] of [
    [-40, -2, matNeon], [-40, 26, matNeon],
    [40, -2, matCool], [40, 26, matCool],
    [0, -20, matAmber]
  ]) {
    box(0.10, 0.55, 0.10, sx, 6.82, sz, matSteel, false);   // 吊杆
    box(0.06, 0.50, 0.90, sx, 6.30, sz, mat, false);        // 牌面（= 分区色）
  }
  /* 罐体爬梯：中央双罐各一道 —— 让 7.4 m 的罐看得出能维护。
     第一版是 0.06×0.05 的 matSteel，在中景暗部**完全看不见**（同色相、太细、还悬空 0.5 m）。
     三处一起改：① 贴到罐面（z −2.4 → −2.85，罐半径 2.1 从 z=−5 起算）；
     ② 加粗到 0.10×0.08；③ 换 hazard 黄（警示色是工业爬梯的本色，也解决了对比度）。 */
  for (const tx of [-6.5, 6.5]) {
    for (let ly = 0.8; ly <= 6.6; ly += 0.65) {
      box(0.10, 0.08, 1.20, tx, ly, -2.85, matHazard, false);
    }
    box(0.08, 6.2, 0.08, tx - 0.50, 3.6, -2.85, matSteel, false);
    box(0.08, 6.2, 0.08, tx + 0.50, 3.6, -2.85, matSteel, false);
  }
  /* 地面排水格栅：中央过道两处（纯视觉，"地面是湿的"的读法）。
     第一版用 matSteel（0x707c8a）+ 0.07 宽，在暖色反光的地面上糊在一起；
     换成 matBelt（0x24292f，全场最深）并加宽到 0.10 —— 深条压在亮地面上才有对比。 */
  for (const gz of [-12, 6]) {
    for (let i = 0; i < 8; i += 1) {
      box(3.2, 0.025, 0.10, 0, 0.014, gz + i * 0.21, matBelt, false);
    }
  }

  /* 把 6 盏点光交出去：**low 档要能关掉其中几盏**。
     Codex 的 s13 评审说「如果只能砍一项，砍六个动态点光的逐像素照明 ——
     它影响所有像素的着色成本，比删几何或牺牲纹理都划算」。
     点光不产生 draw call（diag60 测不出来），省的是每像素的光照计算，
     所以只能靠真机验证 —— 但开关本身是可验证的（见 diag61_lights）。 */
  const pointLights = [warm, westL, westS, east, eastS, north];

  /* ============================================================
     环境叙事 · decal atlas（2026-11-10 第二轮：用户选「整面墙的工作痕迹」）
     ------------------------------------------------------------
     纹理预算 17 张已封顶，新叙事内容一张贴图都不许新开。
     做法：把原来 512×512 竖排 3 格的标牌 atlas 扩成 **1024×1024 / 2 列 × 4 行 = 8 格**。
     前三格仍是那三块牌子；后五格画"有人在这儿干过活"：
       3 手写便签（胶带痕 + "B 线再漏就停了吧"）
       4 墙面旧喷漆"限高 2.4m" + 划痕 + 撕胶带残胶
       5 地面油污（alpha 抠形）
       6 地面奶渍 + 一串踩过去的脚印（alpha 抠形）
       7 货架/工位编号喷漆 "B-07 原料暂存区"
     一张纹理、两个材质：牌子与喷漆微自发光（暗房里要读得出），污渍不自发光。
     带 alpha 的污渍靠 alphaTest 抠形，不用 transparent 排序（不和光柱抢渲染顺序）。
     ============================================================ */
  function makeDecalAtlas() {
    const S = 1024;
    const COLS = 2;
    const ROWS = 4;
    const CW = S / COLS;
    const CH = S / ROWS;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const g = c.getContext('2d');
    g.clearRect(0, 0, S, S);
    const FONT = '"Microsoft YaHei","SimHei",sans-serif';
    const ox = (idx) => (idx % COLS) * CW;
    const oy = (idx) => Math.floor(idx / COLS) * CH;

    const drawSign = (idx, bg, fg, border, lines) => {
      const x = ox(idx);
      const y = oy(idx);
      g.fillStyle = bg;
      g.fillRect(x, y, CW, CH);
      g.strokeStyle = border;
      g.lineWidth = 10;
      g.strokeRect(x + 8, y + 8, CW - 16, CH - 16);
      const fs = Math.round(CH / (lines.length + 1.15));
      g.font = `bold ${fs}px ${FONT}`;
      g.fillStyle = fg;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      lines.forEach((t, i) => g.fillText(t, x + CW / 2, y + (CH * (i + 1)) / (lines.length + 1)));
    };

    /* 0 灌装线 A 警示牌 */
    drawSign(0, '#c8a44a', '#151515', '#6b5520', ['灌装线 A', '压力 ≥2.0 立即停机']);

    /* 1 交接班表：真画成表格，其中一行被红笔圈出来 —— "下一班没人接" */
    (() => {
      const x = ox(1);
      const y = oy(1);
      g.fillStyle = '#e8e6dd';
      g.fillRect(x, y, CW, CH);
      g.strokeStyle = '#5d6b78';
      g.lineWidth = 4;
      g.strokeRect(x + 12, y + 12, CW - 24, CH - 24);
      g.font = `bold 30px ${FONT}`;
      g.fillStyle = '#22303c';
      g.textAlign = 'center';
      g.fillText('交接班表  灌装线 A', x + CW / 2, y + 54);
      const rows = ['06:00 — 14:00   王', '14:00 — 22:00   陈', '22:00 — 06:00   李'];
      g.textAlign = 'left';
      g.font = `26px ${FONT}`;
      rows.forEach((t, i) => {
        const ry = y + 104 + i * 46;
        g.fillStyle = i === 1 ? '#22303c' : '#4d5a66';
        g.fillText(t, x + 34, ry);
        g.strokeStyle = '#aab4bd';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(x + 26, ry + 16);
        g.lineTo(x + CW - 26, ry + 16);
        g.stroke();
      });
      g.strokeStyle = '#c0392b';
      g.lineWidth = 5;
      g.beginPath();
      g.ellipse(x + CW * 0.52, y + 104 + 46, CW * 0.4, 26, -0.02, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = '#c0392b';
      g.font = `italic 26px ${FONT}`;
      g.fillText('B 线压力掉过两次', x + 34, y + CH - 30);
    })();

    /* 2 紧急出口 */
    drawSign(2, '#1f6b3a', '#eaf5ee', '#0d3a1f', ['紧急出口  EXIT']);

    /* 3 手写便签：黄纸 + 胶带痕 + 斜贴 */
    (() => {
      const bx = ox(3) + 90;
      const by = oy(3) + 40;
      const bw = CW - 180;
      const bh = CH - 84;
      g.save();
      g.translate(bx + bw / 2, by + bh / 2);
      g.rotate(-0.035);
      g.translate(-(bx + bw / 2), -(by + bh / 2));
      g.fillStyle = '#f2e08a';
      g.fillRect(bx, by, bw, bh);
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillRect(bx + bw * 0.3, by - 14, bw * 0.34, 30);
      g.fillStyle = '#2b2b2b';
      g.textAlign = 'left';
      g.font = `italic 30px ${FONT}`;
      g.fillText('老陈：', bx + 26, by + 66);
      g.font = `italic 26px ${FONT}`;
      g.fillText('B 线再漏就停了吧', bx + 26, by + 110);
      g.fillText('配件明天才到', bx + 26, by + 150);
      g.fillStyle = 'rgba(43,43,43,0.6)';
      g.font = `italic 22px ${FONT}`;
      g.fillText('—— 王  03:40', bx + 26, by + bh - 24);
      g.restore();
    })();

    /* 4 墙面旧喷漆 + 划痕 + 残胶 */
    (() => {
      const x = ox(4);
      const y = oy(4);
      g.save();
      g.beginPath();
      g.rect(x, y, CW, CH);
      g.clip();
      g.globalAlpha = 0.26;
      g.fillStyle = '#8d99a6';
      for (let i = 0; i < 26; i += 1) {
        g.fillRect(x + Math.random() * CW, y + Math.random() * CH, 30 + Math.random() * 90, 2 + Math.random() * 3);
      }
      g.globalAlpha = 1;
      g.fillStyle = 'rgba(196,138,46,0.72)';
      g.font = `bold 62px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('限高 2.4m', x + CW / 2, y + CH * 0.52);
      g.strokeStyle = 'rgba(60,66,72,0.5)';
      g.lineWidth = 3;
      for (let i = 0; i < 7; i += 1) {
        g.beginPath();
        const sx = x + 40 + Math.random() * (CW - 80);
        g.moveTo(sx, y + 30 + Math.random() * 60);
        g.lineTo(sx + (Math.random() - 0.5) * 120, y + CH - 40 - Math.random() * 60);
        g.stroke();
      }
      g.fillStyle = 'rgba(255,255,255,0.14)';
      for (let i = 0; i < 5; i += 1) {
        g.fillRect(x + 60 + Math.random() * (CW - 160), y + 40 + Math.random() * (CH - 120), 70 + Math.random() * 60, 14 + Math.random() * 12);
      }
      g.restore();
    })();

    /* 5 地面油污：多层灰黑椭圆叠出边缘不规则
       ⚠️ 污渍必须画在独立 canvas 上再 drawImage 回来：边缘收尾要用
       `destination-in` + 径向渐隐把格子四边擦干净，否则地面会出现一块
       **方形暗斑**（平面几何的边界比污渍本身更显眼，实测第一版就是这样）。 */
    const stampStain = (idx, paint) => {
      const t = document.createElement('canvas');
      t.width = CW; t.height = CH;
      const tg = t.getContext('2d');
      paint(tg, CW, CH);
      tg.globalCompositeOperation = 'destination-in';
      const grd = tg.createRadialGradient(CW / 2, CH / 2, 0, CW / 2, CH / 2, Math.max(CW, CH) * 0.5);
      /* 羽化段要够宽：0.38 之前几乎全保留、0.72 掉到 0.35、边上归零。
         只留 0.94→0 那一小段会很硬，玩家能看出"贴了一张方形图"。 */
      grd.addColorStop(0, 'rgba(0,0,0,1)');
      grd.addColorStop(0.38, 'rgba(0,0,0,0.90)');
      grd.addColorStop(0.72, 'rgba(0,0,0,0.35)');
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      tg.fillStyle = grd;
      tg.fillRect(0, 0, CW, CH);
      tg.globalCompositeOperation = 'source-over';
      g.drawImage(t, ox(idx), oy(idx));
    };

    stampStain(5, (tg, w, h) => {
      for (let i = 0; i < 16; i += 1) {
        tg.globalAlpha = 0.30 + Math.random() * 0.28;
        tg.fillStyle = i % 3 === 0 ? '#0e1418' : '#1b242b';
        tg.beginPath();
        tg.ellipse(
          w / 2 + (Math.random() - 0.5) * w * 0.72,
          h / 2 + (Math.random() - 0.5) * h * 0.6,
          w * (0.12 + Math.random() * 0.26),
          h * (0.10 + Math.random() * 0.26),
          Math.random() * Math.PI, 0, Math.PI * 2
        );
        tg.fill();
      }
      tg.globalAlpha = 1;
    });

    /* 6 地面奶渍 + 一串踩过去的脚印 */
    stampStain(6, (tg, w, h) => {
      for (let i = 0; i < 12; i += 1) {
        tg.globalAlpha = 0.26 + Math.random() * 0.24;
        tg.fillStyle = '#f4efe2';
        tg.beginPath();
        tg.ellipse(
          w / 2 + (Math.random() - 0.5) * w * 0.6,
          h / 2 + (Math.random() - 0.5) * h * 0.5,
          w * (0.08 + Math.random() * 0.2),
          h * (0.07 + Math.random() * 0.18),
          Math.random() * Math.PI, 0, Math.PI * 2
        );
        tg.fill();
      }
      tg.globalAlpha = 0.5;
      tg.fillStyle = '#dfe6ea';
      for (let i = 0; i < 5; i += 1) {
        tg.save();
        tg.translate(72 + i * 74, h - 76 - i * 10);
        tg.rotate(-0.35 + i * 0.06);
        tg.beginPath();
        tg.ellipse(0, 0, 16, 28, 0, 0, Math.PI * 2);
        tg.fill();
        tg.restore();
      }
      tg.globalAlpha = 1;
    });

    /* 7 货架 / 工位编号喷漆 */
    (() => {
      const x = ox(7);
      const y = oy(7);
      g.fillStyle = 'rgba(38,52,64,0.85)';
      g.font = `bold 150px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('B-07', x + CW / 2, y + CH * 0.44);
      g.font = `bold 34px ${FONT}`;
      g.fillStyle = 'rgba(196,138,46,0.8)';
      g.fillText('原料暂存区', x + CW / 2, y + CH * 0.78);
    })();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }
  const DECAL_TEX = makeDecalAtlas();
  const ATLAS_COLS = 2;
  const ATLAS_ROWS = 4;
  /* 牌子与喷漆：微弱自发光，暗房里也读得出 */
  const signMatCache = new THREE.MeshStandardMaterial({
    map: DECAL_TEX, roughness: 0.72, metalness: 0.06,
    emissive: 0x161a1e, emissiveIntensity: 0.9,
    /* 便签/喷漆/编号三格是**透明底**，不抠形就会渲染成一块黑板 */
    transparent: true, alphaTest: 0.5
  });
  /* 痕迹（油污/奶渍）：不自发光，靠 alphaTest 抠形 */
  const stainMat = new THREE.MeshStandardMaterial({
    map: DECAL_TEX, roughness: 0.9, metalness: 0.02,
    transparent: true, alphaTest: 0.02, depthWrite: false
  });

  /* 把几何 UV 压进 atlas 的第 idx 格（idx = row * COLS + col，行 0 在最上） */
  function uvToCell(geo, idx) {
    const col = idx % ATLAS_COLS;
    const row = Math.floor(idx / ATLAS_COLS);
    const u0 = col / ATLAS_COLS;
    const u1 = (col + 1) / ATLAS_COLS;
    const v1 = 1 - row / ATLAS_ROWS;          /* canvas 的 y 向下，THREE 的 v 向上 */
    const v0 = 1 - (row + 1) / ATLAS_ROWS;
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i += 1) {
      uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    }
    uv.needsUpdate = true;
    return geo;
  }

  /* 贴片通用：kind='sign' 用自发光材质，kind='stain' 用 alpha 材质 */
  function addDecal(idx, x, y, z, rotY, w, h, kind) {
    const geo = uvToCell(new THREE.PlaneGeometry(w, h), idx);
    const mat = kind === 'stain' ? stainMat : signMatCache;
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    m.userData.decal = true;
    scene.add(m);
    return m;
  }
  function addSign(x, y, z, rotY, idx, w) {
    const width = w || 1.7;
    return addDecal(idx, x, y, z, rotY, width, width * 0.5, 'sign');
  }

  /* 三块牌子放在玩家真的会经过的地方：
     ① 西翼灌装线侧墙（玩家去西阀必过）
     ② 南厅出生点对面（第一眼）
     ③ 北门厅（撤离口旁边） */
  addSign(-30.0, 2.15, 6.0, Math.PI / 2, 0, 1.8);
  addSign(0.0, 2.35, 33.6, Math.PI, 1, 2.0);
  addSign(6.0, 2.2, -30.0, 0, 2, 1.6);

  /* ---------- 工作痕迹：墙 5 处 + 地 6 处 ---------- */
  /* 便签贴在灌装线旁（略低，像随手按在配电箱上） */
  addDecal(3, -30.0, 1.62, 9.4, Math.PI / 2, 0.72, 0.5, 'sign');
  /* 货架编号：东翼冷库隔断（面朝 -x，所以 rotY 是 -PI/2 不是 +PI/2）+ 北门厅（朝 +z） */
  addDecal(7, 39.0, 2.05, -29.4, -Math.PI / 2, 2.0, 1.0, 'sign');
  addDecal(7, -9.0, 2.05, -30.0, 0, 2.0, 1.0, 'sign');
  /* 旧喷漆"限高 2.4m"：西翼通道口 + 南厅柜台后墙 */
  addDecal(4, -20.5, 1.95, 12.0, Math.PI / 2, 2.6, 1.3, 'sign');
  addDecal(4, -13.0, 1.9, 30.6, Math.PI, 3.0, 1.5, 'sign');
  /* 地面油污：中央通道两道（从出生点去罐区必经） */
  addDecal(5, -1.6, 0.015, 16.0, 0, 3.4, 1.7, 'stain');
  addDecal(5, 2.2, 0.015, 8.0, 0, 2.2, 1.1, 'stain');
  /* 地面奶渍 + 脚印：灌装线脚下（有人洒了、踩过去、没擦） */
  addDecal(6, -44.0, 0.015, -5.6, 0, 3.6, 1.8, 'stain');
  addDecal(6, -36.0, 0.015, -5.6, 0, 2.4, 1.2, 'stain');
  /* 南厅入口（出生点旁）与东翼冷库门口 */
  addDecal(6, 6.0, 0.015, 30.0, 0, 2.2, 1.1, 'stain');
  addDecal(5, 36.0, 0.015, -18.0, 0, 2.4, 1.2, 'stain');

  /* ============================================================
     散落物（2026-11-10）：让空间像"刚有人跑掉"，而不是"刚打扫完"
     ------------------------------------------------------------
     用户要"故事感"。上一批做的是**读得懂的字**（标牌），这一批做的是
     **看得出来的人**：倒在地上的奶桶、堆歪的纸箱、丢在地上的工具。
     全部 solid=false、全部 bake 到现有材质批次 —— collider 仍是 263，
     draw call 不增（复用 steel/crate 批次）。
     坐标是写死的常量表（不用随机）：同一张图每次跑出来一样，便于对比截图。
     ============================================================ */
  const SCATTER = [
    /* [x, z, kind]，kind: 0=倒地奶桶 / 1=纸箱 / 2=掉落的工具 */
    [-36.5, 4.2, 0], [-35.6, 5.4, 0], [-34.2, 3.0, 0], [-30.8, 17.5, 1],
    [-29.6, 18.6, 1], [-28.4, 16.8, 1], [-33.0, -8.5, 0], [-32.2, -9.8, 0],
    [-22.5, 28.0, 1], [-21.2, 29.2, 2], [-20.0, 27.4, 1], [-18.6, 28.8, 0],
    [24.0, 4.5, 0], [25.4, 5.6, 0], [26.8, 3.4, 1], [28.2, 6.2, 1],
    [31.0, -12.5, 1], [32.4, -11.2, 2], [33.6, -13.8, 0], [35.0, -12.0, 0],
    [-8.5, 30.5, 1], [-6.8, 31.6, 2], [7.2, 30.2, 1], [8.6, 31.4, 0],
    [-2.5, -26.0, 0], [3.0, -25.2, 1], [-4.0, -24.4, 2], [5.5, -27.5, 1]
  ];
  for (const [sx, sz, kind] of SCATTER) {
    if (kind === 0) {
      /* 倒地奶桶：圆柱躺倒。材质用 matTank（橙铜）而不是 matSteel ——
         第一版用钢色，0.2 m 的桶在暗部跟地板糊成一片，等于没放。 */
      const g = new THREE.CylinderGeometry(0.20, 0.20, 0.50, 12);
      g.rotateZ(Math.PI / 2);
      g.translate(sx, 0.20, sz);
      bake(g, matTank);
    } else if (kind === 1) {
      /* 纸箱：用 matDeck（冷灰蓝）—— 在暖光地面上形成冷暖对比，
         比 matCrate 的深木色更容易被看见 */
      box(0.42, 0.32, 0.36, sx, 0.16, sz, matDeck, false);
    } else {
      /* 掉落的工具：hazard 黄最显眼（本来就是工具该有的警示色） */
      box(0.34, 0.05, 0.10, sx, 0.025, sz, matHazard, false);
    }
  }

  /* ═══════════════════════════════════════════════════════════════════
     art pass 第 6 步：完整场景补齐（2026-11-10，用户："把缺的建模全部补齐，
     搭建完整的场景，要符合游戏的背景"）

     背景设定：《奶站 · 守夜班》—— 一座停产的乳品灌装厂，凌晨 03:40，
     你和老陈两个人守最后一班。所以这里该有的不是"装饰"，而是**工厂真会有的东西**：
     灌装线、储罐与泵组、配电与控制、电缆桥架与风管、托盘与叉车、
     更衣/洗手的水泥角落、灭火器与出口灯。

     成本纪律（全部实测过）：
       · 全部 solid=false —— 只做视觉，`colliders` 必须仍是 263（diag54 硬指标）；
       · 只用**已有材质** + 两个无贴图纯色材质（matRed / matExit），
         不新增任何 CanvasTexture，`uniqueArtTextures` 必须仍是 11；
       · 每件都走 bake() 合并，draw call 只随材质种类增加（+2）。
     ═══════════════════════════════════════════════════════════════════ */
  const matRed = new THREE.MeshStandardMaterial({ color: 0xa8261c, roughness: 0.55, metalness: 0.30, vertexColors: true });
  const matExit = new THREE.MeshStandardMaterial({ color: 0x1d8f4e, emissive: 0x0f6b38, emissiveIntensity: 1.5, roughness: 0.5 });

  /* ---- 1. 叉车（东翼装卸区，玩家最远那条 lane 的"大件"）----------------
     整台车 2.6 × 1.15（车体），门架 2.1 m 高。这一个小东西就能把
     "仓库"的信息量拉满：叉车存在 = 这里在工作。 */
  function forklift(x, z, rotY) {
    const g = new THREE.Group();   // 只是为了算坐标，不 add 到 scene
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    const P = (dx, dz) => [x + dx * cs - dz * sn, z + dx * sn + dz * cs];
    /* 车体 */
    box(1.05, 1.05, 2.25, x, 0.72, z, MATS.amber, false, rotY);
    /* 配重块（尾部） */
    let p = P(0, 1.05); box(1.00, 0.85, 0.55, p[0], 0.62, p[1], MATS.rack, false, rotY);
    /* 驾驶座 + 方向盘 */
    p = P(0, 0.15); box(0.62, 0.16, 0.62, p[0], 1.32, p[1], MATS.belt, false, rotY);
    p = P(0, -0.28); box(0.06, 0.42, 0.06, p[0], 1.55, p[1], MATS.steel, false, rotY);
    /* 顶棚护顶架 4 根立柱 + 顶板 */
    for (const dx of [-0.46, 0.46]) {
      for (const dz of [-0.75, 0.72]) {
        p = P(dx, dz); box(0.09, 1.20, 0.09, p[0], 2.05, p[1], MATS.rack, false, rotY);
      }
    }
    p = P(0, -0.02); box(1.24, 0.09, 1.72, p[0], 2.68, p[1], MATS.rack, false, rotY);
    /* 门架（双立柱 + 3 道横梁） */
    for (const dx of [-0.42, 0.42]) {
      p = P(dx, -1.30); box(0.13, 2.10, 0.13, p[0], 1.05, p[1], MATS.rack, false, rotY);
    }
    for (const hy of [0.55, 1.30, 2.05]) {
      p = P(0, -1.30); box(0.94, 0.10, 0.10, p[0], hy, p[1], MATS.rack, false, rotY);
    }
    /* 货叉 2 根 + 叉板 */
    for (const dx of [-0.28, 0.28]) {
      p = P(dx, -1.85); box(0.12, 0.07, 1.10, p[0], 0.16, p[1], MATS.steel, false, rotY);
    }
    /* 4 个轮子（圆柱，轴沿 x） */
    for (const dx of [-0.50, 0.50]) {
      for (const dz of [-0.72, 0.80]) {
        p = P(dx, dz);
        const w = new THREE.CylinderGeometry(0.30, 0.30, 0.22, LOW_SPEC ? 8 : 14);
        w.rotateZ(Math.PI / 2);
        w.translate(p[0], 0.30, p[1]);
        bake(w, MATS.belt);
      }
    }
    return g;
  }
  forklift(31.5, 8.0, -0.35);

  /* ---- 2. 托盘搬运车（地牛）2 台 ------------------------------------- */
  function palletJack(x, z, rotY) {
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    const P = (dx, dz) => [x + dx * cs - dz * sn, z + dx * sn + dz * cs];
    let p = P(0, 0.62); box(0.56, 0.10, 1.05, p[0], 0.12, p[1], MATS.rack, false, rotY);
    for (const dx of [-0.22, 0.22]) {
      p = P(dx, -0.42); box(0.10, 0.06, 0.86, p[0], 0.07, p[1], MATS.steel, false, rotY);
    }
    p = P(0, 1.16); box(0.09, 1.05, 0.09, p[0], 0.55, p[1], MATS.steel, false, rotY);
    p = P(0, 1.02); box(0.46, 0.06, 0.06, p[0], 1.08, p[1], MATS.rack, false, rotY);
    for (const dx of [-0.26, 0.26]) {
      p = P(dx, 0.55);
      const w = new THREE.CylinderGeometry(0.10, 0.10, 0.08, LOW_SPEC ? 8 : 12);
      w.rotateZ(Math.PI / 2); w.translate(p[0], 0.10, p[1]);
      bake(w, MATS.belt);
    }
  }
  palletJack(24.0, 30.5, 0.6);
  palletJack(15.0, -30.5, -1.1);

  /* ---- 3. 控制柜 3 台（西翼墙边，正对灌装线）-------------------------
     柜体 + 门缝 + 指示灯（琥珀/绿）+ 顶部电缆进线。 */
  function controlCabinet(x, z, rotY, w = 1.1, h = 2.05) {
    box(w, h, 0.62, x, h / 2, z, MATS.rack, false, rotY);
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    const F = (dx, dy, dz) => [x + dx * cs - dz * sn, dy, z + dx * sn + dz * cs];
    /* 门缝（两根细竖条：视觉上把柜面分两扇） */
    let f = F(0, h * 0.5, 0.33); box(0.03, h - 0.28, 0.02, f[0], f[1], f[2], MATS.belt, false, rotY);
    /* 把手 */
    f = F(w * 0.22, 1.05, 0.34); box(0.05, 0.30, 0.05, f[0], f[1], f[2], MATS.steel, false, rotY);
    /* 三颗指示灯：运行（绿）/ 待机（琥珀）/ 报警（红） */
    const leds = [[-w * 0.28, matExit], [-w * 0.28 + 0.16, MATS.amber], [-w * 0.28 + 0.32, matRed]];
    for (const [dx, m] of leds) {
      f = F(dx, 1.72, 0.35);
      box(0.10, 0.10, 0.03, f[0], f[1], f[2], m, false, rotY);
    }
    /* 顶部电缆进线管 */
    f = F(0, h + 0.22, 0); box(0.14, 0.44, 0.14, f[0], f[1], f[2], MATS.steel, false, rotY);
  }
  controlCabinet(-58.6, -8.0, Math.PI / 2);
  controlCabinet(-58.6, -6.6, Math.PI / 2);
  controlCabinet(-58.6, -5.2, Math.PI / 2);

  /* ---- 4. 泵组 2 组（中央罐区北侧）：泵体 + 电机 + 联轴罩 + 底座 ---- */
  function pumpSet(x, z) {
    box(1.30, 0.16, 0.80, x, 0.08, z, MATS.rack, false);            // 底座
    const b = new THREE.CylinderGeometry(0.24, 0.24, 0.46, LOW_SPEC ? 8 : 14);
    b.rotateZ(Math.PI / 2); b.translate(x - 0.30, 0.42, z);
    bake(b, MATS.tank);                                             // 泵体
    box(0.52, 0.34, 0.34, x + 0.42, 0.42, z, MATS.steel, false);    // 电机
    const cp = new THREE.CylinderGeometry(0.13, 0.13, 0.34, LOW_SPEC ? 8 : 12);
    cp.rotateZ(Math.PI / 2); cp.translate(x + 0.06, 0.42, z);
    bake(cp, MATS.rack);                                            // 联轴罩
    const up = new THREE.CylinderGeometry(0.09, 0.09, 0.85, LOW_SPEC ? 6 : 10);
    up.translate(x - 0.30, 0.98, z); bake(up, MATS.tank);           // 出口立管
    box(0.22, 0.10, 0.22, x - 0.30, 1.44, z, MATS.steel, false);    // 法兰
    /* 压力表：小圆盘 + 支柱 */
    box(0.05, 0.30, 0.05, x - 0.52, 0.95, z, MATS.steel, false);
    const gd = new THREE.CylinderGeometry(0.11, 0.11, 0.05, 10);
    gd.rotateX(Math.PI / 2); gd.translate(x - 0.52, 1.14, z + 0.04);
    bake(gd, MATS.steel);
  }
  pumpSet(-8.0, -10.2);
  pumpSet(-4.4, -10.2);

  /* ---- 5. 电缆桥架（沿三条 lane 上方走，梯级式）---------------------
     工业厂房最显眼的"顶面结构"就是它：不看它时觉得空，看它就是厂房。 */
  function cableTray(z, y, x0, x1) {
    const w = x1 - x0;
    box(w, 0.06, 0.44, (x0 + x1) / 2, y, z, MATS.rack, false);      // 底板
    box(w, 0.10, 0.04, (x0 + x1) / 2, y + 0.07, z - 0.22, MATS.rack, false);
    box(w, 0.10, 0.04, (x0 + x1) / 2, y + 0.07, z + 0.22, MATS.rack, false);
    const n = Math.max(2, Math.round(w / 2.4));
    for (let i = 0; i <= n; i += 1) {
      box(0.05, 0.05, 0.40, x0 + (w * i) / n, y + 0.12, z, MATS.rack, false);
      /* 吊杆 */
      if (i % 2 === 0) {
        box(0.05, ROOM_H - y - 0.4, 0.05, x0 + (w * i) / n, (ROOM_H + y) / 2, z, MATS.steel, false);
      }
    }
    /* 桥架里的电缆：2 条深色细圆管 */
    for (const dz of [-0.10, 0.10]) {
      const c = new THREE.CylinderGeometry(0.05, 0.05, w, LOW_SPEC ? 4 : 6);
      c.rotateZ(Math.PI / 2); c.translate((x0 + x1) / 2, y + 0.10, z + dz);
      bake(c, MATS.belt);
    }
  }
  cableTray(-22.0, 7.05, -58, 58);
  cableTray(18.0, 7.05, -58, 58);

  /* ---- 6. 风管（主管 + 支管 + 出风口罩）------------------------------ */
  function airDuct(x, z0, z1) {
    const len = z1 - z0;
    box(0.86, 0.62, len, x, 6.95, (z0 + z1) / 2, MATS.steel, false);
    /* 法兰环，每 4 m 一道 */
    const n = Math.max(1, Math.round(len / 4));
    for (let i = 0; i <= n; i += 1) {
      box(0.94, 0.70, 0.08, x, 6.95, z0 + (len * i) / n, MATS.rack, false);
    }
    /* 出风口罩（朝下）*/
    for (let i = 1; i < n; i += 2) {
      const zz = z0 + (len * i) / n;
      box(0.66, 0.14, 0.66, x, 6.58, zz, MATS.rack, false);
    }
  }
  airDuct(-20.5, -38, 38);
  airDuct(20.5, -38, 38);

  /* ---- 7. 消防喷淋管（红管 + 下垂喷头）------------------------------ */
  function sprinkler(z, y) {
    const c = new THREE.CylinderGeometry(0.07, 0.07, 116, LOW_SPEC ? 4 : 8);
    c.rotateZ(Math.PI / 2); c.translate(0, y, z);
    bake(c, matRed);
    for (let x = -54; x <= 54; x += 9) {
      box(0.06, 0.26, 0.06, x, y - 0.18, z, matRed, false);
      box(0.16, 0.04, 0.16, x, y - 0.32, z, MATS.steel, false);
    }
  }
  sprinkler(-30.0, 7.55);
  sprinkler(0.0, 7.55);
  sprinkler(30.0, 7.55);

  /* ---- 8. 传送带上的瓶子（西翼灌装线：线的存在感靠"料"）-------------- */
  for (let i = 0; i < 22; i += 1) {
    const zz = -34 + i * 1.55;
    const x = -45.0;
    const b = new THREE.CylinderGeometry(0.055, 0.055, 0.24, LOW_SPEC ? 5 : 8);
    b.translate(x, 0.92, zz);
    bake(b, MATS.cool);
    box(0.10, 0.03, 0.10, x, 1.05, zz, MATS.steel, false);   // 瓶盖
  }
  /* 空箱堆在传送带旁 */
  for (let i = 0; i < 3; i += 1) {
    box(0.52, 0.34, 0.40, -42.4, 0.17 + i * 0.35, -30.0, MATS.pallet, false, 0.12 * i);
  }

  /* ---- 9. 贴标机（骑在传送带上方的龙门架 + 标头）-------------------- */
  function labeller(x, z) {
    for (const dx of [-0.55, 0.55]) {
      box(0.10, 1.35, 0.10, x + dx, 0.68, z, MATS.rack, false);
    }
    box(1.30, 0.12, 0.30, x, 1.38, z, MATS.rack, false);
    box(0.46, 0.44, 0.34, x, 1.12, z, MATS.steel, false);      // 标头
    box(0.10, 0.18, 0.10, x, 0.86, z, MATS.amber, false);      // 出标口
  }
  labeller(-45.0, -18.0);

  /* ---- 10. 更衣柜 4 门（南厅西侧墙，夜班交接的地方）----------------- */
  for (let i = 0; i < 4; i += 1) {
    const zz = 35.6 + i * 0.62;
    box(0.55, 1.95, 0.58, -52.0, 0.98, zz, MATS.rack, false);
    box(0.03, 1.70, 0.50, -51.70, 0.98, zz, MATS.steel, false);   // 门板
    box(0.04, 0.10, 0.06, -51.66, 1.10, zz + 0.16, MATS.steel, false); // 把手
  }

  /* ---- 11. 洗手池 + 水龙头 + 镜子（值班室的"人味"）------------------ */
  box(1.60, 0.14, 0.56, -12.0, 0.82, 38.6, MATS.steel, false);     // 台面
  box(1.52, 0.68, 0.50, -12.0, 0.44, 38.6, MATS.cover, false);     // 柜体
  for (const dx of [-0.42, 0.42]) {
    box(0.05, 0.22, 0.05, -12.0 + dx, 0.99, 38.72, MATS.steel, false);  // 龙头
    const basin = new THREE.CylinderGeometry(0.20, 0.16, 0.10, 10);
    basin.translate(-12.0 + dx, 0.86, 38.60);
    bake(basin, MATS.cover);
  }
  box(1.30, 0.80, 0.05, -12.0, 1.62, 39.55, MATS.cool, false);     // 镜子

  /* ---- 12. 饮水机 --------------------------------------------------- */
  box(0.42, 1.20, 0.42, -9.0, 0.60, 38.9, MATS.cover, false);
  const tank = new THREE.CylinderGeometry(0.20, 0.20, 0.46, 10);
  tank.translate(-9.0, 1.42, 38.9); bake(tank, MATS.cool);

  /* ---- 13. 灭火器（红，墙角）+ 挂架 -------------------------------- */
  function extinguisher(x, z) {
    box(0.30, 0.03, 0.10, x, 1.32, z, matRed, false);
    const b = new THREE.CylinderGeometry(0.11, 0.11, 0.52, LOW_SPEC ? 6 : 10);
    b.translate(x, 0.96, z + 0.06); bake(b, matRed);
    box(0.05, 0.16, 0.05, x, 1.28, z + 0.06, MATS.steel, false);
  }
  extinguisher(-58.2, -12.0);
  extinguisher(-58.2, 22.0);
  extinguisher(58.2, -6.0);
  extinguisher(58.2, 30.0);
  extinguisher(-20.6, -33.0);
  extinguisher(20.6, 33.0);

  /* ---- 14. 垃圾桶（4 个）------------------------------------------- */
  function bin(x, z) {
    const b = new THREE.CylinderGeometry(0.26, 0.22, 0.78, LOW_SPEC ? 8 : 12);
    b.translate(x, 0.39, z); bake(b, MATS.rack);
    const lid = new THREE.CylinderGeometry(0.28, 0.28, 0.05, LOW_SPEC ? 8 : 12);
    lid.translate(x, 0.81, z); bake(lid, MATS.steel);
  }
  bin(-55.0, 30.0); bin(-3.0, 37.0); bin(41.0, 26.0); bin(41.0, -26.0);

  /* ---- 15. 清洁车 + 拖把桶 ----------------------------------------- */
  box(0.62, 0.10, 0.44, -18.5, 0.22, 31.0, MATS.rack, false);
  for (const dx of [-0.24, 0.24]) {
    for (const dz of [-0.16, 0.16]) {
      const w = new THREE.CylinderGeometry(0.08, 0.08, 0.06, 8);
      w.rotateZ(Math.PI / 2); w.translate(-18.5 + dx, 0.09, 31.0 + dz);
      bake(w, MATS.belt);
    }
  }
  box(0.30, 0.60, 0.30, -18.5, 0.40, 31.0, MATS.cover, false);
  const mop = new THREE.CylinderGeometry(0.035, 0.035, 1.50, 6);
  mop.rotateZ(0.22); mop.translate(-18.9, 0.85, 31.2); bake(mop, MATS.steel);

  /* ---- 16. 工作台 2 张（工具/零件摊开）----------------------------- */
  function workbench(x, z, rotY) {
    box(1.80, 0.08, 0.76, x, 0.92, z, MATS.steel, false, rotY);
    for (const dx of [-0.78, 0.78]) {
      for (const dz of [-0.30, 0.30]) {
        const cs = Math.cos(rotY), sn = Math.sin(rotY);
        const px = x + dx * cs - dz * sn, pz = z + dx * sn + dz * cs;
        box(0.07, 0.92, 0.07, px, 0.46, pz, MATS.rack, false, rotY);
      }
    }
    /* 台面上的零件：三个小盒 + 一把扳手 */
    box(0.24, 0.12, 0.18, x - 0.42, 1.02, z, MATS.pallet, false, rotY);
    box(0.18, 0.16, 0.14, x - 0.10, 1.04, z + 0.10, MATS.rack, false, rotY);
    box(0.30, 0.03, 0.06, x + 0.34, 0.98, z - 0.06, MATS.steel, false, rotY);
  }
  workbench(-54.0, 12.0, Math.PI / 2);
  workbench(52.0, -2.0, -Math.PI / 2);

  /* ---- 17. 安全出口指示灯（绿色，发光）----------------------------- */
  function exitSign(x, y, z, rotY) {
    box(0.54, 0.26, 0.07, x, y, z, matExit, false, rotY);
    box(0.06, 0.10, 0.04, x, y + 0.18, z, MATS.rack, false, rotY);
  }
  exitSign(-14.0, 2.55, -38.4, 0);
  exitSign(14.0, 2.55, -38.4, 0);
  exitSign(0.0, 2.55, 39.4, Math.PI);

  /* ═══════════════════════════════════════════════════════════════════
     art pass 第 7 步：厂房结构（2026-11-10，用户："继续做游戏吧，接着下一步"）

     上一轮补完 17 组道具之后，最显眼的两个空洞变成了**顶面和墙面**：
       · 抬头是一片纯黑的顶板（只有横梁和管线浮在上面）；
       · 四面墙是一整块 8 m 高的纯色面，从地到顶没有任何横向分层。
     真实厂房的读法恰好相反：墙有**墙裙**（0.9 m 高的耐磨带）、有**立柱**、
     地面有踢脚；顶面有檩条、有保温板分缝、灯有吊杆。
     这一层全是结构线，不加任何贴图、不产生 collider。
     ═══════════════════════════════════════════════════════════════════ */

  /* ---- 1. 墙裙 + 踢脚（四面墙各一条，贴内表面 2 cm）---- */
  const SKIRT_H = 0.95;
  const SKIRT_WALLS = [
    /* [中心x, 中心z, 沿向长度, rotY, 朝内法线方向] */
    [0, -39.68, 119.4, 0],            // 北墙
    [0, 39.68, 119.4, 0],             // 南墙
    [-59.68, 0, 79.4, Math.PI / 2],   // 西墙
    [59.68, 0, 79.4, -Math.PI / 2]    // 东墙
  ];
  for (const [cx, cz, len, rot] of SKIRT_WALLS) {
    const alongX = Math.abs(rot) < 0.01;
    const sw = alongX ? len : 0.10;
    const sd = alongX ? 0.10 : len;
    /* 墙裙：比墙面稍暗一档的耐磨带 */
    box(sw, SKIRT_H, sd, cx, SKIRT_H / 2, cz, MATS.rack, false);
    /* 墙裙上沿的压条（0.06 高，往内凸出 2 cm）*/
    const capW = alongX ? len : 0.16;
    const capD = alongX ? 0.16 : len;
    box(capW, 0.07, capD, cx, SKIRT_H + 0.035, cz, MATS.steel, false);
    /* 踢脚：深色，只做 0.12 高，压住地面交接线 */
    const kbW = alongX ? len : 0.18;
    const kbD = alongX ? 0.18 : len;
    box(kbW, 0.12, kbD, cx, 0.06, cz, MATS.belt, false);
  }

  /* ---- 2. 墙面立柱：每 8 m 一根，从地到顶，给 8 m 高的墙一个尺度参照 ---- */
  for (let x = -56; x <= 56; x += 8) {
    for (const z of [-39.4, 39.4]) {
      box(0.30, ROOM_H, 0.30, x, ROOM_H / 2, z, MATS.steel, false);
      box(0.36, 0.10, 0.36, x, 1.04, z, MATS.rack, false);   // 柱脚节点
      box(0.36, 0.10, 0.36, x, ROOM_H - 0.5, z, MATS.rack, false); // 柱头节点
    }
  }
  for (let z = -32; z <= 32; z += 8) {
    for (const x of [-59.4, 59.4]) {
      box(0.30, ROOM_H, 0.30, x, ROOM_H / 2, z, MATS.steel, false);
      box(0.36, 0.10, 0.36, x, 1.04, z, MATS.rack, false);
      box(0.36, 0.10, 0.36, x, ROOM_H - 0.5, z, MATS.rack, false);
    }
  }

  /* ---- 3. 天花板檩条：横梁（z 向每 16 m）之间再补 3 根，顶面才有"密"的感觉
      —— 每 4 m 一根沿 x 向的细檩条，压在 7.92 m ---- */
  for (let z = -38; z <= 38; z += 4) {
    box(118, 0.10, 0.14, 0, ROOM_H - 0.10, z, MATS.rack, false);
  }
  /* 保温板分缝：沿 x 向三道长细条，压在顶板下面 2 cm，读成"夹芯板拼缝" */
  for (const x of [-30, 0, 30]) {
    box(0.08, 0.04, 78, x, ROOM_H - 0.03, 0, MATS.steel, false);
  }

  /* ---- 4. 灯具吊杆：把灯罩和顶板连起来（原来灯"浮"在 6.4 m） ---- */
  for (const [lx, lz] of [[0, -5], [-40, -22], [-40, 20], [34, -14], [40, 22], [0, -34]]) {
    box(0.06, ROOM_H - 6.9, 0.06, lx, (ROOM_H + 6.9) / 2, lz, MATS.rack, false);
    box(0.26, 0.06, 0.26, lx, ROOM_H - 0.16, lz, MATS.rack, false);   // 顶部固定盘
  }

  /* ---- 5. 卷帘门 / 通道口（两面墙上各一个，读成"这里能出去"）----
     东墙 25 m 处一个 4 m 宽卷帘门（门箱 + 两侧导轨 + 门帘分条），
     西墙 -20 m 处一个双开门框。 */
  (() => {
    /* 东墙卷帘门 */
    const dz = 6.0;
    box(0.5, 0.7, 4.6, 59.4, 5.6, dz, MATS.steel, false);       // 门箱
    for (const side of [-1, 1]) {
      box(0.16, 4.6, 0.16, 59.4, 2.3, dz + side * 2.1, MATS.rack, false); // 导轨
    }
    for (let i = 0; i < 9; i += 1) {
      box(0.10, 0.40, 4.0, 59.36, 0.35 + i * 0.48, dz, MATS.cover, false); // 门帘分条
    }
    /* 西墙双开门框 */
    const wz = -20.0;
    box(0.20, 4.4, 0.20, -59.4, 2.2, wz - 1.9, MATS.steel, false);
    box(0.20, 4.4, 0.20, -59.4, 2.2, wz + 1.9, MATS.steel, false);
    box(0.20, 0.22, 4.0, -59.4, 4.35, wz, MATS.steel, false);   // 门楣
    box(0.12, 4.2, 1.85, -59.5, 2.1, wz - 0.95, MATS.cover, false); // 左门扇
    box(0.12, 4.2, 1.85, -59.5, 2.1, wz + 0.95, MATS.cover, false); // 右门扇
    for (const dz2 of [-1.75, 1.75]) {
      box(0.16, 0.16, 0.60, -59.34, 1.05, wz + dz2, MATS.steel, false); // 把手
    }
  })();

  /* ⚠️ 第二次 flush：art pass 第 2/3 步 + 散落物 + 第 5 步的曲面道具全部在这里
     才真正变成 mesh。visualOnly=true → 不进 solids，子弹判定与之前完全一致。 */
  flushBatches(true);

  /* 给 QA 读取的真实数字（别靠 draw call 差值猜） */
  const ATMOS_INFO = {
    shaftTris: shaftGeo ? Math.round(shaftGeo.attributes.position.count / 3) : 0,
    shaftCount: LAMP_SHAFTS.length,
    dust: DUST_N,
    lowSpec: LOW_SPEC,
    shaftsInScene: !!scene.getObjectByName('lightShafts'),
    dustInScene: !!scene.getObjectByName('dust')
  };
  /* updateAtmosphere：art pass 第 4 步的浮尘积分（main.js 每帧调一次，
     暂停/面板期间 frameStep 提前 return，所以尘埃也会跟着冻结）。 */
  return { scene, colliders, solids, floors, targets, keyLight: key, rimLight: rim, hemiLight: hemi, pointLights, glowSprites, updateAtmosphere, atmosphere: ATMOS_INFO, bounds: { w: ROOM_W, d: ROOM_D, h: ROOM_H } };
}
