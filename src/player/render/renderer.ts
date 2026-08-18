// 渲染器：WebGL 画 YUV(I420)（WASM 解码输出），2D canvas 画 VideoFrame（WebCodecs 输出）
// 两个 canvas 叠加，哪个引擎出帧就显示哪个。

const VS = `
attribute vec2 aPos;
attribute vec2 aTex;
varying vec2 vTex;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vTex = aTex;
}`;

const FS = `
precision mediump float;
varying vec2 vTex;
uniform sampler2D yTex;
uniform sampler2D uTex;
uniform sampler2D vPlaneTex;
void main() {
  float y = texture2D(yTex, vTex).r;
  float u = texture2D(uTex, vTex).r - 0.5;
  float v = texture2D(vPlaneTex, vTex).r - 0.5;
  float r = y + 1.402 * v;
  float g = y - 0.344136 * u - 0.714136 * v;
  float b = y + 1.772 * u;
  gl_FragColor = vec4(r, g, b, 1.0);
}`;

export class Renderer {
  readonly glCanvas: HTMLCanvasElement;
  readonly drawCanvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext;
  private ctx2d: CanvasRenderingContext2D;
  private program: WebGLProgram;
  private yTex: WebGLTexture;
  private uTex: WebGLTexture;
  private vTex: WebGLTexture;
  private aPosLoc: number;
  private aTexLoc: number;

  constructor(glCanvas: HTMLCanvasElement, drawCanvas: HTMLCanvasElement) {
    this.glCanvas = glCanvas;
    this.drawCanvas = drawCanvas;
    const gl = glCanvas.getContext('webgl', { preserveDrawingBuffer: false });
    if (!gl) throw new Error('当前浏览器不支持 WebGL');
    this.gl = gl;

    const ctx2d = drawCanvas.getContext('2d');
    if (!ctx2d) throw new Error('无法创建 2D canvas');
    this.ctx2d = ctx2d;

    this.program = this.buildProgram(VS, FS);
    this.aPosLoc = gl.getAttribLocation(this.program, 'aPos');
    this.aTexLoc = gl.getAttribLocation(this.program, 'aTex');

    const pos = new Float32Array([-1, 1, 1, 1, -1, -1, 1, -1]);
    const tex = new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]);
    const posBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
    const texBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, texBuf);
    gl.bufferData(gl.ARRAY_BUFFER, tex, gl.STATIC_DRAW);

    gl.enableVertexAttribArray(this.aPosLoc);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(this.aTexLoc);
    gl.bindBuffer(gl.ARRAY_BUFFER, texBuf);
    gl.vertexAttribPointer(this.aTexLoc, 2, gl.FLOAT, false, 0, 0);

    this.yTex = this.makeTexture();
    this.uTex = this.makeTexture();
    this.vTex = this.makeTexture();

    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, 'yTex'), 0);
    gl.uniform1i(gl.getUniformLocation(this.program, 'uTex'), 1);
    gl.uniform1i(gl.getUniformLocation(this.program, 'vPlaneTex'), 2);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  private makeTexture(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private buildProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error('shader 编译失败: ' + gl.getShaderInfoLog(s));
      }
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('shader link 失败: ' + gl.getProgramInfoLog(p));
    }
    return p;
  }

  show(which: 'gl' | '2d') {
    this.glCanvas.style.display = which === 'gl' ? 'block' : 'none';
    this.drawCanvas.style.display = which === '2d' ? 'block' : 'none';
  }

  /** 绘制 I420（WASM/C 解码器输出） */
  drawYuv(y: Uint8Array, u: Uint8Array, v: Uint8Array, w: number, h: number) {
    const gl = this.gl;
    this.glCanvas.width = w;
    this.glCanvas.height = h;
    gl.viewport(0, 0, w, h);

    this.upload(0, this.yTex, w, h, y);
    this.upload(1, this.uTex, w >> 1, h >> 1, u);
    this.upload(2, this.vTex, w >> 1, h >> 1, v);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.show('gl');
  }

  private upload(unit: number, tex: WebGLTexture, w: number, h: number, data: Uint8Array) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, w, h, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, data);
  }

  /** 绘制 VideoFrame（WebCodecs 输出） */
  drawVideoFrame(frame: VideoFrame) {
    const w = frame.displayWidth;
    const h = frame.displayHeight;
    this.drawCanvas.width = w;
    this.drawCanvas.height = h;
    this.ctx2d.drawImage(frame, 0, 0, w, h);
    this.show('2d');
  }

  clear() {
    this.gl.clearColor(0, 0, 0, 1);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    this.ctx2d.clearRect(0, 0, this.drawCanvas.width, this.drawCanvas.height);
  }

  destroy() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
