/* 入口：装配渲染器 / 世界 / 玩家 / 武器 / HUD / 设置面板。*/
import * as THREE from 'three';
import {
  FEEL, IS_TOUCH, SETTINGS, applySettings, saveSettings, resetSettings,
  BIND_LABELS, prettyKey, DEFAULT_BINDS,
  LAYOUT_IDS, LAYOUT_LABELS, DEFAULT_LAYOUT, applyLayout, resetLayout, resetOneLayout
} from './config.js';
import {
  initInput, input, requestLock, releaseLock, consumeLook,
  getMoveAxis, isSprinting, consumeCrouch, clearHeld
} from './input.js';
import * as audio from './audio.js';
import { buildWorld, ZONE_MAP } from './world.js';
import { Player } from './player.js';
import { Weapon } from './weapon.js';
import { Hud } from './hud.js';
import {
  EnemyManager, preloadFrogModel, getBodyGeo, setFrogQuality,
  setNavWorldSize, navInfo, warmNav,
  frogModelInfo, frogModelReady, setFrogAutoPreload, getFrogQuality,
  /* ENEMY_TYPES 只读：战区落点要按各兵种的 idealRange 挑站位。
     从这里读而不是把 10.5 / 14.0 抄一份过来，是为了别人再调手感时
     落点会自动跟着走，不会出现"参数改了、落点还按旧值挑"的漂移。 */
  ENEMY_TYPES
} from './enemies.js';
import { buildFrog, buildFpHands, PLAYER_SCALE, PLAYER_PALETTE } from './playerModel.js';
/* 后处理（COD 质感的最后一层）：bloom 让高光"溢出"，是"金属在灯下发亮"的关键。
   项目原来没有 postprocessing 管线，这里从 three r187 的 examples 拷了 7 个文件进 lib/。
   **只在 high 档启用** —— 全屏 pass 在手机上很贵（low 档连阴影都关了）。 */
import { EffectComposer } from '../lib/postprocessing/EffectComposer.js';
import { RenderPass } from '../lib/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../lib/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../lib/postprocessing/OutputPass.js';
import { GradePass } from '../lib/postprocessing/GradePass.js';

const canvas = document.getElementById('game');

/* ---------- 渲染器 ---------- */
const renderer = new THREE.WebGLRenderer({
  canvas, antialias: true, powerPreference: 'high-performance'
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, IS_TOUCH ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);

let postOn = false;   /* 真正的 composer 在 camera 建好之后才初始化（scene/camera 都在后面） */
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;   // Codex 视觉评审建议 0.90–1.00（原 1.05 过曝）
renderer.shadowMap.enabled = true;
/* 手机用 PCF 而不是 PCFSoft：软阴影每像素多采几次，是中低端机最容易掉帧的一项。
   注意 r187 已移除 PCFSoftShadowMap（引擎会强制降级并 warn），高画质也走 PCF。 */
renderer.shadowMap.type = THREE.PCFShadowMap;

/* ---------- 世界 ---------- */
const world = buildWorld();
const scene = world.scene;
/* A* 导航网格是**按世界尺寸**建的，所以尺寸必须与 world.bounds 同源：
   网格不跟着地图走，放大后新区域 navIndex() 一律返回 -1 → navPath() 返回 null →
   敌人退回"朝玩家直走 + 撞墙偏转"，不报错、不抛异常，只是它再也走不到你面前。
   （enemies.js 顶部注释记的那个死锁：重型兵蹭墙 30 秒 → waveAlive 永不归零。）
   必须在任何敌人诞生之前调用，所以放在 buildWorld() 紧跟的位置。 */
setNavWorldSize(world.bounds.w, world.bounds.d);

/* ---------- 画质档位 ----------
   auto：触屏走低、桌面走高。
   低档做的三件事都是手机上最吃 GPU 的：
     1) 像素比压到 1.0（视网膜屏 3 倍像素等于 9 倍着色量）
     2) 阴影从 PCFSoft/PCF 降到 Basic，贴图 2048/1024 → 512
     3) 不再每帧重设 —— 改完立刻 setSize 让 canvas 真的变小 */
function effectiveQuality() {
  const q = SETTINGS.quality || 'auto';
  return q === 'auto' ? (IS_TOUCH ? 'low' : 'high') : q;
}

function applyQuality() {
  const low = effectiveQuality() === 'low';
  /* **low 档真的关阴影**（2026-11-10，diag60 的实测暴露的问题）：
     之前 low 只是把类型降到 BasicShadowMap、贴图降到 512 —— 但阴影 pass 本身
     还在，会把所有 castShadow 的物体再渲一遍。diag60 测得三档的 draw calls
     和三角面**完全一样**（211 / 169,604），说明"low 档"根本没降载。
     关掉之后省的不只是阴影贴图带宽，是整个第二遍几何提交。
     代价：物体少了落地阴影（顶点 AO 还能补一部分接触暗部）。 */
  renderer.shadowMap.enabled = !low;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, low ? 1.0 : (IS_TOUCH ? 1.5 : 2)));
  /* r187 已经把 PCFSoftShadowMap 移除（lib/three.module.js:8944 会强制降级并 warn），
     所以高画质也用 PCFShadowMap，靠 2048 贴图拉清晰度，别再引用那个死常量。
     r187 自己会在类型变化时遍历场景把材质标脏并重建 shadow map（8975-8997 / 9048-9061），
     所以这里不需要再手动 traverse —— 之前那版是重复劳动，还引入了 prevType 未定义。 */
  renderer.shadowMap.type = low ? THREE.BasicShadowMap : THREE.PCFShadowMap;
  const light = world.keyLight;
  if (light) {
    const size = low ? 512 : (IS_TOUCH ? 1024 : 2048);
    if (light.shadow.mapSize.x !== size) {
      light.shadow.mapSize.set(size, size);
      /* 换了 mapSize 必须把旧的深度图丢掉，否则 three 不会重建 */
      if (light.shadow.map) {
        light.shadow.map.dispose();
        light.shadow.map = null;
      }
    }
  }
  /* low 档砍点光（Codex：手机上最划算的一刀）。保留 3 盏（中央暖橙 + 东西各 1），
     关掉 3 盏（西翼南段 / 东翼码头 / 北高台）—— 那三处本来就有灯罩自发光撑着，
     而且玩家在 low 档的设备上更难看清远处，少几盏灯不会更差。
     为什么不是"只留一盏跟随光"：跟随光要每帧改 position，会引入一帧延迟的光斑抖动，
     而我们没有 A/B 真机数据证明 1 盏比 3 盏好，所以先取保守的 3 盏。 */
  /* **对称保留**：0=中央暖橙 / 1=西翼北 / 3=东翼冷库；关掉 2=西翼南 / 4=东翼码头 / 5=北高台。
     第一版写成 `i < 3`（前 3 盏），结果保留的是"中央 + 西翼两盏"、东翼全灭 ——
     左右亮度失衡比少几盏灯更难忍（玩家会以为东翼是"没做完"的区域）。 */
  /* bloom 只在 high 档：全屏 pass 的开销和"多几盏灯"完全不是一个量级。
     手机也允许开 —— 但只在用户**手动选 high** 时（auto 在触屏上等于 low）。
     也就是说默认手机上不会跑 bloom，想要画质的用户自己能开。

     2026-11-10 起：**composer 恒开**（postOn 永远 true），low 档只跳过 bloom。
     理由：调色 pass（GradePass）是一个全屏 quad，成本远低于 bloom，
     但它带来的是"有没有质感"的差别 —— 手机上的人也是玩家，不该被排除在外。
     bloom 用 `enabled` 开关（Pass 基类支持），composer 会自动跳过它。 */
  postOn = true;
  bloomPass.enabled = !low;
  if (bloomPass.enabled && typeof bloomPass.setSize === 'function') {
    bloomPass.setSize(window.innerWidth, window.innerHeight);
  }
  const KEEP_IN_LOW = [0, 1, 3];
  const pls = world.pointLights || [];
  pls.forEach((l, i) => { l.visible = low ? KEEP_IN_LOW.indexOf(i) >= 0 : true; });
  /* 背光/轮廓光（三点光照里的 rim）：手机上优先保帧率，low 档关掉 ——
     它不投影，所以关掉只省"每个像素一次方向光计算"，画面会稍微平一点 */
  if (world.rimLight) world.rimLight.visible = !low;
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  /* 奶蛙材质档位跟着画质走：high 用 MeshPhysicalMaterial（clearcoat + sheen 的糖霜感），
     low 退回 MeshStandardMaterial（参数与阶段 1 完全一致，手机行为不变）。
     注意：换材质只影响**之后新生成**的敌人（换材质会触发一次着色器重编译，几十 ms），
     运行中不换，等下一次 spawn 自然收敛。 */
  try { setFrogQuality(!low); } catch (err) { console.warn('setFrogQuality failed', err); }
}

/* FOV 自适应：按目标纵向 36° 反推横向，16:9 → 60°，19.5:9 → 70° */
function adaptiveFov(aspect) {
  const targetV = 36 * Math.PI / 180;
  const h = 2 * Math.atan(Math.tan(targetV / 2) * aspect);
  return Math.max(60, Math.min(110, h * 180 / Math.PI));
}
/* 只在「用户从没设置过」时才用自适应值，否则会覆盖玩家自己调的 FOV */
if (SETTINGS.fov == null || SETTINGS.fov === 0) {
  /* 触屏默认取最低 60：自适应把 19.5:9 的手机算成 70°，
     视野一宽，10m 外的敌人只剩几个像素，而触屏没有鼠标做精细跟枪。
     手机玩家要的是"看得清"，不是"看得广"。 */
  SETTINGS.fov = IS_TOUCH ? 50 : Math.round(adaptiveFov(window.innerWidth / window.innerHeight));
  saveSettings();
}
/* 无论存档里是什么，都要把值同步到实际渲染参数上 */
/* 迁移（只跑一次）：旧版触屏默认值是 60，而它已经写进存档了 —— 光改上面那个默认值不生效。
   用户 2026-11-10 实测反馈"手机端进去的默认 fov 不是最小"，所以把"60 且没迁移过"的触屏存档
   压到滑块下限 50。标记只触发一次：用户之后自己往上调的值不会被反复覆盖。 */
if (IS_TOUCH && SETTINGS.fov === 60 && SETTINGS.fovTouchMin !== true) {
  SETTINGS.fov = 50;
  SETTINGS.fovTouchMin = true;
  saveSettings();
}
FEEL.fovHip = SETTINGS.fov;
/* ADS 的 FOV 必须**相对腰射**算，不能写死 52（用户 2026-11-10 报"开镜后镜头质量不高"）。
   写死时的真 bug：手机腰射 FOV 是 50，开镜变成 52 —— **开镜反而更广**，
   枪在屏幕上被推远、瞄具对不齐准星，读起来就是"镜头质量差"。
   0.66 是桌面 78→51.5 的比值（原参数 78/52），换到手机 50→33，真正的"贴脸"。 */
FEEL.fovAds = Math.max(30, Math.round(SETTINGS.fov * 0.66));

const camera = new THREE.PerspectiveCamera(
  FEEL.fovHip, window.innerWidth / window.innerHeight, 0.05, 260
);
scene.add(camera);

/* ---------- 后处理管线（只在 high 档跑） ----------
   必须放在 camera 之后：EffectComposer/RenderPass 都要 scene 和 camera 实例。
   strength 0.55：再高就"全屏发光"，丢掉金属和塑料的区分
   radius   0.42：中等扩散，太大像雾
   threshold 0.80：**只有很亮的东西才发光**（第一版 0.72 让天花板边缘也发光，出现一条亮线）（灯罩/警示线/枪口火焰）。
                  阈值调低会让整个画面糊一层光 —— COD 的质感恰恰是"暗部干净、亮部才有光"。 */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  /* 2026-11-10 收紧：主渲染点修好之后 bloom 第一次真的跑起来，原参数（0.50/0.38/0.80）
     立刻把中央吊灯糊成一团白。参考渲染大赛作品的观感 —— 光晕是"溢出一点点"，
     不是"整块发光"：strength 砍到 0.34、radius 收到 0.30、**threshold 提到 1.08**。
     threshold 为什么不是 0.92：奶蛙是浅色 + 被六盏点光照到接近 1.0 的线性亮度，
     0.92 会把整个敌人泡进光晕里（实测第一版敌人变成白球、轮廓全丢）。
     1.6 的依据是世界里的发光材质本身：matAmber emissiveIntensity 2.0、matNeon 2.4、
     matCool 1.6（world.js:549-557）。阈值卡在 1.6 正好只留下这几类"真光源"，
     把被照亮的普通表面（含敌人）全部排除。 */
  new THREE.Vector2(window.innerWidth, window.innerHeight), 0.42, 0.30, 1.6
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());
/* ---------- 色彩分级（2026-11-10，"继续打磨画面"的第二刀） ----------
   放在 OutputPass **之后**：此时已是 sRGB 显示空间，参数与 PS 曲线一一对应。
   composer 每帧会把"最后一个启用的 pass"设为 renderToScreen，所以放最后是安全的。
   low 档也跑它（见 applyQuality 里 postOn / bloomPass.enabled 的注释）。 */
const gradePass = new GradePass();
composer.addPass(gradePass);
/* ⚠️ compser 一开，`renderer.info` 就不再有意义：它每调用一次 renderer.render 就 reset 一次，
   composer 一帧里要 render 好几次（场景 → bloom 的各层 → 输出 → 调色），
   于是 info 永远只反映**最后一个全屏 quad**（实测 calls=1 / triangles=1），
   所有靠它做基线的诊断（diag56 / diag60 / diag64 的 A/B）全部失真。
   修法：关掉自动 reset，每帧在渲染前手动 reset 一次 —— 这样 info 统计的是**整帧所有 pass 之和**，
   比原来的"单次场景渲染"更贴近真实 GPU 提交量。 */
renderer.info.autoReset = false;
applyQuality();   /* composer 就绪后重算一次，让 postOn 生效 */

/* 后台预加载奶蛙高模（250KB，本地几十毫秒）。加载完成后新刷出的敌人自动用高模；
   失败只会 console.warn 一次并永久回退到代码里的 Lathe，不阻塞、不抛异常。

   注意：playerFull 是**同步**建的，此刻高模还没 ready，所以它拿到的是 Lathe 几何。
   下面这个 then 负责在就绪后把玩家身体（和影子替身）换成高模 —— 否则整局里
   "自己"一直是低模，而敌人都是高模（qa-runner 用几何普查抓到的）。 */
preloadFrogModel().then((ok) => {
  if (!ok) return;
  try {
    const geo = getBodyGeo({ color: PLAYER_PALETTE.body, belly: PLAYER_PALETTE.belly });
    if (playerFull.body && playerFull.body.geometry !== geo) {
      playerFull.body.geometry = geo;
    }
    const proxy = shadowProxy.children[0];
    if (proxy && proxy.geometry !== geo) proxy.geometry = geo;
  } catch (err) {
    console.warn('player model swap failed, keep Lathe', err);
  }
}).catch(() => {});

const player = new Player(camera, world.colliders, world.bounds, world.floors);
const hud = new Hud();

/* ============================================================
   玩家角色：奶站守夜蛙 —— 按用户决定，第一人称**不显示自己的身体**
     groupFull：完整奶蛙（含五官），layers.set(1) → 相机看不见它，
                但 castShadow 照常生效，所以地上的人影是一整只奶蛙的影子。
                第三人称调试 / 结算画面时才打开 layer 1。
     fpHands  ：挂在相机下的一对短手，这是第一人称唯一能看到的"自己"。
   好处：没有任何"从内部看穿自己"的面（穿模的根源），也不占视野。
   ============================================================ */
const playerFull = buildFrog();
playerFull.group.scale.setScalar(PLAYER_SCALE);
playerFull.group.traverse((o) => { if (o.isMesh) o.castShadow = true; });
playerFull.group.traverse((o) => o.layers.set(1));
scene.add(playerFull.group);

/* 影子替身：three 的阴影通道也会做 camera.layers 测试，
   所以 layer 1 的身体根本不会投影 —— 第一人称下会完全没有自己的影子。
   这个替身放在 layer 0、材质 colorWrite=false + depthWrite=false：
   主画面里看不见、也不写深度，但阴影通道照常把它渲染进 shadowMap。 */
const shadowProxy = new THREE.Group();
{
  const proxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const proxyBody = new THREE.Mesh(playerFull.body.geometry, proxyMat);
  proxyBody.castShadow = true;
  shadowProxy.add(proxyBody);
}
scene.add(shadowProxy);

const fpHands = buildFpHands();
camera.add(fpHands.group);

let bodyBob = 0;
let thirdCam = null;   // 调试用第三人称机位

function syncPlayerBody(dtMs) {
  const crouch = player.crouchAmount;
  const feetY = player.pos.y - player.eyeHeight;
  const sp = Math.hypot(player.vel.x, player.vel.z);
  bodyBob += (dtMs / 1000) * sp * 2.6;
  const moveAmt = Math.min(1, sp / 4.2) * (player.isSliding ? 0 : 1);
  const bob = Math.sin(bodyBob) * 0.012 * moveAmt;
  const lean = moveAmt * 0.05 - (player.isSliding ? 0.10 : 0);

  playerFull.group.position.set(player.pos.x, feetY + bob, player.pos.z);
  playerFull.group.rotation.set(lean, player.yaw, 0);
  /* 蹲下时压扁而不是整体缩小：横向略胖，纵向收到眼高比例 */
  playerFull.group.scale.set(
    PLAYER_SCALE * (1 + crouch * 0.14),
    PLAYER_SCALE * (1 - crouch * 0.34),
    PLAYER_SCALE * (1 + crouch * 0.14)
  );

  /* 腿臂摆动：影子会跟着动，玩家低头就能从地上的影子看出自己在跑 */
  const stride = Math.sin(bodyBob) * 0.50 * moveAmt;
  const set = playerFull;
  if (set.legs && set.legs.length === 2) {
    set.legs[0].rotation.x = stride;
    set.legs[1].rotation.x = -stride;
  }
  if (set.arms && set.arms.length === 2) {
    set.arms[0].rotation.x = -stride * 0.45;
    set.arms[1].rotation.x = stride * 0.45;
  }

  /* 手持臂：挂在相机上，跟 pitch 走；换弹时下压一点 */
  const dip = weapon.reloading ? 0.05 : 0;
  fpHands.group.position.set(0, -dip, dip * 0.4);
  fpHands.group.visible = !thirdCam && !panel.classList.contains('on');

  /* 影子替身跟着同一个变换走 */
  shadowProxy.position.copy(playerFull.group.position);
  shadowProxy.rotation.copy(playerFull.group.rotation);
  shadowProxy.scale.copy(playerFull.group.scale);
}

/* 命中回调抽出来，两把枪共用 */
/* 命中顿帧（hitstop）：CoD / Apex 的"打中了"手感有很大一部分来自这一下时间缩放。
   只缩物理推进的 dt（角色和敌人都顿一下），相机与 HUD 不动 —— 把相机也冻住会像掉帧。

   三条来自实战的约束（见 COMPETITIVE.md 里那篇 Godot HitStop 的六条规则）：
     1) 冷却 120ms：650rpm 下每 92ms 一发，不冷却就会"每发都顿"，
        45ms/92ms ≈ 一半时间在慢放，观感直接从"有打击感"变成"卡"。
     2) 单次上限 200ms：任何来源都不能让世界停住半秒以上。
     3) 叠加取值而不是累加（Math.max），否则连击会越顿越久。 */
let hitstopUntil = 0;
let lastHitstopAt = -1e9;
function hitStop(ms) {
  const now = performance.now();
  if (now - lastHitstopAt < 120) return;
  lastHitstopAt = now;
  hitstopUntil = Math.min(now + 200, Math.max(hitstopUntil, now + ms));
}
function clearHitstop() {
  hitstopUntil = 0;
  lastHitstopAt = -1e9;
}

const onWeaponHit = (part, killed) => {
  /* 击杀 90ms、普通命中 45ms，缩放系数 0.15（约等于慢 6.7 倍） */
  hitStop(killed ? 90 : 45);
  hud.showHit(killed);
  hud.flashVignette(killed ? 0.42 : 0.16);
  if (killed) {
    audio.kill(part === 'head');
    hud.toast(part === 'head' ? '爆头击杀' : '击杀', 700);
  } else {
    audio.hit(part === 'head');
  }
};

/* 双武器槽：1 = K-7 卡宾枪，2 = P-9 手枪。
   手枪弹匣小、射速慢、单发更疼，用来补"打空来不及换弹"的那几秒。 */
const weaponRifle = new Weapon(camera, scene, world.targets, onWeaponHit, () => {}, {
  name: 'K-7 卡宾枪', model: 'rifle'
});
const weaponPistol = new Weapon(camera, scene, world.targets, onWeaponHit, () => {}, {
  name: 'P-9 手枪', model: 'pistol',
  magSize: 12, reserveAmmo: 48, rpm: 360, damage: 34,
  reloadMs: 1500, reloadMsEmpty: 1700, rangeMax: 26
});
let weapon = weaponRifle;
weaponPistol.rig.visible = false;
weaponPistol.bindPlayer(player);
weapon.bindPlayer(player);

/* 换枪：收旧枪 → 抬新枪。0.3s 内不能开火/开镜，打断正在进行的换弹。 */
function switchWeapon(next) {
  if (!next || next === weapon) return;
  const prev = weapon;
  prev.reloading = false;
  prev.reloadSettled = false;
  prev.rig.visible = false;
  next.reloading = false;
  next.reloadSettled = false;
  next.rig.visible = true;
  next.swapDip = 1;
  weapon = next;
  audio.uiClick();
  hud.toast(next.name, 900);
  const lbl = document.querySelector('#ammo .lbl');
  if (lbl) lbl.textContent = next.name;
  /* 触屏切枪按钮上的小字跟着走：不然玩家永远不知道现在手里是哪把 */
  const swapName = document.getElementById('btnSwapName');
  if (swapName) swapName.textContent = (next === weaponPistol ? 'P-9' : 'K-7');
}
window.addEventListener('keydown', (e) => {
  if (e.repeat || panel.classList.contains('on') || layoutEditing) return;
  if (e.code === 'Digit1') switchWeapon(weaponRifle);
  if (e.code === 'Digit2') switchWeapon(weaponPistol);
});

