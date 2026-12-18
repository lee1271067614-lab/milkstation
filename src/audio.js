/* 音频引擎：全部 WebAudio 现场合成，零音频文件。
   总线：分组 → master → 高通 → 手机补偿 EQ → 压缩 → 限幅 → 输出
   按 Claude 的规格实现精简版：够用、够响、不破音。*/

let ctx = null;
let started = false;

const buses = {};
let masterChain = null;

/* voice 池：同时最多 24 个 */
const MAX_VOICES = 24;
let activeVoices = 0;

/* 环境声总线的基值：groupGain.ambience 和「波清后的环境声呼吸」共用这一个数，
   否则波清时抬到 0.55 再落回时，落回的基值和分组设定迟早会对不上。 */
const AMB_BASE_GAIN = 0.316;

let noiseBuf = null;
let brownBuf = null;

/* ---------- 基础 ---------- */

function makeNoise(c, seconds, brown) {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i += 1) {
    const white = Math.random() * 2 - 1;
    if (brown) {
      last = (last + 0.02 * white) / 1.02;
      d[i] = last * 3.5;
    } else {
      d[i] = white;
    }
  }
  return buf;
}

function ensureCtx() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC({ latencyHint: 'interactive' });

  masterChain = ctx.createGain();
  masterChain.gain.value = 0.8;

  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 50;
  hp.Q.value = 0.7;

  /* 手机外放补偿：小喇叭听不到低频，往上抬一点 */
  const lowShelf = ctx.createBiquadFilter();
  lowShelf.type = 'lowshelf';
  lowShelf.frequency.value = 120;
  lowShelf.gain.value = 2.0;

  const highShelf = ctx.createBiquadFilter();
  highShelf.type = 'highshelf';
  highShelf.frequency.value = 3500;
  highShelf.gain.value = 1.5;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 6;
  comp.ratio.value = 3.5;
  comp.attack.value = 0.002;
  comp.release.value = 0.09;

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.0005;
  limiter.release.value = 0.05;

  masterChain.connect(hp);
  hp.connect(lowShelf);
  lowShelf.connect(highShelf);
  highShelf.connect(comp);
  comp.connect(limiter);
  limiter.connect(ctx.destination);

  /* 分组 */
  /* ambience 基值走 AMB_BASE_GAIN：波清后的环境声呼吸要把它抬起来再落回，
     两处各写一个 0.316 迟早会对不上。 */
  const groupGain = { combat: 1.0, foley: 0.63, ambience: AMB_BASE_GAIN, ui: 0.25 };
  Object.keys(groupGain).forEach((k) => {
    const g = ctx.createGain();
    g.gain.value = groupGain[k];
    g.connect(masterChain);
    buses[k] = g;
  });

  noiseBuf = makeNoise(ctx, 1.0, false);
  brownBuf = makeNoise(ctx, 1.5, true);
  return ctx;
}

export async function unlock() {
  const c = ensureCtx();
  if (!c) return false;
  if (c.state !== 'running') {
    try { await c.resume(); } catch (e) { /* 等下一次手势 */ }
  }
  if (c.state === 'running' && !started) {
    started = true;
    startAmbience();
  }
  return c.state === 'running';
}

export function isReady() {
  return !!ctx && ctx.state === 'running';
}

/* ---------- voice 管理 ---------- */

function takeVoice() {
  if (activeVoices >= MAX_VOICES) return false;
  activeVoices += 1;
  return true;
}

function releaseVoice(node, durSec) {
  const delay = Math.max(0, durSec) * 1000 + 60;
  setTimeout(() => { activeVoices = Math.max(0, activeVoices - 1); }, delay);
}

function now() {
  return ctx ? ctx.currentTime : 0;
}

