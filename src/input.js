/* 输入：支持自定义键位、开镜「切换/按住」两种模式、触屏双拇指。
   射击在 pointerdown 立即入队，不等下一帧。*/
import { IS_TOUCH, SETTINGS } from './config.js';

export const input = {
  keys: new Set(),
  moveX: 0,
  moveY: 0,
  lookDX: 0,
  lookDY: 0,
  firing: false,
  ads: false,
  sprint: false,
  sprintHeld: false,     // hold 模式的按住状态
  sprintToggle: false,   // toggle 模式的状态
  sprintBtn: false,      // 触屏冲刺按钮（不受摇杆覆写影响）
  jumpQueued: false,
  reloadQueued: false,
  crouchHeld: false,
  _crouchPressed: false,
  locked: false,
  paused: false,          // 设置面板打开时为 true
  _pendingShot: false,
  _mouseFire: false,
  _mouseAds: false
};

let canvas = null;

/* 键位反查：code → action */
function actionOf(code) {
  const b = SETTINGS.binds;
  for (const k in b) {
    if (b[k] === code) return k;
  }
  return null;
}

/* 移动向量：每帧由 main 读取 */
export function getMoveAxis() {
  const b = SETTINGS.binds;
  let x = 0, z = 0;
  if (IS_TOUCH) {
    return { x: input.moveX, z: input.moveY };
  }
  if (input.keys.has(b.forward)) z += 1;
  if (input.keys.has(b.back)) z -= 1;
  if (input.keys.has(b.left)) x -= 1;
  if (input.keys.has(b.right)) x += 1;
  const len = Math.hypot(x, z);
  if (len > 1) { x /= len; z /= len; }
  return { x, z };
}

export function isSprinting() {
  const b = SETTINGS.binds;
  /* sprintBtn 是触屏专用按钮：单独一个字段，因为 input.sprint 会被摇杆满舵覆写
     （hold 模式下摇杆没推满时它会被写成 false，按钮按住就白按了）。 */
  if ((SETTINGS.sprintMode || 'hold') === 'toggle') {
    /* 切换模式：Shift 点一下开、再点一下关；触屏推满摇杆也是切换 */
    return input.sprintToggle || input.sprint || input.sprintBtn;
  }
  return input.keys.has(b.sprint) || input.sprintHeld || input.sprint || input.sprintBtn;
}

/* ---------------- 键盘 ---------------- */
const PREVENT = new Set([
  'Tab', 'Space', 'KeyR', 'KeyQ', 'KeyF', 'KeyE', 'KeyC', 'KeyX', 'KeyZ',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight',
  'Slash', 'Quote', 'Backquote',
  /* F1–F12 里拦掉会影响玩游戏的几个 */
  'F1', 'F3', 'F5', 'F6', 'F7', 'F9', 'F10'
]);
/* 注：Ctrl+W / Ctrl+T / Ctrl+N / Alt+F4 / F11 / F12 属浏览器与系统级，页面无法拦截 */

function onKeyDown(e) {
  if (input.paused) {
    /* 面板打开时只允许 Esc 关闭，其余不拦 */
    return;
  }
  if (PREVENT.has(e.code)) e.preventDefault();

  const action = actionOf(e.code);
  if (action === 'jump' && !e.repeat) input.jumpQueued = true;
  if (action === 'reload' && !e.repeat) input.reloadQueued = true;
  if (action === 'sprint' && !e.repeat) {
    if ((SETTINGS.sprintMode || 'hold') === 'toggle') {
      input.sprintToggle = !input.sprintToggle;
    } else {
      input.sprintHeld = true;
    }
  }
  if (action === 'crouch' && !e.repeat) {
    input._crouchPressed = true;
    if ((SETTINGS.crouchMode || 'hold') === 'toggle') {
      input.crouchHeld = !input.crouchHeld;
    } else {
      input.crouchHeld = true;
    }
  }
  if (action === 'ads' && !e.repeat) {
    if (SETTINGS.adsMode === 'toggle') input.ads = !input.ads;
    else input.ads = true;
  }
  if (e.code === 'Escape') {
    input.firing = false;
    input.ads = false;
  }
  input.keys.add(e.code);
}

function onKeyUp(e) {
  const action = actionOf(e.code);
  if (action === 'ads' && SETTINGS.adsMode === 'hold' && !input._mouseAds) {
    input.ads = false;
  }
  if (action === 'sprint' && (SETTINGS.sprintMode || 'hold') !== 'toggle') {
    input.sprintHeld = false;
  }
  if (action === 'crouch' && (SETTINGS.crouchMode || 'hold') !== 'toggle') {
    input.crouchHeld = false;
  }
  input.keys.delete(e.code);
}