/* ============================================================
   移动端辅助瞄准（只对触屏生效，桌面端一行都不碰）
   ------------------------------------------------------------------
   和平精英/CODM 那套的核心：触屏玩家没有精细跟枪能力，
   必须给"慢慢吸附"而不是"瞬吸"——瞬吸会像自瞄挂，慢吸才是辅助。
   只在开火/开镜时生效，锥角 3°（开镜 2°），转速 8°/s（开镜 ×1.6）。
   ============================================================ */
/* 锥角随距离收窄（smoothstep，参数取自 Codex 的三方会议结论）：
   4 m 内给满锥，24 m 外收到下限。近距大锥=宽容，远距小锥=保留技巧。
   下限 1.2°/0.6° 是硬地板 —— 再低手机拇指微抖就会让远目标频繁脱锁。 */
const AIM_CONE_NEAR_HIP = 3.0;
const AIM_CONE_FAR_HIP = 1.2;
const AIM_CONE_NEAR_ADS = 2.0;
const AIM_CONE_FAR_ADS = 0.6;
function coneRadAt(dist, ads) {
  const u = Math.min(1, Math.max(0, (dist - 4) / 20));
  const s = u * u * (3 - 2 * u);
  const near = ads ? AIM_CONE_NEAR_ADS : AIM_CONE_NEAR_HIP;
  const far = ads ? AIM_CONE_FAR_ADS : AIM_CONE_FAR_HIP;
  return (near - (near - far) * s) * Math.PI / 180;
}

const AIM_ASSIST = {
  rateHip: 8.0 * Math.PI / 180,     // rad/s，中距基准
  rateAds: 12.8 * Math.PI / 180,
  /* 距离分档（研究来源：Minke《吸附类/阻尼类辅助瞄准的平滑性优化》——
     吸附类必须配「生效区域 / 各距离吸附速度 / 速度曲线 / 逃逸判定」四件事，
     旧版本只有单一锥角 + 单一转速）。
     近档加强：触屏玩家最难做精细跟枪；远档减弱：保留技巧空间，
     不能把高手的 TTK 一起拉短（那是抹平差距）。 */
  nearDist: 6.0,
  farDist: 14.0,
  nearMul: 1.6,
  farMul: 0.55,
  /* 俯仰吸附：近距给水平的 60%，远距 45%（Codex 的结论：固定 50% 在跳跃敌人身上
     垂直锁死过强，但远距又需要更弱）。抬枪过冲比横移过冲更难受。 */
  pitchNear: 0.60,
  pitchFar: 0.45,
  /* 逃逸判定：玩家本帧主动滑动越大，吸附越让位给手指。
     不做方向判断（符号容易和 player.look 的坐标约定写反），
     只按输入量削弱 —— 行为上等价于"你一动手它就让"，且不会误判。 */
  escapeAt: 4.0,   // px：一帧内滑动超过这个量就算"在主动瞄"
  escapeMul: 0.85, // 最多削弱 85%，留 15% 保证不"顿住"
  /* 换目标的迟滞：锁上之后，新目标的角度要显著更小才切过去，
     否则两个挨得近的敌人会让准星来回跳（触屏上尤其明显）。 */
  switchRatio: 0.70
};
/* 迟滞状态：当前锁定的敌人 id 与它相对准星的角度 */
let aimLockId = -1;
let aimLockDyaw = Infinity;

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function applyAimAssist(dtMs, lookDX = 0, lookDY = 0) {
  if (!IS_TOUCH || matchState !== 'fight') return;
  if (!(input.firing || input.ads)) { aimLockId = -1; aimLockDyaw = Infinity; return; }
  const rateBase = input.ads ? AIM_ASSIST.rateAds : AIM_ASSIST.rateHip;
  /* 只按「水平偏角」判锥。用"相机前向 · 朝向敌人"的点积是不行的：
     敌人站在地面（中心 y≈1.05）而相机在 1.68m，8m 距离上光高度差就有 4.5°，
     固定 3° 的锥永远框不住近距离敌人 —— 实测准星明明对着人却完全不吸附。
     现在锥角按每个敌人自己的距离算（coneRadAt），近大远小。 */
  let best = null;
  let bestDyaw = Infinity;
  let bestDist = 0;
  let lockedDyaw = Infinity;
  for (const e of enemyMgr.list) {
    if (e.state === 'dead') continue;
    const dx = e.pos.x - player.pos.x;
    const dz = e.pos.z - player.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 45 || dist < 0.5) continue;
    const eyaw = Math.atan2(-dx, -dz);
    const dyaw = Math.abs(normalizeAngle(eyaw - player.yaw));
    if (dyaw > coneRadAt(dist, input.ads)) continue;
    if (e.id === aimLockId) lockedDyaw = dyaw;
    if (dyaw < bestDyaw) { bestDyaw = dyaw; best = e; bestDist = dist; }
  }
  if (!best) { aimLockId = -1; aimLockDyaw = Infinity; return; }

  /* ---- 换目标迟滞 ----
     旧锁还活着、且新目标的角度没比旧的小 30% 以上 → 继续锁旧目标。
     没有这一段时，两个挨得近的敌人会让准星在它们之间来回跳。 */
  if (lockedDyaw < Infinity && best.id !== aimLockId && bestDyaw > lockedDyaw * AIM_ASSIST.switchRatio) {
    const prev = enemyMgr.list.find((x) => x.id === aimLockId);
    if (prev && prev.state !== 'dead') {
      best = prev;
      bestDyaw = lockedDyaw;
      bestDist = Math.hypot(prev.pos.x - player.pos.x, prev.pos.z - player.pos.z);
    }
  }
  aimLockId = best.id;
  aimLockDyaw = bestDyaw;

  const dx = best.pos.x - player.pos.x;
  const dz = best.pos.z - player.pos.z;
  const dist = bestDist || Math.hypot(dx, dz);
  const wantYaw = Math.atan2(-dx, -dz);
  /* ---- 瞄准点随模型缩放 ----
     固定写 pos.y + 1.05 是 1.0 倍模型的地面坐标；0.5 倍小兵会被吸到头顶以外，
     1.3 倍大兵则只能吸到偏低的部位。按缩放线性取胸部高度：
     1.0 倍 = 1.05 m，0.5 倍 = 0.525 m，1.3 倍 = 1.365 m。 */
  const scale = (best.cfg && best.cfg.scale) || 1;
  const chestY = best.pos.y + 1.05 * scale;
  const wantPitch = Math.atan2(chestY - player.pos.y, Math.hypot(dx, dz));

  /* ---- 距离分档 ----
     近距吸得狠（玩家最难精细跟枪），远距只给一半多（保留技巧空间）。
     中距是基准 1.0，所以 6~14 m 的手感和改动前一模一样。 */
  let distMul = AIM_ASSIST.farMul;
  if (dist <= AIM_ASSIST.nearDist) distMul = AIM_ASSIST.nearMul;
  else if (dist <= AIM_ASSIST.farDist) distMul = 1.0;

  /* ---- 逃逸判定 ----
     玩家这一帧自己在滑屏，就说明"他要自己瞄"，吸附立刻让位。
     没有这一段时，连续滑动会和吸附互相拉扯（手指在推、镜头在拉）。 */
  const hand = Math.abs(lookDX) + Math.abs(lookDY);
  const escape = Math.min(1, hand / AIM_ASSIST.escapeAt);
  const assistMul = (1 - AIM_ASSIST.escapeMul * escape) * distMul;

  /* 俯仰比例也随距离走：近距 60%（跳跃敌人也跟得住），远距 45%（避免垂直锁死） */
  const u = Math.min(1, Math.max(0, (dist - 4) / 20));
  const pitchMul = AIM_ASSIST.pitchNear - (AIM_ASSIST.pitchNear - AIM_ASSIST.pitchFar) * u;

  const stepH = rateBase * assistMul * (dtMs / 1000);
  const stepV = stepH * pitchMul;
  player.yaw += Math.max(-stepH, Math.min(stepH, normalizeAngle(wantYaw - player.yaw)));
  player.pitch += Math.max(-stepV, Math.min(stepV, wantPitch - player.pitch));
}


/* 玩家血量上限：难度会改它，所以 base 与当前值分开（用户 2026-11-10 要求"开始前可选难度"） */
const BASE_PLAYER_MAX_HP = 100;
let PLAYER_MAX_HP = BASE_PLAYER_MAX_HP;
let playerHp = PLAYER_MAX_HP;
let deadTimer = 0;
/* 局内计时起点：点"开始"那一刻。HUD 显示 mm:ss，结算面板写明总用时。
   用户想判断"这局够不够 5-8 分钟"，最直接的办法就是打完看一眼。 */
