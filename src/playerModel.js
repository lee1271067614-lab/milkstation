/* 玩家角色：奶站守夜蛙
   ------------------------------------------------------------------
   和敌人是**同一个物种**：身体几何直接复用 enemies.js 的 getBodyGeo()，
   剖面对照 1223x917 三视图逐行实测（最宽 0.560H @ 0.575H、颈收窄到 0.178H），
   不是"凭感觉捏一个可爱造型"—— 上一版这么干的，用户一眼就看出不是奶蛙。

   差异只在三件事，全部是"可读的游戏信息"而不是审美：
     1) 配色：奶黄 #F0C75E + 近白肚皮（敌人是烤焦的 #DB9E33，肚皮和体色同色）
     2) 眼睛：深绿 #4E8A5C，不发光（敌人琥珀色自发光 —— 项目铁律的反面）
     3) 装备：斜跨工牌绶带 + 腰包（敌人只有奶罐装甲）。不加帽子、不围围裙：
        围裙会盖住奶蛙最有辨识度的那片大白肚皮。
   ------------------------------------------------------------------
   第一人称（学 CoD 的两套模型做法）：
     · groupFull —— 完整奶蛙，放 layer 1。相机只看 layer 0，所以第一人称看不见它；
       但它 castShadow，地上的影子是完整的奶蛙。第三人称调试 / 结算时可以打开。
     · groupFp  —— 头顶在 1.15 处收成圆顶的截断身体，放 layer 0，不投影。
       相机在眼位置（1.68），低头看到的是腿脚，不会从内部看穿自己的壳（= 穿模）。
   坐标：模型正面朝 -z；玩家 yaw=0 时 forward=(0,0,-1)，所以 rotation.y = yaw。

   ---- 阶段 2：接同一套 glb 资产（身体 / 腿 / 手 / 眼窝锚点 / 材质工厂） ----
   玩家模型只在启动时构建一次，而 glb 是**异步**的：buildFrog() 很可能早于
   assets/*.glb 完成（实测就是这样，玩家会停在 Lathe 身体 + 分段胶囊腿 + 没有嘴缝）。
   所以这里把"往容器里填零件"抽成 fillFrog(ctx)，资产就绪后用 onFrogModelReady()
   再填一次 —— 原地替换子网格，**group / legs / arms / headGroup / body 引用全部不变**
   （main.js 的 syncPlayerBody() 直接持有 parts.legs / parts.arms，换对象就断了）。
   ------------------------------------------------------------------ */

import * as THREE from 'three';
import {
  getBodyGeo, getGeo, getLegGeo, getHandGeo, getFrogAnchors, makeFrogMaterial,
  frogModelReady, onFrogModelReady, makeEnemyRig, isFrogRigEnabled,
  registerFrogRigTargets, onFrogRigEnabledChange
} from './enemies.js';

/* 活着的玩家上下文：rig 开关打开时要重填一次（玩家在启动时就构建了，
   那时开关通常还没开）。fillFrog 需要它们。 */
const LIVE_PLAYER_CTXS = [];
let rigToggleHooked = false;
function hookRigToggle() {
  if (rigToggleHooked) return;
  rigToggleHooked = true;
  onFrogRigEnabledChange(() => {
    for (const c of LIVE_PLAYER_CTXS) {
      if (c.fp) continue;               // 第一人称截断体永久走 Lathe，不参与 rig
      try {
        fillFrog(c);
      } catch (err) {
        console.warn('[奶蛙] 玩家 rig 重填失败：', err);
      }
    }
  });
}

export const PLAYER_PALETTE = {
  body: 0xf0c75e,     // 奶黄（敌人 #DB9E33 是烤焦版）
  belly: 0xfdf6e6,    // 肚皮近白（敌人 #EADFC8 偏灰）
  limb: 0x6b5a44,     // 手 / 脚（奶蛙设定里的深棕）
  eye: 0x4e8a5c,      // 深绿，清澈不发光
  pupil: 0x12160d,
  strap: 0x2b6f75,    // 工牌绶带（奶站工装深青）
  strapGlow: 0x6fe3d6,
  badge: 0xf2c14e,    // 奶滴徽标
  pouch: 0x1d4a50
};

