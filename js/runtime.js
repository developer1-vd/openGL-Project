'use strict';
/*
 * Code that runs inside the sandbox.
 *
 * `glWorkerMain` is never called on the page. The page sends its source text to
 * a sandboxed iframe, which starts it as a Web Worker. It therefore must not
 * refer to anything outside its own body.
 *
 * It patches every WebGL method so that each call can be checked for mistakes
 * (the bug finder) and recorded (the call trace).
 */
function glWorkerMain() {
  const post = self.postMessage.bind(self);
  const proto = WebGL2RenderingContext.prototype;
  const raw = {}; // unpatched WebGL methods; the bug finder only uses these
  const enumNames = new Map();
  let gl = null;
  let options = { bugFinder: true };
  let sources = { js: '', vertex: '', fragment: '' };
  let userUrl = '';

  // ---------------------------------------------------------------- messages

  let logQueue = [];
  let dropped = 0;
  const issues = new Map();
  const dirtyIssues = new Set();

  function log(level, text) {
    if (logQueue.length >= 300) { dropped++; return; }
    logQueue.push({ level, text });
  }

  function report(severity, title, detail, where) {
    const at = where || { tab: 'js', line: userLine() };
    const key = [severity, title, at.tab, at.line].join('|');
    let issue = issues.get(key);
    if (!issue) {
      if (issues.size >= 200) return;
      issue = { key, severity, title, detail, tab: at.tab, line: at.line, count: 0 };
      issues.set(key, issue);
    }
    issue.count++;
    dirtyIssues.add(issue);
  }

  function flush() {
    if (dropped) {
      logQueue.push({ level: 'warn', text: dropped + ' more messages were dropped (logging too fast)' });
      dropped = 0;
    }
    if (logQueue.length) { post({ type: 'logs', logs: logQueue }); logQueue = []; }
    if (dirtyIssues.size) { post({ type: 'issues', issues: [...dirtyIssues] }); dirtyIssues.clear(); }
  }

  /** Line in the user's JavaScript that led to the current call, or null. */
  function userLine() {
    for (const row of (new Error().stack || '').split('\n')) {
      if (row.includes('main.js') || (userUrl && row.includes(userUrl))) {
        const m = row.match(/:(\d+):\d+\)?\s*$/);
        if (m) return Number(m[1]);
      }
    }
    return null;
  }

  // -------------------------------------------------------------- formatting

  function format(value, depth = 0) {
    if (typeof value === 'string') return depth ? JSON.stringify(value) : value;
    if (typeof value === 'function') return 'function ' + (value.name || '(anonymous)');
    if (value === null || typeof value !== 'object') return String(value);
    if (value instanceof Error) return value.name + ': ' + value.message;
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      const shown = Array.from(value.subarray(0, 32), (n) => +Number(n).toPrecision(6));
      return value.constructor.name + '(' + value.length + ') [' + shown.join(', ') + (value.length > 32 ? ', …' : '') + ']';
    }
    const kind = (value.constructor && value.constructor.name) || 'Object';
    if (depth > 2) return Array.isArray(value) ? '[…]' : '{…}';
    if (Array.isArray(value)) {
      return '[' + value.slice(0, 50).map((v) => format(v, depth + 1)).join(', ') + (value.length > 50 ? ', …' : '') + ']';
    }
    if (kind !== 'Object') return kind;
    const keys = Object.keys(value);
    return '{ ' + keys.slice(0, 30).map((k) => k + ': ' + format(value[k], depth + 1)).join(', ') + (keys.length > 30 ? ', …' : '') + ' }';
  }

  // Which arguments are enums. Without this, 512 in viewport(0, 0, 512, 512)
  // would be displayed as NEVER.
  const ENUM_ARGS = {
    activeTexture: [0], bindBuffer: [0], bindBufferBase: [0], bindFramebuffer: [0], bindRenderbuffer: [0],
    bindTexture: [0], blendEquation: [0], blendFunc: [0, 1], blendFuncSeparate: [0, 1, 2, 3], bufferData: [0, 2],
    bufferSubData: [0], checkFramebufferStatus: [0], createShader: [0], cullFace: [0], depthFunc: [0], disable: [0],
    drawArrays: [0], drawArraysInstanced: [0], drawElements: [0, 2], drawElementsInstanced: [0, 2], enable: [0],
    framebufferRenderbuffer: [0, 1, 2], framebufferTexture2D: [0, 1, 2], frontFace: [0], generateMipmap: [0],
    getParameter: [0], getProgramParameter: [1], getShaderParameter: [1], isEnabled: [0], pixelStorei: [0],
    readBuffer: [0], readPixels: [4, 5], renderbufferStorage: [0, 1], texParameterf: [0, 1], texParameteri: [0, 1, 2],
    texStorage2D: [0, 2], vertexAttribPointer: [2], vertexAttribIPointer: [2],
  };
  const PRIMITIVES = ['POINTS', 'LINES', 'LINE_LOOP', 'LINE_STRIP', 'TRIANGLES', 'TRIANGLE_STRIP', 'TRIANGLE_FAN'];
  const enumName = (n) => enumNames.get(n) || '0x' + Number(n).toString(16);

  function formatCall(name, args) {
    const enums = name === 'texImage2D' ? (args.length > 6 ? [0, 2, 6, 7] : [0, 2, 3, 4]) : ENUM_ARGS[name] || [];
    const parts = Array.from(args, (arg, i) => {
      if (typeof arg === 'number' && name === 'clear') {
        const bits = ['COLOR_BUFFER_BIT', 'DEPTH_BUFFER_BIT', 'STENCIL_BUFFER_BIT'].filter((b) => arg & proto[b]);
        return bits.join(' | ') || '0';
      }
      if (typeof arg === 'number' && enums.includes(i)) {
        return name.startsWith('draw') && i === 0 ? PRIMITIVES[arg] || String(arg) : enumName(arg);
      }
      if (typeof arg === 'string') return JSON.stringify(arg.length > 40 ? arg.slice(0, 40) + '…' : arg);
      if (typeof arg === 'number') return String(+arg.toPrecision(6));
      if (ArrayBuffer.isView(arg)) return arg.constructor.name + '(' + (arg.length ?? arg.byteLength) + ')';
      return format(arg, 1);
    });
    return 'gl.' + name + '(' + parts.join(', ') + ')';
  }

  // -------------------------------------------------------------- bug finder

  const userErrors = []; // errors we consumed, handed back by the user's getError()
  const locations = new WeakMap(); // uniform location -> { program, name }
  const programs = new WeakMap(); // program -> { failed, uniforms, attribs, set, missing }
  const shaders = new WeakMap(); // shader -> { source, failed }
  const textures = new WeakMap(); // texture -> { min, image, mips }
  const buffers = new WeakMap(); // buffer -> typed array constructor name
  const genericAttribs = new Set(); // locations given a constant with vertexAttrib*
  let missingNames = new Set();
  let shaderFailure = false;
  let currentProgram = null;
  let viewportSet = false;
  let frame = 0;
  let inFrame = false;
  let draws = 0;
  let glErrors = 0;
  let depthCleared = false;
  let blankChecked = false;
  let createdThisFrame = null;
  const leakFrames = {};
  let trace = [];
  let tracing = true; // setup calls are always recorded
  let captureNext = false;

  const ERROR_MEANING = {
    INVALID_ENUM: 'A constant passed to this function is not one it accepts.',
    INVALID_VALUE: 'A number is out of range, such as a negative size, an attribute location of -1, or a deleted object.',
    INVALID_OPERATION: 'The call is not allowed in the current state.',
    INVALID_FRAMEBUFFER_OPERATION: 'The bound framebuffer is incomplete. Check its attachments with gl.checkFramebufferStatus(gl.FRAMEBUFFER).',
    OUT_OF_MEMORY: 'The GPU ran out of memory.',
    CONTEXT_LOST_WEBGL: 'The GPU context was lost. Press Run to start again.',
  };

  function errorHint(code, name) {
    if (code !== 'INVALID_OPERATION') return ERROR_MEANING[code] || '';
    if (name.startsWith('uniform')) return 'The uniform function must match the type in the shader (uniform1i for int and samplers, uniform3f for vec3, …), and its program must be active through gl.useProgram.';
    if (name.startsWith('draw')) return 'Usual causes: the draw reads more vertices than the buffers hold, an enabled attribute has no buffer, no element buffer is bound, or a texture is being read and rendered to at once.';
    if (name.startsWith('vertexAttrib')) return 'Bind a buffer to gl.ARRAY_BUFFER before calling this. Offset and stride must be multiples of the data type size.';
    if (name.startsWith('buffer')) return 'No buffer is bound to this target. Call gl.bindBuffer first.';
    if (name === 'useProgram') return 'The program did not link. Check gl.getProgramInfoLog(program).';
    if (name.startsWith('tex') || name === 'generateMipmap') return 'Bind a texture first with gl.bindTexture, and check that internal format, format and type are a valid combination.';
    return ERROR_MEANING[code];
  }

  const CASCADE = /^(getUniformLocation|getAttribLocation|useProgram|uniform|draw|enableVertexAttribArray|vertexAttribPointer|vertexAttribDivisor|validateProgram)/;

  /** Checks on the arguments. Returns true if it reported the call as broken. */
  function checkArguments(name, args) {
    const call = () => formatCall(name, args);
    const bad = Array.prototype.indexOf.call(args, undefined);
    if (bad >= 0) {
      report('error', 'Argument ' + (bad + 1) + ' of gl.' + name + ' is undefined', call() + '\nUsually a misspelled constant such as gl.SOMETHING, or a variable that was never set.');
      return true;
    }
    for (const arg of args) {
      const list = typeof arg === 'number' ? [arg] : arg && /^uniform/.test(name) && arg.length <= 64 ? Array.from(arg) : [];
      if (list.some((n) => typeof n === 'number' && !Number.isFinite(n))) {
        report('error', 'NaN or Infinity passed to gl.' + name, call() + '\nLook for a division by zero or arithmetic on an undefined value.');
        return true;
      }
    }
    if (name === 'bufferData' || name === 'bufferSubData') {
      const data = args[name === 'bufferData' ? 1 : 2];
      if (Array.isArray(data)) {
        report('error', 'Plain array passed to gl.' + name, 'WebGL ignores plain arrays, so the buffer stays empty. Use new Float32Array([...]) for vertices or new Uint16Array([...]) for indices.');
        return true;
      }
      if (data instanceof Float64Array) {
        report('error', 'Float64Array passed to gl.' + name, 'Shaders read 32-bit floats. Use Float32Array.');
      }
    }
    if (/^uniform/.test(name) && args[0] === null && name !== 'uniformBlockBinding' && !shaderFailure) {
      report('warning', 'gl.' + name + ' has a null location and does nothing', 'The uniform was not found in the program.' + (missingNames.size ? ' Not found so far: ' + [...missingNames].join(', ') + '.' : ''));
    }
    if (/^(enableVertexAttribArray|vertexAttribPointer|vertexAttribDivisor)$/.test(name) && args[0] === -1) {
      if (!shaderFailure) report('error', 'gl.' + name + ' called with attribute location -1', 'gl.getAttribLocation returns -1 when the attribute name is misspelled, or when the shader never uses it.');
      return true;
    }
    return false;
  }

  function textureInfo(target) {
    const cube = target === gl.TEXTURE_CUBE_MAP || (target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && target <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z);
    if (!cube && target !== gl.TEXTURE_2D) return null;
    const texture = raw.getParameter.call(gl, cube ? gl.TEXTURE_BINDING_CUBE_MAP : gl.TEXTURE_BINDING_2D);
    if (!texture) return null;
    if (!textures.has(texture)) textures.set(texture, { min: gl.NEAREST_MIPMAP_LINEAR, image: false, mips: false });
    return textures.get(texture);
  }

  function sourceTab(source) {
    if (source === sources.vertex) return 'vertex';
    if (source === sources.fragment) return 'fragment';
    return null;
  }

  function shaderHint(message) {
    const hints = [
      [/undeclared identifier/, 'This name is not declared. Check the spelling, and that it is declared above this line.'],
      [/no matching overloaded function/, 'No version of this function takes these argument types.'],
      [/cannot convert from 'const (highp |mediump |lowp )?int' to/, 'GLSL does not turn integers into floats. Write 1.0 instead of 1.'],
      [/wrong operand types/, 'The two sides have types that cannot be combined. Mixing int and float is the usual cause: write 2.0, not 2.'],
      [/dimension mismatch|cannot convert from/, 'The value has a different type or vector size than the variable it is assigned to.'],
      [/No precision specified/, 'Add "precision highp float;" after the #version line.'],
      [/syntax error/, 'Often a missing semicolon or bracket on this line or the one before it.'],
    ];
    const hit = hints.find(([re]) => re.test(message));
    return hit ? hit[1] : '';
  }

  /** Follow-up on a call that has been made: track state and check results. */
  function afterCall(name, args, result) {
    switch (name) {
      case 'shaderSource':
        shaders.set(args[0], { source: args[1], failed: false });
        break;
      case 'compileShader': {
        const shader = args[0];
        if (!shader || raw.getShaderParameter.call(gl, shader, gl.COMPILE_STATUS)) break;
        const info = shaders.get(shader) || { source: '' };
        info.failed = true;
        shaders.set(shader, info);
        shaderFailure = true;
        const kind = raw.getShaderParameter.call(gl, shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER ? 'Vertex' : 'Fragment';
        const tab = sourceTab(info.source);
        const text = (raw.getShaderInfoLog.call(gl, shader) || 'unknown error').replace(/\0/g, '').trim();
        for (const row of text.split('\n').slice(0, 10)) {
          const m = row.match(/^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/);
          const message = m ? m[2] : row;
          const inlineLine = m && !tab ? ' (line ' + m[1] + ' of the shader)' : '';
          report('error', kind + ' shader: ' + message + inlineLine, shaderHint(message),
            tab ? { tab, line: m ? Number(m[1]) : null } : undefined);
        }
        break;
      }
      case 'linkProgram': {
        const program = args[0];
        if (!program) break;
        const info = { failed: false, set: new Set(), uniforms: [], attribs: [] };
        programs.set(program, info);
        if (!raw.getProgramParameter.call(gl, program, gl.LINK_STATUS)) {
          info.failed = true;
          const attached = raw.getAttachedShaders.call(gl, program) || [];
          if (!attached.some((s) => (shaders.get(s) || {}).failed)) {
            report('error', 'Program failed to link', (raw.getProgramInfoLog.call(gl, program) || '').replace(/\0/g, '').trim());
          }
          shaderFailure = true;
          break;
        }
        const uniforms = raw.getProgramParameter.call(gl, program, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < uniforms; i++) {
          const u = raw.getActiveUniform.call(gl, program, i);
          const location = raw.getUniformLocation.call(gl, program, u.name);
          if (location) info.uniforms.push({ name: u.name.replace(/\[0\]$/, ''), type: u.type, location });
        }
        const attribs = raw.getProgramParameter.call(gl, program, gl.ACTIVE_ATTRIBUTES);
        for (let i = 0; i < attribs; i++) {
          const a = raw.getActiveAttrib.call(gl, program, i);
          const location = raw.getAttribLocation.call(gl, program, a.name);
          if (location >= 0) info.attribs.push({ name: a.name, location });
        }
        break;
      }
      case 'useProgram': currentProgram = args[0]; break;
      case 'getUniformLocation':
        if (result) locations.set(result, { program: args[0], name: String(args[1]).replace(/\[0\]$/, '') });
        else if (!shaderFailure) {
          missingNames.add(args[1]);
          report('warning', 'Uniform "' + args[1] + '" not found', 'Either the name is misspelled, or the shader declares it without using it, in which case the compiler removes it.');
        }
        break;
      case 'getAttribLocation':
        if (result === -1 && !shaderFailure) {
          report('warning', 'Attribute "' + args[1] + '" not found', 'Either the name is misspelled, or the shader declares it without using it, in which case the compiler removes it.');
        }
        break;
      case 'viewport': viewportSet = true; break;
      case 'clear': if (args[0] & gl.DEPTH_BUFFER_BIT) depthCleared = true; break;
      case 'clearBufferfv': case 'clearBufferfi': depthCleared = true; break;
      case 'bufferData':
        if (ArrayBuffer.isView(args[1])) {
          const query = { [gl.ARRAY_BUFFER]: gl.ARRAY_BUFFER_BINDING, [gl.ELEMENT_ARRAY_BUFFER]: gl.ELEMENT_ARRAY_BUFFER_BINDING }[args[0]];
          const buffer = query && raw.getParameter.call(gl, query);
          if (buffer) buffers.set(buffer, args[1].constructor.name);
        }
        break;
      case 'texParameteri': case 'texParameterf': {
        const info = args[1] === gl.TEXTURE_MIN_FILTER && textureInfo(args[0]);
        if (info) info.min = args[2];
        break;
      }
      case 'texImage2D': case 'compressedTexImage2D': case 'copyTexImage2D': {
        const info = textureInfo(args[0]);
        if (info) { info.image = true; if (args[1] > 0) info.mips = true; }
        break;
      }
      case 'texStorage2D': {
        const info = textureInfo(args[0]);
        if (info) { info.image = true; info.mips = true; }
        break;
      }
      case 'generateMipmap': {
        const info = textureInfo(args[0]);
        if (info) info.mips = true;
        break;
      }
      default:
        if (/^uniform(\d|Matrix)/.test(name) && args[0]) {
          const at = locations.get(args[0]);
          const info = at && programs.get(at.program);
          if (info) info.set.add(at.name.replace(/\[\d+\]$/, ''));
        } else if (/^vertexAttribI?4?\d?[fiu]/.test(name)) {
          genericAttribs.add(args[0]);
        } else if (/^create(Buffer|Texture|Program|Shader|VertexArray|Framebuffer|Renderbuffer)$/.test(name) && inFrame) {
          createdThisFrame.add(name);
        }
    }
  }

  /** State checks just before a draw call. Returns true if it cannot work. */
  function checkDraw(name, args) {
    draws++;
    if (!currentProgram) {
      if (!shaderFailure) report('error', 'Draw call without a program', 'Call gl.useProgram(program) before drawing.');
      return true;
    }
    const info = programs.get(currentProgram);
    if (!info || info.failed) return false;
    if (frame > 3 && frame % 60) return false; // the rest is slower, so sample it

    const get = (p) => raw.getParameter.call(gl, p);
    const count = args[name === 'drawRangeElements' ? 3 : name.startsWith('drawArrays') ? 2 : 1];
    if (count === 0) report('warning', 'Draw call with a count of 0', formatCall(name, args) + '\nNothing is drawn.');

    if (name.startsWith('drawElements')) {
      const kind = buffers.get(get(gl.ELEMENT_ARRAY_BUFFER_BINDING));
      const wanted = { [gl.UNSIGNED_BYTE]: 'Uint8Array', [gl.UNSIGNED_SHORT]: 'Uint16Array', [gl.UNSIGNED_INT]: 'Uint32Array' }[args[2]];
      if (kind && wanted && kind !== wanted) {
        report('error', 'Index type does not match the index buffer', 'The buffer was filled from a ' + kind + ', but the draw reads it as ' + enumName(args[2]) + ' (' + wanted + ').');
      }
    }

    for (const a of info.attribs) {
      if (!raw.getVertexAttrib.call(gl, a.location, gl.VERTEX_ATTRIB_ARRAY_ENABLED) && !genericAttribs.has(a.location)) {
        report('warning', 'Attribute "' + a.name + '" is not enabled', 'Every vertex gets the same constant value. Call gl.enableVertexAttribArray(' + a.location + ') and gl.vertexAttribPointer while the right vertex array is bound.');
      }
    }

    const samplers = info.uniforms.filter((u) => u.type === gl.SAMPLER_2D || u.type === gl.SAMPLER_CUBE);
    for (const u of info.uniforms) {
      if (!info.set.has(u.name) && !(samplers.includes(u) && samplers.length === 1)) {
        report('warning', 'Uniform "' + u.name + '" is never set', 'It is used by the shader but still has its default value of 0.');
      }
    }
    if (samplers.length) {
      const active = get(gl.ACTIVE_TEXTURE);
      for (const u of samplers) {
        const unit = raw.getUniform.call(gl, currentProgram, u.location);
        if (typeof unit !== 'number') continue;
        raw.activeTexture.call(gl, gl.TEXTURE0 + unit);
        const cube = u.type === gl.SAMPLER_CUBE;
        const texture = get(cube ? gl.TEXTURE_BINDING_CUBE_MAP : gl.TEXTURE_BINDING_2D);
        const t = texture && textures.get(texture);
        if (!texture) {
          report('error', 'No texture bound for sampler "' + u.name + '"', 'It reads texture unit ' + unit + ', which is empty, so it returns black.');
        } else if (!t || !t.image) {
          report('error', 'The texture for sampler "' + u.name + '" has no image', 'Upload one with gl.texImage2D. Until then it returns black.');
        } else if (!t.mips && t.min !== gl.LINEAR && t.min !== gl.NEAREST && !get(gl.SAMPLER_BINDING)) {
          report('error', 'The texture for sampler "' + u.name + '" is incomplete', 'Its minification filter needs mipmaps (that is the default), but there are none, so it returns black. Call gl.generateMipmap, or set gl.TEXTURE_MIN_FILTER to gl.LINEAR.');
        }
      }
      raw.activeTexture.call(gl, active);
    }

    const view = get(gl.VIEWPORT);
    if (!view[2] || !view[3]) report('warning', 'The viewport has no area', 'gl.viewport was given a width or height of 0.');
    if (!get(gl.DRAW_FRAMEBUFFER_BINDING)) {
      if (!viewportSet && (view[2] !== gl.drawingBufferWidth || view[3] !== gl.drawingBufferHeight)) {
        report('warning', 'The viewport does not match the canvas', 'The canvas was resized. Call gl.viewport(0, 0, canvas.width, canvas.height).');
      }
      if (get(gl.DEPTH_TEST) && !depthCleared) {
        report('info', 'Depth test is on but depth is not cleared', 'Browsers clear it for you each frame, but desktop OpenGL does not. Use gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT).');
      }
    }
    if (get(gl.CULL_FACE) && get(gl.CULL_FACE_MODE) === gl.FRONT_AND_BACK) report('warning', 'All triangles are culled', 'gl.cullFace is set to gl.FRONT_AND_BACK.');
    if (!get(gl.COLOR_WRITEMASK).some(Boolean) && !get(gl.DRAW_FRAMEBUFFER_BINDING)) report('info', 'Color writes are off', 'gl.colorMask blocks every channel, so this draw is invisible.');
    return false;
  }

  /** After drawing: is the whole canvas a single color? */
  function checkBlank() {
    if (blankChecked || !draws || !options.bugFinder) return;
    blankChecked = true;
    if (glErrors || shaderFailure || gl.isContextLost()) return;
    const framebuffer = raw.getParameter.call(gl, gl.READ_FRAMEBUFFER_BINDING);
    const packBuffer = raw.getParameter.call(gl, gl.PIXEL_PACK_BUFFER_BINDING);
    const pack = [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS];
    const saved = pack.map((p) => raw.getParameter.call(gl, p));
    raw.bindFramebuffer.call(gl, gl.READ_FRAMEBUFFER, null);
    raw.bindBuffer.call(gl, gl.PIXEL_PACK_BUFFER, null);
    pack.forEach((p, i) => raw.pixelStorei.call(gl, p, i ? 0 : 4));
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const bytes = new Uint8Array(w * h * 4);
    raw.readPixels.call(gl, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    pack.forEach((p, i) => raw.pixelStorei.call(gl, p, saved[i]));
    raw.bindBuffer.call(gl, gl.PIXEL_PACK_BUFFER, packBuffer);
    raw.bindFramebuffer.call(gl, gl.READ_FRAMEBUFFER, framebuffer);
    const pixels = new Uint32Array(bytes.buffer);
    if (raw.getError.call(gl) === gl.NO_ERROR && pixels.every((p) => p === pixels[0])) {
      report('warning', 'The canvas is a single flat color', 'Draw calls ran without errors, but nothing is visible. Check that gl_Position is inside -1 to 1 (after dividing by w), that the output differs from the clear color, that triangles are not culled or behind the camera, and that gl.clear comes before the draw.', { tab: 'js', line: null });
    }
  }

  function wrap(name) {
    const original = raw[name];
    const isDraw = /^draw(Arrays|Elements|RangeElements)/.test(name);
    return function (...args) {
      if (this !== gl) return original.apply(this, args);
      if (name === 'getError' && userErrors.length) return userErrors.shift();
      if (!options.bugFinder && !tracing) return original.apply(this, args);

      let reported = false;
      if (options.bugFinder) {
        reported = checkArguments(name, args);
        if (isDraw) reported = checkDraw(name, args) || reported;
      }
      const result = original.apply(this, args);
      let error = null;
      if (options.bugFinder && name !== 'getError') {
        const code = raw.getError.call(gl);
        if (code !== gl.NO_ERROR) {
          error = enumName(code);
          glErrors++;
          if (!userErrors.includes(code)) userErrors.push(code);
          if (!reported && !(shaderFailure && CASCADE.test(name))) {
            report('error', error + ' in gl.' + name, formatCall(name, args) + '\n' + errorHint(error, name));
          }
        }
        if (!error) afterCall(name, args, result);
      }
      if (tracing && trace.length < 1000) trace.push({ call: formatCall(name, args), error, line: userLine() });
      return result;
    };
  }

  function install() {
    // Later constants win, so skip the ambiguous small values.
    for (const key of Object.keys(proto)) {
      const d = Object.getOwnPropertyDescriptor(proto, key);
      if (!d || !('value' in d)) continue;
      if (typeof d.value === 'number' && d.value >= 256 && !enumNames.has(d.value)) enumNames.set(d.value, key);
      if (typeof d.value === 'function') raw[key] = d.value;
    }
    enumNames.set(0x0500, 'INVALID_ENUM');
    for (const key of Object.keys(raw)) proto[key] = wrap(key);
  }

  // ------------------------------------------------------------------ frames

  let frameCounter = 0;
  let lastFrameId = -1;

  function endFrame() {
    if (!inFrame) return;
    inFrame = false;
    if (frame >= 2) checkBlank();
    if (options.bugFinder) {
      for (const name of createdThisFrame) {
        leakFrames[name] = (leakFrames[name] || 0) + 1;
        if (leakFrames[name] === 60) {
          report('warning', 'gl.' + name + ' is called every frame', 'Creating GPU objects in the render loop leaks memory. Create them once during setup, then reuse them.', { tab: 'js', line: null });
        }
      }
    }
    if (tracing) { tracing = false; post({ type: 'trace', title: 'Frame ' + frame, calls: trace }); trace = []; }
  }

  const nativeRaf = self.requestAnimationFrame.bind(self);
  self.requestAnimationFrame = (callback) => nativeRaf((time) => {
    if (time !== lastFrameId) {
      lastFrameId = time;
      frame++;
      frameCounter++;
      depthCleared = false;
    }
    inFrame = true;
    createdThisFrame = new Set();
    if (captureNext) { captureNext = false; tracing = true; trace = []; }
    try { callback(time); } finally { endFrame(); }
  });

  // --------------------------------------------------------- state inspection

  function snapshot() {
    const get = (p) => raw.getParameter.call(gl, p);
    const bound = (p) => (get(p) ? 'bound' : 'none');
    const state = {
      'Canvas': gl.drawingBufferWidth + ' × ' + gl.drawingBufferHeight,
      'Viewport': Array.from(get(gl.VIEWPORT)).join(', '),
      'Program': currentProgram ? 'in use' : 'none',
      'Vertex array': bound(gl.VERTEX_ARRAY_BINDING),
      'Array buffer': bound(gl.ARRAY_BUFFER_BINDING),
      'Element buffer': bound(gl.ELEMENT_ARRAY_BUFFER_BINDING),
      'Framebuffer': get(gl.DRAW_FRAMEBUFFER_BINDING) ? 'custom' : 'canvas',
      'Active texture unit': get(gl.ACTIVE_TEXTURE) - gl.TEXTURE0,
      'Texture 2D': bound(gl.TEXTURE_BINDING_2D),
      'Clear color': Array.from(get(gl.COLOR_CLEAR_VALUE), (n) => +n.toFixed(3)).join(', '),
      'Depth test': get(gl.DEPTH_TEST) ? enumName(get(gl.DEPTH_FUNC)) : 'off',
      'Face culling': get(gl.CULL_FACE) ? enumName(get(gl.CULL_FACE_MODE)) : 'off',
      'Blending': get(gl.BLEND) ? 'on' : 'off',
      'Scissor test': get(gl.SCISSOR_TEST) ? 'on' : 'off',
    };
    const info = currentProgram && programs.get(currentProgram);
    if (info && !info.failed) {
      for (const u of info.uniforms) state['uniform ' + u.name] = format(raw.getUniform.call(gl, currentProgram, u.location), 1);
      for (const a of info.attribs) state['attribute ' + a.name] = 'location ' + a.location + (raw.getVertexAttrib.call(gl, a.location, gl.VERTEX_ATTRIB_ARRAY_ENABLED) ? ', enabled' : ', not enabled');
    }
    raw.getError.call(gl);
    return state;
  }

  function capabilities() {
    const names = ['VERSION', 'SHADING_LANGUAGE_VERSION', 'MAX_TEXTURE_SIZE', 'MAX_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_ATTRIBS', 'MAX_VERTEX_UNIFORM_VECTORS', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'MAX_DRAW_BUFFERS', 'MAX_SAMPLES'];
    return names.map((n) => n + ': ' + raw.getParameter.call(gl, gl[n])).join('\n') + '\nExtensions: ' + raw.getSupportedExtensions.call(gl).join(', ');
  }

  // ----------------------------------------------------------------- helpers

  function createProgram(vertexText, fragmentText) {
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, vertexText], [gl.FRAGMENT_SHADER, fragmentText]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      if (!options.bugFinder && !raw.getShaderParameter.call(gl, shader, gl.COMPILE_STATUS)) log('error', raw.getShaderInfoLog.call(gl, shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!options.bugFinder && !raw.getProgramParameter.call(gl, program, gl.LINK_STATUS)) log('error', raw.getProgramInfoLog.call(gl, program));
    return program;
  }

  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    self.console[level] = (...args) => log(level === 'debug' ? 'log' : level, args.map((a) => format(a)).join(' '));
  }

  self.onerror = (message, file, line) => {
    const inUserCode = file && (file.includes('main.js') || file === userUrl);
    report('error', String(message).replace(/^Uncaught /, ''), 'JavaScript stopped here.', { tab: 'js', line: inUserCode ? line : null });
    flush();
    return true;
  };
  self.onunhandledrejection = (event) => {
    report('error', 'Unhandled rejection: ' + format(event.reason), '', { tab: 'js', line: null });
  };

  function start(message) {
    options = message.options;
    sources = message.sources;
    const canvas = message.canvas;
    gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) {
      post({ type: 'fatal', text: 'This browser or GPU could not create a WebGL 2 context.' });
      return;
    }
    install();
    canvas.getContext = (kind) => (/webgl/.test(kind) ? gl : null);
    canvas.addEventListener('webglcontextlost', () => report('error', 'The GPU context was lost', 'The GPU was reset, often because a shader ran for too long.', { tab: 'js', line: null }));

    Object.assign(self, {
      gl, canvas, createProgram,
      vertexSource: sources.vertex,
      fragmentSource: sources.fragment,
      mouse: { x: canvas.width / 2, y: canvas.height / 2, down: false },
      keys: new Set(),
      window: self,
      // Enough of the DOM for pasted tutorial code to find its canvas.
      document: { getElementById: () => canvas, querySelector: () => canvas },
      innerWidth: canvas.width,
      innerHeight: canvas.height,
    });
    post({ type: 'started' });

    // Loaded as a classic script, so top-level let/const stay visible to the console.
    userUrl = URL.createObjectURL(new Blob([sources.js + '\n//# sourceURL=main.js'], { type: 'text/javascript' }));
    setInterval(() => { flush(); post({ type: 'fps', fps: frameCounter * 4 }); frameCounter = 0; }, 250);
    try {
      importScripts(userUrl);
    } finally {
      tracing = false;
      post({ type: 'trace', title: 'Setup', calls: trace });
      trace = [];
      if (draws) checkBlank();
      flush();
    }
  }

  function evaluate(code) {
    let text = code.replace(/^\s*(let|const)\s/, 'var ');
    if (/^\s*\{[\s\S]*\}\s*$/.test(text)) text = '(' + text + ')';
    try {
      const value = (0, eval)(text);
      flush();
      let shown = typeof value === 'string' ? JSON.stringify(value) : format(value);
      if (/^\s*gl\.(getError|checkFramebufferStatus)\(/.test(code)) shown += ' (' + (value ? enumName(value) : 'NO_ERROR') + ')';
      post({ type: 'result', ok: true, text: shown });
    } catch (error) {
      flush();
      post({ type: 'result', ok: false, text: format(error) });
    }
  }

  self.addEventListener('message', ({ data }) => {
    if (data.type === 'start') start(data);
    else if (data.type === 'ping') post({ type: 'pong' });
    else if (!gl) return;
    else if (data.type === 'mouse') Object.assign(self.mouse, data.mouse);
    else if (data.type === 'key') self.keys[data.down ? 'add' : 'delete'](data.key);
    else if (data.type === 'eval') evaluate(data.code);
    else if (data.type === 'capture') captureNext = true;
    else if (data.type === 'state') post({ type: 'state', state: snapshot() });
    else if (data.type === 'caps') post({ type: 'result', ok: true, text: capabilities() });
  });
}