let matchStartAt = 0;
function matchElapsedSec() {
  if (!matchStartAt) return 0;
  return (performance.now() - matchStartAt) / 1000;
}
function fmtElapsed(sec) {
  const s = Math.max(0, Math.floor(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
let wave = 1;
let waveAlive = 0;
/* ready：玩家还停在开始遮罩上，敌人冻结、玩家不受伤。
   之前这里直接是 'fight'，导致遮罩还盖着屏幕敌人就已经开火（实测开局 2.5s 掉到 90 血）。 */
let matchState = 'ready';        // ready | fight | won | lost
let lastHitAt = 0;               // 最后一次挨打的时间（脱战回血用）
/* 入场无敌：点开始后给 1.2s，让玩家先看清房间再挨第一发。
   没有这个窗口时，敌人第一轮蓄力正好在遮罩消失的瞬间落地，玩家会「一睁眼就掉血」。*/
let invulnUntil = 0;

const enemyMgr = new EnemyManager(scene, world.colliders, {
  onPlayerHit: (dmg, fromPos, typeName) => {
    if (matchState !== 'fight') return;
    if (performance.now() < invulnUntil) return;
    playerHp = Math.max(0, playerHp - dmg);
    lastHitAt = performance.now();
    hud.flashVignette(0.55);
    /* 告诉玩家"子弹从哪来"：屏幕外圈的红弧指向开火者，
       只靠暗角的话只知道掉血、不知道该转哪边躲。 */
    if (fromPos) {
      const fwd = new THREE.Vector3();
      camera.getWorldDirection(fwd);
      fwd.y = 0;
      fwd.normalize();
      const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
      const to = new THREE.Vector3(fromPos.x - player.pos.x, 0, fromPos.z - player.pos.z);
      if (to.lengthSq() > 1e-4) {
        to.normalize();
        hud.showDamageFrom(Math.atan2(to.dot(right), to.dot(fwd)));
      }
    }
    audio.hurt();
    hud.updateHp(playerHp, PLAYER_MAX_HP);
    if (playerHp <= 0) loseMatch('被' + typeName + '打倒了');
  },
  onEnemyWindup: (e) => {
    audio.enemyWindup(e.pos, player.pos, !!e.cfg.ranged);
  },
  onEnemyShoot: (e) => {
    audio.enemyShot(e.cfg.ranged, e.pos, player.pos);
  },
  onEnemyDeath: (e) => {
    audio.kill(false);
    hud.toast('击杀 · ' + e.cfg.name, 800);
    /* 撤离期的追兵不算波次（startWave 数的那份才是），
       否则打死一个追兵就把 waveAlive 减成负数，波次计数全乱。 */
    const isRaid = !!e.raidTag;
    if (!isRaid) {
      waveAlive -= 1;
      if (waveAlive <= 0) onWaveCleared();
      else if (pendingSpawns.length) {
        /* 带波次令牌：这 700ms 里如果波次已经推进（或重开），旧 timer 必须作废。
           否则它会去 pump 新一波的 pendingSpawns，在新一波刚 startWave 的瞬间
           多刷出一个人，而 waveAlive 没跟着加 —— 清场判定会提前。 */
        const epoch = waveEpoch;
        /* 补位间隔吃难度：老兵 700×0.72 ≈ 504ms（压迫感更足），新手 875ms（给喘息） */
        const gapMs = Math.round(700 * (DIFF.respawnMul || 1));
        setTimeout(() => {
          if (epoch !== waveEpoch || matchState !== 'fight') return;
          pumpPendingSpawns();
        }, gapMs);
      }
    }
  }
});
for (const w of [weaponRifle, weaponPistol]) {
  w.enemies = enemyMgr;
  /* 墙体参与射线：没有这一句，子弹会穿过掩体和墙打到后面的人 */
  w.solids = world.solids;
}

/* ============================================================
   战区轮换（DESIGN_REVIEW.md §3 · 方案 A）
   ------------------------------------------------------------------
   为什么不能只是"把坐标挪到两翼"：
   rifleman.idealRange = 10.5、suppressor.idealRange = 14.0（enemies.js:222/276），
   而 chase 每帧都把走位方向指向玩家 —— **交火圈永远以玩家为圆心**。
   光把出生点搬到两翼，敌人还是会一路走回中央来，空间叙事零效果。这是 F3。

   所以这里做三件事，缺一不可：
     1) 战区表：6 波各自钉死在一个分区里，出生点只允许落在该分区的矩形内；
     2) 波次与"玩家被任务钉住的位置"对齐 —— 不是靠引导，是靠任务本身：
        wave1 开局他就站在南侧柜台（player.js 出生点 (0,12.5)）；
        wave2 排在"拿走核心"之后 0.9 秒，而拿核心要按住 E 1.2 秒、
              人就钉在 (0,-5) 的罐间过道里，所以这一波必然在罐区开打；
        wave3/wave4 按他此刻在哪一翼解析（wave4 时他正站在刚开完的奶阀旁，
              两阀相距 45 米 → 他一定换了翼，不会和 wave3 同一边）；
        wave5 开在撤离门厅 —— 那是他必须去的撤离口方向（padB 13.5,17）；
        wave6 四角收尾，落点铺满全图（含北侧台阶脚下的地面）。
     3) 落点按兵种站位挑：每个落点都与该兵种的 idealRange 对齐
        （rifleman≈10.5 / suppressor≈14 / heavy≈6.5 / rusher≈4.5），
        于是**接触的第一秒就发生在该分区里**，而且压力来自该分区的方向。
   补位（700ms 一个）也不再吃原作者坐标：从"这一波分区里还没用过的落点"里
   挑离玩家**此刻**距离最接近该兵种 idealRange 的那个 —— 压力始终同源，
   不会因为玩家自己跑回中央就翻面。
   全程没有随机数：手写落点 + 规则环外扩，diag 每次跑出同一组坐标。

   ------------------------------------------------------------------
   禁区（F4 / F5，都是一上线就会暴露的坑）：
   · 高台台面 z∈[-19,-12] 与三级台阶 z∈[-12.65,-8.75] 的碰撞盒 maxY 都 > 0.35，
     而敌人 y 恒为 0（enemies.js:669）、blocked() 拒绝 maxY>0.35（enemies.js:1647）
     → 台面/台阶对敌人永久不可通行。所有分区 z 下界都卡在 -7.6，
     再由 ZONE_MAP.stepBlockX / enemyMinZ 做硬夹取：
     **没有任何敌人会被生成在台上**（数据层就不可能）。
   · 高台前护栏 solid=false → 不进 colliders（不挡敌人视线），却被 bake 进
     matSteel 合并 mesh 进 solids（挡玩家子弹）—— 单向掩体。
     所以**没有任何一波把战场钉在台上**：站台面朝 z>-11 俯射时射线在
     y≈1.35..2.35 被护栏吃掉。第 2 波打的是台下的罐间过道，不是台上。

   人数与配比一个都没动（5/5/8/8/9/10 = 45），只是从"坐标表"降级成"序列 + 落点"。
   ============================================================ */
const MAX_WAVE = 6;

/* 5 个战区，rect = [x0, x1, z0, z1]（米），对着 world.js 的分区注释写。
   P0-2（地图 60×40 → 120×80）之后的值：
     · 三条 lane 东西向并排：L1 x∈[-60,-20]、L2 x∈[-20,20]、L3 x∈[20,60]
     · z 是南北纵深：出生大厅 z≈+33、行政楼/高台 z≈-36、中间是推进区
     · 两翼矩形的 x 内边界贴住隔墙面（±20.35）再退敌人半径 0.42 → ±21，
       这样 choke point（2.5 m 窄口）本身也算翼内，wave3 的落点才能贴着窄口写
     · z0 一律 ≥ ZONE_MAP.enemyMinZ（-30.4），台面/台阶对敌人永久不可通行
   注：本盘只动了矩形；CORE_POS / EXIT_* / VALVE_DEFS / WAVE_PLAN 的坐标仍是
   旧图的，等 P0-3 一起改（现在靠 settleSpawn 的空地兜底，波次会乱但不崩）。 */
const ZONES = {
  south: { name: '南 · 出货大厅', rect: [-22.0, 22.0, 22.0, 38.5] },
  mid:   { name: '中央 · 储罐区', rect: [-19.6, 19.6, -28.0, 20.0] },
  /* north：北端装卸台前厅 —— 也是新的带核心撤离口 (0,-29) 所在区。
     z 下界 = ZONE_MAP.enemyMinZ（-30.4），台面/台阶对敌人永久不可通行。 */
  north: { name: '北 · 装卸台前厅', rect: [-22.0, 22.0, -30.4, -20.0] },
  west:  { name: '西翼 · 灌装线', rect: [-59.0, -21.0, -32.0, 38.0] },
  east:  { name: '东翼 · 冷库码头', rect: [21.0, 59.0, -32.0, 38.0] },
  gate:  { name: '南 · 撤离门厅', rect: [-22.0, 22.0, 8.0, 38.0] }
};

/* 兵种序列：人数与配比一字未改（5/5/8/8/9/10 = 45）。 */
const WAVE_MIX = {
  1: ['rifleman', 'rifleman', 'rusher', 'rusher', 'rifleman'],
  2: ['heavy', 'rusher', 'suppressor', 'rifleman', 'rusher'],
  3: ['rusher', 'rusher', 'rifleman', 'suppressor', 'rusher', 'rusher', 'rusher', 'rifleman'],
  4: ['heavy', 'rusher', 'rusher', 'rifleman', 'suppressor', 'rifleman', 'rusher', 'rusher'],
  5: ['rusher', 'rusher', 'rusher', 'rifleman', 'rifleman', 'rusher', 'suppressor', 'rusher', 'suppressor'],
  6: ['heavy', 'rusher', 'suppressor', 'rifleman', 'rusher', 'rifleman', 'suppressor', 'rifleman', 'rusher', 'rusher']
};

/* 每波落点：顺序 == WAVE_MIX 顺序。i < MAX_ALIVE 的立刻刷、用这里的坐标；
   其余排队补位，出场时按玩家位置在这一波的落点池里重挑（见 spawnOne）。
   落点已经按"该兵种想站多远"挑过（距离按当波玩家的推定位置量）：
   rifleman≈10-11m、suppressor≈13-16m、heavy≈6-10m、rusher≈4-8m。
   同一批落点之间都留了 ≥2 米的间隔（挤在一起会互相排斥到全都不动）。 */
/* P0-3 重算的落点表（60×40 → 120×80 之后整表作废，全部按新图重挑）。
   生成方式不是手写，是离线按四条硬约束搜出来的：
     ① 每个落点必须在所属 ZONES 矩形内（不靠 clamp 兜）；
     ② 距"该波玩家的推定位置" ≤ 13.4 m（上限 14 = suppressor.idealRange）；
     ③ 落在该兵种的站位带里（rusher 4.5–8 / rifleman 9–12 / heavy 5.5–8.5 / suppressor 11.5–13.4）；
     ④ 同波落点互相 ≥ 2.4 m（挤在一起会互相排斥到全都不动）。
   校验结果（每波重心 / 最远锚距 / 最近间距）：见 DESIGN_MAP §六 的重心表。
   wave3 统一钉在 mid：DESIGN_ARENA_DECISION §五 的结论是"wave3 就钉门洞，别再声称它能打翼内"。
   wave5 改用新的 north 区（撤离口搬到北端装卸台脚下），不再镜像。 */
const WAVE_PLAN = {
  1: { zone: 'south', slots: [
    [-5.2, 29.6], [3.6, 25.6], [2.4, 29.4], [-4.2, 35.3], [-3.1, 25.4]
  ] },
  2: { zone: 'mid', slots: [
    [7.5, -8.9], [-2.7, 2.5], [-4.5, 7.6], [-4.6, -16.1], [7.3, -1.6]
  ] },
  3: { zone: 'mid', slots: [
    [2.5, -8.0], [1.7, 2.7], [-10.7, -7.5], [-6.6, 8.5], [-4.3, 4.8],
    [-1.1, -7.9], [6.4, 2.8], [-11.9, -0.9]
  ] },
  /* wave4：玩家此刻站在"最后开的那个阀"旁边，所以他所在的 lane 就是战场。
     两翼各一套落点（不做 x 镜像：L1 是传送带+托盘阵、L3 是货架+码头，镜像过去会压墙）。 */
  4: { zone: 'side', side: {
    west: [[-37.6, 26.2], [-52.8, 23.8], [-40.5, 15.4], [-43.4, 33.9],
           [-55.3, 13.5], [-53.4, 30.5], [-50.6, 27.7], [-44.7, 15.0]],
    east: [[39.9, 30.8], [44.2, 16.0], [48.3, 27.0], [33.0, 24.1],
           [54.8, 14.9], [37.6, 14.5], [40.1, 17.7], [52.9, 25.3]]
  } },
  /* wave5：撤离路上的压制（玩家正从 mid 往北端装卸台走） */
  5: { zone: 'north', slots: [
    [-5.7, -25.6], [-5.9, -21.2], [6.9, -24.1], [1.1, -29.4], [-11.7, -22.5],
    [4.7, -22.8], [11.5, -26.8], [-3.4, -27.2], [13.2, -22.4]
  ] },
  /* wave6：最后压在撤离口周围。原来是"四角收尾"，但四角铺开与 ≤14 m 的停点约束互斥
     （DESIGN_ARENA_DECISION 的整条结论就是"交火圈永远以玩家为圆心"），
     所以改成"围着撤离口铺一圈"，补位时才按玩家位置重挑。 */
  6: { zone: null, slots: [
    [-0.9, -23.6], [-7.1, -25.2], [13.0, -25.7], [10.7, -26.3], [-4.8, -26.4],
    [4.7, -18.0], [-6.6, -17.3], [-5.4, -19.4], [-3.9, -22.0], [6.6, -24.5]
  ] }
};

/* 一个坐标是不是压在实心体块里（墙体/储罐/高台/货箱） */
function blockedAt(x, z, r) {
  for (const c of world.colliders) {
    if (c.maxY <= 0.35) continue;
    if (x > c.minX - r && x < c.maxX + r && z > c.minZ - r && z < c.maxZ + r) return true;
  }
  return false;
}

/* 刷新点兜底：手写坐标难免会落进新加的墙体/高台里，
   与其每次改地图都回去核对 10 个坐标，不如在生成时自动推到最近的空地。 */
function safeSpawn(x, z) {
  const r = 0.7;
  if (!blockedAt(x, z, r)) return [x, z];
  for (let ring = 0.8; ring <= 8; ring += 0.8) {
    for (let i = 0; i < 16; i += 1) {
      const a = (i / 16) * Math.PI * 2 + ring * 0.7;
      const nx = x + Math.cos(a) * ring;
      const nz = z + Math.sin(a) * ring;
      if (!blockedAt(nx, nz, r)) return [nx, nz];
    }
  }
  return [x, z];
}

/* 可投放区域的世界边界：房间半宽/半深各退 1.5 m（留给人贴墙的余量）。
   这两处原来写死 ±28.5 / ±18.5 —— 那正好是 60×40 的 ±30 / ±20 减 1.5，
   是"手算一次、抄成字面量"的产物。地图尺寸一变，写死的边界会让新地图的
   大部分区域永远用不到（卡死回收只把人搬回旧房间），而且**不报错**。
   改为从 world.bounds 派生，地图改几个数这两处自动跟随。 */
const OPEN_AREA_PAD = 1.5;
function insideOpenArea(x, z) {
  const hw = world.bounds.w / 2 - OPEN_AREA_PAD;
  const hd = world.bounds.d / 2 - OPEN_AREA_PAD;
  return x >= -hw && x <= hw && z >= -hd && z <= hd;
}

/* 以某点为中心，找一圈距它 [minD, maxD] 的空地。
   撤离期刷怪、卡死敌人重新部署都要"出现在玩家能看到但够不着"的距离上。 */
function findOpenSpot(cx, cz, minD, maxD) {
  for (let ring = minD; ring <= maxD; ring += 1.0) {
    for (let i = 0; i < 24; i += 1) {
      const a = (i / 24) * Math.PI * 2 + ring * 0.37;
      const nx = cx + Math.cos(a) * ring;
      const nz = cz + Math.sin(a) * ring;
      if (!insideOpenArea(nx, nz)) continue;
      if (!blockedAt(nx, nz, 0.8)) return [nx, nz];
    }
  }
  return null;
}

/* ============================================================
   战区落点解析（方案 A 的地基）
   ============================================================ */

/* 当前这一波生效的落点池。补位的"同源"就靠它：
   池子里的落点全部属于同一个战区，所以补位永远从同一个方向压过来。
   同一时刻只有一个波次在跑（waveEpoch 令牌保证），因此不需要按波分桶。 */
let wavePool = { zone: null, name: '', rect: null, slots: [], used: [] };

/* 该兵种希望站多远：直接读 enemies.js 的 idealRange，一处也不抄死。
   夹到 [4.5, 14]：4.5 是不让它一出生就贴脸，14 是 suppressor 的取值上限
   （rifleman 14 的 attackRange 也在这个量级上，落得更远就只是白走）。 */
function zoneStandoff(type) {
  const cfg = ENEMY_TYPES[type];
  const ir = cfg && Number.isFinite(cfg.idealRange) ? cfg.idealRange : 10;
  return Math.min(14, Math.max(4.5, ir));
}

/* 夹进分区矩形，并且**永远不许越过敌人可站的最北 z**。
   那条限制只在台面/台阶存在的 x 跨度内生效（ZONE_MAP.stepBlockX），
   两翼 x 超出跨度的 z=-15 是正常地面，不能一起禁掉。 */
function clampToZone(x, z, rect) {
  const cx = rect ? Math.min(rect[1], Math.max(rect[0], x)) : x;
  let cz = rect ? Math.min(rect[3], Math.max(rect[2], z)) : z;
  if (Math.abs(cx) <= ZONE_MAP.stepBlockX && cz < ZONE_MAP.enemyMinZ) {
    cz = rect
      ? Math.min(rect[3], Math.max(rect[2], ZONE_MAP.enemyMinZ))
      : ZONE_MAP.enemyMinZ;
  }
  return [cx, cz];
}

/* 这个点能不能站人：不压体块，也不跟活着的敌人挤在 2 米内
   （挤一起会互相排斥到全都不动，这条坑记在 findOpenSpotAwayFromOthers 上）。 */
function spawnPointFree(x, z) {
  if (blockedAt(x, z, 0.8)) return false;
  for (const o of enemyMgr.list) {
    if (!o || o.state === 'dead') continue;
    if (Math.hypot(o.pos.x - x, o.pos.z - z) < 2.0) return false;
  }
  return true;
}

/* 把落点变成真能站人的位置：夹进分区 → 就地可用 → 规则环外扩 → 最后 safeSpawn。
   全程无随机数，所以同一个波次每次跑出同一组坐标（diag 可回归）。 */
function settleSpawn(x, z, rect) {
  const [cx, cz] = clampToZone(x, z, rect);
  if (spawnPointFree(cx, cz)) return [cx, cz];
  for (let ring = 0.9; ring <= 6.3; ring += 0.9) {
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * Math.PI * 2 + ring * 0.37;
      const p = clampToZone(cx + Math.cos(a) * ring, cz + Math.sin(a) * ring, rect);
      if (spawnPointFree(p[0], p[1])) return p;
    }
  }
  const [fx, fz] = safeSpawn(cx, cz);
  return clampToZone(fx, fz, rect);
}

/* 波次 → 实际生效的落点池。
   wave3 / wave4 是"哪一翼"由玩家此刻的位置决定：两翼奶阀一个在西 (-22,6)、
   一个在东 (23,8)，而 wave4 只可能在"刚开完的那个阀门"旁边放出来
   （updateMission 里 opened >= 2 才排队 wave4），所以在 startWave 这一刻
   player.pos.x 的符号就是答案 —— 不需要另外记录开阀顺序。
   wave5 的落点按"从东翼回来"写，玩家从西翼回来时整体镜像（x 取反）。 */
function planFor(n) {
  const plan = WAVE_PLAN[n] || WAVE_PLAN[1];
  if (plan.zone === 'side') {
    const west = player.pos.x <= 0;
    return { zone: west ? 'west' : 'east', slots: west ? plan.side.west : plan.side.east };
  }
  if (plan.mirror && player.pos.x < 0) {
    return { zone: plan.zone, slots: plan.slots.map((s) => [-s[0], s[1]]) };
  }
  return { zone: plan.zone, slots: plan.slots };
}

/* ============================================================
   死锁兜底：敌人卡在高台侧壁 / 货箱角上时，波次永远清不完。
   实测：wave4 的 rifleman 卡在 (9.45,-13.09) 20 秒位移 0.01m，
   waveAlive 永远 >0 → 整局无法结束。这是比"敌人发呆"严重得多的 bug。
   处理：22 秒既没挪动 0.8m 也没掉血，就把它重新投放到玩家 9-15m 的空地。
   近身（<7m）不动说明在贴脸开火，不搬。
   ============================================================ */
const STUCK_LIMIT_MS = 25000;
const stuckWatch = new Map();
let lastGuardAt = 0;
function guardStuckEnemies(nowMs) {
  if (matchState !== 'fight') { stuckWatch.clear(); return; }
  for (const e of enemyMgr.list) {
    if (!e) continue;
    if (e.state === 'dead') { stuckWatch.delete(e.id); continue; }
    const rec = stuckWatch.get(e.id);
    if (!rec) { stuckWatch.set(e.id, { x: e.pos.x, z: e.pos.z, hp: e.hp, t: nowMs }); continue; }
    if (Math.hypot(e.pos.x - rec.x, e.pos.z - rec.z) > 0.8 || e.hp < rec.hp) {
      rec.x = e.pos.x; rec.z = e.pos.z; rec.hp = e.hp; rec.t = nowMs;
      continue;
    }
    if (nowMs - rec.t < STUCK_LIMIT_MS) continue;
    /* 近处不动是正常的：敌人到 idealRange 就会站定开火。
       只有"远处且完全静止"才说明它卡在墙/角上。阈值 14m 是为了不把
       正在压制你的敌人凭空搬走 —— 那比卡住更破坏体验。 */
    const dp = Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z);
    if (dp < 14) { rec.t = nowMs; continue; }
    const spot = findOpenSpotAwayFromOthers(player.pos.x, player.pos.z, 15, 22, e);
    if (!spot) { rec.t = nowMs; continue; }
    e.pos.x = spot[0];
    e.pos.z = spot[1];
    if (e.group) { e.group.position.x = spot[0]; e.group.position.z = spot[1]; }
    e.stuckMs = 0;
    e.stuckTries = 0;
    e.wallMode = 0;
    rec.x = spot[0]; rec.z = spot[1]; rec.hp = e.hp; rec.t = nowMs;
    hud.toast('敌人重新接近', 900);
  }
}

/* 投放点要跟其他活敌拉开 3.5m，否则四个敌人会挤在同一格里互相排斥到全都不动
   （实测：集中投放到南侧柜台区后，四个敌人全部冻在原地）。 */
function findOpenSpotAwayFromOthers(cx, cz, minD, maxD, self) {
  for (let ring = minD; ring <= maxD; ring += 1.0) {
    for (let i = 0; i < 28; i += 1) {
      const a = (i / 28) * Math.PI * 2 + ring * 0.37;
      const nx = cx + Math.cos(a) * ring;
      const nz = cz + Math.sin(a) * ring;
      if (!insideOpenArea(nx, nz)) continue;
      if (blockedAt(nx, nz, 0.8)) continue;
      let clash = false;
      for (const o of enemyMgr.list) {
        if (o === self || o.state === 'dead') continue;
        if (Math.hypot(o.pos.x - nx, o.pos.z - nz) < 3.5) { clash = true; break; }
      }
      if (!clash) return [nx, nz];
    }
  }
  return findOpenSpot(cx, cz, minD, maxD);
}



/* 同屏上限：超过这个数时后面的排队，死一个补一个。
   目的不是省性能，是让"清场"变成一个持续过程 —— 6 个人一次性刷出来，
   玩家一瞬间被 6 面夹击；排队刷出来则是一波接一波的压力，时长也更长。
   难度会改它（新手 3 / 标准 4 / 老兵 5），所以是 let。 */
let MAX_ALIVE = 4;

/* ============================================================
   难度（用户 2026-11-10："游戏开始前，最好可以选择游戏难度"）
   ------------------------------------------------------------
   设计原则：**只调"容错"，不调"手感"**。手感（后坐力/散布/顿帧/辅助瞄准曲线）
   是这几十轮调出来的，难度不该改它 —— 新手觉得难，通常不是枪难控，是
   ①看不清敌人 ②弹不够 ③一波同时扑上来太多 ④挨两下就死。
   所以三档动的是四个数：敌人血、敌人伤害、同屏上限、备弹量，外加玩家血量。
   ============================================================ */
const DIFFS = {
  easy: {
    key: 'easy', name: '新手',
    hpMul: 0.70, dmgMul: 0.55, maxAlive: 3,
    playerHp: 140, ammoMul: 1.35, respawnMul: 1.25,
    hint: '敌人更脆、打你不疼，弹药宽裕、同屏只有 3 个。先认路、认奶阀、认撤离口。'
  },
  normal: {
    key: 'normal', name: '标准',
    hpMul: 1.0, dmgMul: 1.0, maxAlive: 4,
    playerHp: 100, ammoMul: 1.0, respawnMul: 1.0,
    hint: '定稿节奏：6 波 45 人，弹药要省着打，挨打要会撤。'
  },
  hard: {
    key: 'hard', name: '老兵',
    hpMul: 1.32, dmgMul: 1.30, maxAlive: 5,
    playerHp: 90, ammoMul: 0.80, respawnMul: 0.72,
    hint: '敌人更硬更痛、补位更快、同屏 5 个，弹药更紧。给打过几轮的人。'
  }
};
/* 原始兵种数值快照：ENEMY_TYPES 是 import 进来的同一个对象，直接乘会**累乘**，
   所以第一次应用难度时把基准存下来，之后每次都从基准重算。 */
const ENEMY_BASE = {};
for (const k of Object.keys(ENEMY_TYPES)) {
  ENEMY_BASE[k] = { hp: ENEMY_TYPES[k].hp, damage: ENEMY_TYPES[k].damage };
}
let DIFF = DIFFS.normal;

function applyDifficulty(key, opts) {
  const d = DIFFS[key] || DIFFS.normal;
  /* 战斗中不允许换难度（Claude 审查 2026-11-10 抓到的真实隐患）：
     enemies.js 里敌人实例持有 ENEMY_TYPES 的**引用**（`cfg`），攻击伤害读 `e.cfg.damage`，
     而 `hp / maxHp` 是 spawn 那一刻拷贝的数字。所以中途改难度会出现
     "同一波里伤害立刻跟着变、血量还是旧的"这种割裂状态。
     UI 只在开始遮罩给选择，这里再兜一道；调试口要绕就用 { force: true }。 */
  if (!(opts && opts.force) && matchState === 'fight') {
    return DIFFS[SETTINGS.difficulty] || DIFFS.normal;
  }
  DIFF = d;
  /* 敌人：血量与伤害 */
  for (const k of Object.keys(ENEMY_BASE)) {
    ENEMY_TYPES[k].hp = Math.round(ENEMY_BASE[k].hp * d.hpMul);
    ENEMY_TYPES[k].damage = Math.max(1, Math.round(ENEMY_BASE[k].damage * d.dmgMul));
  }
  MAX_ALIVE = d.maxAlive;
  /* 玩家血量上限：换难度时把当前血量**按比例**搬过去，不然切到"老兵"会立刻半血 */
  const ratio = PLAYER_MAX_HP > 0 ? playerHp / PLAYER_MAX_HP : 1;
  PLAYER_MAX_HP = d.playerHp;
  if (!(opts && opts.keepHp)) playerHp = Math.min(PLAYER_MAX_HP, Math.round(PLAYER_MAX_HP * ratio));
  if (typeof hud !== 'undefined' && hud && hud.updateHp) hud.updateHp(playerHp, PLAYER_MAX_HP);
  SETTINGS.difficulty = d.key;
  saveSettings();
  return d;
}

let pendingSpawns = [];
/* 波次令牌：startWave 自增，补位 timer 用它判断自己是不是过期的 */
let waveEpoch = 0;

function spawnOne(spec) {
  let px = spec.x;
  let pz = spec.z;
  if (spec.slot < 0) {
    /* 补位：从**这一波同一个战区**里还没用过的落点中，挑离玩家此刻距离最接近
       该兵种 idealRange 的那个。这样每一次补位都从同一个方向压过来，
       不会因为玩家自己跑回中央就翻面（这是"战区"能撑住整波的另一半原因：
       前半个原因是他被任务钉在那儿，后半个是压力源一直在那儿）。 */
    const want = zoneStandoff(spec.type);
    let pick = -1;
    let bestScore = Infinity;
    for (let i = 0; i < wavePool.slots.length; i += 1) {
      if (wavePool.used.indexOf(i) >= 0) continue;
      const s = wavePool.slots[i];
      const score = Math.abs(Math.hypot(s[0] - player.pos.x, s[1] - player.pos.z) - want);
      if (score < bestScore) { bestScore = score; pick = i; }
    }
    if (pick >= 0) {
      wavePool.used.push(pick);
      px = wavePool.slots[pick][0];
      pz = wavePool.slots[pick][1];
    }
  }
  const [sx, sz] = settleSpawn(px, pz, wavePool.rect);
  /* 出生瞬间就把脸转向玩家。
     手写 yaw 和实际站位对不上时，敌人会侧对玩家 → idle 的"看得见"判定不通过 →
     原地站着发呆（实测第 2 波的精英和压制手就是这么站了 30 秒）。
     战区轮换之后落点不再带 yaw，这一句是唯一的朝向来源。 */
  const faceYaw = Math.atan2(-(player.pos.x - sx), -(player.pos.z - sz));
  enemyMgr.spawn(spec.type, sx, sz, faceYaw);
}

/* 波次延时推进：用**游戏时钟**排队，不用 setTimeout。
   setTimeout 走真实时间，而暂停（设置面板 / 失焦遮罩 / 布局编辑）只让 frameStep
   提前 return、matchState 仍是 'fight' —— 于是"打开设置停 1.5 秒再关掉"的时候，
   下一波敌人已经站在你面前了。gameNow 在暂停期间不走，排队自然也就停住。 */
let pendingWaveN = 0;
let pendingWaveAt = 0;

/* ============================================================
   波间喘息期（C 方案）
   ------------------------------------------------------------------
   波清之后到下一波之间给一段"可感知的降下来"：音效标点 + HUD 倒计时 + 有限回血。
   为什么：1.4–1.5 秒的空档不够玩家形成任何意图（换不了弹也挪不了掩体），
   它既不是低谷也不是喘息，只是延迟 —— 而"张力是相对基线量出来的"，
   基线一直平，6 波的峰值也就感觉不到。窗口上限 4 秒，再长就变成无聊。

   计时全部挂在 gameNow 上（和 pendingWaveAt 同一个时钟），不是 setTimeout：
   暂停/失焦时窗口跟着停，回来不会出现"下一波已经在脸上、血还回满了"。
   窗口结束时刻 == 下一波刷出时刻（两者都在 scheduleWave 里一处写），所以不会失配。
   重开/阵亡由 cancelPendingWave() 一并清掉（restartMatch 已经调它）。
   ============================================================ */
/* 回血参数：前两条是战斗内那条原有规则的取值，**一个数都没改**；
   后两条只作用于波间窗口。 */
const REGEN_IDLE_MS = 5000;        // 战斗内脱战回血阈值（原样）
const REGEN_HP_PER_SEC = 12;       // 回血速度（原样）
const BREATHER_HP_CAP = 80;        // 喘息回血天花板：和 resupply 的 cap 一致
const BREATHER_HP_GAIN = 24;       // 单次喘息最多回 24 点（≈2 秒的量），不做免费满血

let breatherUntil = 0;             // gameNow 口径：窗口到什么时候
let breatherLabel = '';            // toast 文案（不含倒计时数字）
let breatherShownSec = -1;         // 上一次写进 toast 的倒计时值，变了才写 DOM
let breatherHpCeil = 0;            // 本次喘息能回到的血线
let breatherWasOn = false;         // 上一帧是否在窗口内（用来给"下一波来了"一个收尾提示）

function inBreather() {
  return breatherUntil > 0 && gameNow < breatherUntil;
}
function endBreather() {
  breatherUntil = 0;
  breatherLabel = '';
  breatherShownSec = -1;
  breatherHpCeil = 0;
}
function startBreather(ms, label) {
  const dur = Number.isFinite(ms) && ms > 0 ? ms : 0;
  if (!dur) return;
  breatherUntil = gameNow + dur;
  breatherLabel = label || '';
  breatherShownSec = -1;
  /* 血线在窗口开始时就定下来：resupply 已经加过，所以这里是"补给后的血 +24"，
     不会因为回血期间又挨了一下之类的意外把上限滚上去。 */
  breatherHpCeil = Math.min(BREATHER_HP_CAP, playerHp + BREATHER_HP_GAIN);
  audio.waveClear(dur);                                // 波清标点（现场合成，零音频文件）
  hud.toast(breatherLabel + ' · ' + (dur / 1000).toFixed(1) + 's', Math.max(700, dur - 300));
}

/* delayMs 之后的下一波 + 同一段窗口的喘息期：两者用同一个时钟写，不可能对不上。
   传了 breatherText 才有喘息期（第 6 波清完直接进撤离，没有窗口）。 */
function scheduleWave(n, delayMs, breatherText) {
  pendingWaveN = n;
  pendingWaveAt = gameNow + delayMs;
  if (breatherText && delayMs > 0) startBreather(delayMs, breatherText);
  else endBreather();
}
function cancelPendingWave() {
  pendingWaveN = 0;
  pendingWaveAt = 0;
  endBreather();
}
function pumpPendingWave() {
  if (!pendingWaveN) return;
  if (matchState !== 'fight') { cancelPendingWave(); return; }
  if (gameNow < pendingWaveAt) return;
  const n = pendingWaveN;
  cancelPendingWave();
  startWave(n);
}

/* ══════════════════════════════════════════════════════════════
   第 5 波 · 停电（2026-11-10）

   为什么放在第 5 波：整局节奏是 6 波同构，第 5 波正好在中后段，
   此时玩家已经熟悉地图、弹药开始紧张 —— 把灯关掉能最大化"信息缺失"的压力，
   又不会像第 1 波停电那样直接把人劝退。

   设计边界（重要）：
     · **不是全黑**。key 降到 12%、点光降到 6%，但 rim（冷蓝背光）保留 55%，
       读起来像"应急月光的余光"；玩家仍能看清轮廓和地面，只是失去了颜色与细节。
     · 信息从"看"换成"看光点"：敌人眼睛的自发光从 1.05 提到 4.05，
       身体给 0.30 的微弱自发光 —— 暗处的敌人变成一对浮动的琥珀色眼睛，
       这正是这种恐怖桥段该有的读法。
     · 低画质（手机上点光本来就只有 3 盏）降幅收窄到 80%，避免真的看不见路。
   ══════════════════════════════════════════════════════════════ */
let blackoutT = 0;
let blackoutTarget = 0;
let blackoutBase = null;
function captureLightBase() {
  if (blackoutBase) return;
  const ls = [world.keyLight, world.rimLight, world.hemiLight].filter(Boolean);
  for (const l of (world.pointLights || [])) ls.push(l);
  blackoutBase = ls.map((l) => ({ l, i: l.intensity }));
}
function setBlackout(on, quiet) {
  captureLightBase();
  const want = on ? 1 : 0;
  if (blackoutTarget === want) return;
  blackoutTarget = want;
  if (quiet) return;
  if (on) {
    hud.toast('线路跳闸 · 只剩应急照明', 2600);
    /* 用户 2026-11-10："停电时加入提示，告诉玩家停电了，不然玩家不知道怎么回事。"
       toast 在画面下方，对枪时看不见 —— 再加一条**中央大字**。 */
    hud.notice('停 电', 2600);
    hud.notice2 && hud.notice2('');
    audio.powerDown();
  } else {
    hud.toast('应急照明恢复', 1800);
    hud.notice('电力恢复', 2000);
    audio.powerUp();
  }
}
function updateBlackout(dt) {
  if (!blackoutBase) return;
  if (Math.abs(blackoutTarget - blackoutT) < 0.0015) {
    if (blackoutT === blackoutTarget) return;
  }
  blackoutT += (blackoutTarget - blackoutT) * Math.min(1, dt * 1.8);
  const k = blackoutT;
  for (const b of blackoutBase) {
    let f;
    if (b.l === world.keyLight) f = 1 - 0.88 * k;
    else if (b.l === world.rimLight) f = 1 - 0.45 * k;
    else f = 1 - (effectiveQuality() === 'low' ? 0.80 : 0.94) * k;
    b.l.intensity = b.i * f;
  }
  /* 敌人：眼睛与身体的自发光由 enemies.js 每帧读 enemyMgr.blackout */
  if (enemyMgr) enemyMgr.blackout = k;
}

function startWave(n) {
  wave = n;
  waveEpoch += 1;
  /* 第 5 波：开局停电（见上面那段的设计边界） */
  if (n === 5) setBlackout(true);
  /* 记下这一波开局的血量：波末补给要用「本波掉了多少血」判断要不要给惨状补偿
     （CS2 连败补偿的翻译，见 resupply 的注释）。 */
  waveStartHp = playerHp;
  const plan = planFor(n);
  const zdef = plan.zone ? ZONES[plan.zone] : null;
  const types = WAVE_MIX[n] || WAVE_MIX[1];
  const slots = plan.slots || [];
  /* 落点数必须等于人数。对不上就是数据写错了：不崩、不猜测，
     少一个落点的那个敌人走"补位"分支（按兵种站位在分区里重挑），
     并在控制台留一条痕迹 —— 人数 5/5/8/8/9/10 = 45 是硬约束，
     REPORT_20261110 逐波核对过，绝不能因为落点表笔误多刷/少刷。 */
  if (slots.length !== types.length) {
    console.warn('[zone] wave' + n + ' 落点 ' + slots.length + ' 个 ≠ 人数 ' + types.length + ' 个');
  }
  wavePool = {
    zone: plan.zone || null,
    name: zdef ? zdef.name : '全图四角',
    rect: zdef ? zdef.rect : null,
    slots,
    used: []
  };
  enemyMgr.reset();
  waveAlive = 0;
  pendingSpawns = [];
  for (let i = 0; i < types.length; i += 1) {
    const slot = slots[i];
    if (i < MAX_ALIVE) {
      /* 立即刷的那 4 个用作者写死的落点：这是"交火区一定落在该分区"
         最硬的那一半保证 —— 它们是固定的、可预测的、diag 能打点核对的。 */
      wavePool.used.push(i);
      spawnOne({
        type: types[i],
        x: slot ? slot[0] : 0,
        z: slot ? slot[1] : 0,
        slot: slot ? i : -1
      });
    } else {
      /* 排队的：出场时再看玩家在哪，从同一波落点池里挑（见 spawnOne）。 */
      pendingSpawns.push({ type: types[i], x: 0, z: 0, slot: -1 });
    }
    waveAlive += 1;
  }
  hud.updateEnemies(waveAlive, wave, MISSION.state);
}

/* 补位：留 700ms 空档，别让玩家刚打死一个就被背后的新人贴脸 */
function pumpPendingSpawns() {
  if (matchState !== 'fight') return;
  if (pendingSpawns.length === 0) return;
  if (enemyMgr.aliveCount >= MAX_ALIVE) return;
  spawnOne(pendingSpawns.shift());
}


/* ============================================================
   任务：清场 -> 核心（贪不贪）-> 双出口撤离
   规则来自 design_v1_codex.md 的核心循环，缩到一间房里：
   第 1 波清完 -> 核心可拿 + A 口（早撤）亮起
   拿核心     -> 警戒+1，第 2 波更凶 -> 清完解锁 B 口（贪完再撤）
   A 口按住 5s（无刷怪）/ B 口按住 8s（第 3、6 秒各刷一波）
   ============================================================ */
const MISSION = {
  state: 'wave1',      // wave1 | core | wave2 | extract | done
  coreTaken: false,
  hold: 0,
  target: null,
  extractT: 0,
  raided: 0,
  alert: 0
};
const CORE_HOLD = 1200;
const EXIT_A_HOLD = 5000;
const EXIT_B_HOLD = 12000;
const REACH = 2.6;
const CORE_POS = new THREE.Vector3(0, 0, -5.0);
/* 两个撤离口（P0-3 重算）：
   A 早撤（5 s，无刷怪）在南厅西侧 —— 出生点旁边，就是"拿了核心就跑"的那条路；
   B 带核心撤（12 s，三批追兵）在北端装卸台脚下 —— 对应 DESIGN_MAP §六 的 X3 行政楼门厅。
   两个口相距 59 m，所以"要不要贪核心"是一次真正的取舍，不是两个相邻按钮。 */
const EXIT_A_POS = new THREE.Vector3(-16.0, 0, 31.0);
const EXIT_B_POS = new THREE.Vector3(0, 0, -29.0);

/* ---------- 场景里的三个道具 ---------- */
const coreGroup = new THREE.Group();
coreGroup.position.copy(CORE_POS);
coreGroup.position.y = 1.15;
const coreMat = new THREE.MeshStandardMaterial({
  color: 0xf2c14e, emissive: 0xffa62b, emissiveIntensity: 1.2, roughness: 0.35, metalness: 0.3
});
const can = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.30, 0.56, 18), coreMat);
coreGroup.add(can);
const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.20, 0.10, 14), coreMat);
lid.position.y = 0.32;
coreGroup.add(lid);
const halo = new THREE.Mesh(
  new THREE.RingGeometry(0.42, 0.56, 28),
  new THREE.MeshBasicMaterial({ color: 0xffcf6a, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false })
);
halo.rotation.x = -Math.PI / 2;
halo.position.y = -0.60;
coreGroup.add(halo);
coreGroup.visible = false;
scene.add(coreGroup);

