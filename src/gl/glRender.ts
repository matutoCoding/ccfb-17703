/**
 * WebGL2 渲染器
 *  - 反射光预览:书页反射图 + 补纸程序化纹理(纤维/帘纹)+ 染色校正 + ΔE
 *  - 透射光比对:书页透射图 + 补纸垫在破洞下,可旋转对齐帘纹,搭边处厚度叠加
 * 纸纹全部在 fragment shader 中程序化生成,不使用任何纸纹贴图。
 */

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const COMMON_GLSL = `
in vec2 vUv;

uniform vec2 uImageSize;   // 图像像素尺寸
uniform vec2 uCanvasSize;  // 画布像素尺寸
uniform vec2 uPan;         // 平移(像素)
uniform float uZoom;
uniform float uAngle;      // 补纸旋转角(弧度)
uniform vec2 uPaperCenter; // 补纸中心(图像像素坐标)

struct PaperUniforms {
  vec3 baseRgb;
  float spacingMm;
  float angleDeg;
  float chainMm;
  float dpi;
  float seed;
  float cloudAmt;
  float laidAmt;
  float chainAmt;
  float fiberAmt;
};

// sRGB -> linear
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 linearToSrgb(vec3 c) {
  return mix(12.92 * c, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 srgbToXyz(vec3 c) {
  vec3 lin = srgbToLinear(c) * 100.0;
  return vec3(
    dot(lin, vec3(0.4124564, 0.3575761, 0.1804375)),
    dot(lin, vec3(0.2126729, 0.7151522, 0.0721750)),
    dot(lin, vec3(0.0193339, 0.1191920, 0.9503041))
  );
}
vec3 xyzToLab(vec3 xyz) {
  vec3 n = xyz / vec3(95.047, 100.0, 108.883);
  vec3 f;
  float d = 6.0 / 29.0;
  f.x = n.x > d*d*d ? pow(n.x, 1.0/3.0) : n.x / (3.0*d*d) + 4.0/29.0;
  f.y = n.y > d*d*d ? pow(n.y, 1.0/3.0) : n.y / (3.0*d*d) + 4.0/29.0;
  f.z = n.z > d*d*d ? pow(n.z, 1.0/3.0) : n.z / (3.0*d*d) + 4.0/29.0;
  return vec3(116.0*f.y - 16.0, 500.0*(f.x-f.y), 200.0*(f.y-f.z));
}
vec3 srgbToLab(vec3 c) { return xyzToLab(srgbToXyz(c)); }
float deltaE2000(vec3 lab1, vec3 lab2) {
  float C1 = length(lab1.yz);
  float C2 = length(lab2.yz);
  float Cb = (C1 + C2) * 0.5;
  float Cb7 = pow(Cb, 7.0);
  float G = 0.5 * (1.0 - sqrt(Cb7 / (Cb7 + pow(25.0, 7.0))));
  float a1p = (1.0 + G) * lab1.y;
  float a2p = (1.0 + G) * lab2.y;
  float Cp1 = length(vec2(a1p, lab1.z));
  float Cp2 = length(vec2(a2p, lab2.z));
  float hp1 = (a1p == 0.0 && lab1.z == 0.0) ? 0.0 : degrees(atan(lab1.z, a1p));
  float hp2 = (a2p == 0.0 && lab2.z == 0.0) ? 0.0 : degrees(atan(lab2.z, a2p));
  if (hp1 < 0.0) hp1 += 360.0;
  if (hp2 < 0.0) hp2 += 360.0;
  float dL = lab2.x - lab1.x;
  float dC = Cp2 - Cp1;
  float dh = 0.0;
  if (Cp1*Cp2 != 0.0) {
    dh = hp2 - hp1;
    if (dh > 180.0) dh -= 360.0;
    else if (dh < -180.0) dh += 360.0;
  }
  float dH = 2.0 * sqrt(Cp1*Cp2) * sin(radians(dh * 0.5));
  float Lb = (lab1.x + lab2.x) * 0.5;
  float Cbp = (Cp1 + Cp2) * 0.5;
  float hb;
  if (Cp1*Cp2 == 0.0) hb = hp1 + hp2;
  else {
    hb = (hp1 + hp2) * 0.5;
    if (abs(hp1 - hp2) > 180.0) {
      if (hp1 + hp2 < 360.0) hb += 180.0; else hb -= 180.0;
    }
  }
  float T = 1.0 - 0.17*cos(radians(hb-30.0)) + 0.24*cos(radians(2.0*hb))
      + 0.32*cos(radians(3.0*hb+6.0)) - 0.20*cos(radians(4.0*hb-63.0));
  float dTheta = 30.0 * exp(-pow((hb - 275.0) / 25.0, 2.0));
  float Cbp7 = pow(Cbp, 7.0);
  float Rc = 2.0 * sqrt(Cbp7 / (Cbp7 + pow(25.0, 7.0)));
  float Sl = 1.0 + 0.015 * pow(Lb - 50.0, 2.0) / sqrt(20.0 + pow(Lb - 50.0, 2.0));
  float Sc = 1.0 + 0.045 * Cbp;
  float Sh = 1.0 + 0.015 * Cbp * T;
  float Rt = -sin(radians(2.0 * dTheta)) * Rc;
  return sqrt(pow(dL/Sl,2.0) + pow(dC/Sc,2.0) + pow(dH/Sh,2.0) + Rt*(dC/Sc)*(dH/Sh));
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise(p);
    p = p * 2.03 + 7.13;
    amp *= 0.5;
  }
  return v;
}

// 程序化纸纹:帘纹 + 柱纹 + 云团 + 纤维感
vec4 paperProcedural(vec2 px, PaperUniforms up, float extraDark) {
  float a = radians(up.angleDeg);
  vec2 nrm = vec2(-sin(a), cos(a));
  vec2 tan2 = vec2(cos(a), sin(a));
  float spacingPx = up.spacingMm * up.dpi / 25.4;
  float t = dot(px, nrm);
  float wobble = 0.012 * spacingPx * 2.0 * (fbm(px * 0.006 + up.seed) - 0.5);
  float laid = sin(6.2831853 * (t + wobble) / spacingPx);
  float chain = 0.0;
  if (up.chainMm > 0.0) {
    float chainPx = up.chainMm * up.dpi / 25.4;
    float tc = dot(px, tan2);
    float dd = abs(mod(tc + 0.5*chainPx, chainPx) - 0.5*chainPx);
    chain = exp(-pow(dd / (0.09 * chainPx), 2.0));
  }
  float cloud = fbm(px * 0.0022 + up.seed * 1.7) - 0.5;
  float fine = fbm(px * 0.03 + up.seed * 3.1) - 0.5;
  // 纤维:定向各向异性噪声
  float fibNoise = fbm(vec2(dot(px, tan2) * 0.02, dot(px, nrm) * 0.25) + up.seed * 5.3);
  float grain = hash21(px + up.seed) - 0.5;

  vec3 col = up.baseRgb;
  col += cloud * up.cloudAmt;
  col += fine * 7.0;
  col -= laid * up.laidAmt;
  col -= chain * up.chainAmt;
  col += (fibNoise - 0.5) * up.fiberAmt;
  col += grain * 5.0;
  col -= extraDark;
  return vec4(clamp(col, 0.0, 255.0), 1.0);
}

// 图像坐标(像素)-> 画布坐标
vec2 imageToCanvas(vec2 imgPx) {
  vec2 centered = (imgPx - uImageSize * 0.5) * uZoom;
  return uCanvasSize * 0.5 + uPan + centered;
}
// 画布像素 -> 图像像素
vec2 canvasToImage(vec2 fragPx) {
  vec2 centered = (fragPx - uCanvasSize * 0.5 - uPan) / uZoom;
  return centered + uImageSize * 0.5;
}
bool insideImage(vec2 imgPx) {
  return all(greaterThanEqual(imgPx, vec2(0.0))) && all(lessThan(imgPx, uImageSize));
}
`;