/** Runs in the sandboxed iframe: owns the canvas and relays messages. */
function glFrameMain() {
  let worker = null;
  const canvas = document.querySelector('canvas');
  const send = (message) => { if (worker) worker.postMessage(message); };

  window.addEventListener('message', ({ data, source }) => {
    if (source !== parent) return;
    if (data.type !== 'start') { send(data); return; }
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(innerWidth * scale));
    canvas.height = Math.max(1, Math.round(innerHeight * scale));
    try {
      const offscreen = canvas.transferControlToOffscreen();
      worker = new Worker(URL.createObjectURL(new Blob([data.worker], { type: 'text/javascript' })));
      worker.onmessage = (event) => parent.postMessage(event.data, '*');
      worker.postMessage({ type: 'start', canvas: offscreen, sources: data.sources, options: data.options }, [offscreen]);
    } catch (error) {
      parent.postMessage({ type: 'fatal', text: 'This browser cannot run the playground: ' + error.message }, '*');
    }
  });

  const pointer = (event) => {
    // The canvas is letterboxed (object-fit: contain) if the pane was resized.
    const k = Math.min(innerWidth / canvas.width, innerHeight / canvas.height);
    send({ type: 'mouse', mouse: {
      x: (event.clientX - (innerWidth - canvas.width * k) / 2) / k,
      y: (event.clientY - (innerHeight - canvas.height * k) / 2) / k,
      down: event.buttons > 0,
    } });
  };
  for (const type of ['pointermove', 'pointerdown', 'pointerup']) window.addEventListener(type, pointer);
  window.addEventListener('keydown', (e) => send({ type: 'key', key: e.key, down: true }));
  window.addEventListener('keyup', (e) => send({ type: 'key', key: e.key, down: false }));
  parent.postMessage({ type: 'frame-ready' }, '*');
}