function makePad(pos, color) {
  const g = new THREE.Group();
  g.position.copy(pos);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(1.5, 2.0, 36),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.03;
  g.add(ring);
  const post = new THREE.Mesh(
    new THREE.BoxGeometry(0.14, 2.2, 0.14),
    new THREE.MeshStandardMaterial({ color: 0x2a3238, roughness: 0.7, metalness: 0.3 })
  );
  post.position.set(0, 1.1, -2.1);
  g.add(post);
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 12, 10),
    new THREE.MeshBasicMaterial({ color })
  );
  lamp.position.set(0, 2.25, -2.1);
  g.add(lamp);
  g.visible = false;
  scene.add(g);
  return { group: g, ring, lamp };
}
const padA = makePad(EXIT_A_POS, 0x4fd6e0);
const padB = makePad(EXIT_B_POS, 0xffb03a);

/* ============================================================
   中途目标：两个奶阀（第 3 波清完 → 开阀 → 第 4 波）
   ------------------------------------------------------------------
   为什么加这段：6 波纯刷怪打进不了 5 分钟，而"再堆 10 个人"只会变成耐力测试。
   阀门的作用是把玩家从掩体后面撵出去、横穿整张图 —— 暴露时间才是这局真正的时长来源，
   而且是玩法而不是计时器。
   ============================================================ */
const VALVE_HOLD = 1800;
/* 两阀相距 90.02 m（P0-3 重算：新图 120 宽，"两翼相距 90 m"才真正成立）。
   位置是按"玩家能贴上去 + 2.4 m 环上 16/16 可站"选的；两侧都验过 3/3 投送成功。 */
const VALVE_DEFS = [
  { x: -45.0, z: 22.0, name: '西翼奶阀' },
  { x: 45.0, z: 24.0, name: '东翼奶阀' }
];
const valves = VALVE_DEFS.map((v, i) => {
  const g = new THREE.Group();
  const [sx, sz] = safeSpawn(v.x, v.z);
  g.position.set(sx, 0, sz);
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.22, 0.26, 1.35, 14),
    new THREE.MeshStandardMaterial({ color: 0x8a949c, roughness: 0.5, metalness: 0.55 })
  );
  body.position.y = 0.675;
  body.castShadow = true;
  g.add(body);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x5a2020, emissive: 0xff3a2a, emissiveIntensity: 0.5, roughness: 0.6 });
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.055, 8, 20), wheelMat);
  wheel.position.set(0, 1.42, 0);
  wheel.rotation.x = Math.PI / 2;
  g.add(wheel);
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xff3a2a, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
  const glow = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.62, 26), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.03;
  g.add(glow);
  scene.add(g);
  return { id: i, pos: new THREE.Vector3(sx, 0, sz), name: v.name, group: g, wheel, wheelMat, glow, opened: false, hold: 0 };
});
function resetValves() {
  for (const v of valves) {
    v.opened = false;
    v.hold = 0;
    v.wheelMat.color.setHex(0x5a2020);
    v.wheelMat.emissive.setHex(0xff3a2a);
    v.wheelMat.emissiveIntensity = 0.5;
    v.group.rotation.z = 0;
  }
  /* 重开一局：这一阶段的供兵额度与冷却一并清掉（否则上一局排在翼区的
     nextAt / lastWing 会被带进新一局，第 1 波就多出人）。 */
  resetValveDefense();
}

/* ============================================================
   奶阀阶段的供兵（DESIGN_ARENA_DECISION.md §三：「玩家走进翼区 + 就近投送」）
   ------------------------------------------------------------------
   这一段原本是**零敌人真空洞**（DESIGN_REVIEW F2，实测 15–30 秒）。
   三方独立结论（Claude 交火半径定理 / Codex 停点公式 / arena-rotation 实测）一致：
   只挪出生点没用 —— chase 每帧都把走位方向指向玩家，交火圈永远以玩家为圆心，
   出生点距玩家 d₀ > idealRange 时敌人只会走掉 d₀ − idealRange 米回到中央。
   所以这里的因果是反的：**玩家走进哪一翼，就在那一翼、并且在他 idealRange 以内投送**，
   出生点即停点、推进量归零，交火的第一秒就发生在这块地里。

   复用 arena-rotation 的 A 方案地基（一处也没有另造）：
   · ZONES.west / ZONES.east.rect —— 翼区矩形（两个阀都落在各自矩形内）
   · clampToZone(x, z, rect)      —— 夹进翼区 + 台面/台阶的 z 硬夹取
   · settleSpawn(x, z, rect)      —— 空地校验 + 与活敌 2m 间距 + 规则环外扩
   · MAX_ALIVE                    —— 原同屏上限，原样复用
   · enemyMgr.spawn + 出生瞬间转向玩家（写法与 spawnOne 站定朝向那句一致）
   · planFor / wavePool / spawnOne 不参与：它们的落点池属于**某个波次**，
     而这一阶段根本没有波次（见下面 raidTag 的注释），另造池子才是错的。

   投送点闸门（四条同时满足才算有效落点）：
     ① 在阀所在翼区矩形内（pass0 只接受不被夹取的原始点，几何不够才退到夹取版）
     ② 距玩家 ≤ 13.8 m —— 14 m 是 suppressor.idealRange，也就是"投送后停点=出生点"
        的上限；留 0.2 m 给夹取/外扩带来的漂移，实际落点仍死死卡在 14 m 内
     ③ 距玩家 ≥ 5 m —— 别往脸上放人
     ④ 空地、且不跟活着的敌人挤在 2 m 内（交给 settleSpawn）
   兵种只由**最终落点的 DIST** 决定：<8 m 只放 rusher，8–14 m 放 rifleman。
   heavy(idealRange 6.5) / suppressor(14) 这一阶段一个都不出 —— 贴脸的压力来自
   "他站在离你 10 米的地方"，不是来自血量与射速；本段是补时长，不是加压到打不过。

   兵量（判据 2）：
     · 全程新增 ≤ 8（VDEF_TOTAL），每批 ≤ 2（<"每批 ≤3"的上限留了余量）
     · 每个翼最多给 3（东西各 3）→ 保证**两翼都会被真的打起来**
     · 余下 2 个留给"两阀之间移动"的追兵
     · 同屏仍然只受原生 MAX_ALIVE=4 压着；节流靠"每阀 3 个额度 + 每翼 3.2s 冷却"
   计时全部挂 gameNow（暂停期间不走），没有一个 setTimeout —— F7 的教训。
   落点角度/环半径是写死的序列，不用 Math.random，同一路径每次跑出同一组坐标。
   ============================================================ */
const VDEF_NEAR = 12.0;      // 玩家距阀 ≤ 12 m 才算"贴到这一翼"
const VDEF_MAX_D = 13.8;     // 投送点距玩家上限（14 m 的停点上限，留 0.2 m 漂移余量）
const VDEF_MIN_D = 5.0;      // 投送点距玩家下限
const VDEF_BATCH = 2;        // 每批最多 2（规格上限 3，留一个给追击）
const VDEF_TOTAL = 8;        // 整个 valves 阶段新增 ≤ 8
const VDEF_PER_VALVE = 3;    // 每个阀最多 3（东西各 3 → 两翼都会被真的打起来）
const VDEF_BATCH_CD = 3200;  // **同一个翼**两批之间的间隔（gameNow 毫秒；两翼各算各的）
const VDEF_CHASE_CD = 6000;  // 两阀之间移动时，追兵的间隔
const VDEF_ARM_MS = 0;       // 进阶段即开供兵：判据 1（valves 期间非 dead ≥1）要在下一帧就成立
const VDEF_ANGLES = 24;      // 落点角度枚数
/* 循环使用的期望站位：两个 rifleman 带（11.4 / 9.6）+ 一个 rusher 带（6.2） */
const VDEF_WANT_D = [11.4, 9.6, 6.2];
/* 这一阶段的全部状态都收在这一个对象里，方便 resetValves 一次清干净。 */
const VDEF = {
  active: false,     // 只在 MISSION.state==='valves' 且双阀没全开时为 true
  budget: 0,         // 剩余可投送总数（硬上限 8）
  left: [0, 0],      // 每个阀还剩几个额度
  chase: 0,          // 追兵还剩几个
  spawned: 0,        // 已经投送过几个（只用来循环 VDEF_WANT_D）
  lastWing: -1,      // 玩家最后一次贴近的阀（0 西 / 1 东），-1 = 还没贴近过
  nextAt: [0, 0],    // gameNow 口径：每个翼下一批最早何时（**按翼分开**，
                     // 否则从西翼走到东翼时东翼还要等西翼的冷却，判据 3 会假失败）
  chaseAt: 0         // gameNow 口径：下一个追兵最早何时
};

function resetValveDefense() {
  VDEF.active = false;
  VDEF.budget = 0;
  VDEF.left = [0, 0];
  VDEF.chase = 0;
  VDEF.spawned = 0;
  VDEF.lastWing = -1;
  VDEF.nextAt = [0, 0];
  VDEF.chaseAt = 0;
}

/* 阀 → 它所在翼区的矩形。按 x 的符号判（西阀 x=-22 / 东阀 x=23），
   以后改 VALVE_DEFS 的坐标不需要同步改映射表。 */
function valveWingRect(v) {
  return v.pos.x <= 0 ? ZONES.west.rect : ZONES.east.rect;
}

/* 这一阶段自己放出去、还活着的敌人有几个（用于自压同屏数）。
   用标记数，不用计数器：计数器会和"被别的系统 reset / 卡死回收"漂。 */
function vdefAlive() {
  let n = 0;
  for (const e of enemyMgr.list) {
    if (e && e.vdefTag && e.state !== 'dead') n += 1;
  }
  return n;
}

/* 在 rect 内找一个"距玩家 wantD 米左右"的投送点。
   返回 [x, z, 实际距玩家]。找不到返回 null（宁可不刷，也不刷到翼外/贴脸）。

   **侧后方优先**（Left 4 Dead 的 Director 做法）：正面 ±60° 的候选留到最后才考虑。
   正面刷人不是"压迫感"，是"被系统耍了"—— 玩家看得见他从空气里冒出来，
   却没有任何反应时间；侧后方刷人才能形成"包夹"的读法，且给玩家转身的余地。
   先只在翼区矩形里找（pass0），找不到再允许 clamp 进矩形（pass1）；
   两个 pass 都找不到侧后方的点，才退让到全角度（back=1）。 */
function valveDropPoint(rect, wantD) {
  const FRONT_ARC = (60 * Math.PI) / 180;
  for (let back = 0; back < 2; back += 1) {
    for (let pass = 0; pass < 2; pass += 1) {
      for (let ring = 0; ring < 4; ring += 1) {
        const d = wantD + ring * 1.6;
        if (d > VDEF_MAX_D) break;
        for (let i = 0; i < VDEF_ANGLES; i += 1) {
          const a = (i / VDEF_ANGLES) * Math.PI * 2 + ring * 0.41;
          const rx = player.pos.x + Math.cos(a) * d;
          const rz = player.pos.z + Math.sin(a) * d;
          /* pass0：只接受本来就落在翼区矩形里的点，这样实际站位还在 wantD 的
             兵种带里；pass1：允许被 clampToZone 夹进翼区（几何不够时的退路）。 */
          if (pass === 0 && (rx < rect[0] || rx > rect[1] || rz < rect[2] || rz > rect[3])) continue;
          /* back=0 时跳过玩家正面 ±60° 的候选（详见函数头注释） */
          if (back === 0) {
            const candYaw = Math.atan2(-(rx - player.pos.x), -(rz - player.pos.z));
            if (Math.abs(normalizeAngle(candYaw - player.yaw)) < FRONT_ARC) continue;
          }
          const [cx, cz] = clampToZone(rx, rz, rect);
          if (!spawnPointFree(cx, cz)) continue;
          const [sx, sz] = settleSpawn(cx, cz, rect);
          const dist = Math.hypot(sx - player.pos.x, sz - player.pos.z);
          /* settleSpawn 外扩后可能把距离推出闸门：推出去了就换下一个候选，
             绝不"先刷出来再算" —— 判据看的就是这个距离。 */
          if (dist > VDEF_MAX_D || dist < VDEF_MIN_D) continue;
          return [sx, sz, dist];
        }
      }
    }
  }
  return null;
}

/* 投送一个。返回是否成功（失败不扣额度）。 */
function spawnValveDefender(rect, wantD) {
  const spot = valveDropPoint(rect, wantD);
  if (!spot) return false;
  const [sx, sz, dist] = spot;
  /* 兵种**只**由最终落点的距离决定，和规格一一对应：
     <8 m 只能是 rusher（它天生就是冲脸的，idealRange 1.6），
     8–14 m 放 rifleman（idealRange 10.5，落点就在它的开火距离上）。 */
  const type = dist < 8 ? 'rusher' : 'rifleman';
  const faceYaw = Math.atan2(-(player.pos.x - sx), -(player.pos.z - sz));
  const e = enemyMgr.spawn(type, sx, sz, faceYaw);
  if (!e) return false;
  /* 这一阶段没有"波次"：必须打上 raidTag，否则 onEnemyDeath 会去减 waveAlive，
     打死一个就把计数打成负数、把清场判定（waveAlive<=0 → onWaveCleared）搞乱。
     做法与撤离期追兵完全一致（spawnRaid 的 tagRaid）。 */
  e.raidTag = 1;
  e.vdefTag = 1;
  VDEF.spawned += 1;
  return true;
}

/* 进阶段时开闸（由 onWaveCleared 的 wave3 分支调用）。 */
function armValveDefense() {
  VDEF.active = true;
  VDEF.budget = VDEF_TOTAL;
  VDEF.left = [VDEF_PER_VALVE, VDEF_PER_VALVE];
  VDEF.chase = VDEF_TOTAL - VDEF_PER_VALVE * 2;   // 8 - 3*2 = 2，只给追兵
  VDEF.spawned = 0;
  VDEF.lastWing = -1;
  VDEF.nextAt = [gameNow + VDEF_ARM_MS, gameNow + VDEF_ARM_MS];
  VDEF.chaseAt = gameNow + VDEF_ARM_MS;
}

/* 关闸：双阀都开的那一刻必须立刻停（判据 4 / C 方案的喘息期）。 */
function stopValveDefense() {
  VDEF.active = false;
  VDEF.budget = 0;
  VDEF.left = [0, 0];
  VDEF.chase = 0;
  VDEF.nextAt = [0, 0];
  VDEF.chaseAt = 0;
  /* 场上如果还留着这一阶段放出去的人，他们会在接下来 3.5 秒的喘息窗口里继续开火 ——
     那窗口就地变成"战斗中回血"，C 方案的意识设计就没了。所以一并撤掉。
     此刻只可能剩下这一阶段的敌人（第 3 波已清、pendingSpawns 为空），
     而 startWave(4) 本来也要 enemyMgr.reset()，这里只是把时间点提前到"交回波次"这一刻；
     waveAlive 不受影响（这些人都带 raidTag，从不进波次计数）。 */
  if (vdefAlive() > 0) enemyMgr.reset();
}

/* 每帧供兵：玩家贴到某一翼 → 那一翼分批投送；两翼之间移动 → 少量追兵。
   调用点在 updateMission 的 valves 分支里（开阀循环之后、双阀判定之前）。 */