/* ---------------- 鼠标 ---------------- */
function onMouseDown(e) {
  if (input.paused) return;
  if (!input.locked && !IS_TOUCH) return;   // 未锁定时不响应，避免误触

  if (e.button === 0) {
    input.firing = true;
    input._pendingShot = true;
    input._mouseFire = true;
  }
  if (e.button === 2) {
    e.preventDefault();
    if (SETTINGS.disableRightClick) return;
    input._mouseAds = true;
    if (SETTINGS.adsMode === 'toggle') input.ads = !input.ads;
    else input.ads = true;
  }
}

function onMouseUp(e) {
  if (e.button === 0) { input.firing = false; input._mouseFire = false; }
  if (e.button === 2) {
    input._mouseAds = false;
    if (SETTINGS.adsMode === 'hold') input.ads = false;
  }
}

function onMouseMove(e) {
  if (!input.locked || input.paused) return;
  input.lookDX += e.movementX || 0;
  input.lookDY += e.movementY || 0;
}

function onPointerLockChange() {
  input.locked = document.pointerLockElement === canvas;
  if (input.locked) _lockWasHeld = true;
  if (!input.locked) {
    input.firing = false;
    input.keys.clear();
    input.sprint = false;
    input.sprintHeld = false;
    input.crouchHeld = false;
    if (SETTINGS.adsMode === 'hold') input.ads = false;
  }
}

/* 阻止触摸板/触摸屏长按拖动触发系统手势 */
function blockGesture(e) {
  if (e.cancelable) e.preventDefault();
}

/* ---------------- 触屏 ---------------- */
let stickId = null, stickCX = 0, stickCY = 0, stickRadius = 46;
let lookId = null, lookLX = 0, lookLY = 0;