const REFLECT_FRAG = `#version 300 es
precision highp float;
${COMMON_GLSL}
uniform sampler2D uBook;
uniform sampler2D uMask;       // 损伤掩膜(R=hole G=loss B=thin)
uniform PaperUniforms uPaper;
uniform vec3 uDyeRgb;         // 染色目标基色(替换纸基色)
uniform float uShowDE;        // 1 时用热力色显示 ΔE
uniform float uLapPx;         // 搭边宽度 px
out vec4 outColor;

void main() {
  vec2 imgPx = canvasToImage(gl_FragCoord.xy);
  if (!insideImage(imgPx)) { outColor = vec4(0.06, 0.06, 0.08, 1.0); return; }
  vec2 uv = imgPx / uImageSize;
  // 纹理采样为归一化 0~1,内部统一用 0~255 色彩空间
  vec3 book = texture(uBook, uv).rgb * 255.0;
  vec4 mask = texture(uMask, uv);
  float damaged = clamp(mask.r + mask.g + mask.b, 0.0, 1.0);

  // 补纸局部坐标(可旋转)
  vec2 local = imgPx - uPaperCenter;
  float ca = cos(uAngle);
  float sa = sin(uAngle);
  vec2 rot = vec2(ca*local.x + sa*local.y, -sa*local.x + ca*local.y);
  vec3 paperCol = paperProcedural(rot + uPaperCenter, uPaper, 0.0).rgb;

  // 染色:把纸基色整体搬到目标色(保留纹理高频)
  vec3 dyed = paperCol + (uDyeRgb - uPaper.baseRgb);

  // 搭边:破洞外 uLapPx 范围做渐变混合
  vec3 mixed = mix(book, dyed, damaged);

  // ΔE 热力图
  if (uShowDE > 0.5 && damaged > 0.02) {
    float de = deltaE2000(srgbToLab(book / 255.0), srgbToLab(clamp(dyed,0.0,255.0) / 255.0));
    vec3 heat = mix(vec3(0.0, 0.7, 0.3), vec3(0.95, 0.25, 0.1), clamp(de / 10.0, 0.0, 1.0));
    mixed = mix(mixed, heat * 255.0, 0.75);
  }
  outColor = vec4(clamp(mixed, 0.0, 255.0) / 255.0, 1.0);
}`;