function updateValveDefense() {
  if (!VDEF.active) return;
  if (matchState !== 'fight') return;
  if (VDEF.budget <= 0) return;
  /* 同屏上限只用原生的 MAX_ALIVE=4（不再自压到 3）：
     自压一个全局数字会在"玩家从西翼走到东翼、西翼的人还活着"时把东翼一起卡住，
     判据 3 就会假失败。真正的节流靠"每阀 3 个额度 + 每翼 3.2s 冷却"，
     压力总量本来就有上限（8 个），不需要再加一道同屏闸。 */
  if (enemyMgr.aliveCount >= MAX_ALIVE) return;

  /* 玩家此刻贴着哪个**没开**的阀（≤ VDEF_NEAR）。开了的阀不再供兵：
     它的防线已经没有意义，额度要留给另一翼。 */
  let wing = -1;
  let bestD = Infinity;
  for (let i = 0; i < valves.length; i += 1) {
    if (valves[i].opened) continue;
    const d = dist2D(valves[i].pos, player.pos);
    if (d < bestD) { bestD = d; wing = i; }
  }
  const near = wing >= 0 && bestD <= VDEF_NEAR;
  if (near) VDEF.lastWing = wing;

  if (near) {
    if (VDEF.left[wing] <= 0) return;
    if (gameNow < VDEF.nextAt[wing]) return;
    const rect = valveWingRect(valves[wing]);
    const n = Math.min(VDEF_BATCH, VDEF.left[wing], VDEF.budget);
    let got = 0;
    for (let k = 0; k < n; k += 1) {
      if (enemyMgr.aliveCount >= MAX_ALIVE) break;
      const wantD = VDEF_WANT_D[VDEF.spawned % VDEF_WANT_D.length];
      if (!spawnValveDefender(rect, wantD)) break;
      got += 1;
    }
    if (got > 0) {
      VDEF.left[wing] -= got;
      VDEF.budget -= got;
      VDEF.nextAt[wing] = gameNow + VDEF_BATCH_CD;
    }
    return;
  }

  /* 两阀之间移动时的少量追兵：只有在"从某一翼出来、还没进另一翼"的那几秒
     才成立 —— 投送点必须还在刚才那一翼里、而且离玩家 ≤ 14 m。
     所以它自然只在刚离阀 / 刚进另一翼的瞬间触发，中央过道里不会凭空冒人。 */
  if (VDEF.chase <= 0) return;
  if (gameNow < VDEF.chaseAt) return;
  const cw = VDEF.lastWing >= 0 ? VDEF.lastWing : wing;
  if (cw < 0) return;
  if (spawnValveDefender(valveWingRect(valves[cw]), VDEF_WANT_D[0])) {
    VDEF.chase -= 1;
    VDEF.budget -= 1;
    VDEF.chaseAt = gameNow + VDEF_CHASE_CD;
  } else {
    /* 几何上还够不着（玩家已经在中央，任何翼内点到他都 >14 m）：
       短退避再试，不要每帧重算一圈，也不要白扣额度。 */
    VDEF.chaseAt = gameNow + 800;
  }
}


function dist2D(a, b) {
  return Math.hypot(player.pos.x - a.x, player.pos.z - a.z);
}

/* 波间补给：备弹 +80，血 +20 但只补到 80。
   人数扩到 37 之后 +60 不够用 —— 实测机器人打到第 4 波就 0/0，真人点射更省但也撑不到第 6 波。
   血 cap 80 是为了"补给是把你拉回能打的血线"，不是"免费满血"：苟过一波不等于重开。
   注意 cap 与波间喘息期的 BREATHER_HP_CAP 是同一个数（80）：两条补给路径都停在
   "能打的血线"，不叠加成免费满血。 */
/* 波间补给的**备弹曲线**（三方会议结论：只做后段轻潮汐，不照搬 CS2 的 eco/强起）。
   机制从"固定 +80"改成"补到目标值"：
     - 打得省的人不会囤到溢出（原来会一路涨到 400+，弹药等于没有压力）；
     - 打得费的人一定补得上（目标值本身就是下限，不会出现打不动的硬卡死）。
   曲线：清完 wave2 补到 120（前段宽松）、wave4 补到 75（开始注意点射）、
   wave5 补到 45（最紧，但 45×26=1170 点伤害够清第 5 波 9 人）。
   副武器单独给 48 发下限，是"绝对打不死"的硬兜底。
   血那条规则一个字没改（cap 80 = 能打的血线，不是免费满血）。 */
const AMMO_TIDE = { 1: 120, 2: 120, 3: 105, 4: 75, 5: 45, 6: 30 };
/* 本波开局血量：波末用来判断"这一波是不是被打惨了" */
let waveStartHp = PLAYER_MAX_HP;
function resupply(addHp, cap) {
  /* 备弹潮汐吃难度：新手 ×1.35（打不准也够用），老兵 ×0.80（省着打） */
  const ammoMul = DIFF.ammoMul || 1;
  const tide = Math.round((AMMO_TIDE[wave] != null ? AMMO_TIDE[wave] : 120) * ammoMul);
  /* 惨状补偿（CS2「连败补偿」$500/回合、上限 $3500 的翻译：输得越惨拿得越多，防雪崩）。
     条件是二选一：本波掉了超过 40 点血，或者备弹已经打到 0。
     满足就额外多给 20 发 —— 这样"打得费的人一定补得上"是数学保证，
     不是靠目标值的运气。上限仍然是"下一波开局够打"，不是白送满弹。 */
  const battered = (waveStartHp - playerHp) > 40 || weaponRifle.reserve === 0;
  const target = tide + (battered ? 20 : 0);
  /* 两把枪都要补：以前只补给"当前手里那把"，玩家用手枪清完一波后
     步枪备弹还是空的，下一波开局就是空枪。 */
  weaponRifle.reserve = Math.max(weaponRifle.reserve, target);
  weaponPistol.reserve = Math.max(weaponPistol.reserve, Math.round(48 * ammoMul));
  /* 只往上补：原来写 Math.min(cap, hp + addHp)，玩家血量本来就高于 cap 时
     （长空档脱战回血到 90+）会被这次补给**降到** 80 —— 补血反而掉血。
     cap 是"能补到多高"，不是"补完必须不超过多少"。 */
  playerHp = Math.max(playerHp, Math.min(cap, playerHp + addHp));
  hud.updateHp(playerHp, PLAYER_MAX_HP);
}

/* 弹药耗尽的兜底 v2（用户 2026-11-10 实测反馈："子弹打没了就没办法了"）
   上一版规则是「**两把枪同时全空**才给一次」，问题是：
     · 手机上没有切枪按钮（同一天报的"无法选择枪械"），玩家根本不知道还有第二把枪；
     · 所以现实里他只会看到"手上这把没子弹了"，而另一把满着 → 兜底一次都不触发。
   v2 改成按**单把枪**判定：任一把彻底空就给一小包，12 秒冷却、每波最多 3 次。
   这样既不会把资源管理抹平（一波最多 +45 发），也不会让人卡在"没子弹也没路"。 */
let emergencyWave = -1;
let emergencyCount = 0;
let nextEmergencyAt = 0;
const EMERGENCY = { maxPerWave: 3, cooldownMs: 12000, rifle: 15, pistol: 10 };
function checkAmmoStarvation(nowMs) {
  if (matchState !== 'fight') return;
  if (emergencyWave !== wave) { emergencyWave = wave; emergencyCount = 0; nextEmergencyAt = 0; }
  const now = Number.isFinite(nowMs) ? nowMs : performance.now();
  if (now < nextEmergencyAt) return;
  if (emergencyCount >= EMERGENCY.maxPerWave) return;
  const rifleDry = weaponRifle.ammo + weaponRifle.reserve <= 0;
  const pistolDry = weaponPistol.ammo + weaponPistol.reserve <= 0;
  if (!(rifleDry || pistolDry)) return;
  emergencyCount += 1;
  nextEmergencyAt = now + EMERGENCY.cooldownMs;
  /* 新手档给双倍：这一档的目的就是"别让人卡住" */
  const mul = DIFF.key === 'easy' ? 2 : 1;
  if (rifleDry) weaponRifle.reserve = EMERGENCY.rifle * mul;
  if (pistolDry) weaponPistol.reserve = EMERGENCY.pistol * mul;
  hud.toast(rifleDry && pistolDry
    ? '弹药告急 · 翻出一盒散装奶弹'
    : '枪空了 · 摸到一盒散装奶弹（Q / 切枪键可换另一把）', 2400);
  audio.uiClick();
}

function onWaveCleared() {
  if (MISSION.state === 'wave1') {
    /* 第 1 波清完：核心出现 + A 口亮起（先给退路，别人才敢贪） */
    MISSION.state = 'core';
    coreGroup.visible = true;
    padA.group.visible = true;
    hud.toast('核心已就位 · 南侧撤离口已开启', 2200);
    /* 这一段没有排队的下一波（玩家自己去拿核心），所以只给"打完了"的声音标点、不开回血窗口：
       拿核心期间场上没敌人，脱战回血本来就会生效。 */
    audio.waveClear(1600);
    return;
  }
  if (MISSION.state === 'wave2') {
    /* 第 2 波清完不是直接放行：再来一波两翼夹击，玩家必须真的在场地里跑一段。
       这一段是整局"时长与紧张感"的主要来源，光靠第 1 波和第 2 波只有三分钟。 */
    MISSION.state = 'wave3';
    resupply(20, 80);
    /* 波间喘息期：1.5s → 3.5s（C 方案）。toast 文案交给 startBreather 统一带倒计时，
       这里不再单独 toast，否则两条提示会互相盖掉。 */
    scheduleWave(3, 3500, '第 2 波已清 · 两翼增援');
    return;
  }
  if (MISSION.state === 'wave3') {
    /* 第 3 波清完不再直接刷第 4 波：两翼的两个奶阀要玩家亲自去开。
       这一段把玩家从掩体后面撵出来横穿整张图 —— 暴露时间才是这局真正的时长来源。
       拿阀期间不再零敌人：从这一刻起由 updateValveDefense 在两翼就近供兵
       （DESIGN_ARENA_DECISION.md §三），兵力上限 8 个。喘息期仍然只在第 2 个阀
       开完时才开始（见 updateMission）。 */
    MISSION.state = 'valves';
    armValveDefense();
    hud.toast('两翼奶阀还锁着 · 去把它们打开', 2600);
    return;
  }
  if (MISSION.state === 'wave4') {
    MISSION.state = 'wave5';
    resupply(20, 80);
    scheduleWave(5, 3500, '第 4 波已清 · 近身压力');
    return;
  }
  if (MISSION.state === 'wave5') {
    /* 第 5 波打完，应急照明恢复（和开局那次停电对称） */
    setBlackout(false);
    MISSION.state = 'wave6';
    resupply(20, 80);
    /* 最后一波给最长的一段：玩家要在这 4 秒里决定站位和换弹顺序 */
    scheduleWave(6, 4000, '第 5 波已清 · 最后一波');
    return;
  }
  if (MISSION.state === 'wave6') {
    MISSION.state = 'extract';
    padB.group.visible = true;
    padB.ring.material.color.setHex(0xffb03a);
    padB.lamp.material.color.setHex(0xffb03a);
    hud.toast('正门已解锁 · 现在可以带核心撤离', 2600);
    /* 没有下一波排队，所以只给声音标点、不开回血窗口（撤离期有追兵，开了等于战斗中回血） */
    audio.waveClear(2000);
  }
}

function takeCore() {
  MISSION.coreTaken = true;
  MISSION.alert = 1;
  MISSION.state = 'wave2';
  coreGroup.visible = false;
  hud.toast('拿走了焦糖核心 · 警报响起', 2200);
  audio.uiClick();
  /* 令牌 + 状态双校验：如果这 900ms 内玩家阵亡/重开/提前撤离，
     旧 timer 不许再 startWave(2) —— 否则新一局第 1 波会被第 2 波顶掉。 */
  scheduleWave(2, 900);
  hud.toast('增援到了', 1400);
}

function spawnRaid(kind) {
  /* 撤离追兵的落点（P0-3 重算）：撤离口搬到北端装卸台脚下 (0,-29)，
     所以追兵从**三条 lane 的北段**压过来 —— 也就是玩家刚才走过的那条路。
     全部距撤离口 > 12 m（下面的 filter 会再过滤一遍），保证不在脸上刷。 */
  const spots = [
    [-14.0, -24.0], [14.0, -24.0], [0.0, -20.0],
    [-24.0, -10.0], [24.0, -10.0], [-34.0, -24.0], [34.0, -24.0]
  ];
  const tagRaid = (e) => { if (e) e.raidTag = 1; return e; };
  if (kind === 'heavy') {
    /* 最后两秒压上的精英：负责"逼玩家停止站桩读条"。
       重装兵 1.15 m/s，从 (0,-20) 到撤离口 9 m ≈ 8 s —— 到不了，只能在外圈开火
       （heavy.attackRange 9.5），给玩家留了读完那 1.2 秒的余地。 */
    tagRaid(enemyMgr.spawn('heavy', 0, -20.0, Math.PI));
    hud.toast('重装兵压上来了 · 别停', 1800);
    return;
  }
  const pool = spots.filter(([x, z]) => Math.hypot(x - EXIT_B_POS.x, z - EXIT_B_POS.z) > 12);
  for (let i = 0; i < 2; i += 1) {
    const sp = pool[(Math.random() * pool.length) | 0] || [0, -8];
    tagRaid(enemyMgr.spawn('rusher', sp[0], sp[1], Math.PI));
  }
}

function finishMission(kind) {
  MISSION.state = 'done';
  matchState = 'won';
  const greedy = kind === 'greedy';
  const t = fmtElapsed(matchElapsedSec());
  /* 两种撤离的文案必须分开（用户 2026-11-10 指出）：
     提前撤离 = 只带走了自己、奶站还在运转，**不能说"奶站安全了"**；
     只有带核心走完 B 口才叫"清完 N 波 · 奶站安全了"。
     波数用真实 wave，不许再用 1/2 这种魔法数。 */
  const sub = greedy
    ? '清完 ' + wave + ' 波 · 奶站安全了 · 用时 ' + t
    : '提前撤离 · 只带走了自己 · 第 ' + wave + ' 波就撤了 · 奶站还在运转 · 用时 ' + t;
  hud.showEnd(true, wave, sub, greedy ? 'greedy' : 'early');
  releaseLock();
}

/**
 * 玩家阵亡。
 * 这条路径以前**只有调用、没有定义** —— HP 归零时直接抛 "loseMatch is not defined"，
 * requestAnimationFrame 链断掉，玩家看到的就是"人死了，画面冻住，没有结算也没有再来一局"。
 */
function loseMatch(reason) {
  if (matchState !== 'fight') return;
  matchState = 'lost';
  deadTimer = 0;
  input.paused = true;
  clearHeld();
  hud.hideInteract();
  hud.showEnd(false, wave, (reason || '再来一次') + ' · 坚持了 ' + fmtElapsed(matchElapsedSec()), 'lost');
  /* 必须把鼠标交还：结算面板上的"再来一局"要用鼠标点，
     指针还锁着的话玩家连按钮都碰不到。 */
  releaseLock();
  audio.hurt();
}

/* ============================================================
   目标指示（用户 2026-11-10："新手第一次玩没有指引，根本不知道奶阀、
   核心、撤离点是什么、在哪里"）
   ------------------------------------------------------------
   开场简报回答"这是什么"（见开始遮罩），这里回答"现在该往哪走"：
   HUD 顶部一行短语 + 一个八方向箭头 + 直线距离。
   为什么用"距离 + 箭头"而不是小地图：这张图 120×80、三条 lane，
   小地图会把玩家注意力从准星上撕走（COD 系列也只用罗盘刻度）；
   一个箭头足够回答"我要往左还是往右"。
   ============================================================ */
function objectiveTarget() {
  const s = MISSION.state;
  if (s === 'core') return { text: '取配方核心 · 双罐之间的过道', pos: CORE_POS, done: false };
  if (s === 'valves') {
    const left = valves.filter((v) => !v.opened);
    if (!left.length) return null;
    let best = left[0];
    let bd = Infinity;
    for (const v of left) {
      const d = (v.pos.x - player.pos.x) ** 2 + (v.pos.z - player.pos.z) ** 2;
      if (d < bd) { bd = d; best = v; }
    }
    return { text: '开奶阀（剩 ' + left.length + '）· ' + best.name, pos: best.pos, done: false };
  }
  if (s === 'extract') {
    /* 没取核心时 B 口不开，提示也只能指向 A 口 —— 否则玩家会一路跑到北端发现没反应 */
    const cands = MISSION.coreTaken ? [EXIT_A_POS, EXIT_B_POS] : [EXIT_A_POS];
    let best = cands[0];
    let bd = Infinity;
    for (const p of cands) {
      const d = (p.x - player.pos.x) ** 2 + (p.z - player.pos.z) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return { text: '撤离 · 站进光圈按住交互', pos: best, done: false };
  }
  if (s === 'done') return { text: '已撤离', pos: null, done: true };
  /* 清场阶段没有坐标可指（目标是"把这波打完"），只给一行文字 */
  return { text: '清场 · 第 ' + wave + ' 波', pos: null, done: false };
}

let _lastObjKey = '';
function updateObjectiveHud() {
  if (matchState !== 'fight') { hud.updateObjective(null); _lastObjKey = ''; return; }
  const o = objectiveTarget();
  if (!o) { hud.updateObjective(null); return; }
  if (!o.pos) { hud.updateObjective(o.text, null, 0, o.done); return; }
  const dx = o.pos.x - player.pos.x;
  const dz = o.pos.z - player.pos.z;
  const dist = Math.hypot(dx, dz);
  /* 玩家 forward = (-sin yaw, 0, -cos yaw)：目标方位角 = atan2(dx, -dz)，
     再减去玩家方位（-yaw）得到"相对正前方"的顺时针角，箭头 ▲ 直接转这个角。 */
  const rel = (Math.atan2(dx, -dz) + player.yaw) * 180 / Math.PI;
  const norm = ((rel + 540) % 360) - 180;
  hud.updateObjective(o.text, dist, norm, o.done);
}

function updateMission(dtMs) {
  /* 交互读条按真实时间计，不按帧累加。
     低帧设备（或后台标签页）下 dtMs 累加会明显慢于真实时间：
     实测 12 秒的撤离读条在 15fps 的机器上按住 12.6 秒都没走完。
     上限 200ms 是为了防止切回前台时时间跳变一次补满。 */
  const nowMs = performance.now();
  const realDt = MISSION.lastT ? Math.min(200, nowMs - MISSION.lastT) : 0;
  MISSION.lastT = nowMs;

  if (matchState !== 'fight' || MISSION.state === 'done') {
    hud.hideInteract();
    return;
  }
  const holdingE = input.keys.has('KeyE');

  /* 奶阀阶段：两个都打开才放第 4 波。按住 E 1.8 秒，中途松手会回落。 */
  if (MISSION.state === 'valves') {
    let opened = 0;
    for (const v of valves) {
      if (v.opened) { opened += 1; continue; }
      const near = dist2D(v.pos, player.pos) < REACH;
      if (near && holdingE) v.hold = Math.min(VALVE_HOLD, v.hold + realDt);
      else v.hold = Math.max(0, v.hold - realDt * 1.2);
      /* 手轮一直慢慢转：玩家一眼能看出"这玩意儿是能操作的" */
      v.wheel.rotation.z += realDt * 0.0025;
      if (near) {
        hud.showInteract('按住 E 打开' + v.name, v.hold / VALVE_HOLD, 'valve');
      }
      if (v.hold >= VALVE_HOLD) {
        v.opened = true;
        v.hold = 0;
        v.wheelMat.color.setHex(0x1e6b4a);
        v.wheelMat.emissive.setHex(0x45e08a);
        v.wheelMat.emissiveIntensity = 0.9;
        audio.uiClick();
        hud.toast(v.name + ' 已打开', 1300);
        opened += 1;
      }
    }
    if (dist2D(valves[0].pos, player.pos) >= REACH && dist2D(valves[1].pos, player.pos) >= REACH) {
      hud.hideInteract();
    }
    /* 供兵：把这一段原本的零敌人窗口改成两翼阵地战（DESIGN_ARENA_DECISION.md §三）。
       放在开阀统计之后、双阀判定之前 —— 本帧刚开完的那个阀不再供兵，
       而双阀一开就会走进下面那个分支把闸关掉。 */
    if (opened < 2) updateValveDefense();
    if (opened >= 2) {
      MISSION.state = 'wave4';
      /* 立刻停兵并把这一阶段残留的人撤掉，3.5 秒喘息窗口必须是干净的
         （见 stopValveDefense 的注释）。 */
      stopValveDefense();
      resupply(20, 80);
      /* 波间喘息期：双阀开完到第 4 波，1.4s → 3.5s。
         这里原来是一个 setTimeout(1400) + 手工 startWave(4) —— 和 F7 同一个病：
         setTimeout 走真实时间，面板一开就会在暂停里把下一波放出来。
         现在统一走 scheduleWave（游戏时钟），暂停期间窗口和波次一起停。 */
      scheduleWave(4, 3500, '双阀已开 · 第 4 波');
    }
    return;
  }

  /* 核心：靠近 2.6m 且按住 E 1.2s */
  if (MISSION.state === 'core' && !MISSION.coreTaken) {
    const near = dist2D(CORE_POS, player.pos) < REACH;
    if (near) {
      if (holdingE) {
        MISSION.hold += realDt;
        hud.showInteract('按住 E 取走核心', MISSION.hold / CORE_HOLD, 'core');
        if (MISSION.hold >= CORE_HOLD) { MISSION.hold = 0; takeCore(); }
      } else {
        MISSION.hold = Math.max(0, MISSION.hold - realDt * 0.8);
        hud.showInteract('按住 E 取走核心', MISSION.hold / CORE_HOLD, 'core');
      }
      return;
    }
  }

  /* 撤离 A：早撤，5 秒，无刷怪 */
  if ((MISSION.state === 'core' || MISSION.state === 'extract') && dist2D(EXIT_A_POS, player.pos) < REACH) {
    if (holdingE) {
      MISSION.extractT += realDt;
      hud.showInteract('撤离中 · 提前撤离', MISSION.extractT / EXIT_A_HOLD, 'extract');
      if (MISSION.extractT >= EXIT_A_HOLD) finishMission('early');
    } else {
      MISSION.extractT = Math.max(0, MISSION.extractT - realDt * 0.5);
      hud.showInteract('按住 E 撤离', MISSION.extractT / EXIT_A_HOLD, 'extract');
    }
    return;
  }

  /* 撤离 B：贪完再撤，8 秒，第 3/6 秒刷怪 */
  if (MISSION.state === 'extract' && dist2D(EXIT_B_POS, player.pos) < REACH) {
    if (holdingE) {
      MISSION.extractT += realDt;
      if (MISSION.raided === 0 && MISSION.extractT > 3000) { MISSION.raided = 1; spawnRaid(); }
      if (MISSION.raided === 1 && MISSION.extractT > 6000) { MISSION.raided = 2; spawnRaid(); }
      if (MISSION.raided === 2 && MISSION.extractT > 7100) { MISSION.raided = 3; spawnRaid('heavy'); }
      hud.showInteract('撤离中 · 带核心', MISSION.extractT / EXIT_B_HOLD, 'extract');
      if (MISSION.extractT >= EXIT_B_HOLD) finishMission('greedy');
    } else {
      MISSION.extractT = Math.max(0, MISSION.extractT - realDt * 0.5);
      hud.showInteract('按住 E 撤离', MISSION.extractT / EXIT_B_HOLD, 'extract');
    }
    return;
  }

  /* 都不在交互范围：进度慢慢掉，提示消失 */
  MISSION.hold = Math.max(0, MISSION.hold - realDt * 0.8);
  MISSION.extractT = Math.max(0, MISSION.extractT - realDt * 0.5);
  hud.hideInteract();
}

function restartMatch() {
  MISSION.state = 'wave1';
  MISSION.coreTaken = false;
  MISSION.hold = 0;
  MISSION.extractT = 0;
  MISSION.raided = 0;
  MISSION.alert = 0;
  coreGroup.visible = false;
  padA.group.visible = false;
  resetValves();
  padB.ring.material.color.setHex(0x5a2020);
  padB.lamp.material.color.setHex(0x5a2020);
  padB.group.visible = false;
  hud.hideInteract();
  pendingSpawns = [];
  /* 不要把 waveEpoch 归零 —— 它必须单调递增。
     归零会让"重开后的第 1 波"和"上一局第 1 波的补位 timer"拿到同一个号码，
     那个过期的 setTimeout 就会绕过检查去 pump 新一波的队列。 */
  cancelPendingWave();   // 上一局排队的波次不许带进新一局
  stuckWatch.clear();
  /* 阵亡时把 input.paused 打开了，重开必须放回去，否则重开一局也动不了 */
  input.paused = false;
  deadTimer = 0;
  /* 重开时把调试第三人称彻底收掉：否则 camera 还开着 layer 1，
     第一人称会突然看见自己的头（layer 1 只有调试机位才该打开）。 */
  if (thirdCam) {
    thirdCam = null;
    camera.layers.disable(1);
  }
  matchState = 'fight';
  invulnUntil = performance.now() + 800;
  playerHp = PLAYER_MAX_HP;
  deadTimer = 0;
  matchStartAt = performance.now();   // 计时从"再来一局"这一下重新开始
  clearHitstop();                     // 上一局残留的顿帧不许带进新一局
  panelCloseEpoch += 1;               // 作废"关面板→立刻重开"路径上的旧回调
  player.reset();
  /* 两把枪都回到出厂状态（弹匣满、备弹满、取消换弹），再把指针切回步枪 */
  weaponRifle.resetAll();
  weaponPistol.resetAll();
  weapon = weaponRifle;
  for (const w of [weaponRifle, weaponPistol]) {
    if (w.rig) w.rig.visible = (w === weaponRifle);
  }
  const ammoLbl = document.querySelector('#ammo .lbl');
  if (ammoLbl) ammoLbl.textContent = weapon.name;
  startWave(1);
  hud.hideEnd();
  hud.updateHp(playerHp, PLAYER_MAX_HP);
  requestLock();
}

startWave(1);
hud.updateHp(playerHp, PLAYER_MAX_HP);

initInput(canvas);

const btnRestartEl = document.getElementById('btnRestart');
if (btnRestartEl) {
  btnRestartEl.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    restartMatch();
  });
}