/* 眼中心在原始模型里的高度：1.930。玩家的眼高是 FEEL.playerHeight=1.68，
   所以整体缩放 1.68/1.930 —— 这样"眼睛正好在相机位置"，低头看到自己的身体时
   比例才对得上（缩放到 1.68 总高会让眼睛落在 1.56，看起来像"眼睛长在胸口"）。 */
export const PLAYER_SCALE = 1.68 / 1.930;
/* 第一人称身体的截断高度：相机在 1.68，收到 1.15 —— 差 53cm。 */
export const FP_TOP_Y = 1.15;
export const FP_BACK_OFFSET = 0.10;

function matStandard(color, rough, metal) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough == null ? 0.58 : rough, metalness: metal == null ? 0.03 : metal });
}

/**
 * 组装一只奶蛙（玩家配色）。
 * @param {object} opts { fp:boolean } fp=true 时用截断身体、不含五官
 */
export function buildFrog(opts = {}) {
  const fp = !!opts.fp;
  const group = new THREE.Group();

  /* legs / arms 是**稳定的**长度 2 Group 数组：main.js 的 syncPlayerBody()
     直接改它们的 rotation.x / rotation.z 做走路摆动。永远不重建这两个数组。 */
  const legs = [new THREE.Group(), new THREE.Group()];
  const arms = [new THREE.Group(), new THREE.Group()];
  for (const g of legs.concat(arms)) group.add(g);
  const headGroup = fp ? null : new THREE.Group();
  if (headGroup) {
    headGroup.name = 'eyeGroup';   // meshAudit 靠这个名字数眼睛网格（回归用）
    group.add(headGroup);
  }

  const ctx = { fp, group, legs, arms, headGroup, body: null, matBody: null, rig: null };
  LIVE_PLAYER_CTXS.push(ctx);
  hookRigToggle();
  fillFrog(ctx);

  /* glb 还没到就挂一次升级：资产到位后原地重填（引用不变） */
  if (!frogModelReady()) {
    onFrogModelReady(() => {
      try {
        fillFrog(ctx);
      } catch (err) {
        console.warn('[奶蛙] 玩家模型升级失败，保持回退几何：', err);
      }
    });
  }

  /* 玩家 rig 登记进调试注册表：EnemyManager.update 每帧会驱动它的骨骼/呼吸，
     所以玩家 rig **不需要 main.js 再加一行**。 */
  const parts = {
    group,
    legs,
    arms,
    headGroup,
    get body() { return ctx.body; },
    get rig() { return ctx.rig || null; },
    get skeleton() { return (ctx.body && ctx.body.skeleton) || null; },
    ctx
  };
  registerFrogRigTargets({ player: parts });
  return parts;
}

/**
 * 在身体几何上取 (x, y) 附近最靠前的表面点 + 它的法线（模型空间，未乘 PLAYER_SCALE）。
 * 工牌/绶带这类"贴在肚皮上的东西"必须用实测表面定位 + 按法线贴放 ——
 * 写死 z 会在腹底一改（阶段 2 延到 0.62）之后被吞进肚子里、只剩一条黄月牙；
 * 而按世界 -z 摆放的话，肚皮侧面法线是斜的，圆盘边缘会翘起来像一块盘子。
 */
function surfaceSample(geo, x, y, winX = 0.055, winY = 0.055) {
  if (!geo || !geo.attributes || !geo.attributes.position) return null;
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  let best = null;
  let bestZ = null;
  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    if (Math.abs(vx - x) > winX || Math.abs(vy - y) > winY) continue;
    const vz = pos.getZ(i);
    if (bestZ === null || vz < bestZ) {
      bestZ = vz;
      best = i;
    }
  }
  if (best === null) return null;
  const p = new THREE.Vector3(pos.getX(best), pos.getY(best), pos.getZ(best));
  const n = nor
    ? new THREE.Vector3(nor.getX(best), nor.getY(best), nor.getZ(best)).normalize()
    : new THREE.Vector3(0, 0, -1);
  return { pos: p, normal: n };
}

/**
 * 把身体/腿/手/眼填进已有容器。可以被调用多次（初始 + glb 就绪后升级）。
 * 只增删容器里的子节点、只换 body.geometry/material —— 不替换任何容器对象本身。
 */
