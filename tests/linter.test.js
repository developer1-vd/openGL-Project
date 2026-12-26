'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { lint, lintJs, lintShader, lintInterface } = require('../js/linter.js');

const VS = '#version 300 es\nin vec2 p;\nout vec3 vColor;\nvoid main() { vColor = vec3(1.0); gl_Position = vec4(p, 0.0, 1.0); }';
const FS = '#version 300 es\nprecision highp float;\nin vec3 vColor;\nout vec4 c;\nvoid main() { c = vec4(vColor, 1.0); }';
const titles = (issues) => issues.map((i) => i.title).join('\n');

test('valid shaders give no issues', () => {
  assert.deepEqual(lint({ js: 'createProgram(vertexSource, fragmentSource)', vertex: VS, fragment: FS }), []);
});

test('misspelled gl names get a suggestion and a line', () => {
  const [issue] = lintJs('// gl.nope\n"gl.nope";\ngl.bindBufer(gl.ARRAY_BUFFER, b);', ['bindBuffer', 'ARRAY_BUFFER']);
  assert.equal(issue.line, 3);
  assert.match(issue.detail, /gl\.bindBuffer/);
});

test('desktop-only calls are explained', () => {
  assert.match(lintJs('gl.begin()', ['bindBuffer'])[0].detail, /drawArrays/);
  assert.match(titles(lintJs('glClear(1)', [])), /C-style/);
  assert.equal(lintJs('gl.toString()', ['bindBuffer'])[0].title, 'gl.toString does not exist');
});

test('assigning your own property on gl is allowed', () => {
  assert.deepEqual(lintJs('gl.myThing = 1;', ['bindBuffer']), []);
});

test('version problems', () => {
  assert.match(titles(lintShader('#version 330 core\nvoid main(){gl_Position=vec4(0.0);}', 'vertex')), /desktop version/);
  assert.match(titles(lintShader('\n' + VS, 'vertex')), /very first/);
});

test('old GLSL keywords, precision and gl_Position', () => {
  const found = titles(lintShader('#version 300 es\nvarying vec2 v;\nvoid main(){ gl_FragColor = vec4(1.0); }', 'fragment'));
  assert.match(found, /varying/);
  assert.match(found, /gl_FragColor/);
  assert.match(found, /precision/);
  assert.match(titles(lintShader('#version 300 es\nvoid main(){}', 'vertex')), /gl_Position/);
});

test('mismatched shader interface', () => {
  const [name] = lintInterface(VS, FS.replace(/vColor/g, 'vColour'));
  assert.equal(name.line, 3);
  assert.match(name.detail, /vColor/);
  assert.match(titles(lintInterface(VS, FS.replace('in vec3', 'in vec4'))), /different types/);
});