/* ============================================================
   设置面板
   ============================================================ */
const panel = document.getElementById('panel');
const btnSettings = document.getElementById('btnSettings');
const btnClose = document.getElementById('btnClose');
const btnReset = document.getElementById('btnReset');
const sensRange = document.getElementById('sensRange');
const sensVal = document.getElementById('sensVal');
const adsRange = document.getElementById('adsRange');
const adsVal = document.getElementById('adsVal');
const fovRange = document.getElementById('fovRange');
const fovVal = document.getElementById('fovVal');
const hueRange = document.getElementById('hueRange');
const hueVal = document.getElementById('hueVal');
const adsModeSeg = document.getElementById('adsModeSeg');
const bindList = document.getElementById('bindList');

function applyCrosshairHue(h) {
  const ch = document.getElementById('crosshair');
  if (!ch) return;
  ch.querySelectorAll('i').forEach((i) => {
    if (i.classList.contains('dot')) return;
    i.style.background = `hsl(${h} 72% 90%)`;
  });
}

/* 色相角对人没有意义（"42°" 谁知道是什么颜色），配一个色名 + 实时色块 */
const HUE_NAMES = [
  [15, '赤红'], [40, '橙'], [55, '琥珀'], [70, '金'], [90, '黄绿'],
  [140, '草绿'], [175, '青'], [200, '天蓝'], [230, '蓝'], [260, '靛'],
  [290, '紫'], [320, '品红'], [345, '玫红'], [361, '赤红']
];
function hueName(h) {
  const v = ((h % 360) + 360) % 360;
  for (const [max, name] of HUE_NAMES) if (v < max) return name;
  return '赤红';
}
function refreshHueUi(h) {
  if (hueVal) hueVal.textContent = h + '° ' + hueName(h);
  const sw = document.getElementById('hueSwatch');
  if (sw) {
    sw.style.background = `hsl(${h} 72% 62%)`;
    sw.style.boxShadow = `0 0 8px hsl(${h} 80% 60% / .8)`;
  }
}

function syncPanel() {
  if (sensRange) { sensRange.value = String(Math.round(SETTINGS.sensMul * 100)); sensVal.textContent = SETTINGS.sensMul.toFixed(2) + '×'; }
  if (adsRange) { adsRange.value = String(Math.round(SETTINGS.adsMul * 100)); adsVal.textContent = SETTINGS.adsMul.toFixed(2) + '×'; }
  if (fovRange) { fovRange.value = String(SETTINGS.fov); fovVal.textContent = SETTINGS.fov + '°'; }
  if (hueRange) { hueRange.value = String(SETTINGS.crosshairHue); refreshHueUi(SETTINGS.crosshairHue); }
  if (adsModeSeg) {
    adsModeSeg.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === SETTINGS.adsMode);
    });
  }
  const sms = document.getElementById('sprintModeSeg');
  if (sms) {
    sms.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === (SETTINGS.sprintMode || 'hold'));
    });
  }
  /* 触屏冲刺按钮的副标题必须跟着 sprintMode 走（用户 2026-11-10 报的 bug）：
     index.html 里 #btnSprint 的 <small> 原本硬编码成「按住」，
     所以手游选了「点一下切换」之后，按钮还在教玩家按住 —— 两处说法自相矛盾。 */
  const sprintHint = document.querySelector('#btnSprint small');
  if (sprintHint) {
    sprintHint.textContent = (SETTINGS.sprintMode || 'hold') === 'toggle' ? '点击' : '按住';
  }
  const cms = document.getElementById('crouchModeSeg');
  if (cms) {
    cms.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === (SETTINGS.crouchMode || 'hold'));
    });
  }
  const rcs = document.getElementById('rightClickSeg');
  if (rcs) {
    rcs.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', (b.dataset.rc === '1') === !!SETTINGS.disableRightClick);
    });
  }
  const qs = document.getElementById('qualitySeg');
  if (qs) {
    qs.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.q === (SETTINGS.quality || 'auto'));
    });
  }
  /* 操作方式（键鼠 / 触屏）：触摸屏笔记本自动识别会判成手机，
     这里给一个手动兜底。选了之后需要重载才生效（IS_TOUCH 是模块加载时算的常量）。 */
  const ums = document.getElementById('uiModeSeg');
  if (ums) {
    ums.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.ui === (SETTINGS.uiMode || 'auto'));
    });
  }
  applyCrosshairHue(SETTINGS.crosshairHue);
  /* 注意：这里**不要** renderBindList()。键位列表有 11 行、每行两次 innerHTML，
     重建一次就是几十次 DOM 操作。以前它挂在 syncPanel 里，而灵敏度/ADS 滑块的
     input 事件每次都会调 syncPanel —— 手指拖一秒就是上百次重建，手机上必卡。
     现在只在打开面板、绑定的键变化、恢复默认这三处显式调用。 */
}

let listeningAction = null;

function renderBindList() {
  if (!bindList) return;
  bindList.innerHTML = '';
  Object.keys(BIND_LABELS).forEach((action) => {
    const row = document.createElement('div');
    row.className = 'bindrow' + (listeningAction === action ? ' listening' : '');
    row.dataset.action = action;
    row.innerHTML = `<span>${BIND_LABELS[action]}</span><span class="k">${
      listeningAction === action ? '按下新键…' : prettyKey(SETTINGS.binds[action])
    }</span>`;
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      listeningAction = (listeningAction === action) ? null : action;
      renderBindList();
    });
    bindList.appendChild(row);
  });
}

/* 监听重绑定：键盘 + 鼠标 */
function onRebindKey(e) {
  if (!listeningAction) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.code === 'Escape') { listeningAction = null; renderBindList(); return; }
  bindAction(listeningAction, e.code);
}
function onRebindMouse(e) {
  if (!listeningAction) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.button > 2) return;
  bindAction(listeningAction, 'Mouse' + e.button);
}
function bindAction(action, code) {
  /* 解掉重复绑定 */
  Object.keys(SETTINGS.binds).forEach((a) => {
    if (a !== action && SETTINGS.binds[a] === code) SETTINGS.binds[a] = '';
  });
  SETTINGS.binds[action] = code;
  saveSettings();
  listeningAction = null;
  renderBindList();
  hud.toast(BIND_LABELS[action] + ' → ' + prettyKey(code), 1200);
}
window.addEventListener('keydown', onRebindKey, true);
window.addEventListener('mousedown', onRebindMouse, true);

function openPanel() {
  panel.classList.add('on');
  input.paused = true;
  clearHeld();
  releaseLock();
  panelCloseEpoch += 1;   // 作废上一次关面板时挂的延时回调
  syncPanel();
  renderBindList();   // 键位列表只在打开面板时重建一次
}
function closePanel() {
  panel.classList.remove('on');
  listeningAction = null;
  if (matchState === 'fight' && !IS_TOUCH) {
    /* 面板打开时 releaseLock() 把鼠标交还了，关掉必须重新拿回来。
       以前这里只清 input.paused，于是 input.locked 永远是 false：
       onMouseMove 直接 return（视角卡死），guardLockState 也发现不了
       （两边都是 false，判定"状态一致"）。桌面端点一次设置就废掉视角。

       代数令牌：这 120ms 里玩家可能已经点了"再来一局"（restartMatch 会重新 requestLock），
       旧回调再去判锁只会误伤 —— 拿到锁就多设一次 paused=false（无害），
       没拿到就 pauseGame 把重开后的局冻住（有害）。令牌不匹配直接作废。 */
    const epoch = ++panelCloseEpoch;
    requestLock();
    setTimeout(() => {
      if (epoch !== panelCloseEpoch) return;
      if (document.pointerLockElement === canvas) {
        input.paused = false;
        if (pausedByBlur) {
          pausedByBlur = false;
          if (pauseMaskEl) pauseMaskEl.classList.remove('on');
        }
      } else {
        /* 锁没回来就明确停在遮罩上，别让人对着一个转不动的画面猜 */
        pauseGame('lockfail');
      }
    }, 120);
  } else {
    input.paused = false;
  }
}

btnSettings.addEventListener('click', (e) => { e.stopPropagation(); audio.uiClick(); openPanel(); });
btnClose.addEventListener('click', (e) => { e.stopPropagation(); audio.uiClick(); closePanel(); });
btnReset.addEventListener('click', (e) => {
  e.stopPropagation();
  resetSettings();
  applyQuality();       // 画质档位也是默认值的一部分，必须真的应用回去
  syncPanel();
  renderBindList();     // 键位也还原了，列表要重建
  hud.toast('已恢复默认设置', 1200);
});

sensRange.addEventListener('input', () => {
  SETTINGS.sensMul = Number(sensRange.value) / 100;
  applySettings();
  /* 只更新这一行的数字，不调 syncPanel（那会连带重建键位列表） */
  if (sensVal) sensVal.textContent = SETTINGS.sensMul.toFixed(2) + '×';
});
adsRange.addEventListener('input', () => {
  SETTINGS.adsMul = Number(adsRange.value) / 100;
  applySettings();
  if (adsVal) adsVal.textContent = SETTINGS.adsMul.toFixed(2) + '×';
});
fovRange.addEventListener('input', () => {
  SETTINGS.fov = Number(fovRange.value);
  applySettings();
  fovVal.textContent = SETTINGS.fov + '°';
  /* 立刻写进相机：不等下一帧的 lerp，拖动时就能看到变化 */
  player.fov = THREE.MathUtils.lerp(SETTINGS.fov, FEEL.fovAds, player.adsBlend);
  camera.fov = player.fov;
  camera.updateProjectionMatrix();
});
hueRange.addEventListener('input', () => {
  SETTINGS.crosshairHue = Number(hueRange.value);
  applySettings();
  refreshHueUi(SETTINGS.crosshairHue);
  applyCrosshairHue(SETTINGS.crosshairHue);
});
adsModeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  SETTINGS.adsMode = b.dataset.mode;
  saveSettings();
  syncPanel();
  hud.toast(SETTINGS.adsMode === 'toggle' ? '开镜：点一下开 / 再点关' : '开镜：按住才开', 1400);
});

/* 冲刺方式：按住 / 点一下切换 */
const sprintModeSeg = document.getElementById('sprintModeSeg');
if (sprintModeSeg) sprintModeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  SETTINGS.sprintMode = b.dataset.mode;
  saveSettings();
  input.sprintHeld = false;
  input.sprintToggle = false;
  syncPanel();
  hud.toast(SETTINGS.sprintMode === 'toggle' ? '冲刺：点一下开 / 再点关' : '冲刺：按住才冲', 1400);
});
/* 蹲下方式：按住 / 点一下切换 */
const crouchModeSeg = document.getElementById('crouchModeSeg');
if (crouchModeSeg) crouchModeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  SETTINGS.crouchMode = b.dataset.mode;
  saveSettings();
  input.crouchHeld = false;
  syncPanel();
  hud.toast(SETTINGS.crouchMode === 'toggle' ? '蹲：点一下蹲 / 再点起' : '蹲：按住才蹲', 1400);
});

/* 鼠标右键：允许开镜 / 完全禁用（触摸板用户可彻底避开系统手势） */
const rightClickSeg = document.getElementById('rightClickSeg');
if (rightClickSeg) rightClickSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  SETTINGS.disableRightClick = b.dataset.rc === '1';
  saveSettings();
  syncPanel();
  hud.toast(SETTINGS.disableRightClick ? '鼠标右键已禁用，请用 Q 开镜' : '鼠标右键可以开镜了', 1600);
});

const qualitySeg = document.getElementById('qualitySeg');
if (qualitySeg) qualitySeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !b.dataset.q) return;
  SETTINGS.quality = b.dataset.q;
  applyQuality();
  saveSettings();
  syncPanel();
  hud.toast('画质：' + (b.textContent || ''), 1200);
});

/* 操作方式（键鼠 / 触屏）：IS_TOUCH 是 config.js 模块加载时算出的常量，
   改设置后必须重载页面才生效 —— 所以这里明确告诉用户「刷新后生效」，
   不做假动作（假装切了但 UI 没变，比不切更让人困惑）。 */
const uiModeSeg = document.getElementById('uiModeSeg');
if (uiModeSeg) uiModeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !b.dataset.ui) return;
  SETTINGS.uiMode = b.dataset.ui;
  saveSettings();
  syncPanel();
  hud.toast('操作方式：' + (b.textContent || '') + ' —— 刷新页面后生效', 2400);
});

/* 面板打开时按 Esc 关闭 */
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && panel.classList.contains('on')) {
    e.stopPropagation();
    closePanel();
  }
}, true);

/* ============================================================
   触屏布局编辑（学和平精英：拖动摆位 + 调大小/透明度）
   ============================================================ */
const touchRoot = document.getElementById('touch');
const layoutBar = document.getElementById('layoutBar');
const lbName = document.getElementById('lbName');
const lbScale = document.getElementById('lbScale');
const lbAlpha = document.getElementById('lbAlpha');
const lbReset = document.getElementById('lbReset');
const lbDone = document.getElementById('lbDone');

let layoutEditing = false;
let layoutSelected = null;

function selectLayoutButton(id) {
  layoutSelected = id;
  document.querySelectorAll('.btn-sel').forEach((e) => e.classList.remove('btn-sel'));
  const el = document.getElementById(id);
  if (el) el.classList.add('btn-sel');
  if (lbName) lbName.textContent = LAYOUT_LABELS[id] || id;
  const cfg = SETTINGS.layout[id];
  if (cfg) {
    if (lbScale) lbScale.value = String(Math.round(cfg.scale * 100));
    if (lbAlpha) lbAlpha.value = String(Math.round(cfg.alpha * 100));
    const vis = document.getElementById('lbVisible');
    if (vis) vis.textContent = cfg.visible === false ? '显示此钮' : '隐藏此钮';
  }
}

/* 对齐吸附：中线 0.5、左右边缘 0.03/0.97，以及其他按钮的中心线 */
const SNAP_THRESHOLD = 0.022;
function snapAxis(v, others) {
  const candidates = [0.5, 0.03, 0.97].concat(others);
  for (let i = 0; i < candidates.length; i += 1) {
    if (Math.abs(v - candidates[i]) <= SNAP_THRESHOLD) return candidates[i];
  }
  return v;
}

function bindLayoutDrag(id) {
  const el = document.getElementById(id);
  if (!el || el.dataset.layoutBound === '1') return;
  el.dataset.layoutBound = '1';

  let dragging = false;
  let startX = 0, startY = 0, originX = 0, originY = 0;

  el.addEventListener('pointerdown', (e) => {
    if (!layoutEditing) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    originX = SETTINGS.layout[id].x;
    originY = SETTINGS.layout[id].y;
    selectLayoutButton(id);
    if (navigator.vibrate) navigator.vibrate(12);
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
  }, true);

  el.addEventListener('pointermove', (e) => {
    if (!dragging || layoutEditing === false) return;
    e.preventDefault();
    e.stopPropagation();

    let nx = originX + (e.clientX - startX) / window.innerWidth;
    let ny = originY + (e.clientY - startY) / window.innerHeight;

    /* 收集其他按钮的位置用于吸附 */
    const othersX = [];
    const othersY = [];
    LAYOUT_IDS.forEach((other) => {
      if (other === id) return;
      const c = SETTINGS.layout[other];
      if (!c || c.visible === false) return;
      othersX.push(c.x);
      othersY.push(c.y);
    });

    nx = snapAxis(Math.min(0.97, Math.max(0.03, nx)), othersX);
    ny = snapAxis(Math.min(0.95, Math.max(0.05, ny)), othersY);

    SETTINGS.layout[id].x = nx;
    SETTINGS.layout[id].y = ny;
    applyLayout();
  }, true);

  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    e.stopPropagation();
    saveSettings();
  };
  el.addEventListener('pointerup', end, true);
  el.addEventListener('pointercancel', end, true);
}

function enterLayoutEdit() {
  closePanel();
  /* 关键：开始遮罩会盖住触屏按钮，进布局编辑必须收起来 */
  const startMask = document.getElementById('start');
  if (startMask) startMask.classList.add('hide');
  layoutEditing = true;
  input.paused = true;
  clearHeld();
  touchRoot.classList.add('on');
  touchRoot.classList.add('editing');
  if (layoutBar) layoutBar.classList.add('on');
  LAYOUT_IDS.forEach((id) => {
    bindLayoutDrag(id);
    const el = document.getElementById(id);
    if (el) el.setAttribute('data-lb-label', LAYOUT_LABELS[id] || id);
  });
  selectLayoutButton('btnFire');
  hud.toast('拖动摆位 · 靠近中线会自动吸附', 2400);
}

function exitLayoutEdit() {
  layoutEditing = false;
  touchRoot.classList.remove('editing');
  if (layoutBar) layoutBar.classList.remove('on');
  document.querySelectorAll('.btn-sel').forEach((e) => e.classList.remove('btn-sel'));
  layoutSelected = null;
  input.paused = false;
  saveSettings();
  hud.toast('布局已保存', 1200);
}

const btnLayoutEdit = document.getElementById('btnLayoutEdit');
const btnLayoutReset2 = document.getElementById('btnLayoutReset2');
if (btnLayoutEdit) btnLayoutEdit.addEventListener('click', (e) => { e.stopPropagation(); enterLayoutEdit(); });
if (btnLayoutReset2) btnLayoutReset2.addEventListener('click', (e) => {
  e.stopPropagation();
  resetLayout();
  syncPanel();
  hud.toast('布局已恢复默认', 1300);
});
if (lbDone) lbDone.addEventListener('click', (e) => { e.stopPropagation(); exitLayoutEdit(); });
if (lbReset) lbReset.addEventListener('click', (e) => {
  e.stopPropagation();
  resetLayout();
  if (layoutSelected) selectLayoutButton(layoutSelected);
  hud.toast('全部按钮已恢复默认', 1300);
});

const lbVisible = document.getElementById('lbVisible');
const lbResetOne = document.getElementById('lbResetOne');
if (lbVisible) lbVisible.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!layoutSelected) return;
  const cfg = SETTINGS.layout[layoutSelected];
  cfg.visible = cfg.visible === false;
  applyLayout();
  saveSettings();
  lbVisible.textContent = cfg.visible === false ? '显示此钮' : '隐藏此钮';
  hud.toast((LAYOUT_LABELS[layoutSelected] || '') + (cfg.visible === false ? ' 已隐藏' : ' 已显示'), 1100);
});
if (lbResetOne) lbResetOne.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!layoutSelected) return;
  resetOneLayout(layoutSelected);
  selectLayoutButton(layoutSelected);
  hud.toast('已重置' + (LAYOUT_LABELS[layoutSelected] || ''), 1100);
});
if (lbScale) lbScale.addEventListener('input', () => {
  if (!layoutSelected) return;
  SETTINGS.layout[layoutSelected].scale = Number(lbScale.value) / 100;
  applyLayout();
  saveSettings();
});
if (lbAlpha) lbAlpha.addEventListener('input', () => {
  if (!layoutSelected) return;
  SETTINGS.layout[layoutSelected].alpha = Number(lbAlpha.value) / 100;
  applyLayout();
  saveSettings();
});

applyLayout();

/* ---------- 失焦暂停 ----------
   玩家切出窗口时：世界立刻停、鼠标立刻还回去、屏幕上留一句"已暂停"。
   这是唯一不依赖文字解释的"认领"——他切回来看到停住了，就知道问题在游戏这边，
   不会去拔鼠标线、更不会去装杀毒。 */
const pauseMaskEl = document.getElementById('pauseMask');
let pausedByBlur = false;
let pauseReason = '';
/* closePanel 的延时回调用它作废跨局竞态 */
let panelCloseEpoch = 0;

