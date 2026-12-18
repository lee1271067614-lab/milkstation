/* 手感参数 + 玩家设置（全部可改、可持久化） */

export const FEEL = {
  /* ---- 移动 ---- */
  walkSpeed: 4.0,
  sprintSpeed: 6.8,
  accel: 55,
  decel: 65,
  /* ---- 跳跃 ---- */
  jumpVelocity: 4.6,         // 初速 m/s（0.76m 高、0.66s 滞空，贴 CoD）
  gravity: 14.0,             // m/s²
  airSpreadMul: 1.8,         // 空中开枪的扩散惩罚（不罚 = 跳射最优解）
  airAdsSpreadMul: 1.5,
  jumpCooldownMs: 0,         // 落地立刻可再跳
  jumpBufferMs: 120,         // 落地前按跳，落地当帧起跳
  slideJumpMul: 1.06,        // 滑铲跳的垂直初速倍率（略高一点，有"弹射"感）
  landCompressMs: 55,        // 落地压缩（太长会有钝感）
  landCompressPx: 0.028,     // 压缩下移幅度（5cm 太明显）
  jumpFovKick: 1.5,          // 上升时 FOV 微增
  airControl: 0.55,
  playerHeight: 1.68,
  crouchHeight: 1.05,

  /* ---- 蹲（学 CoD：降低身位、更稳、更慢） ---- */
  crouchSpeed: 2.0,
  crouchInMs: 140,           // 下蹲过渡
  crouchOutMs: 110,          // 起身过渡（比蹲下快，保证跟手）
  crouchSpreadMul: 0.65,     // 蹲下时扩散缩小
  crouchRecoilMul: 0.75,     // 蹲下时后坐力降低
  crouchMode: 'hold',        // 'hold' 按住蹲 | 'toggle' 点一下切换

  /* ---- 滑铲（学 Apex：冲刺中下蹲触发，短促提速） ---- */
  slideSpeed: 9.0,           // 滑铲初速
  slideDurationMs: 620,      // 滑铲持续
  slideExitMs: 200,          // 起身恢复
  slideCooldownMs: 700,      // 冷却
  slideSpreadMul: 2.0,      // 滑铲中精度变差
  slideMinSpeed: 5.2,        // 低于这个速度不能触发滑铲
  slideTurnMul: 0.55,        // 滑铲中转向迟钝（Apex 的手感）

  /* ---- 视角 ---- */
  fovHip: 78,                // 会被 SETTINGS.fov 覆盖
  fovAds: 52,
  adsTimeMs: 190,
  sensitivity: 0.0022,
  adsSensScale: 0.62,

  /* ---- 武器 ---- */
  rpm: 650,
  damage: 26,
  headshotMul: 1.8,
  magSize: 30,
  reserveAmmo: 240,
  reloadMs: 2200,           // 战术换弹（弹匣里还有子弹）：不拉栓
  reloadMsEmpty: 2600,      // 空仓换弹：多一拍拉栓，代价必须能被玩家感知
  rangeMax: 120,

  /* ---- 扩散 ---- */
  spreadHipBase: 1.4,
  spreadAdsBase: 0.12,
  spreadPerShot: 1.10,
  spreadMax: 5.0,
  spreadRecover: 3.5,

  /* ---- 后坐力 ---- */
  recoilVertFirst: 0.55,
  recoilVertAfter: 1.15,
  recoilHoriz: 0.28,
  recoilRecover: 9.0,
  recoilFirstN: 3,
  visualRecoilScale: 1.6,

  /* ---- 反馈 ---- */
  hitmarkerMs: 110,
  muzzleFlashMs: 45,
  shakeShot: 0.35,
  shakeHit: 0.15,
  tracersEnabled: true,

  /* ---- 靶子 ---- */
  targetHp: 100,
  targetRespawnMs: 1400,
  targetCount: 3
};

/* ============================================================
   玩家设置
   ============================================================ */
const SETTINGS_KEY = 'milkstation.settings.v2';

/* 默认键位：桌面端用 KeyboardEvent.code */
export const DEFAULT_BINDS = {
  forward: 'KeyW',
  back: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  sprint: 'ShiftLeft',
  jump: 'Space',
  crouch: 'KeyC',          // 蹲（冲刺中按 = 滑铲）· Ctrl 全留给浏览器，避免误触
  reload: 'KeyR',
  ads: 'KeyQ',
  fire: 'Mouse0',
  adsMouse: 'Mouse2'
};

const DEFAULTS = {
  sensMul: 1.0,
  adsMul: 0.62,
  crosshairHue: 42,
  crouchMode: 'hold',
  sprintMode: 'hold',
  disableRightClick: true,
  crouchMode: 'hold',
  disableRightClick: true,
  fov: 0,                  // 0 = 按屏幕比例自适应（16:9→60°，19.5:9→70°）
  adsMode: 'toggle',       // 'toggle' 点一下开镜 | 'hold' 按住开镜
  quality: 'auto',         // 'auto' | 'high' | 'low'：auto = 触屏走低、桌面走高
  uiMode: 'auto',          // 'auto' | 'desktop' | 'touch'：操作方式，auto = 按指针能力自动识别
  /* 开局选项（用户 2026-11-10：开始前要能选难度；同一天还报了"无法选择枪械"） */
  difficulty: 'normal',    // 'easy' | 'normal' | 'hard'
  starterWeapon: 'rifle',  // 'rifle' | 'pistol'
  binds: Object.assign({}, DEFAULT_BINDS)
};

