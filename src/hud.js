/* HUD：全部 DOM，原生分辨率，永远清晰（世界低分辨率、UI 高清的分层原则）。*/

const el = (id) => document.getElementById(id);

export class Hud {
  constructor() {
    this.ammoEl = el('ammo');
    this.magEl = this.ammoEl.querySelector('.mag');
    this.resEl = this.ammoEl.querySelector('.res');
    this.crosshair = el('crosshair');
    this.lines = {
      up: this.crosshair.querySelector('.up'),
      down: this.crosshair.querySelector('.down'),
      left: this.crosshair.querySelector('.left'),
      right: this.crosshair.querySelector('.right'),
      dot: this.crosshair.querySelector('.dot')
    };
    this.hitmarker = el('hitmarker');
    this.toastEl = el('toast');
    this.stateEl = el('state');
    this.vignette = el('vignette');
    this.hpFill = el('hpFill');
    this.hpText = el('hpText');
    this.enemyCount = el('enemyCount');
    this.matchTime = el('matchTime');
    this.endPanel = el('endPanel');

    this.hitmarkerUntil = 0;
    this.toastUntil = 0;
    this._lastMag = -1;
    this._lastRes = -1;
    this._lastSpreadPx = -1;
  }

  updateAmmo(mag, reserve, reloading) {
    if (mag !== this._lastMag) {
      this.magEl.textContent = String(mag);
      this._lastMag = mag;
    }
    if (reserve !== this._lastRes) {
      this.resEl.textContent = '/ ' + reserve;
      this._lastRes = reserve;
    }
    this.ammoEl.classList.toggle('reloading', !!reloading);
  }

  updateState(text) {
    if (this.stateEl.textContent !== text) this.stateEl.textContent = text;
  }

  /** spread 是角度（度），换算成屏幕像素张开量 */
  updateCrosshair(spreadDeg, adsBlend, fov) {
    const screenH = window.innerHeight;
    const pxPerDeg = screenH / Math.max(1, fov);
    const gap = Math.max(3, Math.round(spreadDeg * pxPerDeg * 0.5));

    if (gap === this._lastSpreadPx) return;
    this._lastSpreadPx = gap;

    const L = this.lines;
    L.up.style.transform = `translate(-50%, -100%) translateY(${-gap}px)`;
    L.down.style.transform = `translate(-50%, 0) translateY(${gap}px)`;
    L.left.style.transform = `translate(-100%, -50%) translateX(${-gap}px)`;
    L.right.style.transform = `translate(0, -50%) translateX(${gap}px)`;

    const alpha = 1 - adsBlend * 0.45;
    this.crosshair.style.opacity = String(alpha);
  }

  showHit(killed) {
    this.hitmarker.classList.add('on');
    this.hitmarker.classList.toggle('kill', !!killed);
    this.hitmarkerUntil = performance.now() + (killed ? 180 : 90);
  }

  flashVignette(strength = 0.5) {
    this.vignette.style.opacity = String(Math.min(0.9, strength));
    clearTimeout(this._vigT);
    this._vigT = setTimeout(() => { this.vignette.style.opacity = '0'; }, 90);
  }

  /**
   * 受击方向：把一个红色弧指向子弹来源。
   * @param {number} angleRad 0=正前方，+PI/2=右侧（与屏幕顺时针一致）
   * 为什么要这个：只有全屏暗角时玩家只知道"我掉血了"，不知道"该往哪躲"。
   */
  showDamageFrom(angleRad) {
    if (!this.dmgDir) {
      this.dmgDir = document.getElementById('dmgDir');
      this.dmgMark = this.dmgDir ? this.dmgDir.querySelector('i') : null;
      if (!this.dmgDir || !this.dmgMark) return;
    }
    /* 角度 0 = 正前（屏幕正上方），+π/2 = 右侧。
       弧要贴屏幕边缘走，所以按 16:9 椭圆半径算位置 —— 早先整块容器
       rotate 的做法在 720p 下弧线会落在画面偏内侧，看着像墙上的红光。 */
    const rx = window.innerWidth / 2 - 70;
    const ry = window.innerHeight / 2 - 44;
    const dx = Math.sin(angleRad) * rx;
    const dy = -Math.cos(angleRad) * ry;
    const deg = (angleRad * 180) / Math.PI;
    this.dmgMark.style.transform =
      'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px) rotate(' + deg.toFixed(1) + 'deg)';
    this.dmgDir.style.opacity = '0.95';
    clearTimeout(this._dmgT);
    this._dmgT = setTimeout(() => {
      if (this.dmgDir) this.dmgDir.style.opacity = '0';
    }, 620);
  }

  /** 交互进度：label 显示提示文案，pct = 0..1；mode = 'core' | 'extract' */
  showInteract(label, pct, mode) {
    if (!this.ibox) {
      this.ibox = document.getElementById('ibox');
      this.ibar = document.getElementById('ibar');
      this.ilbl = this.ibox ? this.ibox.querySelector('.lbl') : null;
    }
    if (!this.ibox) return;
    this.ibox.classList.add('on');
    this.ibox.classList.toggle('b-extract', mode === 'extract');
    if (this.ilbl && this.ilbl.textContent !== label) this.ilbl.textContent = label;
    if (this.ibar) this.ibar.style.width = Math.max(0, Math.min(100, pct * 100)).toFixed(1) + '%';
  }

  hideInteract() {
    if (this.ibox) this.ibox.classList.remove('on');
  }