function fillFrog(ctx) {
  const { fp, group, legs, arms, headGroup } = ctx;
  const P = PLAYER_PALETTE;
  const G = getGeo();
  const A = getFrogAnchors();
  const legGeo = getLegGeo();
  const handGeo = getHandGeo();
  const EYE_R = (A.eyeRadius || 0.066) * 1.18;

  /* ---- 层掩码继承（升级时非常关键） ----
     main.js 在 buildFrog 之后才 `playerFull.group.traverse(o => o.layers.set(1))`，
     把整个玩家放到 layer 1（第一人称相机看不见）。而升级是在那之后**新建**网格的，
     新网格默认 layer 0 —— 第一人称就会看到自己的眼睛糊满屏幕（实测踩过）。
     所以清空容器前先记住旧子节点的层掩码，新建的网格全部继承。 */
  const masks = new Map();
  for (const c of [group, ...legs, ...arms, ...(headGroup ? [headGroup] : [])]) {
    let m = null;
    c.traverse((o) => {
      if (m === null && o !== c) m = o.layers.mask;
    });
    masks.set(c, m);
  }
  const inherit = (container, obj) => {
    const m = masks.get(container);
    if (m === null || m === undefined) return obj;
    obj.traverse((o) => { o.layers.mask = m; });
    return obj;
  };
  void inherit;

  /* 材质每次重填都重建：画质可能刚被 setFrogQuality() 换过 */
  const matBody = makeFrogMaterial('body', {
    color: 0xffffff, vertexColors: true, roughness: 0.54, metalness: 0.03
  });
  const matSkin = makeFrogMaterial('skin', { color: P.body, roughness: 0.56, metalness: 0.03 });
  /* 腿 glb 的脚掌深色烤在顶点色里（压暗系数），所以腿材质必须开 vertexColors */
  const matLeg = makeFrogMaterial('skin', {
    color: P.body, vertexColors: true, roughness: 0.56, metalness: 0.03
  });
  const matLimb = makeFrogMaterial('limb', { color: P.limb, roughness: 0.78, metalness: 0.04 });

  /* ---------- 身体：与敌人同源几何，肚皮烘焙在顶点色里 ----------
     网格只建一次（引用要稳定），升级时只换 geometry + material。 */
  const bodyCfg = fp
    ? { color: P.body, belly: P.belly, topY: FP_TOP_Y }
    : { color: P.body, belly: P.belly };

  /* ---------- 阶段 3：rig 打开时玩家也用 SkinnedMesh（骨骼 + 呼吸 morph） ----------
     · fp（第一人称截断身体）**永久走 Lathe**：它不参与主相机渲染（layer 1 不可见）、
       不投影子（影子来自完整 body），骨骼化没有任何可见收益 —— 这是明确决策，不是遗漏。
     · 完整身体走 rig：body + 两条蒙皮腿（10 骨），腿由 rig 的 walk 相位驱动；
       main.js 对 `parts.legs[i]` 的 rotation 在 rig 模式下是空操作（不影响画面）。

     ⚠️ 重填前必须**清掉上一次的身体**（普通 Mesh 或 rig holder）。
     漏这一步会让"plain body + skinned body"两份同时渲染（qa 实测：layer1 上
     plain 1 / skinned 1、三角面 +19,896 = 2×9,948、draw call +2）。静止时形状相同看不出来，
     一旦 walk 驱动骨骼就变成双影。 */
  if (ctx.rig) {
    /* ⚠️ 先把挂在骨上的**持久**对象搬回 group，再丢容器。
       漏这一步的话 ON→OFF 切回时 headGroup（眼睛/瞳孔/眼睑/高光，8 网格 1700 顶点）
       会随 frog_rig 一起被销毁且不重建 → 非 rig 模式的玩家没有眼睛
       （qa 用 OFF→ON→OFF→ON 序列才撞到，单次 OFF 取样看不出来）。 */
    group.updateMatrixWorld(true);
    for (const a of ctx.rig.attached) {
      if (a && a.obj && a.obj.parent) {
        try {
          group.attach(a.obj);
        } catch (err) {
          console.warn('[奶蛙] 附件回挂失败：', a.name, err);
        }
      }
    }
    if (ctx.rig.holder && ctx.rig.holder.parent) ctx.rig.holder.parent.remove(ctx.rig.holder);
    ctx.rig = null;
  }
  if (ctx.body && ctx.body.parent) ctx.body.parent.remove(ctx.body);
  ctx.body = null;

  let rig = null;
  if (!fp && isFrogRigEnabled()) {
    try {
      rig = makeEnemyRig(bodyCfg);
    } catch (err) {
      console.warn('[奶蛙] 玩家 rig 创建失败，退回静态几何：', err);
      rig = null;
    }
  }

  if (rig) {
    ctx.rig = rig;
    group.add(rig.holder);
    ctx.body = rig.meshes[0];
    ctx.body.material = matBody;
    ctx.body.castShadow = true;
    ctx.body.receiveShadow = true;
    for (let i = 1; i < rig.meshes.length; i += 1) {
      const lm = rig.meshes[i];
      lm.material = matLeg;
      lm.castShadow = true;
      lm.receiveShadow = true;
    }
  } else {
    /* 没有 rig（含 fp 与 rig 关闭）：身体就是普通 Mesh，几何可换、对象身份新建一次即可 */
    ctx.body = new THREE.Mesh(getBodyGeo(bodyCfg), matBody);
    ctx.body.castShadow = !fp;
    ctx.body.receiveShadow = !fp;
    group.add(ctx.body);
  }
  ctx.matBody = matBody;

  /* ---------- 腿：短粗，踩地 ----------
     glb 腿原点=髋关节、脚底 -0.755：挂在 legRoot 原点下，rotation.x 的摆动中心正好是髋。
     没就绪时退回四段拼装（髋球 + 大腿 + 小腿 + 脚掌 + 三趾）。 */
  for (let i = 0; i < legs.length; i += 1) {
    const sx = i === 0 ? -1 : 1;
    const legRoot = legs[i];
    while (legRoot.children.length) legRoot.remove(legRoot.children[0]);
    legRoot.position.set(sx * 0.128, legGeo ? 0.755 : 0.735, 0);
    /* rig 模式下腿由骨骼 + 蒙皮提供（在 rig.holder 里），legRoot 留空：
       数组长度仍是 2、对象身份不变，main.js 的 rotation 变成空操作但不报错。 */
    if (rig) continue;

    if (legGeo) {
      const leg = new THREE.Mesh(legGeo, matLeg);
      leg.castShadow = !fp;
      leg.receiveShadow = !fp;
      legRoot.add(leg);
      continue;
    }

    const hip = new THREE.Mesh(G.foot, matSkin);
    hip.scale.setScalar(0.145);
    hip.castShadow = !fp;
    legRoot.add(hip);

    const thigh = new THREE.Mesh(G.leg, matSkin);
    thigh.scale.set(1.90, 0.92, 1.90);
    thigh.position.y = -0.170;
    thigh.castShadow = !fp;
    legRoot.add(thigh);

    const shin = new THREE.Mesh(G.leg, matSkin);
    shin.scale.set(1.48, 0.44, 1.48);
    shin.position.y = -0.455;
    shin.castShadow = !fp;
    legRoot.add(shin);

    const foot = new THREE.Mesh(G.foot, matLimb);
    foot.scale.set(0.140, 0.055, 0.185);
    foot.position.set(0, -0.660, -0.075);
    foot.rotation.y = sx * 0.18;      // 外八
    foot.castShadow = !fp;
    legRoot.add(foot);

    for (let t = -1; t <= 1; t += 1) {
      const toe = new THREE.Mesh(G.toe, matLimb);
      toe.scale.set(1.30, 0.55, 1.90);
      toe.position.set(t * 0.066, -0.672, -0.232);
      toe.rotation.y = sx * 0.18;
      legRoot.add(toe);
    }
  }

  /* ---------- 手：短粗，从两侧抱到肚子前面（参考图就是这个姿势） ----------
     手用 glb 的"掌 + 四指"原型，和敌人抱枪的手同一份几何；
     配色**保持深棕 P.limb**（参考图里手/脚就是深橄榄，不是"戴手套"）。
     姿势：掌心朝身体、手背朝镜头，再绕竖直轴偏一点 —— 正对镜头时
     掌面完全平行于屏幕会读成"两块砖"（qa-runner 提过），偏 20° 就有纵深了。 */
  for (let i = 0; i < arms.length; i += 1) {
    const sx = i === 0 ? -1 : 1;
    const armRoot = arms[i];
    /* 肩点必须落在肚皮的**外表面**上：y=1.03 处身体半径约 0.55，
       原来放在 x=±0.345（身体内部 6cm）→ 手臂胶囊从肚皮里顶出一片亮黄月牙。 */
    armRoot.position.set(sx * 0.448, 1.040, -0.322);
    while (armRoot.children.length) armRoot.remove(armRoot.children[0]);

    const arm = new THREE.Mesh(G.leg, matSkin);
    arm.scale.set(0.58, 0.52, 0.58);
    arm.rotation.set(-0.78, 0, sx * 0.60);
    arm.position.set(sx * -0.030, -0.088, -0.038);
    arm.castShadow = !fp;
    armRoot.add(arm);

    if (handGeo) {
      const hand = new THREE.Mesh(handGeo, matLimb);
      hand.scale.setScalar(0.86);
      hand.position.set(sx * 0.052, -0.190, -0.118);
      hand.rotation.set(Math.PI * 0.47, -sx * 0.20, sx * 0.34);
      hand.castShadow = !fp;
      armRoot.add(hand);
      continue;
    }

    const hand = new THREE.Mesh(G.foot, matLimb);
    hand.scale.set(0.086, 0.074, 0.060);
    hand.position.set(sx * 0.175, -0.205, -0.105);
    hand.castShadow = !fp;
    armRoot.add(hand);
    for (let f = 0; f < 3; f += 1) {
      const finger = new THREE.Mesh(G.finger, matLimb);
      finger.scale.setScalar(1.15);
      finger.position.set(sx * 0.175 + (f - 1) * 0.034, -0.232, -0.128);
      finger.rotation.x = -0.55;
      armRoot.add(finger);
    }
  }

  /* ---------- 眼睛：奶蛙的命门 ----------
     位置走 glb 锚点（眼窝/眉弓是身体上的真几何）。
     **不发光**：makeFrogMaterial('eye') 只给 clearcoat/粗糙度，不传 emissive。
     嘴不再贴盒子 —— glb 身体自带几何嘴缝（贴盒子会盖住缝）。 */
  if (headGroup) {
    while (headGroup.children.length) headGroup.remove(headGroup.children[0]);
    const eyeBallGeo = new THREE.SphereGeometry(EYE_R, 20, 16);
    const pupilGeo = new THREE.SphereGeometry(EYE_R * 0.62, 16, 12);
    const glintGeo = new THREE.SphereGeometry(0.016, 8, 6);
    const eyelidGeo = new THREE.SphereGeometry(EYE_R * 1.05, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.40);
    const matEye = makeFrogMaterial('eye', { color: P.eye, roughness: 0.24, metalness: 0.0 });
    const matPupil = makeFrogMaterial('eye', { color: P.pupil, roughness: 0.16, metalness: 0.05 });
    const matLid = makeFrogMaterial('skin', { color: P.body, roughness: 0.56, metalness: 0.02 });
    const matGlint = new THREE.MeshBasicMaterial({ color: 0xffffff });

    /* **只做右手**。左手（托护木）已经由 `weapon.js` 的 `this.leftGrip` 提供 ——
     那边是挂在枪的 rig 下的，换弹/开镜时会跟着动，位置也正确。
     以前这里又造了两只对称的手，画面上实际是"三只手"：
     一只在护木、两只在底部中央，谁也不像在握枪（用户说的"手太丑"就是这个）。
     右手位置对齐步枪 rig 的握把：rig 在 (0.215, -0.20, -0.58)，
     握把在 rig 空间约 (+0.02, -0.14, +0.05)，换算到相机空间 ≈ (0.225, -0.30, -0.545)。 */
  for (const sx of [1]) {
      const c = A[sx < 0 ? 'eyeL' : 'eyeR'] || [sx * 0.1166, 1.9337, -0.1475];
      /* 看点方向：基本朝前，只带一点外张（和敌人同一套规则，见 enemies.js） */
      const dir = new THREE.Vector3(sx * 0.18, 0, -1).normalize();

      const eye = new THREE.Mesh(eyeBallGeo, matEye);
      eye.position.set(c[0], c[1], c[2]);
      eye.castShadow = true;
      headGroup.add(eye);

      const lid = new THREE.Mesh(eyelidGeo, matLid);
      lid.position.set(c[0], c[1] + 0.002, c[2] + EYE_R * 0.04);
      headGroup.add(lid);

      const pupil = new THREE.Mesh(pupilGeo, matPupil);
      pupil.scale.set(1, 1, 0.80);
      pupil.position.set(
        c[0] + dir.x * EYE_R * 0.66,
        c[1] - 0.002,
        c[2] + dir.z * EYE_R * 0.66
      );
      headGroup.add(pupil);

      /* 高光：没有这颗小点，眼睛永远是"两块贴上去的绿玻璃" */
      const glint = new THREE.Mesh(glintGeo, matGlint);
      glint.position.set(
        c[0] + dir.x * EYE_R * 0.80 - sx * 0.018,
        c[1] + 0.032,
        c[2] + dir.z * EYE_R * 0.80
      );
      headGroup.add(glint);
    }

    /* rig 打开时把**眼组挂到 head 骨**（qa #2 白名单：eyeGroup → head）。
       attach() 保世界变换 ⇒ 静置位置不变；挂上后局部矩阵恒定 ⇒ 跨帧零漂移是构造性的。 */
    if (rig && rig.head) {
      group.updateMatrixWorld(true);
      rig.head.attach(headGroup);
      rig.attached.push({ name: 'eyeGroup', bone: rig.head, obj: headGroup });
    }
  }

  /* ---------- 装备：胸前工牌 + 绶带 + 右胯腰包（第一人称不做） ----------
     位置**每次按当前身体的实测表面算**：写死 z 的话，腹底一改（阶段 2 延到 0.62）
     工牌就被吞进肚子，只剩一条黄月牙探出来 —— qa-runner 逐子节点隐藏 + 像素黄度
     定位到的"穿模"就是它，跟手臂无关。
     装备每次重填都重建（纯装饰，没人持有它的引用），旧件按 userData 标记摘掉。 */
  for (const c of [...group.children]) {
    if (c.userData && c.userData.frogGear) group.remove(c);
  }
  if (!fp && ctx.body) {
    const bodyGeo2 = ctx.body.geometry;
    const bx = -0.175;
    const by = 1.02;
    const sBadge = surfaceSample(bodyGeo2, bx, by);
    const sChest = surfaceSample(bodyGeo2, bx, 1.30, 0.075, 0.075);
    if (sBadge) {
      const up = new THREE.Vector3(0, 1, 0);
      const badgeMat = new THREE.MeshStandardMaterial({
        color: P.badge, roughness: 0.32, metalness: 0.4,
        emissive: P.badge, emissiveIntensity: 0.16
      });
      /* 圆盘轴向（圆柱的 +Y）= 当地表面法线 → 整块贴着肚子，边缘不翘 */
      const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.098, 0.098, 0.022, 22), badgeMat);
      badge.quaternion.setFromUnitVectors(up, sBadge.normal);
      badge.position.copy(sBadge.pos).addScaledVector(sBadge.normal, 0.014);
      badge.userData.frogGear = true;
      group.add(badge);

      /* 绶带：从工牌往上挂到胸口，同样按胸口那点的法线贴放。
         起点要**沿法线往身体侧退 12mm**（工牌中心离面 14mm、牌厚 22mm →
         退到离面 2mm，正好落在牌背面之后），否则圆柱的下端面会从牌面中心探出，
         特写下就是牌心一个暗点（qa-runner 8× 特写里看到的那个）。 */
      const top = sChest || sBadge;
      const from = sBadge.pos.clone().addScaledVector(sBadge.normal, 0.002);
      const to = top.pos.clone().addScaledVector(top.normal, 0.012);
      const span = to.clone().sub(from);
      const len = Math.max(0.08, span.length());
      const lanyard = new THREE.Mesh(
        new THREE.CylinderGeometry(0.014, 0.014, len, 8),
        matStandard(P.strap, 0.6, 0.1)
      );
      lanyard.position.copy(from).addScaledVector(span, 0.5);
      lanyard.quaternion.setFromUnitVectors(up, span.normalize());
      lanyard.userData.frogGear = true;
      group.add(lanyard);

      /* rig 打开时工牌 + 绶带挂 chest 骨：qa 的 #12（工牌随骨贴合）因此是构造性的 ——
         局部矩阵恒定，摆任何姿态都不会漂。 */
      if (rig && rig.chest) {
        group.updateMatrixWorld(true);
        rig.chest.attach(badge);
        rig.attached.push({ name: 'badge', bone: rig.chest, obj: badge });
        rig.chest.attach(lanyard);
        rig.attached.push({ name: 'lanyard', bone: rig.chest, obj: lanyard });
      }
    }

    const pouch = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.15, 0.12), matStandard(P.pouch, 0.7, 0.05));
    pouch.position.set(0.44, 0.72, 0.06);
    pouch.castShadow = true;
    pouch.userData.frogGear = true;
    group.add(pouch);
    /* 腰包挂 root 骨（挂在胯上，蹲下时跟着走） */
    if (rig && rig.root) {
      group.updateMatrixWorld(true);
      rig.root.attach(pouch);
      rig.attached.push({ name: 'pouch', bone: rig.root, obj: pouch });
    }
  }

  /* 升级时新建的所有网格统一继承容器原来的层掩码（见上面 masks 的说明）。
     首次构建时容器是空的 → masks 里是 null → 这里什么都不做，
     由 main.js 在 buildFrog 之后的 traverse 统一设层。 */
  for (const c of [group, ...legs, ...arms, ...(headGroup ? [headGroup] : [])]) {
    const m = masks.get(c);
    if (m === null || m === undefined) continue;
    c.traverse((o) => {
      if (o !== c) o.layers.mask = m;
    });
  }
}