export const SETTINGS = Object.assign({}, DEFAULTS, (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    /* binds 要深合并，避免旧存档缺字段 */
    raw.binds = Object.assign({}, DEFAULT_BINDS, raw.binds || {});
    return raw;
  } catch (e) {
    return {};
  }
})());
SETTINGS.binds = Object.assign({}, DEFAULT_BINDS, SETTINGS.binds || {});

export function applySettings() {
  FEEL.sensitivity = 0.0022 * SETTINGS.sensMul;
  FEEL.adsSensScale = SETTINGS.adsMul;
  /* FOV=0 是"还没定"的哨兵值（main.js 会按屏幕比例算一个），别把 0 写进渲染参数 */
  if (SETTINGS.fov > 0) {
    FEEL.fovHip = SETTINGS.fov;
    /* ADS 的 FOV **相对腰射**算（0.66 ≈ 原来 78/52 的比值）。
       写死 52 的旧逻辑在手机上会得到"开镜比腰射更广"（50 → 52），
       枪被推远、瞄具对不上准星 —— 用户报的"开镜后镜头质量不高"就是这个。
       下限 30 防止把 FOV 调到 50 的窄屏手机上开镜缩成一个点。 */
    FEEL.fovAds = Math.max(30, Math.round(SETTINGS.fov * 0.66));
  }
  /* 不要在这里直接 saveSettings：拖动滑块时 input 事件每秒几十次，
     每次都是 JSON.stringify 整个 SETTINGS + 同步 localStorage 写入 —— 手机上这一条
     本身就够把主线程堵死。改成合并写：停手 400ms 后才落盘一次。 */
  scheduleSave();
}

let _saveTimer = 0;
export function scheduleSave() {
  if (_saveTimer) clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => {
    _saveTimer = 0;
    saveSettings();
  }, 400);
}

export function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(SETTINGS)); } catch (e) {}
}

export function resetSettings() {
  /* 把 DEFAULTS 里所有键都还原，不能只列 5 个：
     以前漏了 quality / sprintMode / crouchMode / disableRightClick，
     玩家点"恢复默认"看到 toast 说恢复了，实际画质和几个模式开关都没动。 */
  Object.assign(SETTINGS, {
    sensMul: DEFAULTS.sensMul,
    adsMul: DEFAULTS.adsMul,
    crosshairHue: DEFAULTS.crosshairHue,
    fov: DEFAULTS.fov,
    adsMode: DEFAULTS.adsMode,
    quality: DEFAULTS.quality,
    uiMode: DEFAULTS.uiMode,
    sprintMode: DEFAULTS.sprintMode,
    crouchMode: DEFAULTS.crouchMode,
    disableRightClick: DEFAULTS.disableRightClick,
    binds: Object.assign({}, DEFAULT_BINDS)
  });
  applySettings();
}

applySettings();

/* 桌面 / 触屏判定。
   优先级：URL 参数 > 设置面板存的「操作方式」> 自动识别。

   ⚠️ 自动识别的坑（2026-12-19 用户报「电脑上打开显示的是手机版模型」）：
   老判据是 `('ontouchstart' in window) || navigator.maxTouchPoints > 0`，
   而**带触摸屏的 Windows 笔记本两个条件都成立**（实测 maxTouchPoints=10，
   系统里有 I2C HID 触摸设备），于是桌面浏览器被当成手机：
   摇杆 UI + FOV 50 + 像素比 1.5 + 奶蛙材质退回 MeshStandard（没糖霜感）
   + 世界几何整体降级成 LOW_SPEC。

   现在改用 CSS Media Query 的**指针能力**来判，这才是「有没有鼠标」的准信号：
     pointer: fine    → 有鼠标（触摸屏笔记本插着鼠标时也是 fine）
     pointer: coarse  → 只有手指（手机）
     hover: hover     → 有悬停（手机没有）
   手机：fine=false / coarse=true / hover=false → 触屏
   触摸屏笔记本：fine=true / hover=true → 桌面（这才是我们要的）

   允许 URL 覆盖（给 QA 和特殊情况用）：
   index.html?ui=desktop 强制键鼠，index.html?ui=touch 强制触屏。 */
function detectTouchMode() {
  try {
    /* 有悬停 = 有鼠标类指针 = 桌面。Windows 笔记本的触摸板也算，
       所以「带触摸屏的笔记本 + 鼠标」→ desktop，正是 2026-12-19 要的结果。 */
    if (matchMedia('(hover: hover)').matches) return false;
    /* 没悬停但指针粗 = 只有手指 = 手机/平板 */
    if (matchMedia('(pointer: coarse)').matches) return true;
    if (matchMedia('(pointer: fine)').matches) return false;
  } catch (e) { /* 老浏览器没有 matchMedia，往下走兜底 */ }
  return ('ontouchstart' in window) && navigator.maxTouchPoints > 0;
}

