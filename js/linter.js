'use strict';
/*
 * Static checks that run while the user types, before anything reaches the GPU.
 * Pure functions with no DOM access, so they are also tested in Node.
 */
const Linter = (() => {
  /** Blank out comments (and optionally strings), keeping line numbers intact. */
  function strip(text, strings) {
    const re = strings
      ? /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g
      : /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
    return text.replace(re, (m) => m.replace(/[^\n]/g, ' '));
  }

  const lineAt = (text, index) => text.slice(0, index).split('\n').length;

  function distance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      row = next;
    }
    return row[b.length];
  }

  function closest(name, candidates) {
    let best = null;
    let bestScore = Math.max(2, Math.floor(name.length / 4)) + 1;
    for (const c of candidates) {
      if (Math.abs(c.length - name.length) >= bestScore) continue;
      const score = distance(name.toLowerCase(), c.toLowerCase());
      if (score < bestScore) { best = c; bestScore = score; }
    }
    return best;
  }

  const DESKTOP_ONLY = {
    begin: 'Fixed-function drawing does not exist here. Put vertices in a buffer and use gl.drawArrays.',
    end: 'Fixed-function drawing does not exist here. Put vertices in a buffer and use gl.drawArrays.',
    vertex3f: 'Put vertices in a buffer with gl.bufferData.',
    color3f: 'Pass colors as a vertex attribute or a uniform.',
    matrixMode: 'Build matrices in JavaScript and pass them with gl.uniformMatrix4fv.',
    loadIdentity: 'Build matrices in JavaScript and pass them with gl.uniformMatrix4fv.',
    genBuffers: 'Use gl.createBuffer().',
    genTextures: 'Use gl.createTexture().',
    genVertexArrays: 'Use gl.createVertexArray().',
    genFramebuffers: 'Use gl.createFramebuffer().',
    polygonMode: 'There is no wireframe mode. Draw with gl.LINES instead.',
    getShaderiv: 'Use gl.getShaderParameter(shader, gl.COMPILE_STATUS).',
    getProgramiv: 'Use gl.getProgramParameter(program, gl.LINK_STATUS).',
  };

  function lintJs(source, api) {
    const issues = [];
    const code = strip(source, true);
    const known = new Set(api);
    const seen = new Set();
    for (const m of code.matchAll(/\bgl\.([A-Za-z_]\w*)(\s*=(?!=))?/g)) {
      const name = m[1];
      if (!known.size || known.has(name) || m[2] || seen.has(name)) continue;
      seen.add(name);
      const guess = closest(name, known);
      const detail = Object.hasOwn(DESKTOP_ONLY, name) ? DESKTOP_ONLY[name] : guess ? 'Did you mean gl.' + guess + '?' : 'It is not part of WebGL 2.';
      issues.push({ severity: 'error', tab: 'js', line: lineAt(code, m.index), title: 'gl.' + name + ' does not exist', detail });
    }
    const c = code.match(/\bgl[A-Z]\w*\s*\(/);
    if (c && /^gl(Begin|End|Clear|Draw|Bind|Gen|Vertex|Color|Buffer|Enable|Use|Uniform|Viewport)/.test(c[0])) {
      issues.push({ severity: 'error', tab: 'js', line: lineAt(code, c.index), title: 'C-style call ' + c[0].replace(/\s*\($/, ''), detail: 'In JavaScript, functions belong to the gl object: glClear(…) becomes gl.clear(…), and GL_TRIANGLES becomes gl.TRIANGLES.' });
    }
    return issues;
  }

  function declarations(code, qualifier) {
    const re = new RegExp('^[ \\t]*(?:layout\\s*\\([^)]*\\)\\s*)?((?:flat|smooth|centroid|highp|mediump|lowp)\\s+)*' + qualifier + '\\s+(?:(?:highp|mediump|lowp)\\s+)?(\\w+)\\s+([^;{]+);', 'gm');
    const found = [];
    for (const m of code.matchAll(re)) {
      for (const part of m[3].split(',')) {
        const name = part.trim().match(/^\w+/);
        if (name) found.push({ type: m[2], name: name[0], line: lineAt(code, m.index + m[0].search(/\S/)) });
      }
    }
    return found;
  }

  function lintShader(source, tab) {
    const issues = [];
    if (!source.trim()) return issues;
    const code = strip(source);
    const add = (severity, index, title, detail) => issues.push({ severity, tab, line: lineAt(code, index), title, detail });

    const version = code.match(/#version[^\n]*/);
    const es3 = version && /#version\s+300\s+es\b/.test(version[0]);
    if (!version) {
      add('warning', 0, 'No #version line', 'Without "#version 300 es" on the first line, the shader is compiled as the older GLSL ES 1.00.');
    } else if (!es3 && !/#version\s+100\b/.test(version[0])) {
      add('error', version.index, version[0].trim() + ' is a desktop version', 'Browsers use OpenGL ES. Change it to "#version 300 es".');
    } else if (es3 && !source.startsWith('#version')) {
      add('error', version.index, '#version must be the very first thing', 'Remove any blank lines, spaces or comments before it.');
    }

    if (es3) {
      const old = [
        [/\battribute\b/, 'attribute', 'Use "in".'],
        [/\bvarying\b/, 'varying', tab === 'vertex' ? 'Use "out".' : 'Use "in".'],
        [/\bgl_FragColor\b/, 'gl_FragColor', 'Declare "out vec4 color;" and write to that.'],
        [/\btexture2D\s*\(/, 'texture2D', 'Use texture(…).'],
        [/\btextureCube\s*\(/, 'textureCube', 'Use texture(…).'],
      ];
      for (const [re, name, detail] of old) {
        const m = code.match(re);
        if (m) add('error', m.index, name + ' was removed in GLSL ES 3.00', detail);
      }
    }
    if (tab === 'fragment' && !/\bprecision\s+(highp|mediump|lowp)\s+float\b/.test(code) && /\b(float|vec[234]|mat[234])\b/.test(code)) {
      add('error', 0, 'No default float precision', 'Fragment shaders need "precision highp float;" after the #version line.');
    }
    if (!/\bvoid\s+main\s*\(/.test(code)) add('error', 0, 'No main() function', 'Every shader needs "void main() { … }".');
    else if (tab === 'vertex' && !/\bgl_Position\b/.test(code)) add('error', code.search(/\bvoid\s+main/), 'gl_Position is never set', 'The vertex shader has to write the vertex position to gl_Position.');

    for (const [open, close] of ['{}', '()']) {
      const n = code.split(open).length - code.split(close).length;
      if (n) add('error', Math.max(0, code.trimEnd().length - 1), 'Unbalanced ' + open + ' ' + close, Math.abs(n) + ' too many "' + (n > 0 ? open : close) + '".');
    }
    return issues;
  }

  /** Compare what the vertex shader sends with what the fragment shader reads. */
  function lintInterface(vertex, fragment) {
    if (!vertex.trim() || !fragment.trim()) return [];
    const v = strip(vertex), f = strip(fragment);
    if (/\bout\s+\w+\s*\{/.test(v)) return []; // interface blocks are left to the linker
    const outs = new Map([...declarations(v, 'out'), ...declarations(v, 'varying')].map((d) => [d.name, d]));
    const issues = [];
    for (const input of [...declarations(f, 'in'), ...declarations(f, 'varying')]) {
      const output = outs.get(input.name);
      if (!output) {
        const guess = closest(input.name, outs.keys());
        issues.push({ severity: 'error', tab: 'fragment', line: input.line, title: 'Input "' + input.name + '" has no matching vertex output', detail: guess ? 'Did you mean "' + guess + '"?' : 'Add "out ' + input.type + ' ' + input.name + ';" to the vertex shader.' });
      } else if (output.type !== input.type) {
        issues.push({ severity: 'error', tab: 'fragment', line: input.line, title: '"' + input.name + '" has different types in the two shaders', detail: 'The vertex shader sends ' + output.type + ', the fragment shader expects ' + input.type + '.' });
      }
    }
    return issues;
  }

  function lint(sources, api = []) {
    const issues = lintJs(sources.js, api);
    const js = strip(sources.js, true);
    // The shader tabs are optional: code may carry its shaders inline.
    if (/\bvertexSource\b/.test(js)) issues.push(...lintShader(sources.vertex, 'vertex'));
    if (/\bfragmentSource\b/.test(js)) issues.push(...lintShader(sources.fragment, 'fragment'));
    if (/\bvertexSource\b/.test(js) && /\bfragmentSource\b/.test(js)) issues.push(...lintInterface(sources.vertex, sources.fragment));
    return issues;
  }

  return { lint, lintJs, lintShader, lintInterface, closest };
})();

if (typeof module !== 'undefined') module.exports = Linter;