/* 噪声源 + 滤波 + 包络，返回时长 */
function playNoise(opts) {
  const {
    bus = 'combat', dur = 0.12, type = 'lowpass', freq = 3000, q = 1,
    gain = 0.5, attack = 0.001, decay = null, playbackRate = 1,
    buffer = noiseBuf, dest = null, pan = 0
  } = opts;
  if (!isReady() || !takeVoice()) return 0;

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = playbackRate;

  const filt = ctx.createBiquadFilter();
  filt.type = type;
  filt.frequency.value = freq;
  filt.Q.value = q;

  const g = ctx.createGain();
  const t = now();
  const dec = decay == null ? dur : decay;
  /* exponentialRamp 只接受有限正数：gain 一旦是 NaN（比如敌人位置算出了 NaN，
     距离就成了 NaN，音量跟着 NaN），这里会每秒抛几十次 InvalidStateError，
     整条音效链都废掉。Math.max(0.0002, NaN) 仍然是 NaN，所以必须显式判断。 */
  const gv = Number.isFinite(gain) && gain > 0 ? Math.max(0.0002, gain) : 0.0002;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gv, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dec);

  src.connect(filt);
  filt.connect(g);

  let out = g;
  if (pan !== 0 && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    g.connect(p);
    out = p;
  }
  out.connect(dest || buses[bus]);

  src.start(t);
  src.stop(t + attack + dec + 0.02);
  releaseVoice(src, attack + dec);
  return attack + dec;
}

function playTone(opts) {
  const {
    bus = 'combat', type = 'sine', f0 = 440, f1 = null,
    dur = 0.1, gain = 0.3, attack = 0.002, pan = 0
  } = opts;
  if (!isReady() || !takeVoice()) return 0;

  const osc = ctx.createOscillator();
  osc.type = type;
  const t = now();
  osc.frequency.setValueAtTime(Number.isFinite(f0) && f0 > 0 ? f0 : 220, t);
  if (f1 != null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, Number.isFinite(f1) ? f1 : 220), t + dur);

  const g = ctx.createGain();
  const gv = Number.isFinite(gain) && gain > 0 ? Math.max(0.0002, gain) : 0.0002;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gv, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

  osc.connect(g);
  /* pan 支持：敌人蓄力声要能听出在左还是右（三角洲/CoD 的"听声辨位"） */
  if (pan && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p);
    p.connect(buses[bus]);
  } else {
    g.connect(buses[bus]);
  }
  osc.start(t);
  osc.stop(t + dur + 0.02);
  releaseVoice(osc, dur);
  return dur;
}

/* ---------- 枪声：四层 ---------- */

export function shot() {
  if (!isReady()) return;
  const r = () => 1 + (Math.random() * 2 - 1) * 0.04;   // ±4% 随机

  /* 1. 机械层：撞针 + 枪机，极短高频 */
  playNoise({ bus: 'combat', dur: 0.015, type: 'highpass', freq: 2200, gain: 0.20, playbackRate: r() });

  /* 2. 枪体层：主体爆音 + 低频撞击 */
  playNoise({ bus: 'combat', dur: 0.11, type: 'lowpass', freq: 6000, gain: 0.55, playbackRate: r() });
  playTone({ bus: 'combat', type: 'sine', f0: 90, f1: 45, dur: 0.09, gain: 0.42 });

  /* 3. 尾音层：房间衰减 */
  playNoise({ bus: 'combat', dur: 0.28, type: 'bandpass', freq: 1400, q: 0.7, gain: 0.16, attack: 0.006, playbackRate: r() });
}

/* 蓄力上弦音：玩家背对敌人也该听出"有人要打我了"。
   上行锯齿 = 上弦感；叠一层高频摩擦让它有"绷紧"的质地。 */
export function enemyWindup(fromPos, playerPos, isRanged) {
  if (!isReady()) return;
  let vol = 0.22;
  if (fromPos && playerPos) {
    const d = Math.hypot(fromPos.x - playerPos.x, fromPos.z - playerPos.z);
    vol = Math.max(0.04, 0.26 * Math.min(1, 8 / Math.max(2, d)));
  }
  /* 蓄力声带左右声像：三角洲/CoD 那套"听声辨位"里最要紧的一条 ——
     玩家听到左边"嗡"一声，就该往右躲。以前只有响度衰减，听不出方向。 */
  let pan = 0;
  if (fromPos && playerPos) {
    const dx = fromPos.x - playerPos.x;
    const dz = fromPos.z - playerPos.z;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) pan = Math.max(-0.85, Math.min(0.85, (dx / len) * 0.85));
  }
  const top = isRanged ? 720 : 480;
  playTone({ bus: 'combat', type: 'sawtooth', f0: 150, f1: top, dur: 0.34, gain: vol * 0.55, pan });
  playNoise({ bus: 'combat', dur: 0.28, type: 'bandpass', freq: 2600, q: 4.5, gain: vol * 0.5, attack: 0.02, pan });
}