export const IS_TOUCH = (() => {
  let q = '';
  try { q = (new URLSearchParams(location.search).get('ui') || '').toLowerCase(); } catch (e) { q = ''; }
  if (q === 'desktop') return false;
  if (q === 'touch' || q === 'mobile') return true;
  const mode = String(SETTINGS.uiMode || 'auto').toLowerCase();
  if (mode === 'desktop') return false;
  if (mode === 'touch' || mode === 'mobile') return true;
  return detectTouchMode();
})();

/* 键位显示名 */
export const BIND_LABELS = {
  forward: '前进', back: '后退', left: '左移', right: '右移',
  sprint: '冲刺', jump: '跳跃', crouch: '蹲 / 滑铲', reload: '换弹',
  ads: '开镜（键盘）', fire: '开火（鼠标）', adsMouse: '开镜（鼠标）'
};

export function prettyKey(code) {
  if (!code) return '—';
  if (code === 'Mouse0') return '鼠标左键';
  if (code === 'Mouse1') return '鼠标中键';
  if (code === 'Mouse2') return '鼠标右键';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) return code.replace('Arrow', '');
  const map = {
    ShiftLeft: '左Shift', ShiftRight: '右Shift',
    ControlLeft: '左Ctrl', ControlRight: '右Ctrl',
    AltLeft: '左Alt', AltRight: '右Alt',
    Space: '空格', Tab: 'Tab', CapsLock: 'Caps',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
    Backquote: '`', BracketLeft: '[', BracketRight: ']', Backslash: '\\'
  };
  return map[code] || code;
}

/* ============================================================
   触屏按钮布局（x/y 是按钮中心相对视口的比例，0–1）
   ============================================================ */
export const DEFAULT_LAYOUT = {
  stick:     { x: 0.095, y: 0.745, scale: 1.00, alpha: 0.85, visible: true },
  btnFire:   { x: 0.895, y: 0.720, scale: 1.00, alpha: 0.95, visible: true },
  btnAds:    { x: 0.788, y: 0.780, scale: 1.00, alpha: 0.90, visible: true },
  btnReload: { x: 0.895, y: 0.480, scale: 1.00, alpha: 0.90, visible: true },
  btnCrouch: { x: 0.760, y: 0.470, scale: 1.00, alpha: 0.90, visible: true },
  btnJump:   { x: 0.758, y: 0.640, scale: 1.00, alpha: 0.90, visible: true },
  btnUse:    { x: 0.648, y: 0.470, scale: 1.00, alpha: 0.92, visible: true },
  btnSprint: { x: 0.648, y: 0.605, scale: 1.00, alpha: 0.90, visible: true },
  /* 切枪（用户 2026-11-10 报"无法选择枪械"）：手机没有 1 / 2 键，
     不放这个按钮的话另一把枪等于不存在。位置放在换弹左边，避开摇杆与开火。 */
  btnSwap:   { x: 0.795, y: 0.615, scale: 1.00, alpha: 0.90, visible: true }
};

export const LAYOUT_LABELS = {
  stick: '移动摇杆',
  btnFire: '开火',
  btnAds: '开镜',
  btnReload: '换弹',
  btnCrouch: '蹲 / 滑铲',
  btnJump: '跳跃',
  btnUse: '交互 / 长按 E',
  btnSprint: '冲刺',
  btnSwap: '切枪'
};

export const LAYOUT_IDS = ['stick', 'btnFire', 'btnAds', 'btnReload', 'btnCrouch', 'btnJump', 'btnUse', 'btnSprint', 'btnSwap'];

SETTINGS.layout = Object.assign({}, DEFAULT_LAYOUT, SETTINGS.layout || {});
Object.keys(DEFAULT_LAYOUT).forEach((k) => {
  SETTINGS.layout[k] = Object.assign({}, DEFAULT_LAYOUT[k], SETTINGS.layout[k] || {});
});

export function applyLayout() {
  LAYOUT_IDS.forEach((id) => {
    const cfg = SETTINGS.layout[id] || DEFAULT_LAYOUT[id];
    const el = document.getElementById(id);
    if (!el || !cfg) return;
    el.style.left = (cfg.x * 100).toFixed(2) + '%';
    el.style.top = (cfg.y * 100).toFixed(2) + '%';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.setProperty('--btn-scale', String(cfg.scale));
    el.style.setProperty('--btn-alpha', String(cfg.alpha));
    el.style.display = cfg.visible === false ? 'none' : '';
  });
}

export function resetOneLayout(id) {
  if (!DEFAULT_LAYOUT[id]) return;
  SETTINGS.layout[id] = JSON.parse(JSON.stringify(DEFAULT_LAYOUT[id]));
  saveSettings();
  applyLayout();
}

export function resetLayout() {
  SETTINGS.layout = JSON.parse(JSON.stringify(DEFAULT_LAYOUT));
  saveSettings();
  applyLayout();
}