const TRANSMIT_FRAG = `#version 300 es
precision highp float;
${COMMON_GLSL}
uniform sampler2D uBookTr;
uniform sampler2D uMask;
uniform PaperUniforms uPaper;
uniform float uBookGsm;
uniform float uPaperGsm;
uniform float uLapPx;
out vec4 outColor;

void main() {
  vec2 imgPx = canvasToImage(gl_FragCoord.xy);
  if (!insideImage(imgPx)) { outColor = vec4(0.03, 0.03, 0.05, 1.0); return; }
  vec2 uv = imgPx / uImageSize;
  vec3 book = texture(uBookTr, uv).rgb * 255.0;
  vec4 mask = texture(uMask, uv);
  float hole = clamp(mask.r + mask.g, 0.0, 1.0);
  float thin = mask.b;

  // 补纸透射纹理(可旋转对齐帘纹)
  vec2 local = imgPx - uPaperCenter;
  float ca = cos(uAngle);
  float sa = sin(uAngle);
  vec2 rot = vec2(ca*local.x + sa*local.y, -sa*local.x + ca*local.y);
  // 透射:越厚越暗,帘纹调制增强
  PaperUniforms trp = uPaper;
  trp.laidAmt = uPaper.laidAmt * 2.2;
  trp.chainAmt = uPaper.chainAmt * 2.0;
  float baseTr = clamp(235.0 - uPaperGsm * 0.85, 60.0, 220.0);
  vec3 paperTr = paperProcedural(rot + uPaperCenter, trp, 235.0 - baseTr).rgb;

  // 破洞区:完全用补纸透射;薄损区:书页减薄 + 补纸叠加
  vec3 col = book;
  col = mix(col, paperTr, hole);
  // 薄损:原纸变薄(提亮)再叠补纸暗化
  vec3 thinned = book + thin * 45.0;
  vec3 stacked = thinned - (235.0 - paperTr) * 0.85;
  col = mix(col, stacked, thin);

  // 搭边厚度叠加:掩膜边界环带按梯度变暗(补口搭边的双层厚度)
  float e = 2.0 / uImageSize.x;
  float m0 = clamp(mask.r + mask.g + mask.b, 0.0, 1.0);
  float m1 = clamp(
    texture(uMask, uv + vec2(e, 0.0)).r + texture(uMask, uv + vec2(e, 0.0)).g
    + texture(uMask, uv + vec2(0.0, e)).r + texture(uMask, uv + vec2(0.0, e)).g, 0.0, 1.0);
  float edge = clamp(m1 - m0, 0.0, 1.0);
  col -= edge * (uPaperGsm * 0.28);

  outColor = vec4(clamp(col, 0.0, 255.0) / 255.0, 1.0);
}`;

export interface PaperShaderParams {
  baseRgb: [number, number, number];
  spacingMm: number;
  angleDeg: number;
  chainMm: number;
  dpi: number;
  seed: number;
  cloudAmt: number;
  laidAmt: number;
  chainAmt: number;
  fiberAmt: number;
}