/**
 * 第一人称手持臂：只给相机看的一对手（奶蛙的短手）。
 * 挂在 camera 下，所以它跟 pitch 走；身体（groupFp）不跟 pitch。
 * 容器与 sleeves 里的 mesh 引用保持稳定，glb 到手后只换 geometry + 变换。
 */
export function buildFpHands() {
  const P = PLAYER_PALETTE;
  const g = new THREE.Group();

  /* ============================================================
     第一人称手：从「奶油卷」改成「戴战术手套的手」（2026-11-10，用户要求学 COD）
     ------------------------------------------------------------
     原来的问题（用户原话"手部建模太丑"）：
       1. 前臂直接拿**腿**的几何（G.leg）当手臂 —— 关节位置和粗细都不对，
          看起来是两根粗短的黄管子；
       2. 整只手 = 身体色（奶油黄），没有任何材质区分；
       3. 手只是"悬"在那里，没有"握着枪"的读法；
       4. 没有袖子/袖口/护腕这些层次。
     COD 的第一人称手之所以耐看，靠的是这几层：**手套织物 → 袖口金属件 →
     露出的一点皮肤 → 握住枪的五指轮廓**。这里按这个层次重建。

     注意：sleeves 里仍然保持 {arm, hand, side} 结构 —— main.js 的换弹摆动
     依赖它，不能改形状。
     ============================================================ */
  const matGlove = new THREE.MeshStandardMaterial({ color: 0x2b3038, roughness: 0.88, metalness: 0.05 });
  const matCuff = new THREE.MeshStandardMaterial({ color: 0x14181d, roughness: 0.58, metalness: 0.42 });
  const matSkin = makeFrogMaterial('skin', { color: P.body, roughness: 0.56, metalness: 0.03 });

  const handGeo = getHandGeo();
  const sleeves = [];

  /* 前臂：圆锥台（靠近相机粗、往手腕收细），不再借用"腿"的几何 */
  /* 半径 0.030/0.048、长 0.22、中心 z=-0.400：第一版写成 0.047/0.072 × 0.34 且 z=-0.33，
     在 0.33 m 处直径 0.14 m 的圆柱占掉近 1/4 视野 —— 截图里就是两个大白球。 */
  const armGeo = new THREE.CylinderGeometry(0.030, 0.048, 0.22, 14, 1);
  armGeo.rotateX(Math.PI / 2);
  /* 袖口：一圈深色护腕 + 一个细金属环，给"袖子和手之间"一个交代 */
  const cuffGeo = new THREE.CylinderGeometry(0.058, 0.062, 0.055, 14, 1);
  cuffGeo.rotateX(Math.PI / 2);
  const ringGeo = new THREE.TorusGeometry(0.061, 0.008, 8, 18);

  const fpHandPose = (hand, sx) => {
    /* 0.62 → 0.82：原来手在 0.55 m 处只有 4 cm 宽，屏幕上不到 40 像素，
       戴了手套也看不出是手。COD 的第一人称手明显偏大（夸张的可见性）。 */
    hand.scale.setScalar(0.82);
    hand.position.set(0.200, -0.248, -0.505);
    /* 手腕内旋，让手背朝外、掌心朝枪 —— 原来是平放，看起来像"贴在屏幕上" */
    hand.rotation.set(-0.14, -sx * 0.16, sx * 0.30);
  };

  /* **只做右手**。左手（托护木）已经由 `weapon.js` 的 `this.leftGrip` 提供 ——
     那边是挂在枪的 rig 下的，换弹/开镜时会跟着动，位置也正确。
     以前这里又造了两只对称的手，画面上实际是"三只手"：
     一只在护木、两只在底部中央，谁也不像在握枪（用户说的"手太丑"就是这个）。
     右手位置对齐步枪 rig 的握把：rig 在 (0.215, -0.20, -0.58)，
     握把在 rig 空间约 (+0.02, -0.14, +0.05)，换算到相机空间 ≈ (0.225, -0.30, -0.545)。 */
  for (const sx of [1]) {
    const arm = new THREE.Mesh(armGeo, matSkin);
    arm.position.set(0.196, -0.286, -0.420);
    arm.rotation.set(0.05, sx * 0.14, 0);
    g.add(arm);

    const cuff = new THREE.Mesh(cuffGeo, matCuff);
    cuff.position.set(0.198, -0.262, -0.472);
    g.add(cuff);
    const ring = new THREE.Mesh(ringGeo, matCuff);
    ring.position.set(0.199, -0.258, -0.500);
    g.add(ring);

    if (handGeo) {
      const hand = new THREE.Mesh(handGeo, matGlove);
      fpHandPose(hand, sx);
      g.add(hand);
      sleeves.push({ arm, hand, side: sx });
      continue;
    }

    /* 回退：手掌 + 四指（每根独立，能摆出握持弧度） */
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.040, 0.080), matGlove);
    palm.position.set(0.200, -0.248, -0.505);
    palm.rotation.set(-0.14, -sx * 0.16, sx * 0.30);
    g.add(palm);
    const fingerGeo = new THREE.CapsuleGeometry(0.0105, 0.036, 3, 6);
    for (let f = 0; f < 4; f += 1) {
      const finger = new THREE.Mesh(fingerGeo, matGlove);
      finger.userData.fpFinger = true;
      finger.position.set(0.200 + (f - 1.5) * 0.018, -0.264, -0.545);
      /* 四指依次收拢：食指最平、小指最弯 —— 握把的弧度 */
      finger.rotation.set(-1.05 - f * 0.10, 0, sx * 0.06);
      g.add(finger);
    }
    sleeves.push({ arm, hand: palm, side: sx });
  }

  /* glb 到手时把回退的手原地换掉（mesh 引用不变，main.js 的摆动逻辑不断） */
  if (!handGeo) {
    onFrogModelReady(() => {
      try {
        const hg = getHandGeo();
        if (!hg) return;
        for (const s of sleeves) {
          s.hand.geometry = hg;
          s.hand.material = matGlove;
          if (s.hand.geometry) fpHandPose(s.hand, s.side);
        }
        for (const child of [...g.children]) {
          if (child.userData.fpFinger) g.remove(child);
        }
      } catch (err) {
        console.warn('[奶蛙] 第一人称手升级失败：', err);
      }
    });
  }

  return { group: g, sleeves };
}
