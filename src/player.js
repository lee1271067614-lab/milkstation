/* 玩家：移动（加速/减速） + 蹲 + 滑铲 + 相机（bob + 后坐力回正） + 简化 AABB 碰撞。
   手感核心：减速(65) 比加速(55) 快 —— 这是"跟手"的来源。
   滑铲学 Apex：冲刺中下蹲触发，短促提速 + 转向迟钝；蹲学 CoD：更稳但更慢。*/
import * as THREE from 'three';
import { FEEL } from './config.js';
import * as audio from './audio.js';

/* 抬腿能跨上去的高度（米）：0.70 = 跨栏高度。
   台阶（0.15/级）、托盘堆（0.65）都在这以内 → 直接走上去；
   奶桶架（1.45）、高台（1.35）超了 → 必须走台阶或跳。 */
const STEP_UP = 0.70;

export class Player {
  constructor(camera, colliders, bounds, floors = []) {
    this.camera = camera;
    this.colliders = colliders;
    this.bounds = bounds;
    /* 能站上去的平面。没有这套东西，60×40 的地图只能是一层地板，
       北侧高台就只是个"看着能上去却撞墙"的装饰。 */
    this.floors = floors;
    this.floorY = 0;

    /* P0-3：出生点搬到南端出货大厅（z=+37，柜台在 z=33 挡在身前）。
       旧图是 (0, 12.5) —— 那是 60×40 的南端；新图 80 深，12.5 已经算中场了，
       留着会让"wave1 在出生区"这条设计直接失效。 */
    this.pos = new THREE.Vector3(0, FEEL.playerHeight, 37.0);
    this.vel = new THREE.Vector3();
    this.radius = 0.36;

    this.yaw = 0;
    this.pitch = 0;

    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.shotCount = 0;
    this.lastShotAt = 0;

    this.bobPhase = 0;
    this.bobAmount = 0;

    this.adsBlend = 0;
    this.fov = FEEL.fovHip;

    /* 蹲 */
    this.crouchAmount = 0;     // 0 = 站, 1 = 全蹲
    this.crouching = false;

    /* 滑铲 */
    this.slide = {
      active: false,
      elapsedMs: 0,
      cooldownMs: 0,
      dirX: 0,
      dirZ: -1
    };

    /* 跳跃（垂直方向）：jumpY 是离地高度 */
    this.jumpY = 0;
    this.jumpVel = 0;
    this.airborne = false;
    this.jumpCooldown = 0;
    this.jumpBufferMs = 0;      // 落地前按跳，落地当帧起跳
    this.airSpeedCap = 0;       // 空中允许的最大水平速度（滑铲跳会抬高）
    this.forceStandMs = 0;      // 跳起来时强制起身，避免还蹲着
    this.requestCrouchRelease = false;   // 请求输入层松掉蹲键（跳跃时消费一次）
    this.landCompress = 0;    // 落地压缩（秒）
    this.fovKick = 0;         // 跳跃带来的 FOV 冲击
  }

  get eyeHeight() {
    return THREE.MathUtils.lerp(FEEL.playerHeight, FEEL.crouchHeight, this.crouchAmount);
  }

  get isSliding() { return this.slide.active; }
  get isCrouched() { return this.crouchAmount > 0.55; }

  applyRecoil(isFirstShots) {
    const mul = this.isCrouched ? FEEL.crouchRecoilMul : 1;
    const v = (isFirstShots ? FEEL.recoilVertFirst : FEEL.recoilVertAfter) * mul;
    this.recoilPitch += v;
    this.recoilYaw += (Math.random() * 2 - 1) * FEEL.recoilHoriz * mul;
    this.shotCount += 1;
  }

  resetShotCount() { this.shotCount = 0; }

  /** 重开一局：把玩家恢复到出生状态 */
  reset() {
    this.pos.set(0, FEEL.playerHeight, 37.0);
    this.vel.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.shotCount = 0;
    this.lastShotAt = 0;
    this.bobPhase = 0;
    this.bobAmount = 0;
    this.adsBlend = 0;
    this.fov = FEEL.fovHip;
    this.crouchAmount = 0;
    this.crouching = false;
    this.slide.active = false;
    this.slide.elapsedMs = 0;
    this.slide.cooldownMs = 0;
    this.jumpY = 0;
    this.jumpVel = 0;
    this.airborne = false;
    this.jumpCooldown = 0;
    this.jumpBufferMs = 0;
    this.airSpeedCap = 0;
    this.forceStandMs = 0;
    this.landCompress = 0;
    this.fovKick = 0;
    this.camera.fov = FEEL.fovHip;
    this.camera.updateProjectionMatrix();
  }