/* 敌人开火：比玩家枪声更闷、更远，按距离衰减 —— 玩家要能听出"子弹从哪来" */
export function enemyShot(isRanged, fromPos, playerPos) {
  if (!isReady()) return;
  let vol = 0.26;
  if (fromPos && playerPos) {
    const d = Math.hypot(fromPos.x - playerPos.x, fromPos.z - playerPos.z);
    /* d 可能是 NaN（敌人坐标算坏时），NaN 会把音量一路带成 NaN，
       最后在 exponentialRamp 上炸掉。这里先把它挡掉。 */
    if (Number.isFinite(d)) vol = Math.max(0.05, 0.30 * Math.min(1, 7 / Math.max(2, d)));
  }
  const r = () => 1 + (Math.random() * 2 - 1) * 0.06;
  playNoise({ bus: 'combat', dur: 0.09, type: 'bandpass', freq: isRanged ? 2400 : 1500, q: 1.1, gain: vol, playbackRate: r() });
  playTone({ bus: 'combat', type: 'sine', f0: 150, f1: 68, dur: 0.075, gain: vol * 0.7 });
}

/* ---------- 命中材质：打金属叮、打木箱闷、打石头脆、打软物噗 ----------
   CoD 那种"每一发子弹都在告诉你打到了什么"就靠这一层。
   参数按材质分四档：金属最亮最脆，木头低沉，石头居中，软物（帆布/灯带）几乎没高频。 */
const IMPACT_CFG = {
  steel: { freq: 4200, q: 3.4, dur: 0.045, tone: 2600, vol: 0.20 },
  stone: { freq: 2300, q: 2.1, dur: 0.055, tone: 900, vol: 0.18 },
  wood: { freq: 1050, q: 1.3, dur: 0.070, tone: 420, vol: 0.17 },
  soft: { freq: 620, q: 0.8, dur: 0.045, tone: 200, vol: 0.12 }
};

export function impact(mat, fromPos, playerPos) {
  if (!isReady() || !takeVoice()) return;
  const c = IMPACT_CFG[mat] || IMPACT_CFG.stone;
  let pan = 0;
  if (fromPos && playerPos) {
    /* 左右声道：让玩家能听出打到的墙在左边还是右边 */
    const dx = fromPos.x - playerPos.x;
    const dz = fromPos.z - playerPos.z;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) pan = Math.max(-0.8, Math.min(0.8, (dx / len) * 0.8));
  }
  playNoise({ bus: 'combat', dur: c.dur, type: 'bandpass', freq: c.freq, q: c.q, gain: c.vol, pan });
  playTone({ bus: 'combat', type: 'triangle', f0: c.tone, f1: c.tone * 0.55, dur: c.dur * 1.6, gain: c.vol * 0.45 });
}

/* ---------- 命中 / 击杀 ---------- */
export function hit(headshot) {
  if (!isReady()) return;
  /* 命中标记：噪声瞬态 + 短促音高，不做纯正弦 */
  playNoise({ bus: 'combat', dur: 0.035, type: 'bandpass', freq: headshot ? 3200 : 2400, q: 2.2, gain: 0.32 });
  playTone({ bus: 'combat', type: 'triangle', f0: headshot ? 1200 : 900, dur: 0.05, gain: 0.16 });
}

export function kill(headshot) {
  if (!isReady()) return;
  playNoise({ bus: 'combat', dur: 0.06, type: 'bandpass', freq: 1800, q: 1.4, gain: 0.3 });
  playTone({ bus: 'combat', type: 'sine', f0: 320, f1: 180, dur: 0.22, gain: 0.22 });
  /* 甜味层：只在击杀时出现，制造"打死了"的确认感 */
  playTone({ bus: 'combat', type: 'sine', f0: 2800, dur: 0.09, gain: 0.10 });
}

export function hurt() {
  if (!isReady()) return;
  playNoise({ bus: 'combat', dur: 0.16, type: 'lowpass', freq: 900, gain: 0.34 });
  playTone({ bus: 'combat', type: 'sawtooth', f0: 180, f1: 90, dur: 0.2, gain: 0.18 });
}