function setMaskText(title, sub) {
  if (!pauseMaskEl) return;
  const t = pauseMaskEl.querySelector('.t');
  const s = pauseMaskEl.querySelector('.s');
  if (t) t.textContent = title;
  if (s) s.textContent = sub;
}

const PAUSE_TEXT = {
  blur: ['已暂停', '窗口失焦 · 点击继续'],
  locklost: ['鼠标已释放', '点击画面重新锁定'],
  lockfail: ['鼠标没锁上', '再点一下画面 · 或按 P 强制重锁']
};

function pauseGame(reason) {
  const r = reason || 'blur';
  if (matchState !== 'fight') return;
  if (pausedByBlur) {
    /* 已经在暂停里，只更新文案：例如先失焦又发现锁没拿到 */
    pauseReason = r;
    const t = PAUSE_TEXT[r] || PAUSE_TEXT.blur;
    setMaskText(t[0], t[1]);
    return;
  }
  pausedByBlur = true;
  pauseReason = r;
  input.paused = true;
  releaseLock();
  clearHeld();
  const txt = PAUSE_TEXT[r] || PAUSE_TEXT.blur;
  setMaskText(txt[0], txt[1]);
  if (pauseMaskEl) pauseMaskEl.classList.add('on');
}

/* 点遮罩只"请求锁"，不立刻恢复游戏。
   以前这里是无条件 pausedByBlur=false + 清遮罩，然后才 requestLock；
   一旦 requestLock 被浏览器拒绝（手势不足 / 被别的程序抢了输入队列），
   就变成"遮罩没了、游戏在跑、视角却完全转不动"——玩家只能以为游戏坏了。 */
function resumeFromPause() {
  if (!pausedByBlur) return;
  requestLock();
}

/* 真正恢复只发生在"锁确实拿到"的那一刻 */
function confirmResume() {
  if (!pausedByBlur) return;
  pausedByBlur = false;
  pauseReason = '';
  input.paused = false;
  if (pauseMaskEl) pauseMaskEl.classList.remove('on');
}

window.addEventListener('blur', () => pauseGame('blur'));

/* 锁在任何情况下掉了（Esc、浏览器自己释放、切屏残留），只要游戏还在跑就暂停 */
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) { confirmResume(); return; }
  pauseGame('locklost');
});

/* 鼠标锁定失败（手势不足 / 权限策略 / 浏览器拒绝）时，把开始遮罩还回去。
   否则玩家会看到"遮罩没了但视角转不动"，只能以为游戏坏了。 */
window.addEventListener('milk:lockfailed', () => {
  if (matchState === 'ready' && startEl) startEl.classList.remove('hide');
  pauseGame('lockfail');
  hud.toast('鼠标锁定失败 · 再点一下画面', 2200);
});
if (pauseMaskEl) pauseMaskEl.addEventListener('click', resumeFromPause);

/**
 * 每帧兜底：pointerlockchange 事件并不是总会派发。
 * 浏览器被别的程序抢了鼠标输入队列（某些外设驱动 / 远程控制 / 覆盖层）时，
 * document.pointerLockElement 已经是 null，而 input.locked 还停在 true ——
 * 玩家看到的就是"视角卡住，同时光标被 ClipCursor 困在窗口里"。这里每帧对齐一次。
 */
function guardLockState() {
  if (matchState !== 'fight') return;
  const real = document.pointerLockElement === canvas;
  /* 顺序很关键：暂停中也要核对"锁是不是其实已经拿到了"。
     以前这里 pausedByBlur 一为真就无条件 return，于是「requestPointerLock 成功、
     但 pointerlockchange 没派发」的场景（浏览器合并事件 / 覆盖层干扰）会永远停在
     "点击画面重新锁定"——因为真正恢复只挂在事件上，玩家点破鼠标也出不来。
     反方向同理：没拿到锁要留在暂停里，靠 requestLock 的 unconfirmed 降级文案提示。 */
  if (pausedByBlur) {
    input.locked = real;
    if (real && !panel.classList.contains('on') && !layoutEditing) confirmResume();
    return;
  }
  /* 面板打开 / 布局编辑时本来就没有锁，再判一次只会把暂停遮罩叠到设置面板上面去 */
  if (panel.classList.contains('on') || layoutEditing) return;
  if (input.locked === real) return;
  input.locked = real;
  if (!real) pauseGame('locklost');
}

/* P：强制重锁一次（锁半死时，exit + 重新 request 往往比等它自己恢复靠谱）。
   必须等一拍再 request，同一个任务里 exit 后立刻 request 会被浏览器忽略。 */
window.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyP') return;
  if (matchState !== 'fight') return;
  e.preventDefault();
  hud.toast('重新锁定鼠标…', 900);
  releaseLock();
  setTimeout(() => requestLock(), 80);
});

/* ---------- 开始遮罩 ---------- */
const startEl = document.getElementById('start');
const startGoEl = document.getElementById('startGo');
const startLoadEl = document.getElementById('startLoad');

/* ---------- 开局选项：难度 + 主武器（用户 2026-11-10 提出） ----------
   为什么放在开始遮罩上：难度改的是**波次路径上的数**（同屏上限 / 敌人血量 / 备弹），
   打到一半再改会出现"这一波已经刷出去的老血条还在，新刷的却是新数值"，
   读起来像 bug。所以开局前定，定完这一局不再变。
   武器选择只决定"手里先拿哪把"：另一把照样在背包里，1/2 键或切枪按钮随时换。 */
const diffSeg = document.getElementById('diffSeg');
const gunSeg = document.getElementById('gunSeg');
const pickHint = document.getElementById('pickHint');
function syncPickUI() {
  const d = DIFFS[SETTINGS.difficulty] || DIFFS.normal;
  if (diffSeg) {
    diffSeg.querySelectorAll('button[data-diff]').forEach((b) => {
      b.classList.toggle('on', b.dataset.diff === d.key);
    });
  }
  if (gunSeg) {
    const gun = SETTINGS.starterWeapon || 'rifle';
    gunSeg.querySelectorAll('button[data-gun]').forEach((b) => {
      b.classList.toggle('on', b.dataset.gun === gun);
    });
  }
  if (pickHint) {
    pickHint.textContent = d.hint + '　|　主武器只决定开局手里拿哪把，另一把随时可切。';
  }
}
if (diffSeg) {
  diffSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-diff]');
    if (!b) return;
    e.stopPropagation();
    applyDifficulty(b.dataset.diff);
    syncPickUI();
    audio.uiClick();
  });
}
if (gunSeg) {
  gunSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-gun]');
    if (!b) return;
    e.stopPropagation();
    SETTINGS.starterWeapon = b.dataset.gun;
    saveSettings();
    syncPickUI();
    audio.uiClick();
  });
}
/* 页面加载就把存档里的难度应用掉：否则第一次进游戏敌人用的还是"标准"数值，
   直到玩家手动点一下难度按钮才生效 —— 那会让"上次选的老兵"悄悄失效。 */
applyDifficulty(SETTINGS.difficulty || 'normal', { keepHp: true });
playerHp = PLAYER_MAX_HP;
syncPickUI();
/* 装载中：点开始 → **下一帧**才真正建 A* 网格，建完才撤遮罩。
   为什么不在点击回调里同步跑：style 改动要等这次 JS 返回后才绘制，
   同步跑的话玩家看到的是"点一下 → 画面顿一下"，看不到任何提示。
   为什么不分帧：分帧会让开局前 N 帧 navPath 返回 null，敌人站着不动，
   而"敌人不动"和"卡在寻路"在 diag 里几乎分不出来 —— 排查成本更高。
   地图 120×80 之后一次 navBuild ≈ 7.05M 次 AABB（几十 ms），一次跑完。 */
let navWarmPending = false;
let navWarmMs = 0;      // 最近一次 navBuild 的耗时（ms），调试口 worldInfo() 里可读
let navWarmCells = 0;   // 网格格子数（验收用：120×80 / cell 0.6 应为 26 800）

function beginFight() {
  startEl.classList.add('hide');
  /* 让通道生效的不只是难度：开局手里那把枪也按玩家的选择来（另一把仍在背包） */
  const wantStart = SETTINGS.starterWeapon === 'pistol' ? weaponPistol : weaponRifle;
  if (weapon !== wantStart) switchWeapon(wantStart);
  /* 把遮罩的文字恢复成"点击进入"：失焦时 main.js:2270 会把遮罩重新显示出来
     （remove('hide')），如果停在"装载中…"上，闪回时文案就是错的。 */
  if (startGoEl) startGoEl.style.display = '';
  if (startLoadEl) startLoadEl.style.display = 'none';
  if (matchState === 'ready') {
    matchState = 'fight';
    invulnUntil = performance.now() + 1200;
    lastHitAt = performance.now();
    matchStartAt = performance.now();   // 计时从点"进入"开始
  }
  hud.toast(IS_TOUCH ? '左侧摇杆移动 · 右侧拖动转视角 · 开火键射击' : '鼠标已锁定 · 右键或 Q 开镜 · Esc 释放鼠标', 2600);
}

/* 2026-11-11：真实安卓上出现过"点了完全没反应"。除 click 再挂一层 pointerdown ——
   某些浏览器（触屏优化 / 第三方壳）会吞掉合成 click，但 pointerdown 一定到。
   250 ms 去重，避免同一次按下既走 pointerdown 又走 click。 */
let __lastStartAt = 0;
startEl.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse') return;      // 桌面交给 click，别双重响应
  __lastStartAt = performance.now();
  onStartMaskTap(e);
});
startEl.addEventListener('click', (e) => {
  if (performance.now() - __lastStartAt < 250) return;
  onStartMaskTap(e);
});
function onStartMaskTap(e) {
  /* 选项按钮（难度/武器）只改设置，不该顺手开局 —— 遮罩整块是 click 区，
     不拦的话点"老兵"就直接进游戏了。 */
  if (e.target && e.target.closest('.seg button')) return;
  audio.unlock();
  requestLock();
  if (matchState === 'ready') {
    /* 遮罩上先写"装载中…"，真正的开打交给下一帧的 frameStep（见上） */
    if (startGoEl) startGoEl.style.display = 'none';
    if (startLoadEl) startLoadEl.style.display = '';
    navWarmPending = true;
    return;
  }
  /* 非首次（结算面板已经收起遮罩的情况）：维持老行为 */
  startEl.classList.add('hide');
}

/* ---------- 音频：切后台挂起 ---------- */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) audio.suspend();
  else audio.resumeIfAllowed();
});

/* ---------- 尺寸 ---------- */
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', onResize);
onResize();

/* ---------- 主循环 ---------- */
let last = performance.now();
let fpsAccum = 0, fpsFrames = 0, fps = 0;
let lastPanelRender = 0;   // 面板打开时按 15fps 限流重画

/* 固定时间步：物理必须跑在 1/60 上，否则高刷/低帧下跳跃高度不一样 */
const FIXED_DT = 1 / 60;
const MAX_STEPS = 5;
let accumulator = 0;
/* 游戏时钟：只在真正推进物理时累加。
   以前用的是 performance.now()（绝对时间），于是打开设置面板暂停 3 秒再关掉，
   第一帧 nowMs - reloadStartAt 就直接跨过整段换弹时间 —— 换弹"瞬间完成"。
   暂停期间这个时钟不走，换弹进度自然也是暂停的。 */
let gameNow = 0;

function simulate(dt, dtMs) {
  const move = getMoveAxis();
  const sprinting = isSprinting() && move.z > 0.2;
  const crouch = consumeCrouch();
  const jumpPressed = input.jumpQueued;
  input.jumpQueued = false;

  if (input.reloadQueued) {
    input.reloadQueued = false;
    if (weapon.startReload(gameNow)) hud.toast('换弹', 900);
  }

  /* 切枪（触屏按钮置的请求）：在输入层只置标志，这里才碰武器对象。
     换弹中直接切会把换弹进度丢掉 —— 和 CoD 一致，允许切，但取消换弹。 */
  if (input.swapQueued) {
    input.swapQueued = false;
    switchWeapon(weapon === weaponRifle ? weaponPistol : weaponRifle);
  }

  /* 跳跃时 player 会请求松掉蹲键：不然「蹲着跳」和「滑铲跳」落地后
     会因为按键还按着而立刻又蹲下去 */
  if (player.requestCrouchRelease) {
    player.requestCrouchRelease = false;
    input.crouchHeld = false;
  }

  player.update(dt, dtMs, move, sprinting, crouch, jumpPressed);
  updateMission(dtMs);
  /* 换弹时禁止开镜：CoD 里换弹会强制退镜，我们的 ADS 是混合量，直接把意图掐掉 */
  weapon.update(dt, dtMs, gameNow, input.firing, input.ads && !weapon.reloading);
  /* 换弹时相机跟着下沉：取换弹曲线里的 rz 当作下压量（0.37rad 顶点 -> 约 0.9 度） */
  const rp = weapon.reloading ? weapon.reloadPose(gameNow) : null;
  player.camDip = rp ? Math.max(0, rp.rz) * 0.042 : 0;
  weapon.updateTargets(dtMs, gameNow);

  /* 敌人 AI：只在战斗进行时推进，胜负已定就冻住 */
  if (matchState === 'fight') {
    enemyMgr.update(dt, dtMs, player, world.colliders);
    /* 死锁兜底：400ms 扫一次就够，别在物理步里每帧遍历 */
    const nowGuard = performance.now();
    if (nowGuard - lastGuardAt > 400) {
      lastGuardAt = nowGuard;
      guardStuckEnemies(nowGuard);
    }
  }
}

function frameStep(now) {
  window.__FRAME_AT__ = now;
  window.__FRAME_COUNT__ = (window.__FRAME_COUNT__ || 0) + 1;
  const dtMs = Math.min(now - last, 100);
  last = now;

  /* 开始遮罩的"装载中…"：点开始的下一帧在这里一次跑完 navBuild，然后才开打。
     放在 frameStep 最前面（在暂停/面板分支之前），这样即使窗口失焦被
     pausedByBlur 挡住，装载也不会被无限推迟 —— 否则 diag 里点完开始
     会一直停在 ready 状态。 */
  if (navWarmPending) {
    navWarmPending = false;
    const tWarm = performance.now();
    const navState = warmNav(world.colliders);
    navWarmMs = Math.round(performance.now() - tWarm);
    navWarmCells = navState.cells;
    beginFight();
    last = performance.now();   // 装载耗时不算进这一帧的 dt（否则会跳一次 100ms 物理步）
    return;
  }

  if (panel.classList.contains('on') || layoutEditing || pausedByBlur) {
    /* 面板 / 布局编辑 / 暂停：世界冻结，但画布还要显示。
       两个必须注意的点：
         1) **绝不能在这里再 requestAnimationFrame** —— 外壳 frame() 末尾已经排过一帧了。
            上一版两处都排，面板一打开每帧回调数就翻倍（1→2→4→8…），
            几百毫秒内堆到上千个渲染回调，手机上就是"一调设置直接卡死"。
         2) 降到 15fps 重画即可：面板盖着的场景没人看，没必要全速渲染 WebGL + 阴影。 */
    if (now - lastPanelRender > 66) {
      lastPanelRender = now;
      window.__RENDER_COUNT__ = (window.__RENDER_COUNT__ || 0) + 1;
      if (postOn) composer.render(); else renderer.render(scene, camera);
    }
    return;
  }

  /* 本帧手指位移量（供辅助瞄准的逃逸判定用）。
     consumeLook() 在下面那个块里被消费，块级 const 出了作用域就拿不到，
     所以先在外层接住 —— 否则 applyAimAssist 会拿到 undefined。 */
  let lookDX = 0;
  let lookDY = 0;
  if (input.locked || IS_TOUCH) {
    const look = consumeLook();
    lookDX = look.dx;
    lookDY = look.dy;
    if (look.dx || look.dy) player.look(look.dx, look.dy, dtMs);
  }

  /* 触屏辅助瞄准：玩家自己转视角之后再做吸附，避免和手指打架。
     把本帧的手指输入量一起传进去 —— applyAimAssist 用它做「逃逸判定」：
     玩家正在主动滑动时，吸附让位（研究结论：拖拽感/阻滞感都来自"抢手指"）。 */
  applyAimAssist(dtMs, lookDX, lookDY);

  /* 游戏时钟只在这里前进（暂停/面板/布局编辑都提前 return 了） */
  gameNow += dtMs;
  /* 排队的波次到点才推进（暂停期间 gameNow 不走，所以不会"开设置就刷怪"） */
  pumpPendingWave();
  /* 弹药兜底 v2：任一把枪彻底空就补一小包（12s 冷却、每波 3 次） */
  checkAmmoStarvation(now);

  /* 固定步推进物理 */
  /* 顿帧：命中后 45/90ms 内把物理推进压到 0.15 倍。
     相机、HUD、阴影都不受影响，所以看起来是"世界顿了一下"，不是卡帧。 */
  const simDt = performance.now() < hitstopUntil ? dtMs * 0.15 : dtMs;
  accumulator += simDt / 1000;
  let steps = 0;
  while (accumulator >= FIXED_DT && steps < MAX_STEPS) {
    accumulator -= FIXED_DT;
    steps += 1;
    simulate(FIXED_DT, FIXED_DT * 1000);
  }
  if (steps >= MAX_STEPS) accumulator = 0;

  /* ---------- 波间喘息期的倒计时（走现有 toast 通道，不新增 DOM） ----------
     0.5 秒一档，值变了才写 textContent；toast 时长 1200ms > 档距，所以不会闪。
     pumpPendingWave 已经在本帧前面跑过，窗口一旦结束 inBreather() 立刻为 false，
     这里就不再覆盖下一波自己的提示。 */
  if (inBreather()) {
    breatherWasOn = true;
    const shownSec = Math.max(0.5, Math.ceil((breatherUntil - gameNow) / 500) / 2);
    if (shownSec !== breatherShownSec) {
      breatherShownSec = shownSec;
      hud.toast(breatherLabel + ' · ' + shownSec.toFixed(1) + 's', 1200);
    }
  } else if (breatherWasOn) {
    /* 窗口合上 = 下一波真的开始了（pumpPendingWave 在本帧更早处已经刷完），
       补一句收尾提示，免得 toast 还停在"第 N 波已清"上。 */
    breatherWasOn = false;
    if (matchState === 'fight') hud.toast('第 ' + wave + ' 波来了', 1000);
  }

  /* ---------- 回血 ----------
     战斗内那条**一个数都没改**：距上次受伤 > REGEN_IDLE_MS(5000)、12 hp/s、可回到满血。
     波间窗口是另一条分支，不是把 5000 改成 0 —— 它只在喘息窗口内生效，并且
     封顶 min(BREATHER_HP_CAP, 窗口开始时的血 + BREATHER_HP_GAIN)：
     "喘息把你拉回能打的血线，不是免费满血"，和 resupply 的 cap 80 同一个设计意图。
     所以战斗中回血的等待时长和速度与改动前完全一致，没有被 buff。 */
  if (matchState === 'fight' && playerHp > 0 && playerHp < PLAYER_MAX_HP) {
    if (performance.now() - lastHitAt > REGEN_IDLE_MS) {
      playerHp = Math.min(PLAYER_MAX_HP, playerHp + REGEN_HP_PER_SEC * (dtMs / 1000));
    } else if (inBreather() && playerHp < breatherHpCeil) {
      playerHp = Math.min(breatherHpCeil, playerHp + REGEN_HP_PER_SEC * (dtMs / 1000));
    }
  }

  hud.updateAmmo(weapon.ammo, weapon.reserve, weapon.reloading);
  hud.updateHp(playerHp, PLAYER_MAX_HP);
  hud.updateEnemies(enemyMgr.aliveCount, wave, MISSION.state);
  hud.updateMatchTime(matchElapsedSec());
  hud.updateCrosshair(weapon.spread, player.adsBlend, player.fov);
  hud.updateState(
    'ADS ' + Math.round(player.adsBlend * 100) + '%\n' +
    '扩散 ' + weapon.spread.toFixed(2) + '°\n' +
    'FOV ' + Math.round(player.fov) + '\n' +
    '帧率 ' + fps
  );
  hud.tick(now);
  /* 目标指示每帧刷新：箭头要跟着转身转，距离要跟着跑动变 */
  updateObjectiveHud();

  guardLockState();
  syncPlayerBody(dtMs);
  /* 调试第三人称机位（只在 __NAIWA_FPS_DEBUG__.thirdPerson(true) 时启用）：
     用来截图检查玩家模型的外观，正常游戏不受影响。 */
  if (thirdCam) {
    const r = thirdCam.dist || 3.4;
    const a = player.yaw + (thirdCam.yawOff || 0);
    camera.position.set(
      player.pos.x + Math.sin(a) * r,
      player.pos.y + (thirdCam.h || 0.55),
      player.pos.z + Math.cos(a) * r
    );
    camera.lookAt(player.pos.x, player.pos.y - 0.55, player.pos.z);
    camera.updateMatrixWorld(true);
  }

  /* art pass 第 4 步：浮尘积分（world.js → updateAtmosphere）。
     用真实 dt，**不过 hitstop** —— 命中顿帧不该让灰尘一起慢放；
     暂停/面板分支在上面已经 return 了，所以尘埃也一起冻结。 */
  updateBlackout(Math.min(dtMs, 100) / 1000);
  if (world.updateAtmosphere) world.updateAtmosphere(Math.min(dtMs, 100) / 1000, now / 1000);
  /* 调色 pass 的时间与画幅：颗粒要随时间变、暗角要按 aspect 保持椭圆 */
  if (gradePass && gradePass.update) gradePass.update(Math.min(dtMs, 100) / 1000, camera.aspect);

  /* ⚠️ 2026-11-10 修：这一行之前是裸的 `renderer.render(scene, camera)`，
     也就是说**正常游戏帧完全绕过 composer** —— 只有"暂停/面板"分支才走 composer。
     后果：bloom（第 10 轮加的）和这次的调色 pass 在实战画面里从来没跑过，
     diag66 的像素 diff 只有 0.18%（那点差异还是颗粒噪声）才发现。
     现在主渲染点也走 composer，postOn 在 applyQuality 里恒为 true，
     low 档只是把 bloomPass 关掉。
     info 已经关掉 autoReset，所以这里手动 reset 一次，把整帧所有 pass 计入统计。 */
  renderer.info.reset();
  if (postOn) composer.render(); else renderer.render(scene, camera);
  window.__RENDER_COUNT__ = (window.__RENDER_COUNT__ || 0) + 1;

  fpsAccum += dtMs; fpsFrames += 1;
  if (fpsAccum >= 500) { fps = Math.round(fpsFrames / (fpsAccum / 1000)); fpsAccum = 0; fpsFrames = 0; }
}