function setupTouch() {
  const stick = document.getElementById('stick');
  const knob = document.getElementById('stickKnob');
  const fire = document.getElementById('btnFire');
  const ads = document.getElementById('btnAds');
  const reload = document.getElementById('btnReload');
  const lookPad = document.getElementById('lookPad');
  if (!stick || !fire) return;
  document.getElementById('touch').classList.add('on');

  stick.addEventListener('pointerdown', (e) => {
    if (input.paused) return;
    e.preventDefault();
    stickId = e.pointerId;
    const r = stick.getBoundingClientRect();
    stickCX = r.left + r.width / 2;
    stickCY = r.top + r.height / 2;
    stickRadius = r.width * 0.42;
    try { stick.setPointerCapture(e.pointerId); } catch (_) {}
    moveStick(e.clientX, e.clientY);
  }, { passive: false });

  let stickWasFull = false;
  function moveStick(cx, cy) {
    let dx = cx - stickCX, dy = cy - stickCY;
    const len = Math.hypot(dx, dy);
    if (len > stickRadius) { dx = dx / len * stickRadius; dy = dy / len * stickRadius; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    input.moveX = dx / stickRadius;
    input.moveY = -dy / stickRadius;

    const full = Math.hypot(input.moveX, input.moveY) > 0.86;
    if ((SETTINGS.sprintMode || 'hold') === 'toggle') {
      /* 切换模式：推满一次翻转一次，不用一直顶着 */
      if (full && !stickWasFull) input.sprintToggle = !input.sprintToggle;
      input.sprint = false;
    } else {
      input.sprint = full;
    }
    stickWasFull = full;
  }

  stick.addEventListener('pointermove', (e) => {
    if (e.pointerId !== stickId) return;
    e.preventDefault();
    moveStick(e.clientX, e.clientY);
  }, { passive: false });

  function endStick(e) {
    if (e.pointerId !== stickId) return;
    stickId = null;
    knob.style.transform = 'translate(0,0)';
    input.moveX = 0; input.moveY = 0; input.sprint = false;
  }
  stick.addEventListener('pointerup', endStick);
  stick.addEventListener('pointercancel', endStick);

  fire.addEventListener('pointerdown', (e) => {
    if (input.paused) return;
    e.preventDefault();
    fire.classList.add('on');
    input.firing = true;
    input._pendingShot = true;
    try { fire.setPointerCapture(e.pointerId); } catch (_) {}
  }, { passive: false });
  const endFire = () => { fire.classList.remove('on'); input.firing = false; };
  fire.addEventListener('pointerup', endFire);
  fire.addEventListener('pointercancel', endFire);

  ads.addEventListener('pointerdown', (e) => {
    if (input.paused) return;
    e.preventDefault();
    if (SETTINGS.adsMode === 'toggle') input.ads = !input.ads;
    else input.ads = true;
    ads.style.background = input.ads ? 'rgba(231,220,196,.30)' : 'rgba(7,9,11,.4)';
  }, { passive: false });
  ads.addEventListener('pointerup', (e) => {
    e.preventDefault();
    if (SETTINGS.adsMode === 'hold') {
      input.ads = false;
      ads.style.background = 'rgba(7,9,11,.4)';
    }
  }, { passive: false });

  reload.addEventListener('pointerdown', (e) => {
    if (input.paused) return;
    e.preventDefault();
    input.reloadQueued = true;
  }, { passive: false });

  /* 跳跃按钮 */
  const jumpBtn = document.getElementById('btnJump');
  if (jumpBtn) {
    jumpBtn.addEventListener('pointerdown', (e) => {
      if (input.paused) return;
      e.preventDefault();
      input.jumpQueued = true;
      jumpBtn.classList.add('on');
      if (navigator.vibrate) navigator.vibrate(8);
      try { jumpBtn.setPointerCapture(e.pointerId); } catch (_) {}
    }, { passive: false });
    const endJump = () => jumpBtn.classList.remove('on');
    jumpBtn.addEventListener('pointerup', endJump);
    jumpBtn.addEventListener('pointercancel', endJump);
  }

  /* 冲刺按钮：手机没有 Shift，长按根本按不到"移动 + 冲刺"两个键。
     hold 模式下按住即冲刺，toggle 模式下点一下保持。 */
  const sprintBtn = document.getElementById('btnSprint');
  if (sprintBtn) {
    sprintBtn.addEventListener('pointerdown', (e) => {
      if (input.paused) return;
      e.preventDefault();
      if ((SETTINGS.sprintMode || 'hold') === 'toggle') {
        input.sprintBtn = !input.sprintBtn;
      } else {
        input.sprintBtn = true;
      }
      sprintBtn.classList.toggle('on', input.sprintBtn);
      if (navigator.vibrate) navigator.vibrate(8);
      try { sprintBtn.setPointerCapture(e.pointerId); } catch (_) {}
    }, { passive: false });
    const endSprint = () => {
      if ((SETTINGS.sprintMode || 'hold') === 'toggle') return;  // 切换模式不松手
      input.sprintBtn = false;
      sprintBtn.classList.remove('on');
    };
    sprintBtn.addEventListener('pointerup', endSprint);
    sprintBtn.addEventListener('pointercancel', endSprint);
    sprintBtn.addEventListener('lostpointercapture', endSprint);
  }

  /* 交互按钮（按住 = 按住 E）：手机没有键盘，核心与两个撤离口全靠它 */
  const useBtn = document.getElementById('btnUse');
  if (useBtn) {
    useBtn.addEventListener('pointerdown', (e) => {
      if (input.paused) return;
      e.preventDefault();
      input.keys.add('KeyE');
      useBtn.classList.add('on');
      if (navigator.vibrate) navigator.vibrate(10);
      try { useBtn.setPointerCapture(e.pointerId); } catch (_) {}
    }, { passive: false });
    const endUse = () => { input.keys.delete('KeyE'); useBtn.classList.remove('on'); };
    useBtn.addEventListener('pointerup', endUse);
    useBtn.addEventListener('pointercancel', endUse);
    /* 手指滑出按钮范围也要算松开，否则 KeyE 会一直挂着、进度条自己跑完 */
    useBtn.addEventListener('lostpointercapture', endUse);
  }

  /* 切枪按钮（用户 2026-11-10 报"无法选择枪械"）：手机没有 1 / 2 键。
     这里只置一个"请求"，真正的切换在 main.js 的帧循环里做 ——
     输入层不该知道武器对象，避免和 weapon.js / main.js 互相引用。 */
  const swapBtn = document.getElementById('btnSwap');
  if (swapBtn) {
    swapBtn.addEventListener('pointerdown', (e) => {
      if (input.paused) return;
      e.preventDefault();
      input.swapQueued = true;
      swapBtn.classList.add('on');
      if (navigator.vibrate) navigator.vibrate(8);
      try { swapBtn.setPointerCapture(e.pointerId); } catch (_) {}
    }, { passive: false });
    const endSwap = () => swapBtn.classList.remove('on');
    swapBtn.addEventListener('pointerup', endSwap);
    swapBtn.addEventListener('pointercancel', endSwap);
    swapBtn.addEventListener('lostpointercapture', endSwap);
  }

  /* 蹲 / 滑铲按钮 */
  const crouchBtn = document.getElementById('btnCrouch');
  if (crouchBtn) {
    crouchBtn.addEventListener('pointerdown', (e) => {
      if (input.paused) return;
      e.preventDefault();
      input._crouchPressed = true;
      if (SETTINGS.crouchMode === 'toggle') {
        input.crouchHeld = !input.crouchHeld;
      } else {
        input.crouchHeld = true;
      }
      crouchBtn.classList.add('on');
      try { crouchBtn.setPointerCapture(e.pointerId); } catch (_) {}
    }, { passive: false });
    const endCrouch = () => {
      crouchBtn.classList.remove('on');
      if (SETTINGS.crouchMode === 'hold') input.crouchHeld = false;
    };
    crouchBtn.addEventListener('pointerup', endCrouch);
    crouchBtn.addEventListener('pointercancel', endCrouch);
  }

  lookPad.addEventListener('pointerdown', (e) => {
    if (input.paused) return;
    if (e.clientX < window.innerWidth * 0.34) return;
    e.preventDefault();
    lookId = e.pointerId;
    lookLX = e.clientX; lookLY = e.clientY;
    try { lookPad.setPointerCapture(e.pointerId); } catch (_) {}
  }, { passive: false });

  lookPad.addEventListener('pointermove', (e) => {
    if (e.pointerId !== lookId) return;
    e.preventDefault();
    input.lookDX += (e.clientX - lookLX) * 1.9;
    input.lookDY += (e.clientY - lookLY) * 1.9;
    lookLX = e.clientX; lookLY = e.clientY;
  }, { passive: false });

  const endLook = (e) => { if (e.pointerId === lookId) lookId = null; };
  lookPad.addEventListener('pointerup', endLook);
  lookPad.addEventListener('pointercancel', endLook);
}

/* ---------------- 对外 ---------------- */
export function initInput(canvasEl) {
  canvas = canvasEl;

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('mousemove', onMouseMove);

  /* 右键菜单、长按菜单、触摸板拖动全拦掉 */
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('gesturestart', blockGesture, { passive: false });
  document.addEventListener('selectstart', blockGesture, { passive: false });
  document.addEventListener('dragstart', blockGesture, { passive: false });

  document.addEventListener('pointerlockchange', onPointerLockChange);

  /* 窗口失焦 / 页面被切到后台时必须主动释放鼠标锁。
     不释放的后果很典型：玩家切到别的程序，浏览器仍抓着指针捕获，
     系统光标被关在浏览器窗口那个矩形里 —— 于是"鼠标只能在屏幕某个角落动，
     像撞到一堆看不见的墙"，只能按 Esc 或重启才恢复。
     根因在我们这边，不该让用户去猜。 */
  const dropLock = () => {
    if (document.pointerLockElement) document.exitPointerLock();
  };
  window.addEventListener('blur', dropLock);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) dropLock();
  });
  window.addEventListener('pagehide', dropLock);

  if (IS_TOUCH) setupTouch();
  startLockWatchdog();
}