  look(dxPixels, dyPixels) {
    let sens = FEEL.sensitivity * (1 - this.adsBlend * (1 - FEEL.adsSensScale));
    if (this.isSliding) sens *= FEEL.slideTurnMul;

    /* 单帧增量限幅：指针锁切换 / 窗口失焦恢复时浏览器会吐出一个巨大的
       movementX/Y，不限幅就会「视角猛跳一下」。240px ≈ 一次正常甩枪。 */
    const MAX_DELTA = 240;
    const dx = Math.max(-MAX_DELTA, Math.min(MAX_DELTA, dxPixels || 0));
    const dy = Math.max(-MAX_DELTA, Math.min(MAX_DELTA, dyPixels || 0));

    this.yaw -= dx * sens;
    this.pitch -= dy * sens;

    /* yaw 归一化到 [-π, π]：连续转几十圈后 float 精度会掉，
       表现就是越转越黏、偶尔跳一下。这是 FPS 相机的标准做法。 */
    const TAU = Math.PI * 2;
    this.yaw = ((this.yaw + Math.PI) % TAU + TAU) % TAU - Math.PI;
    /* 留出后坐力余量：pitch 本身限 85°，相机合成角再限 88°，永不越过 90° 奇点 */
    const lim = 1.4835;   // 85°
    this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
  }

  startSlide(speed) {
    const len = Math.hypot(this.vel.x, this.vel.z) || 1;
    this.slide.active = true;
    this.slide.elapsedMs = 0;
    this.slide.dirX = this.vel.x / len;
    this.slide.dirZ = this.vel.z / len;
  }