/* 帧循环外壳：单个逻辑错误不该让整局假死。
   之前 loseMatch 未定义，HP 归零时抛异常 → requestAnimationFrame 链断掉 →
   画面冻住、连结算面板都出不来。现在异常被吃掉并记进 window.__FRAME_ERR__，
   循环继续，至少还能弹出结算/暂停遮罩让人退出。 */
/* 移动端限帧 60（Codex s13 的建议，零美术成本）。
   理由：headless 能跑到 210–289 fps，说明当前没有"目标帧率"这个概念 ——
   手机上不封顶会让 GPU 持续满载，更快撞功耗墙、更早降频，反而不如稳定 60。
   桌面**不限**：帧率本身是我们做性能对比的依据，限了就看不出改动的影响。 */
const FRAME_MIN_MS = IS_TOUCH ? 1000 / 60 : 0;
let lastDrawnAt = 0;

function frame(now) {
  /* 限帧只决定"这一帧要不要画"，不影响 rAF 继续排队 */
  if (FRAME_MIN_MS && now - lastDrawnAt < FRAME_MIN_MS - 1.0) {
    requestAnimationFrame(frame);
    return;
  }
  lastDrawnAt = now;
  try {
    frameStep(now);
  } catch (err) {
    if (!window.__FRAME_ERR__) {
      window.__FRAME_ERR__ = String((err && err.stack) || err);
      console.error('frame error:', err);
      hud.toast('运行时出错 · 已记录（可点重开）', 3000);
    }
    /* frameStep 是在 renderer.render 之前挂的，一旦抛异常这一帧就什么都不画，
       玩家看到的是"画面冻住"。这里补一次渲染：世界虽然不再推进，
       但至少摄像机还跟着鼠标转，不至于让人以为整个游戏死了。 */
    try { if (postOn) composer.render(); else renderer.render(scene, camera); } catch (_) {}
  }
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
syncPanel();

/* ---------- 调试接口 ---------- */
window.__NAIWA_CAMERA__ = camera;
window.__NAIWA_FPS_DEBUG__ = {
  getState: () => ({
    ammo: weapon.ammo,
    reserve: weapon.reserve,
    reloading: weapon.reloading,
    spread: Number(weapon.spread.toFixed(3)),
    adsBlend: Number(player.adsBlend.toFixed(3)),
    recoilPitch: Number(player.recoilPitch.toFixed(3)),
    shotInBurst: player.shotInBurst,
    pos: { x: +player.pos.x.toFixed(2), y: +player.pos.y.toFixed(2), z: +player.pos.z.toFixed(2) },
    yaw: +player.yaw.toFixed(3),
    pitch: +player.pitch.toFixed(3),
    fov: +player.fov.toFixed(1),
    fps,
    targets: world.targets.map(t => ({ id: t.id, hp: t.hp, alive: t.alive })),
    hp: playerHp,
    wave,
    matchState,
    mission: { state: MISSION.state, coreTaken: MISSION.coreTaken, alert: MISSION.alert },
    keyE: input.keys.has('KeyE'),
    enemies: enemyMgr.getState(),
    locked: input.locked,
    touches: IS_TOUCH,
    settings: {
      sensMul: SETTINGS.sensMul,
      adsMul: SETTINGS.adsMul,
      fov: SETTINGS.fov,
      adsMode: SETTINGS.adsMode,
      hue: SETTINGS.crosshairHue,
      binds: Object.assign({}, SETTINGS.binds)
    },
    panelOpen: panel.classList.contains('on')
  }),
  setLook: (yaw, pitch) => {
    player.yaw = yaw;
    const lim = 1.4835;
    player.pitch = Math.max(-lim, Math.min(lim, pitch));
  },
  setPos: (x, z) => {
    player.pos.x = x;
    player.pos.z = z;
    player.vel.set(0, 0, 0);
    return { x: player.pos.x, z: player.pos.z };
  },
  /* ---- 战斗调试 ---- */
  getEnemies: () => enemyMgr.getState(),
  getEnemyRaw: () => enemyMgr.list.map(e => ({    id: e.id, type: e.type, state: e.state, stateT: Math.round(e.stateT),
    cooldown: Math.round(e.cooldown), yaw: +e.yaw.toFixed(3),
    x: +e.pos.x.toFixed(3), z: +e.pos.z.toFixed(3), r: +e.radius.toFixed(3),
    idealRange: e.cfg.idealRange, attackRange: e.cfg.attackRange
  })),
  getColliders: () => world.colliders.map(c => ({ ...c })),
  getSolids: () => world.solids.length,
  /* 世界尺寸 + A* 网格的真实规模。地图放大时这两个数必须同步变，
     否则网格只盖住旧房间（敌人静默失去寻路）。验收脚本 p0_bounds.cjs 断言它。 */
  worldInfo: () => ({ bounds: { ...world.bounds }, nav: navInfo(), warmMs: navWarmMs, warmCells: navWarmCells }),
  floorInfo: () => ({
    floorY: +player.floorY.toFixed(3),
    floors: player.floors.length,
    colliders: world.colliders.length,
    posY: +player.pos.y.toFixed(3),
    eye: +player.eyeHeight.toFixed(3)
  }),
  /* 性能三条硬指标：draw call / 三角面 / 几何与纹理数量。
     有这三个数就不用猜"卡不卡"，也不用装抓帧工具。 */
  lightInfo: () => (world.pointLights || []).map((l, i) => ({
    i, visible: l.visible, intensity: Math.round(l.intensity),
    x: l.position.x, z: l.position.z
  })),
  rendererInfo: () => ({
    calls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures
  }),
  getLastHit: () => weapon.lastHit || null,
  setEnemyPos: (id, x, z) => {
    const e = enemyMgr.list.find((v) => v.id === id);
    if (!e) return null;
    e.pos.x = x;
    e.pos.z = z;
    e.group.position.x = x;
    e.group.position.z = z;
    return { id, x, z };
  },
  forceEnemyFire: () => enemyMgr.list.filter((e) => e.state !== 'dead').map((e) => {
    const d = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
    enemyMgr.fireOnce(e, player, d);
    return { id: e.id, type: e.type, d: +d.toFixed(2) };
  }),
  getReloadPose: () => {
    const pose = weapon.reloadPose(performance.now());
    return {
      pose,
      rig: { x: +weapon.rig.position.x.toFixed(3), y: +weapon.rig.position.y.toFixed(3), z: +weapon.rig.position.z.toFixed(3), rz: +weapon.rig.rotation.z.toFixed(3) },
      magY: +weapon.magMesh.position.y.toFixed(3),
      magVisible: weapon.magMesh.visible,
      reloading: weapon.reloading
    };
  },
  setHp: (v) => { playerHp = Math.max(0, Math.min(PLAYER_MAX_HP, v)); hud.updateHp(playerHp, PLAYER_MAX_HP); return playerHp; },
  /* 弹药注入：只为验收"弹药耗尽兜底"（checkAmmoStarvation）而存在。
     没有这个口子就只能真打光两把枪来测，一轮要几十秒而且不可重复。
     `null` = 该项不动；返回注入后的实际值，测试直接断言。 */
  setAmmo: (mag, reserve, pistol) => {
    const w = pistol ? weaponPistol : weaponRifle;
    if (mag != null) w.ammo = Math.max(0, mag | 0);
    if (reserve != null) w.reserve = Math.max(0, reserve | 0);
    return { ammo: w.ammo, reserve: w.reserve };
  },
  damageEnemy: (id, dmg, px, pz) => {
    const e = enemyMgr.list.find(x => x.id === id && x.state !== 'dead');
    if (!e) return null;
    const point = (px === undefined) ? null : new THREE.Vector3(px, 1.2, pz);
    const r = enemyMgr.applyHit(e.body, 'body', dmg, point);
    return { id, hp: Math.round(e.hp), armor: e.armor, killed: r.killed };
  },
  spawnEnemy: (type, x, z) => {
    const e = enemyMgr.spawn(type, x, z, Math.PI);
    return { id: e.id, hp: e.hp, armor: e.armor, scale: e.cfg.scale };
  },
  killEnemy: (id) => {
    const e = enemyMgr.list.find(x => x.id === id && x.state !== 'dead');
    if (!e) return null;
    enemyMgr.applyHit(e.body, 'body', 9999, null);
    return { id, state: e.state };
  },
  killAllEnemies: () => {
    const out = [];
    for (const e of enemyMgr.list) {
      if (e.state !== 'dead') { enemyMgr.applyHit(e.body, 'body', 9999, null); out.push(e.id); }
    }
    return out;
  },
  restart: () => { restartMatch(); return true; },
  /* 画质实测用：像素比 / 绘制缓冲 / 阴影贴图 / draw call 一次看全 */
  qualityInfo: () => ({
    setting: SETTINGS.quality || 'auto',
    effective: effectiveQuality(),
    pixelRatio: renderer.getPixelRatio(),
    buffer: { w: renderer.domElement.width, h: renderer.domElement.height },
    css: { w: renderer.domElement.clientWidth, h: renderer.domElement.clientHeight },
    shadowSize: world.keyLight ? world.keyLight.shadow.mapSize.x : 0,
    shadowType: renderer.shadowMap.type,
    render: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }
  }),
  setQuality: (q) => { SETTINGS.quality = q; applyQuality(); saveSettings(); syncPanel(); return effectiveQuality(); },
  /* 枪模诊断（用户报"开镜时弹匣和枪分开"）：这种问题是**相对位置**出事，
     截图只能看出"不对"，看不出是谁偏了。所以直接把父子关系与世界坐标报出来：
     开镜前后 `mag.local` 必须**一模一样**（弹匣是 rig 的子节点，枪动它跟着动）。 */
  gunInfo: () => {
    const w = weapon;
    if (!w || !w.rig) return null;
    const p = new THREE.Vector3();
    w.rig.getWorldPosition(p);
    const out = {
      name: w.name,
      adsBlend: +(w.adsBlend || 0).toFixed(3),
      reloading: !!w.reloading,
      rigLocal: { x: +w.rig.position.x.toFixed(4), y: +w.rig.position.y.toFixed(4), z: +w.rig.position.z.toFixed(4) },
      rigWorld: { x: +p.x.toFixed(4), y: +p.y.toFixed(4), z: +p.z.toFixed(4) },
      fovHip: +FEEL.fovHip.toFixed(1),
      fovAds: +FEEL.fovAds.toFixed(1),
      cameraFov: +camera.fov.toFixed(1)
    };
    if (w.magMesh) {
      out.mag = {
        local: { x: +w.magMesh.position.x.toFixed(4), y: +w.magMesh.position.y.toFixed(4), z: +w.magMesh.position.z.toFixed(4) },
        parentIsRig: w.magMesh.parent === w.rig,
        visible: w.magMesh.visible
      };
      if (w.magBottom) {
        out.mag.bottomLocalY = +w.magBottom.position.y.toFixed(4);
        out.mag.bottomVisible = w.magBottom.visible;
        /* 底板与弹匣本体的相对偏移：换弹曲线一致时这个值应当**恒定** */
        out.mag.gapY = +(w.magBottom.position.y - w.magMesh.position.y).toFixed(4);
      }
    }
    return out;
  },
  difficultyInfo: () => ({
    key: DIFF.key,
    maxAlive: MAX_ALIVE,
    playerMaxHp: PLAYER_MAX_HP,
    playerHp,
    ammoMul: DIFF.ammoMul,
    enemy: Object.fromEntries(Object.keys(ENEMY_BASE).map((k) => [k, {
      hp: ENEMY_TYPES[k].hp, baseHp: ENEMY_BASE[k].hp,
      damage: ENEMY_TYPES[k].damage, baseDamage: ENEMY_BASE[k].damage
    }]))
  }),
  /* 贴图普查（2026-11-10）：composer 一开，`renderer.info.memory.textures` 会把
     bloom 的 5 层 mip RT、write/read buffer 一起算进去（17 → 30），
     和"美术贴图预算 17 张"完全不是一回事。所以这里按材质反查**真正的美术贴图**：
     遍历场景里所有材质的 map/normalMap/roughnessMap/metalnessMap/emissiveMap/alphaMap，
     按 uuid 去重。判据用 uniqueArtTextures，totalGpuTextures 只作参考。 */
  textureInfo: () => {
    const seen = new Set();
    const kinds = {};
    scene.traverse((o) => {
      if (!o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap']) {
          const t = m && m[k];
          if (t && t.isTexture) { seen.add(t.uuid); kinds[k] = (kinds[k] || 0) + 1; }
        }
      }
    });
    return { uniqueArtTextures: seen.size, kinds, totalGpuTextures: renderer.info.memory.textures };
  },
  /* 曳光可见数（截图抓开火瞬间用） */
  tracerInfo: () => {
    const list = (enemyMgr && enemyMgr.tracers) ? enemyMgr.tracers : [];
    return { total: list.length, visible: list.filter((t) => t.visible).length };
  },
  /* 第 5 波停电：调试口 + 状态读取（diag76 用） */
  blackout: (on) => { setBlackout(!!on); return blackoutTarget; },
  blackoutState: () => ({
    target: blackoutTarget,
    value: +blackoutT.toFixed(3),
    lights: (world.pointLights || []).map((l) => +l.intensity.toFixed(2)),
    key: world.keyLight ? +world.keyLight.intensity.toFixed(2) : null,
    rim: world.rimLight ? +world.rimLight.intensity.toFixed(2) : null,
    hemi: world.hemiLight ? +world.hemiLight.intensity.toFixed(2) : null
  }),
  /* 调色 A/B：用来量化"这一刀值不值"，也方便现场试参数 */
  gradeSet: (on) => { gradePass.enabled = !!on; return gradePass.enabled; },
  gradeParams: (p) => {
    const u = gradePass.uniforms;
    if (p) {
      if (p.contrast != null) u.uContrast.value = p.contrast;
      if (p.saturation != null) u.uSaturation.value = p.saturation;
      if (p.lift != null) u.uLift.value = p.lift;
      if (p.vignette != null) u.uVignette.value = p.vignette;
      if (p.grain != null) u.uGrain.value = p.grain;
    }
    return {
      contrast: u.uContrast.value, saturation: u.uSaturation.value, lift: u.uLift.value,
      vignette: u.uVignette.value, grain: u.uGrain.value, enabled: gradePass.enabled
    };
  },
  setDifficulty: (k, force) => applyDifficulty(k, { force: !!force }).key,
  /* art pass 第 4 步（体积光柱 + 浮尘）的真数字：别用 draw call 差值倒推 */
  atmosphereInfo: () => ({ ...(world.atmosphere || {}) }),
  /* 环境叙事贴花（decal atlas）的实际数量与位置：确认 11 处都真的进了 scene，
     而不是"画在 canvas 上但没 new mesh"（这个项目已经栽过一次同类问题）。 */
  decalInfo: () => {
    const list = [];
    scene.traverse((o) => {
      if (o.userData && o.userData.decal) {
        list.push({ x: +o.position.x.toFixed(1), y: +o.position.y.toFixed(2), z: +o.position.z.toFixed(1) });
      }
    });
    return { count: list.length, list };
  },
  /* 同机位 A/B 开关：draw call 是**视角相关**的（视锥剔除），跨机位比数字没意义。
     量代价必须固定机位，开关各测一次。mode: true/'on' | false/'off' | 'shafts' | 'dust' */
  atmosphereSet: (mode) => {
    const sh = scene.getObjectByName('lightShafts');
    const du = scene.getObjectByName('dust');
    const m = mode === undefined ? true : mode;
    const showShafts = (m === true || m === 'on' || m === 'shafts');
    const showDust = (m === true || m === 'on' || m === 'dust');
    if (sh) sh.visible = showShafts;
    if (du) du.visible = showDust;
    return { mode: m, shaftsVisible: showShafts, dustVisible: showDust, hasShafts: !!sh, hasDust: !!du };
  },
  /* 直接触发阵亡，用来验证结算与重开链路（敌人真打死的不容易稳定复现） */
  killPlayer: (reason) => { loseMatch(reason || '测试阵亡'); return matchState; },
  /* 直接触发撤离结算：验"提前撤离"的文案必须和"完整撤离"分开（用户报的文案 bug）。
     kind: 'early' | 'greedy'，缺省 'early'。 */
  finishMission: (kind) => { finishMission(kind || 'early'); return matchState; },
  /* 调试第三人称：thirdPerson(true) 背后、thirdPerson(true, 3.2, Math.PI) 正面。
     玩家模型的头和帽子在 layer 1（第一人称看不见但保留投影），
     调试机位要把 layer 1 打开才能看到完整的角色。 */
  thirdPerson: (on, dist, yawOff, h) => {
    thirdCam = on ? { dist: dist || 3.4, yawOff: yawOff || 0, h: h == null ? 0.55 : h } : null;
    if (thirdCam) camera.layers.enable(1);
    else camera.layers.disable(1);
    return thirdCam;
  },
  playerModel: () => ({
    meshes: playerFull.group.children.length,
    hands: !!fpHands.group,
    fpBodyVisible: false,
    palette: PLAYER_PALETTE
  }),
  fireOnce: () => { input.firing = true; setTimeout(() => { input.firing = false; }, 60); },
  pressKey: (code) => { input.keys.add(code); },
  releaseKey: (code) => { input.keys.delete(code); },
  setFiring: (v) => { input.firing = !!v; },
  setAds: (v) => { input.ads = !!v; },
  reloadNow: () => { input.reloadQueued = true; },
  openPanel: () => openPanel(),
  closePanel: () => closePanel(),
  enterLayoutEdit: () => { enterLayoutEdit(); return layoutEditing; },
  exitLayoutEdit: () => { exitLayoutEdit(); return layoutEditing; },
  getLayout: () => JSON.parse(JSON.stringify(SETTINGS.layout)),
  setLayoutPos: (id, x, y) => {
    if (!SETTINGS.layout[id]) return null;
    SETTINGS.layout[id].x = x;
    SETTINGS.layout[id].y = y;
    applyLayout();
    saveSettings();
    return SETTINGS.layout[id];
  },
  setLayoutScale: (id, s) => {
    if (!SETTINGS.layout[id]) return null;
    SETTINGS.layout[id].scale = s;
    applyLayout();
    saveSettings();
    return SETTINGS.layout[id];
  },
  resetLayout: () => { resetLayout(); return SETTINGS.layout; },
  setCrouch: (held, pressed) => {
    input.crouchHeld = !!held;
    if (pressed) input._crouchPressed = true;
  },
  setSprint: (v) => { input.sprint = !!v; },
  jumpNow: () => { input.jumpQueued = true; player.jumpTrace = []; },
  getJumpTrace: () => (player.jumpTrace || []).slice(0, 30),
  getInput: () => ({ crouchHeld: input.crouchHeld, ads: input.ads, firing: input.firing, keys: Array.from(input.keys), paused: input.paused, locked: input.locked }),
  slideNow: () => {
    input._crouchPressed = true;
    input.crouchHeld = true;
  },
  /* 绕过"必须有速度才能滑铲"的前置条件，用来单测滑铲期间的镜头/FOV 表现 */
  forceSlide: (on) => {
    player.slide.active = !!on;
    player.slide.elapsedMs = on ? 0 : 0;
    player.slide.cooldownMs = 0;
    return player.slide.active;
  },
  getMoveState: () => ({
    crouchAmount: +player.crouchAmount.toFixed(3),
    isCrouched: player.isCrouched,
    sliding: player.isSliding,
    slideElapsed: Math.round(player.slide.elapsedMs),
    slideCooldown: Math.round(player.slide.cooldownMs),
    speed: +Math.hypot(player.vel.x, player.vel.z).toFixed(2),
    eyeHeight: +player.eyeHeight.toFixed(3),
    jumpY: +player.jumpY.toFixed(3),
    airborne: player.airborne,
    layoutEditing
  }),
  setFov: (v) => {
    SETTINGS.fov = Math.max(50, Math.min(110, v));
    applySettings();
    player.fov = SETTINGS.fov;
    camera.fov = SETTINGS.fov;
    camera.updateProjectionMatrix();
    if (fovRange) { fovRange.value = String(SETTINGS.fov); fovVal.textContent = SETTINGS.fov + '°'; }
    return SETTINGS.fov;
  },
  setAdsMode: (m) => { SETTINGS.adsMode = m; saveSettings(); syncPanel(); return SETTINGS.adsMode; },
  rebind: (action, code) => { bindAction(action, code); return SETTINGS.binds[action]; },
  aimAtTarget: (id) => {
    const t = world.targets.find(x => x.id === id && x.alive);
    if (!t) return false;
    const target = t.body.getWorldPosition(new THREE.Vector3());
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const d = target.clone().sub(eye);
    player.yaw = Math.atan2(-d.x, -d.z);
    player.pitch = Math.asin(THREE.MathUtils.clamp(d.y / d.length(), -1, 1));
    /* 只用四元数，不要和 camera.rotation 混用 */
    const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), player.yaw);
    const qp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), player.pitch);
    camera.quaternion.copy(qy).multiply(qp);
    camera.updateMatrixWorld(true);
    return true;
  },
  /* ---- 奶蛙高模链路（frog-modeler 交付物）----
     以前做高低模对照只能动态 import('/src/enemies.js') 摸同一个模块实例，
     页面里没有出口。这四个直接挂同一个模块实例，脚本读的是引擎真状态：
       frogModelInfo()   → { ready, loading, error, tris, vertices, hand }
       frogModelReady()  → 布尔
       setFrogQuality(false) → 只换材质（MeshPhysical→MeshStandard），**不降几何**；
                               几何档位由 preloadFrogModel 是否跑成功决定。
       getFrogQuality()  → 当前材质档位
     setFrogAutoPreload(false) 必须在页面初始化前调才有效（preloadFrogModel 已在启动时发过请求）。 */
  frogModelInfo: () => frogModelInfo(),
  frogModelReady: () => frogModelReady(),
  setFrogAutoPreload: (v) => { setFrogAutoPreload(v); return true; },
  setFrogQuality: (high) => { setFrogQuality(!!high); return getFrogQuality(); },
  getFrogQuality: () => getFrogQuality()
};