'use strict';
const EXAMPLES = (() => {
  const colorVertex = `#version 300 es
in vec2 aPosition;
in vec3 aColor;
out vec3 vColor;

void main() {
  vColor = aColor;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;
  const colorFragment = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 outColor;

void main() {
  outColor = vec4(vColor, 1.0);
}
`;
  const triangleJs = `// gl, canvas, vertexSource, fragmentSource and createProgram are ready to use.
const program = createProgram(vertexSource, fragmentSource);

//  x, y,       r, g, b
const vertices = new Float32Array([
   0.0,  0.7,   1.0, 0.35, 0.3,
  -0.7, -0.6,   0.3, 0.85, 0.5,
   0.7, -0.6,   0.3, 0.55, 1.0,
]);

const buffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

const position = gl.getAttribLocation(program, 'aPosition');
gl.enableVertexAttribArray(position);
gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 20, 0);

const color = gl.getAttribLocation(program, 'aColor');
gl.enableVertexAttribArray(color);
gl.vertexAttribPointer(color, 3, gl.FLOAT, false, 20, 8);

gl.clearColor(0.06, 0.07, 0.08, 1);
gl.clear(gl.COLOR_BUFFER_BIT);
gl.useProgram(program);
gl.drawArrays(gl.TRIANGLES, 0, 3);

console.log('Drew one triangle');
`;

  const cubeJs = `const program = createProgram(vertexSource, fragmentSource);
gl.useProgram(program);

// Build a cube: 6 faces, 4 corners each, with one normal per face.
const vertices = [];
const indices = [];
for (let axis = 0; axis < 3; axis++) {
  for (const side of [-1, 1]) {
    const first = vertices.length / 6;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 0, 0];
      const n = [0, 0, 0];
      p[axis] = n[axis] = side;
      p[(axis + 1) % 3] = a * side;
      p[(axis + 2) % 3] = b;
      vertices.push(...p, ...n);
    }
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
}

gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

['aPosition', 'aNormal'].forEach((name, i) => {
  const location = gl.getAttribLocation(program, name);
  gl.enableVertexAttribArray(location);
  gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 24, i * 12);
});

const uAngle = gl.getUniformLocation(program, 'uAngle');
const uAspect = gl.getUniformLocation(program, 'uAspect');

gl.enable(gl.DEPTH_TEST);
gl.enable(gl.CULL_FACE);
gl.clearColor(0.06, 0.07, 0.08, 1);

// Type "speed = 5" in the console while this is running.
var speed = 1;
let angle = 0;
let last = 0;

function render(time) {
  angle += (time - last) * 0.001 * speed;
  last = time;
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniform1f(uAngle, angle);
  gl.uniform1f(uAspect, canvas.width / canvas.height);
  gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
  requestAnimationFrame(render);
}
requestAnimationFrame(render);
`;
  const cubeVertex = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
uniform float uAngle;
uniform float uAspect;
out vec3 vNormal;

mat3 rotateY(float a) {
  return mat3(cos(a), 0.0, -sin(a), 0.0, 1.0, 0.0, sin(a), 0.0, cos(a));
}
mat3 rotateX(float a) {
  return mat3(1.0, 0.0, 0.0, 0.0, cos(a), sin(a), 0.0, -sin(a), cos(a));
}

void main() {
  mat3 rotation = rotateX(0.5) * rotateY(uAngle);
  vNormal = rotation * aNormal;
  vec3 p = rotation * aPosition;
  p.z -= 6.0;

  // Perspective projection, near = 1, far = 20
  float f = 2.4;
  gl_Position = vec4(p.x * f / uAspect, p.y * f, (-21.0 * p.z - 40.0) / 19.0, -p.z);
}
`;
  const cubeFragment = `#version 300 es
precision highp float;
in vec3 vNormal;
out vec4 outColor;

void main() {
  float light = max(dot(normalize(vNormal), normalize(vec3(0.4, 0.8, 0.6))), 0.0);
  outColor = vec4(vec3(1.0, 0.66, 0.25) * (0.2 + 0.8 * light), 1.0);
}
`;

  const quadVertex = `#version 300 es
// One triangle that covers the whole canvas, with no buffers at all.
out vec2 vUv;

void main() {
  vUv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0);
}
`;

  return [
    { id: 'triangle', group: 'Start here', name: 'Triangle', js: triangleJs, vertex: colorVertex, fragment: colorFragment },
    { id: 'cube', group: 'Start here', name: 'Spinning cube', js: cubeJs, vertex: cubeVertex, fragment: cubeFragment },
    {
      id: 'texture', group: 'Start here', name: 'Texture',
      js: `const program = createProgram(vertexSource, fragmentSource);
gl.useProgram(program);

// Make an 8 x 8 checkerboard in memory.
const size = 8;
const pixels = new Uint8Array(size * size * 4);
for (let i = 0; i < size * size; i++) {
  const dark = (i + Math.floor(i / size)) % 2;
  pixels.set(dark ? [40, 60, 70, 255] : [255, 190, 90, 255], i * 4);
}

const texture = gl.createTexture();
gl.activeTexture(gl.TEXTURE0);
gl.bindTexture(gl.TEXTURE_2D, texture);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

gl.uniform1i(gl.getUniformLocation(program, 'uImage'), 0);
const uTime = gl.getUniformLocation(program, 'uTime');

function render(time) {
  gl.uniform1f(uTime, time * 0.001);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  requestAnimationFrame(render);
}
requestAnimationFrame(render);
`,
      vertex: quadVertex,
      fragment: `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uImage;
uniform float uTime;
out vec4 outColor;

void main() {
  vec2 wave = 0.03 * sin(vUv.yx * 12.0 + uTime);
  outColor = texture(uImage, vUv + wave);
}
`,
    },
    {
      id: 'mouse', group: 'Start here', name: 'Mouse and shader',
      js: `// Move the pointer over the canvas. mouse.x, mouse.y and mouse.down update live.
const program = createProgram(vertexSource, fragmentSource);
gl.useProgram(program);

const uSize = gl.getUniformLocation(program, 'uSize');
const uMouse = gl.getUniformLocation(program, 'uMouse');
const uTime = gl.getUniformLocation(program, 'uTime');

function render(time) {
  gl.uniform2f(uSize, canvas.width, canvas.height);
  gl.uniform2f(uMouse, mouse.x, canvas.height - mouse.y);
  gl.uniform1f(uTime, time * 0.001);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  requestAnimationFrame(render);
}
requestAnimationFrame(render);
`,
      vertex: quadVertex,
      fragment: `#version 300 es
precision highp float;
uniform vec2 uSize;
uniform vec2 uMouse;
uniform float uTime;
out vec4 outColor;

void main() {
  float d = distance(gl_FragCoord.xy, uMouse) / uSize.y;
  float rings = 0.5 + 0.5 * sin(d * 50.0 - uTime * 4.0);
  vec3 color = mix(vec3(0.05, 0.12, 0.14), vec3(1.0, 0.7, 0.3), rings * exp(-d * 4.0));
  outColor = vec4(color, 1.0);
}
`,
    },
    {
      id: 'bug-typos', group: 'Find the bug', name: 'Bug 1: Nothing shows up',
      js: triangleJs
        .replace("// gl, canvas, vertexSource, fragmentSource and createProgram are ready to use.", '// Three mistakes hide in the JavaScript. Press Run and open the Bugs tab.')
        .replace('gl.bufferData(gl.ARRAY_BUFFER, vertices,', 'gl.bufferData(gl.ARRAY_BUFER, vertices,')
        .replace("(program, 'aColor')", "(program, 'aColour')")
        .replace('gl.useProgram(program);\n', '')
        .replace("console.log('Drew one triangle');\n", ''),
      vertex: colorVertex, fragment: colorFragment,
    },
    {
      id: 'bug-shader', group: 'Find the bug', name: 'Bug 2: Broken shader',
      js: triangleJs.replace("// gl, canvas, vertexSource, fragmentSource and createProgram are ready to use.", '// The JavaScript is fine. The mistakes are in the shaders.'),
      vertex: colorVertex.replace('out vec3 vColor', 'out vec3 vColour').replace('vColor = aColor', 'vColour = aColor'),
      fragment: colorFragment.replace('outColor = vec4(vColor, 1.0);', 'float brightness = 1;\n  outColor = vec4(vColor * brightnes, 1.0);'),
    },
    {
      id: 'bug-texture', group: 'Find the bug', name: 'Bug 3: Black texture',
      js: `// No GL error at all, yet the canvas is black. Why?
const program = createProgram(vertexSource, fragmentSource);
gl.useProgram(program);

const pixels = new Uint8Array([
  255, 90, 80, 255,    80, 220, 130, 255,
  80, 140, 255, 255,   255, 200, 90, 255,
]);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

gl.drawArrays(gl.TRIANGLES, 0, 3);
`,
      vertex: quadVertex,
      fragment: `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uImage;
uniform float uBrightness;
out vec4 outColor;

void main() {
  outColor = vec4(texture(uImage, vUv).rgb * uBrightness, 1.0);
}
`,
    },
  ];
})();