/* resolve 只代表"浏览器受理了这次请求"，不代表锁真的落到了 canvas 上：
   另一个页面 / DevTools / 某些外设驱动能在窗口切换那一瞬间把焦点抢走，
   这时 Promise 照样 resolve，而 pointerLockElement 仍然是 null。
   只信 resolve 的后果：遮罩永远停在"点击画面重新锁定"，玩家怎么点都点不出来。
   所以 resolve 之后再核对一次 pointerLockElement，没落到 canvas 就按失败上报，
   让上层把文案降级成"鼠标没锁上"（遮罩保持不动）。 */
let _lockVerifySeq = 0;
/* 本局是否真的拿到过锁。用来区分两种"resolve 了但没锁上"：
   ① 玩家本来有锁、掉了，点遮罩要重新拿 —— 该升级成失败文案（这次要修的缺口）；
   ② 一开始就没锁（无头环境 / 浏览器不给真锁）—— 保持原有静默行为，
      不能因为加了防御性校验反而把正常开局按成暂停。 */
let _lockWasHeld = false;
const LOCK_CONFIRM_MS = 120;
function verifyLockAfterRequest(seq, attempt) {
  if (seq !== _lockVerifySeq) return;                    // 期间又发起了新请求，交给新的那次
  if (document.pointerLockElement === canvas) return;    // 真拿到了
  /* 第一次没拿到还不算失败：有的浏览器 resolve 早、pointerLockElement 晚一步才落地
     （测试脚本里也常见"先 resolve，再 setTimeout 给锁"的写法）。
     但"根本没锁上"又不会有任何事件通知我们，所以再等一拍复核一次，两次都没有才上报。 */
  if (!attempt) {
    setTimeout(() => verifyLockAfterRequest(seq, 1), LOCK_CONFIRM_MS);
    return;
  }
  if (!_lockWasHeld) return;
  notifyLockFailed('unconfirmed');
}