/* ---------- 波清：波间喘息期的"打完了"标点 ----------
   C 方案要的是"可感知的降下来"：没有信号的空档只是延迟，不是低谷。
   一次给出三层信号，全部现场合成、不引入任何音频文件：
     1) 低频落地 —— 一波重量的收束（正弦 150→88Hz）
     2) 五度和声 —— 660 + 990Hz 纯三角波，正向确认；刻意不用咔哒/方波，避免像 UI
     3) 空气层 + 环境声抬起 —— "呼一口气"，然后在 ms 内落回基值
   呼吸与音高都在音频时钟上排程（线性斜坡 + setValueAtTime），不用 setTimeout，
   所以暂停/失焦时不会在真实时间里继续走音量。
   所有参数过 Number.isFinite：exponentialRamp/linearRamp 收到 NaN 会每帧抛异常，
   整条音效链连同世界更新一起停摆（HANDOFF 里记过这个事故）。 */
export function waveClear(ms = 3500) {
  if (!isReady()) return 0;
  const durMs = Number.isFinite(ms) && ms > 200 ? Math.min(6000, ms) : 3500;
  const sec = durMs / 1000;

  /* 1. 低频落地 */
  playTone({ bus: 'combat', type: 'sine', f0: 150, f1: 88, dur: 0.22, gain: 0.17 });
  /* 2. 五度和声：起音稍慢，听起来是"和声"而不是"咔哒" */
  playTone({ bus: 'combat', type: 'triangle', f0: 660, f1: 682, dur: 0.42, gain: 0.11, attack: 0.012 });
  playTone({ bus: 'combat', type: 'triangle', f0: 990, f1: 1012, dur: 0.50, gain: 0.07, attack: 0.022 });
  /* 3. 空气层：慢起的带通噪声，像一声呼气 */
  playNoise({ bus: 'ambience', dur: 0.55, type: 'bandpass', freq: 1300, q: 0.6, gain: 0.09, attack: 0.08 });
  /* 4. 环境声抬起 → 保持 → 落回基值，把"战斗降到低位"同时做在音量上 */
  const amb = buses.ambience;
  if (amb) {
    const t = ctx.currentTime;
    const nowGain = Number.isFinite(amb.gain.value) ? amb.gain.value : AMB_BASE_GAIN;
    const peak = AMB_BASE_GAIN * 1.55;                       // 约 0.49，别压过枪声
    const holdEnd = t + Math.max(0.45, sec * 0.5);
    const end = t + Math.max(0.7, sec);
    amb.gain.cancelScheduledValues(t);
    amb.gain.setValueAtTime(nowGain, t);
    amb.gain.linearRampToValueAtTime(peak, t + 0.22);
    amb.gain.linearRampToValueAtTime(peak, holdEnd);
    amb.gain.linearRampToValueAtTime(AMB_BASE_GAIN, end);
  }
  /* 5. 环境层一条下行正弦：音高落下 = 压力落下 */
  playTone({ bus: 'ambience', type: 'sine', f0: 220, f1: 108, dur: 0.85, gain: 0.10 });
  return sec;
}

/* ---------- 换弹三段 ---------- */

export function reload() {
  if (!isReady()) return;
  const t = ctx.currentTime;
  /* 用音频时钟排程，避免主线程卡顿打乱节奏 */
  const at = (sec, fn) => {
    const delay = Math.max(0, (t + sec) - ctx.currentTime);
    setTimeout(fn, delay * 1000);
  };
  /* 三段与新动作曲线对齐（总时长 2200ms）：
     弹匣脱出 0.26 → 572ms，插入 0.52 → 1144ms，拉栓 0.90 → 1980ms。
     音效比画面早 20-30ms 会显得"反应快"，所以每段都略提前。 */
  at(0.54, () => playNoise({ bus: 'foley', dur: 0.05, type: 'highpass', freq: 1800, gain: 0.24 }));   // 弹匣脱出
  at(1.12, () => {
    playNoise({ bus: 'foley', dur: 0.09, type: 'lowpass', freq: 1400, gain: 0.30 });                  // 插入
    playTone({ bus: 'foley', type: 'sine', f0: 160, f1: 90, dur: 0.07, gain: 0.16 });
  });
  at(1.95, () => playNoise({ bus: 'foley', dur: 0.07, type: 'bandpass', freq: 2600, q: 1.6, gain: 0.26 })); // 拉栓
}

