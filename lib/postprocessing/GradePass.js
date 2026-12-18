import { ShaderPass } from './ShaderPass.js';
import * as THREE from 'three';

/**
 * 色彩分级 / 暗角 / 颗粒（2026-11-10，用户："画面继续打磨"）
 * ------------------------------------------------------------
 * 为什么需要它：项目里所有"质感"都来自几何、贴图和灯光，但**最后一道工序**缺失 ——
 * 显示空间里没有做任何调色。COD 那种观感有一大半不在模型上，而在：
 *   ① 对比（暗部压住、亮部提起来）
 *   ② 分离色调（暗部偏青蓝、亮部偏暖黄 —— 冷暗/暖亮是最省钱的"电影感"）
 *   ③ 暗角（把视线压回屏幕中心）
 *   ④ 极轻的颗粒（消除大面积平涂的"塑料感"，也让压缩后的画面更耐看）
 *
 * 放在 OutputPass **之后**：那时已经是 sRGB 显示空间，调色参数与 Photoshop 里的
 * 曲线是一一对应的，不用在 shader 里反复做 gamma 换算。
 * EffectComposer 每帧会把"最后一个启用的 pass"设为 renderToScreen，所以顺序没问题。
 *
 * 成本：1 个全屏 quad（无额外 RT、无额外纹理）。手机上也能开。
 */
export class GradePass extends ShaderPass {
  constructor(params = {}) {
    const p = Object.assign({
      contrast: 1.07,
      saturation: 1.12,
      lift: 0.017,          // 暗部整体抬起（压死黑，比调环境光更可控）
      shadowTint: [-0.010, 0.002, 0.016],   // 暗部偏青蓝
      highTint: [0.020, 0.006, -0.014],     // 亮部偏暖
      vignette: 0.22,
      grain: 0.022
    }, params);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uAspect: { value: 1 },
        uContrast: { value: p.contrast },
        uSaturation: { value: p.saturation },
        uLift: { value: p.lift },
        uShadowTint: { value: new THREE.Vector3(...p.shadowTint) },
        uHighTint: { value: new THREE.Vector3(...p.highTint) },
        uVignette: { value: p.vignette },
        uGrain: { value: p.grain }
      },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform float uTime, uAspect, uContrast, uSaturation, uLift, uVignette, uGrain;
        uniform vec3 uShadowTint, uHighTint;
        varying vec2 vUv;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        void main() {
          vec4 src = texture2D(tDiffuse, vUv);
          vec3 col = src.rgb;

          /* ① 分离色调：先算明度，暗部加冷、亮部加暖。
             必须在对比之前做，否则对比会把 tint 一起放大成"发蓝/发黄"。 */
          float l0 = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col += uShadowTint * (1.0 - smoothstep(0.0, 0.45, l0));
          col += uHighTint * smoothstep(0.55, 1.0, l0);

          /* ② 提暗部：不是简单的 +c（会把黑变成灰），而是按 (1-l) 加权 */
          col += uLift * (1.0 - smoothstep(0.0, 0.65, l0));

          /* ③ 对比（围绕中间灰 0.5） */
          col = (col - 0.5) * uContrast + 0.5;

          /* ④ 饱和度 */
          float l1 = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(vec3(l1), col, uSaturation);

          /* ⑤ 暗角：按 aspect 校正成椭圆，只在四角压，中心不动 */
          vec2 p = vUv - 0.5;
          p.x *= uAspect;
          float d = length(p) / 0.72;             // 0 = 中心, ~1 = 角落
          float vig = 1.0 - uVignette * smoothstep(0.45, 1.05, d);
          col *= vig;

          /* ⑥ 颗粒：与屏幕坐标和时间相关，强度很低（0.02 量级） */
          float g = hash(vUv * 917.0 + fract(uTime) * 37.0) - 0.5;
          col += g * uGrain;

          gl_FragColor = vec4(clamp(col, 0.0, 1.0), src.a);
        }
      `
    });

    super(material);
    this.name = 'GradePass';
  }

  update(dt, aspect) {
    if (this.uniforms.uTime) this.uniforms.uTime.value += dt;
    if (aspect && this.uniforms.uAspect) this.uniforms.uAspect.value = aspect;
  }
}