export interface RenderParams {
  pan: [number, number];
  zoom: number;
  angleRad: number;
  paperCenter: [number, number];
  paper: PaperShaderParams;
  dyeRgb: [number, number, number];
  showDE: boolean;
  lapPx: number;
  bookGsm: number;
  paperGsm: number;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`Shader 编译失败: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

export class PaperRenderer {
  private gl: WebGL2RenderingContext;
  private programs: Record<'reflect' | 'transmit', WebGLProgram>;
  private vao: WebGLVertexArrayObject;
  private textures: Record<string, WebGLTexture> = {};
  private imageSize: [number, number] = [1, 1];

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,                 // 不透明画布,避免与页面 CSS 背景 alpha 合成
      premultipliedAlpha: false,    // shader 输出非预乘颜色
      preserveDrawingBuffer: true,  // 保证 readPixels/截图在 RAF 外仍可读
    });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const makeProg = (frag: string) => {
      const fs = compile(gl, gl.FRAGMENT_SHADER, frag);
      const p = gl.createProgram()!;
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.bindAttribLocation(p, 0, 'aPos');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error(`Program 链接失败: ${gl.getProgramInfoLog(p)}`);
      }
      return p;
    };
    this.programs = {
      reflect: makeProg(REFLECT_FRAG),
      transmit: makeProg(TRANSMIT_FRAG),
    };
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  private tex(key: string): WebGLTexture {
    if (!this.textures[key]) {
      const t = this.gl.createTexture()!;
      this.gl.bindTexture(this.gl.TEXTURE_2D, t);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
      this.textures[key] = t;
    }
    return this.textures[key];
  }

  /** 上传书页图像(设置图像坐标系尺寸) */
  uploadImage(key: string, source: TexImageSource, width: number, height: number): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex(key));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.imageSize = [width, height];
  }

  /** 上传损伤掩膜(尺寸独立于书页,uv 由 GL_REPEAT 之外的钳位采样) */
  uploadMask(source: TexImageSource): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex('mask'));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  /** 上传 1x1 空掩膜(无损伤时用) */
  uploadEmptyMask(): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex('mask'));
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 255]),
    );
  }

  private setUniforms(prog: WebGLProgram, p: RenderParams, texNames: string[]): void {
    const gl = this.gl;
    gl.uniform2f(gl.getUniformLocation(prog, 'uImageSize'), this.imageSize[0], this.imageSize[1]);
    gl.uniform2f(gl.getUniformLocation(prog, 'uCanvasSize'), gl.canvas.width, gl.canvas.height);
    gl.uniform2f(gl.getUniformLocation(prog, 'uPan'), p.pan[0], p.pan[1]);
    gl.uniform1f(gl.getUniformLocation(prog, 'uZoom'), p.zoom);
    gl.uniform1f(gl.getUniformLocation(prog, 'uAngle'), p.angleRad);
    gl.uniform2f(gl.getUniformLocation(prog, 'uPaperCenter'), p.paperCenter[0], p.paperCenter[1]);

    const u = (name: string) => gl.getUniformLocation(prog, `uPaper.${name}`);
    gl.uniform3f(u('baseRgb'), p.paper.baseRgb[0], p.paper.baseRgb[1], p.paper.baseRgb[2]);
    gl.uniform1f(u('spacingMm'), p.paper.spacingMm);
    gl.uniform1f(u('angleDeg'), p.paper.angleDeg);
    gl.uniform1f(u('chainMm'), p.paper.chainMm);
    gl.uniform1f(u('dpi'), p.paper.dpi);
    gl.uniform1f(u('seed'), p.paper.seed);
    gl.uniform1f(u('cloudAmt'), p.paper.cloudAmt);
    gl.uniform1f(u('laidAmt'), p.paper.laidAmt);
    gl.uniform1f(u('chainAmt'), p.paper.chainAmt);
    gl.uniform1f(u('fiberAmt'), p.paper.fiberAmt);

    const bind = (slot: number, uniform: string, key: string) => {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[key]);
      gl.uniform1i(gl.getUniformLocation(prog, uniform), slot);
    };
    bind(0, texNames[0], texNames[0] === 'uBook' ? 'book' : 'bookTr');
    bind(1, 'uMask', 'mask');

    if (gl.getUniformLocation(prog, 'uDyeRgb')) {
      gl.uniform3f(gl.getUniformLocation(prog, 'uDyeRgb'), p.dyeRgb[0], p.dyeRgb[1], p.dyeRgb[2]);
    }
    if (gl.getUniformLocation(prog, 'uShowDE')) gl.uniform1f(gl.getUniformLocation(prog, 'uShowDE'), p.showDE ? 1 : 0);
    if (gl.getUniformLocation(prog, 'uLapPx')) gl.uniform1f(gl.getUniformLocation(prog, 'uLapPx'), p.lapPx);
    if (gl.getUniformLocation(prog, 'uBookGsm')) gl.uniform1f(gl.getUniformLocation(prog, 'uBookGsm'), p.bookGsm);
    if (gl.getUniformLocation(prog, 'uPaperGsm')) gl.uniform1f(gl.getUniformLocation(prog, 'uPaperGsm'), p.paperGsm);
  }

  render(mode: 'reflect' | 'transmit', p: RenderParams): void {
    const gl = this.gl;
    const prog = this.programs[mode];
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.clearColor(0.05, 0.05, 0.07, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.bindVertexArray(this.vao);
    this.setUniforms(prog, p, mode === 'reflect' ? ['uBook'] : ['uBookTr']);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of Object.values(this.textures)) gl.deleteTexture(t);
    Object.values(this.programs).forEach((p) => gl.deleteProgram(p));
  }
}