export function dryFire() {
  if (!isReady()) return;
  playNoise({ bus: 'foley', dur: 0.02, type: 'highpass', freq: 3000, gain: 0.18 });
  playTone({ bus: 'foley', type: 'square', f0: 1400, dur: 0.02, gain: 0.06 });
}

/* ---------- 开镜 / 滑铲 / 跳跃 / 落地 / 脚步 ---------- */

export function adsIn() {
  playNoise({ bus: 'foley', dur: 0.07, type: 'bandpass', freq: 900, q: 1.1, gain: 0.14 });
}
export function adsOut() {
  playNoise({ bus: 'foley', dur: 0.05, type: 'bandpass', freq: 700, q: 1.1, gain: 0.10 });
}

export function jump() {
  playNoise({ bus: 'foley', dur: 0.09, type: 'highpass', freq: 1200, gain: 0.14 });
}
export function land(impact) {
  const k = Math.min(1, Math.max(0.3, impact));
  playNoise({ bus: 'foley', dur: 0.12, type: 'lowpass', freq: 700, gain: 0.22 * k });
  playTone({ bus: 'foley', type: 'sine', f0: 110, f1: 60, dur: 0.1, gain: 0.16 * k });
}

let slideSrc = null;
let slideGain = null;
export function slideStart() {
  if (!isReady()) return;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const filt = ctx.createBiquadFilter();
  filt.type = 'bandpass';
  filt.frequency.value = 1400;
  filt.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.value = 0.0001;
  g.gain.linearRampToValueAtTime(0.16, ctx.currentTime + 0.06);
  src.connect(filt); filt.connect(g); g.connect(buses.foley);
  src.start();
  slideSrc = src; slideGain = g; slideFilter = filt;
}
let slideFilter = null;
export function slideUpdate(speed) {
  if (!slideGain || !slideFilter) return;
  const k = Math.min(1, Math.max(0, (speed - 2) / 7));
  slideFilter.frequency.value = 900 + k * 1800;
  slideGain.gain.value = 0.06 + k * 0.14;
}
export function slideStop() {
  if (!slideSrc) return;
  const s = slideGain, src = slideSrc;
  s.gain.cancelScheduledValues(ctx.currentTime);
  s.gain.setValueAtTime(s.gain.value, ctx.currentTime);
  s.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.08);
  try { src.stop(ctx.currentTime + 0.1); } catch (e) {}
  slideSrc = null; slideGain = null; slideFilter = null;
}

let stepAccum = 0;
export function step(speed, crouching) {
  if (!isReady()) return;
  stepAccum += 1;
  if (stepAccum % (crouching ? 4 : 2) !== 0) return;
  const k = Math.min(1, speed / 7);
  playNoise({ bus: 'foley', dur: 0.08, type: 'lowpass', freq: 900 + Math.random() * 400, gain: 0.10 + k * 0.10 });
}

/* 敌人的脚步声（2026-11-10，用户："这游戏根本就没有脚步声，没法听声辨位"）。

   玩家自己的 step() 不需要方位，但**敌人**必须要：这是 FPS 里最基础的定位线索。
   做法与 CS/COD 一致的三层：
     · 距离 → 音量（1.6 次方衰减，22 m 外听不见 —— 我们的最长通视 35 m，
       留 13 m 的余量，避免"听见了但看不见"的挫败感）；
     · 方位 → StereoPanner（右向量投影，见下面的推导）；
     · 距离 → 低通截止（远处只剩"闷响"，不给精确方位，这是优势也是真实感）。
   重甲兵的脚步更低更重、冲锋兵更轻快，靠 type 区分。 */