  /* 当前目标 + 方位（用户 2026-11-10："新手根本不知道奶阀、核心、撤离点在哪"）
     text=null 隐藏整条；dist=null 表示"这一阶段没有坐标"（清场阶段），只显示文字。
     relDeg = 目标相对"玩家正前方"的顺时针角度，箭头 ▲ 就转这个角度。 */
  updateObjective(text, dist, relDeg, done) {
    if (!this.objLine) {
      this.objLine = document.getElementById('objLine');
      this.objText = document.getElementById('objText');
      this.objDist = document.getElementById('objDist');
      this.objArrow = document.getElementById('objArrow');
    }
    if (!this.objLine) return;
    if (!text) { this.objLine.classList.remove('on'); return; }
    this.objLine.classList.add('on');
    this.objLine.classList.toggle('done', !!done);
    if (this.objText && this.objText.textContent !== text) this.objText.textContent = text;
    const hasPos = typeof dist === 'number' && isFinite(dist);
    if (this.objDist) {
      const txt = hasPos ? (dist >= 10 ? Math.round(dist) + 'm' : dist.toFixed(1) + 'm') : '';
      if (this.objDist.textContent !== txt) this.objDist.textContent = txt;
    }
    if (this.objArrow) {
      this.objArrow.style.display = hasPos ? '' : 'none';
      if (hasPos && typeof relDeg === 'number') {
        this.objArrow.style.transform = 'rotate(' + relDeg.toFixed(1) + 'deg)';
      }
    }
  }

  /* 中央大字提示：给"停电"这种整局级事件用 —— toast 在画面下方，
     玩家正在对枪时根本看不到。 */
  notice(text, ms = 2400) {
    if (!this.noticeEl) this.noticeEl = document.getElementById('bigNotice');
    if (!this.noticeEl) return;
    this.noticeEl.textContent = text;
    this.noticeEl.classList.add('on');
    clearTimeout(this._noticeT);
    this._noticeT = setTimeout(() => this.noticeEl.classList.remove('on'), ms);
  }

  toast(text, ms = 1600) {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('on');
    this.toastUntil = performance.now() + ms;
  }

  /* ---------- 血量 / 敌人 / 结算 ---------- */
  updateHp(hp, max) {
    const p = Math.max(0, Math.min(1, hp / max));
    if (this.hpFill) {
      this.hpFill.style.width = (p * 100).toFixed(1) + '%';
      this.hpFill.style.background = p > 0.55 ? '#5fd08a' : (p > 0.28 ? '#f2c14e' : '#e04b3a');
    }
    if (this.hpText) this.hpText.textContent = Math.ceil(hp) + '';
    document.body.classList.toggle('hp-low', p <= 0.28 && hp > 0);
  }

  /** 局内计时：mm:ss。只在秒数变化时写 DOM。 */
  updateMatchTime(sec) {
    if (!this.matchTime) return;
    const s = Math.max(0, Math.floor(sec));
    if (s === this._lastTime) return;
    this._lastTime = s;
    const mm = Math.floor(s / 60);
    const ss = String(s % 60).padStart(2, '0');
    this.matchTime.textContent = mm + ':' + ss;
  }

  /* 撤离期不能再显示"敌人 N · 第 N 波"：那时刷出来的是追兵，不是波次，
     玩家看到"第 6 波"还以为是没清完，实际已经在按读条了。 */
  updateEnemies(alive, wave, missionState) {
    if (!this.enemyCount) return;
    let text;
    if (missionState === 'done') {
      text = '';
    } else if (missionState === 'extract') {
      text = alive > 0 ? ('撤离中 · 追兵 ' + alive) : '撤离中 · 按住 E 别松手';
    } else if (missionState === 'core') {
      text = alive > 0 ? ('警戒中 · 敌人 ' + alive) : '取走核心 · 按住 E';
    } else if (missionState === 'valves') {
      text = '两翼奶阀 · 按住 E 打开';
    } else {
      text = alive > 0
        ? ('敌人 ' + alive + ' · 第 ' + wave + ' 波')
        : ('第 ' + wave + ' 波已清');
    }
    if (this.enemyCount.textContent !== text) this.enemyCount.textContent = text;
  }

  /* win / wave / reason / kind
     kind 是**必须**的：以前 win===true 一律显示"封锁区已清理 · 清完 N 波 · 奶站安全了"，
     于是"提前撤离"（只带走了自己、奶站还在运转）也被写成"奶站安全了" —— 自相矛盾。
     而且那时 wave 传的是魔法数 1/2，不是真实波次。现在由调用方把波数拼进 reason，
     hud 只按 kind 决定标题（用户 2026-11-10 指出这个文案 bug）。 */
  showEnd(win, wave, reason, kind) {
    if (!this.endPanel) return;
    this.endPanel.classList.add('on');
    const early = win && kind === 'early';
    this.endPanel.classList.toggle('win', !!win);
    const t = this.endPanel.querySelector('.end-title');
    const s = this.endPanel.querySelector('.end-sub');
    if (t) t.textContent = win ? (early ? '你撤出来了' : '封锁区已清理') : '你倒下了';
    if (s) s.textContent = reason || (win ? '这一批奶算是保住了' : '再来一次');
  }

  hideEnd() {
    if (this.endPanel) this.endPanel.classList.remove('on');
  }

  tick(now) {
    if (this.hitmarkerUntil && now > this.hitmarkerUntil) {
      this.hitmarker.classList.remove('on');
      this.hitmarkerUntil = 0;
    }
    if (this.toastUntil && now > this.toastUntil) {
      this.toastEl.classList.remove('on');
      this.toastUntil = 0;
    }
  }
}