  update(dt, dtMs, moveInput, sprinting, crouch, jumpPressed) {
    const wishX = moveInput.x;
    const wishZ = moveInput.z;
    const wishLen = Math.hypot(wishX, wishZ);

    /* ---------- 跳跃（垂直） ---------- */
    if (this.jumpCooldown > 0) this.jumpCooldown = Math.max(0, this.jumpCooldown - dtMs);
    if (this.jumpBufferMs > 0) this.jumpBufferMs = Math.max(0, this.jumpBufferMs - dtMs);
    if (jumpPressed) this.jumpBufferMs = FEEL.jumpBufferMs;

    /* 跳跃：允许滑铲跳（保留滑铲速度）、蹲着按跳会先站起来 */
    if (this.jumpBufferMs > 0 && !this.airborne && this.jumpCooldown <= 0) {
      const wasSliding = this.slide.active;
      this.jumpVel = FEEL.jumpVelocity * (wasSliding ? FEEL.slideJumpMul : 1);
      this.airborne = true;
      this.jumpBufferMs = 0;

      if (wasSliding) {
        /* 滑铲跳：结束滑铲但把水平速度带进空中 */
        this.slide.active = false;
        this.slide.cooldownMs = FEEL.slideCooldownMs;
        audio.slideStop();
        this.airSpeedCap = Math.max(FEEL.slideSpeed, Math.hypot(this.vel.x, this.vel.z));
      } else {
        this.airSpeedCap = FEEL.sprintSpeed;
      }

      /* 蹲着按跳 → 立刻起身（视觉 + 逻辑都站起来） */
      this.crouchAmount = 0;
      this.crouching = false;
      this.forceStandMs = 260;
      /* 把这次蹲键按压「用掉」，否则落地后还按着 C 会又蹲回去（用户实测） */
      this.requestCrouchRelease = true;

      audio.jump();
      if (navigator.vibrate) navigator.vibrate(10);
    }
    if (this.airborne) {
      if (this.jumpTrace) this.jumpTrace.push({ dt: +dt.toFixed(5), vy: +this.jumpVel.toFixed(4), y: +this.jumpY.toFixed(4) });
      this.jumpVel -= FEEL.gravity * dt;
      this.jumpY += this.jumpVel * dt;
      if (this.jumpY <= 0) {
        this.jumpY = 0;
        this.jumpVel = 0;
        this.airborne = false;
        this.jumpCooldown = FEEL.jumpCooldownMs;
        this.landCompress = FEEL.landCompressMs;   // 触发落地压缩
        this.airSpeedCap = 0;
        audio.land(1);
      }
    }
    if (this.landCompress > 0) this.landCompress = Math.max(0, this.landCompress - dtMs);

    /* FOV 冲击：跳跃上升 +1.5°；滑铲 +6°（Apex 那种"冲出去"的拉伸感）。
       开镜时都不加 —— 开镜本来就收窄 FOV，再叠会互相抵消，观感反而糊。 */
    let fovKickTarget = this.airborne && this.adsBlend < 0.5 ? FEEL.jumpFovKick : 0;
    if (this.slide.active && this.adsBlend < 0.5) fovKickTarget += 6;
    this.fovKick = approach(this.fovKick, fovKickTarget, dt * 6);

    /* ---------- 滑铲状态推进 ---------- */
    if (this.slide.cooldownMs > 0) {
      this.slide.cooldownMs = Math.max(0, this.slide.cooldownMs - dtMs);
    }

    const planarSpeed = Math.hypot(this.vel.x, this.vel.z);

    /* 触发条件：按下蹲 + 速度够快 + 不在冷却 */
    if (crouch.pressed && !this.slide.active && this.slide.cooldownMs <= 0 &&
        planarSpeed >= FEEL.slideMinSpeed) {
      this.startSlide(planarSpeed);
      audio.slideStart();
    }

    if (this.slide.active) {
      this.slide.elapsedMs += dtMs;
      const k = Math.max(0, 1 - this.slide.elapsedMs / FEEL.slideDurationMs);
      const target = FEEL.crouchSpeed + (FEEL.slideSpeed - FEEL.crouchSpeed) * k;
      this.vel.x = this.slide.dirX * target;
      this.vel.z = this.slide.dirZ * target;
      this.pos.x += this.vel.x * dt;
      this.pos.z += this.vel.z * dt;

      audio.slideUpdate(Math.hypot(this.vel.x, this.vel.z));
      if (this.slide.elapsedMs >= FEEL.slideDurationMs) {
        this.slide.active = false;
        this.slide.cooldownMs = FEEL.slideCooldownMs;
        audio.slideStop();
      }
    } else {
      /* ---------- 普通移动 ---------- */
      let speedTarget;
      if (this.isCrouched) speedTarget = FEEL.crouchSpeed;
      else if (sprinting && !this.isAds()) speedTarget = FEEL.sprintSpeed;
      else speedTarget = FEEL.walkSpeed;
      /* 空中：保留入空时的速度（滑铲跳能超到 9 m/s），但不超过上限 */
      if (this.airborne && this.airSpeedCap > speedTarget) speedTarget = this.airSpeedCap;

      let targetVX = 0, targetVZ = 0;
      if (wishLen > 0.001) {
        const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
        const nx = wishX / Math.max(1, wishLen);
        const nz = wishZ / Math.max(1, wishLen);
        const dirX = nx * cos - nz * sin;
        const dirZ = -nx * sin - nz * cos;
        targetVX = dirX * speedTarget * Math.min(1, wishLen);
        targetVZ = dirZ * speedTarget * Math.min(1, wishLen);
      }

      const rate = wishLen > 0.001 ? FEEL.accel : FEEL.decel;
      this.vel.x = approach(this.vel.x, targetVX, rate * dt);
      this.vel.z = approach(this.vel.z, targetVZ, rate * dt);

      this.pos.x += this.vel.x * dt;
      this.pos.z += this.vel.z * dt;
    }

    this.resolveCollisions();

    /* 脚步：按实际位移触发，蹲下更轻 */
    const moved = Math.hypot(this.vel.x, this.vel.z) * dt;
    this.stepAccum = (this.stepAccum || 0) + moved;
    const stepEvery = this.crouchAmount > 0.5 ? 2.4 : 1.6;
    if (this.stepAccum > stepEvery) {
      this.stepAccum = 0;
      audio.step(Math.hypot(this.vel.x, this.vel.z), this.crouchAmount > 0.5);
    }

    /* ---------- 蹲下插值 ---------- */
    if (this.forceStandMs > 0) this.forceStandMs = Math.max(0, this.forceStandMs - dtMs);
    const wantCrouch = (this.forceStandMs > 0)
      ? 0
      : ((crouch.held || this.slide.active) ? 1 : 0);
    this.crouching = wantCrouch > 0.5;
    if (wantCrouch > 0.5) {
      this.crouchAmount = Math.min(1, this.crouchAmount + dtMs / FEEL.crouchInMs);
    } else {
      this.crouchAmount = Math.max(0, this.crouchAmount - dtMs / FEEL.crouchOutMs);
    }

    /* ---------- 相机 bob ---------- */
    const speedNow = Math.hypot(this.vel.x, this.vel.z);
    const moving = speedNow > 0.4 && !this.slide.active;
    if (moving) {
      this.bobPhase += dt * speedNow * 1.65;
      this.bobAmount = approach(this.bobAmount, Math.min(speedNow / FEEL.sprintSpeed, 1), dt * 6);
    } else {
      this.bobAmount = approach(this.bobAmount, 0, dt * 7);
    }
    const bobMul = (1 - this.adsBlend * 0.7) * (1 - this.crouchAmount * 0.5);
    const bobY = Math.sin(this.bobPhase * 2) * 0.022 * this.bobAmount * bobMul;
    const bobX = Math.cos(this.bobPhase) * 0.028 * this.bobAmount * bobMul;

    /* ---------- 后坐力回正 ---------- */
    const recover = FEEL.recoilRecover * dt;
    this.recoilPitch = approach(this.recoilPitch, 0, recover);
    this.recoilYaw = approach(this.recoilYaw, 0, recover);

    const visPitch = THREE.MathUtils.degToRad(this.recoilPitch * FEEL.visualRecoilScale);
    const visYaw = THREE.MathUtils.degToRad(this.recoilYaw * FEEL.visualRecoilScale);
    /* 换弹时相机被"手带着"往下压一点点（0.9°），回位时略过冲。
       第一人称的重量感主要靠相机传，不是靠枪模 —— 只动枪而不动相机，看起来像贴图在动。 */
    const reloadDip = (this.camDip || 0);

    /* ---------- 写相机 ---------- */
    const eye = this.eyeHeight;
    /* 站在哪一层：取"脚下所有可站面里、不高于当前高度 + STEP_UP"的最高一块。
       STEP_UP 是"抬腿能跨上去"的高度上限：0.70 m（跨栏高度）。
       0.65 m 的托盘堆因此可以直接走上去，不需要跳 —— 这也修掉了
       "低矮物体跳不上去"里最尴尬的那一半（玩家走进掩体范围就自动站上去）。 */
    let standY = 0;
    /* 判定要给 0.3 米的容差：玩家贴着台阶边缘走时坐标会抖，
       没有容差就会在"算在台阶上"和"不算"之间反复横跳，人直接从台阶上掉下来。 */
    const pad = 0.30;
    for (const f of this.floors) {
      if (this.pos.x < f.minX - pad || this.pos.x > f.maxX + pad) continue;
      if (this.pos.z < f.minZ - pad || this.pos.z > f.maxZ + pad) continue;
      /* 阈值必须算上 jumpY（2026-11-10 用户报"低矮物体跳不上去"的根因）：
         原来只看 `f.top > floorY + 0.55`，于是跳到 0.65 m 的掩体上方时，
         它依然被判成"比脚下高 0.65 > 0.55" → 不可站 → 落地穿回地面。
         跳跃高度是 4.6²/(2×14) = 0.756 m，算上 jumpY 之后 0.65 的掩体刚好能站住。 */
      if (f.top > this.floorY + STEP_UP + this.jumpY) continue;
      if (f.top > standY) standY = f.top;
    }
    /* 平滑过渡，避免上下台阶时相机瞬移 */
    this.floorY += (standY - this.floorY) * Math.min(1, dtMs / 45);
    this.pos.y = eye + this.floorY;
    const landDip = this.landCompress > 0
      ? (this.landCompress / FEEL.landCompressMs) * FEEL.landCompressPx
      : 0;
    /* 相机 y 必须带上 floorY：这是 2026-11-10 用户报的
       "楼梯上不去、视角总在同一高度"的根因 —— pos.y 已经加过 floorY（上一行），
       但相机这里只用了 eye + jumpY，于是玩家**实际站到了台阶上、视角却一直贴着地面高度**，
       再往北走就撞到 1.35 m 的台面（>0.55 阈值按墙算），看起来就是"上不去"。
       水平方向的 bob 已经由 bobX 处理，竖直方向的 bobY 是独立项，保留。 */
    this.camera.position.set(
      this.pos.x + bobX * Math.cos(this.yaw),
      eye + this.floorY + this.jumpY + bobY - landDip,
      this.pos.z + bobX * Math.sin(this.yaw)
    );
    /* 用四元数组合：yaw(世界Y) × pitch(局部X) × roll(局部Z)
       不再碰 camera.rotation，避免欧拉角在极点附近塌缩 */
    const PITCH_LIMIT = 1.4835;   // 85°
    const totalPitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch + visPitch - reloadDip));
    if (!this._qYaw) {
      this._qYaw = new THREE.Quaternion();
      this._qPitch = new THREE.Quaternion();
      this._qRoll = new THREE.Quaternion();
      this._vUp = new THREE.Vector3(0, 1, 0);
      this._vRight = new THREE.Vector3(1, 0, 0);
      this._vFwd = new THREE.Vector3(0, 0, 1);
    }
    this._qYaw.setFromAxisAngle(this._vUp, this.yaw + visYaw);
    this._qPitch.setFromAxisAngle(this._vRight, totalPitch);
    this.camera.quaternion.copy(this._qYaw).multiply(this._qPitch);
    if (this.slide.active) {
      this._qRoll.setFromAxisAngle(this._vFwd, -0.045);
      this.camera.quaternion.multiply(this._qRoll);
    }

    /* ---------- FOV ---------- */
    const fovTarget = THREE.MathUtils.lerp(FEEL.fovHip, FEEL.fovAds, this.adsBlend) + this.fovKick;
    if (Math.abs(fovTarget - this.fov) > 0.01) {
      this.fov = fovTarget;
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  isAds() { return this.adsBlend > 0.5; }

  resolveCollisions() {
    const r = this.radius;
    const bodyLow = this.pos.y - this.eyeHeight;
    for (const c of this.colliders) {
      if (c.minY > this.pos.y + 0.1) continue;
      if (c.maxY < bodyLow + 0.1) continue;
      /* 比当前站立面高不到 55cm 的体块 = 台阶，交给 floors 抬人，不当墙撞。
         少了这一句，45cm 的第一级台阶在碰撞里就是一面墙，高台永远上不去。 */
      if (c.maxY - this.floorY <= STEP_UP) continue;

      const cx = Math.max(c.minX, Math.min(this.pos.x, c.maxX));
      const cz = Math.max(c.minZ, Math.min(this.pos.z, c.maxZ));
      const dx = this.pos.x - cx;
      const dz = this.pos.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < r * r) {
        const d = Math.sqrt(d2) || 0.0001;
        const push = (r - d) / d;
        this.pos.x += dx * push;
        this.pos.z += dz * push;
        const nx = dx / d, nz = dz / d;
        const vn = this.vel.x * nx + this.vel.z * nz;
        if (vn < 0) {
          this.vel.x -= vn * nx;
          this.vel.z -= vn * nz;
          /* 撞墙时打断滑铲，避免贴墙滑行 */
          if (this.slide.active) {
            this.slide.active = false;
            this.slide.cooldownMs = 500;
            audio.slideStop();
          }
        }
      }
    }

    const B = this.bounds;
    const pad = 0.6;
    this.pos.x = Math.max(-B.w / 2 + pad, Math.min(B.w / 2 - pad, this.pos.x));
    this.pos.z = Math.max(-B.d / 2 + pad, Math.min(B.d / 2 - pad, this.pos.z));
  }
}

function approach(cur, target, maxDelta) {
  const d = target - cur;
  if (Math.abs(d) <= maxDelta) return target;
  return cur + Math.sign(d) * maxDelta;
}