export function enemyStep(pos, listener, type) {
  if (!isReady() || !pos || !listener) return;
  const dx = pos.x - listener.x;
  const dz = pos.z - listener.z;
  const dist = Math.hypot(dx, dz);
  const MAX_D = 22;
  if (dist > MAX_D) return;
  /* 相机右向量 = (cos yaw, 0, -sin yaw)；投影就是左右 */
  const ry = listener.yaw || 0;
  const rightDot = Math.cos(ry) * dx - Math.sin(ry) * dz;
  const pan = Math.max(-1, Math.min(1, rightDot / Math.max(1.2, dist * 0.55)));
  const falloff = Math.pow(Math.max(0, 1 - dist / MAX_D), 1.6);

  const heavy = type === 'heavy';
  const fast = type === 'rusher';
  const baseFreq = heavy ? 380 : (fast ? 950 : 700);
  const gain = (heavy ? 0.26 : 0.17) * (0.25 + falloff);
  playNoise({
    bus: 'foley',
    dur: heavy ? 0.13 : 0.085,
    type: 'lowpass',
    freq: baseFreq + falloff * 1400,
    gain,
    pan
  });
  /* 重甲额外补一层低频"咚"，让它在噪音里也能被认出来 */
  if (heavy) {
    playTone({ bus: 'foley', type: 'sine', f0: 120, f1: 62, dur: 0.16, gain: 0.16 * falloff, pan });
  }
}

/* ---------- UI ---------- */

let lastUi = 0;
export function uiTick() {
  const t = performance.now();
  if (t - lastUi < 70) return;
  lastUi = t;
  playNoise({ bus: 'ui', dur: 0.012, type: 'highpass', freq: 3500, gain: 0.10 });
}
export function uiClick() {
  playNoise({ bus: 'ui', dur: 0.02, type: 'bandpass', freq: 2000, q: 1.5, gain: 0.14 });
}

/* ---------- 环境底噪 ---------- */

let ambNodes = [];

function startAmbience() {
  if (!ctx) return;
  /* 50Hz + 100Hz 低频嗡鸣（厂房感） */
  [50, 100].forEach((f, i) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = f;
    const g = ctx.createGain();
    g.gain.value = 0.012 + i * 0.006;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.1 + i * 0.05;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.006;
    lfo.connect(lfoGain); lfoGain.connect(g.gain);
    osc.connect(g); g.connect(buses.ambience);
    osc.start(); lfo.start();
    ambNodes.push(osc, lfo);
  });

  /* 通风白噪 */
  const vent = ctx.createBufferSource();
  vent.buffer = brownBuf;
  vent.loop = true;
  const vf = ctx.createBiquadFilter();
  vf.type = 'lowpass';
  vf.frequency.value = 900;
  const vg = ctx.createGain();
  vg.gain.value = 0.05;
  vent.connect(vf); vf.connect(vg); vg.connect(buses.ambience);
  vent.start();
  ambNodes.push(vent);

  /* 随机管道滴答 */
  setInterval(() => {
    if (!isReady() || Math.random() > 0.45) return;
    playTone({ bus: 'ambience', type: 'sine', f0: 1100 + Math.random() * 300, dur: 0.15, gain: 0.06 });
  }, 11000);
}

export function suspend() {
  if (ctx && ctx.state === 'running') ctx.suspend();
}
export function resumeIfAllowed() {
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
}

/* 停电 / 恢复（2026-11-10 第 5 波停电用）。
   停：低频"轰"一声 + 继电器跳闸的咔哒；恢复：变压器重新上电的嗡嗡声渐强。 */
export function powerDown() {
  playNoise({ bus: 'ambience', dur: 1.30, type: 'lowpass', freq: 820, gain: 0.55, attack: 0.008 });
  playTone({ bus: 'ambience', type: 'sawtooth', f0: 132, f1: 26, dur: 1.70, gain: 0.30 });
  /* 继电器跳闸的咔哒：at() 是别的函数里的局部工具，这里不能用 —— 直接同步播两下，
     靠 freq/gain 的差异区分先后，听感一样（这两下本来就是 60-80ms 的瞬态）。 */
  playNoise({ bus: 'foley', dur: 0.06, type: 'bandpass', freq: 2400, q: 2.0, gain: 0.34 });
  playNoise({ bus: 'foley', dur: 0.05, type: 'bandpass', freq: 1900, q: 2.4, gain: 0.22 });
}

export function powerUp() {
  playTone({ bus: 'ambience', type: 'sine', f0: 60, f1: 240, dur: 1.10, gain: 0.22, attack: 0.30 });
  playNoise({ bus: 'ambience', dur: 0.90, type: 'bandpass', freq: 1600, q: 0.9, gain: 0.20, attack: 0.20 });
}

export function getVoiceCount() {
  return activeVoices;
}