export function requestLock() {
  if (IS_TOUCH) return;
  if (!canvas || !canvas.requestPointerLock) return;
  const seq = (_lockVerifySeq += 1);
  /* Chrome 111+ 起 requestPointerLock 返回 Promise：用户手势不足、
     权限策略拒绝时会 reject。不接住就是一条 unhandled rejection，
     而且锁根本没拿到、玩家还以为"点了开始却没锁定"。 */
  try {
    const p = canvas.requestPointerLock();
    if (p && typeof p.then === 'function') {
      p.then(
        () => verifyLockAfterRequest(seq, 0),
        (e) => notifyLockFailed((e && e.name) || 'rejected')
      );
    } else {
      /* 老浏览器不返回 Promise，锁是异步生效的，等一拍再核对（只核一次） */
      setTimeout(() => verifyLockAfterRequest(seq, 1), 240);
    }
  } catch (e) { notifyLockFailed('sync'); }
}

/* 兜底看门狗：blur 事件在 Alt+Tab 到全屏独占程序、Win+Tab 虚拟桌面、
   锁屏这些场景里可能不触发或被浏览器合并掉。光靠事件挡不住"光标被关在窗口里"，
   所以再加一道低频轮询 —— 500ms 一次，开销可以忽略。 */
let _lockWatchdog = null;
function startLockWatchdog() {
  if (_lockWatchdog) return;
  _lockWatchdog = setInterval(() => {
    if (!document.pointerLockElement) return;
    const now = performance.now();
    const beat = (typeof window.__FRAME_AT__ === 'number') ? window.__FRAME_AT__ : now;
    /* 帧停了 3 秒还锁着 —— 睡眠/唤醒、锁屏、渲染进程卡死都可能出现这种情况，
       而这时候 blur 事件往往没派发。3 秒阈值是为了不误伤偶发的长卡顿。 */
    const stalled = now - beat > 3000;
    if (document.hasFocus() && !stalled) return;
    document.exitPointerLock();
  }, 500);
}

/* pointer lock 失败要能被上层看见：Promise reject 和 pointerlockerror 是两条不同的路径 */
function notifyLockFailed(reason) {
  window.dispatchEvent(new CustomEvent('milk:lockfailed', { detail: reason }));
}
document.addEventListener('pointerlockerror', () => notifyLockFailed('pointerlockerror'));

/* 锁定期间窗口尺寸/DPR 一变，操作系统保留的裁剪矩形就和窗口错位 ——
   表现出来就是"鼠标被关在一个歪掉的框里"。变动即释放，等玩家重新点。 */
let _lockW = window.innerWidth;
let _lockH = window.innerHeight;
let _lockDpr = window.devicePixelRatio;
window.addEventListener('resize', () => {
  if (!document.pointerLockElement) {
    _lockW = window.innerWidth; _lockH = window.innerHeight; _lockDpr = window.devicePixelRatio;
    return;
  }
  if (window.innerWidth === _lockW && window.innerHeight === _lockH && window.devicePixelRatio === _lockDpr) return;
  _lockW = window.innerWidth; _lockH = window.innerHeight; _lockDpr = window.devicePixelRatio;
  document.exitPointerLock();
});

export function releaseLock() {
  if (document.pointerLockElement) document.exitPointerLock();
}

export function consumeLook() {
  const dx = input.lookDX, dy = input.lookDY;
  input.lookDX = 0; input.lookDY = 0;
  return { dx, dy };
}

export function consumeShot() {
  const p = input._pendingShot;
  input._pendingShot = false;
  return p;
}

/** 蹲/滑铲：pressed 是单帧事件，held 是持续状态 */
export function consumeCrouch() {
  const pressed = input._crouchPressed;
  input._crouchPressed = false;
  return { held: input.crouchHeld, pressed };
}

export function clearHeld() {
  input.firing = false;
  input.keys.clear();
  input.sprint = false;
  input.sprintHeld = false;
  input.sprintBtn = false;
  input.crouchHeld = false;
  input.moveX = 0;
  input.moveY = 0;
  const sb = document.getElementById('btnSprint');
  if (sb) sb.classList.remove('on');
}