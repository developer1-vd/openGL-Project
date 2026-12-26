# OpenGL Playground

Write OpenGL code in the browser and see the result, with a live console and a bug finder. There is nothing to install or build.

It uses **WebGL 2**, the browser's version of OpenGL (based on OpenGL ES 3.0). Shaders are written in GLSL ES 3.00 and the drawing code in JavaScript. Desktop-only features such as `glBegin` or geometry shaders are not available.

## Start

Open `index.html` in a recent browser, or serve the folder:

```bash
npm start
```

Then visit http://localhost:8000. All files are static, so any web host works, including GitHub Pages.

## What is in it

- **Editor**: one tab each for JavaScript, vertex shader and fragment shader. Ctrl+Enter runs the code. Lines with problems are marked.
- **Console**: shows `console.log` output and runs JavaScript inside the live program, so you can inspect or change your own variables. Type `.help` for its commands. Tab completes `gl.` names.
- **Bugs**: every problem found, what it means, and a link to the line.
- **Calls**: each GL call made during setup, or during one captured frame.
- **State**: current GL state, uniforms and attributes.
- **Examples**: four working programs and three broken ones to practice on.
- **Share link**: puts the code into the URL. Shared code never runs until you press Run.

## What the bug finder catches

- While typing: misspelled `gl.` names, desktop-only calls, a wrong `#version`, outdated GLSL, missing precision, and shader inputs and outputs that do not match.
- While running: every GL error with its line, shader compile and link errors, undefined or NaN arguments, plain arrays passed as buffer data, missing uniforms and attributes, uniforms never set, attributes not enabled, wrong index types, and missing or incomplete textures.
- Afterwards: a canvas that is one flat color, GPU objects created every frame, and programs that stop responding.

It checks for errors after every GL call, which is slow. Turn it off to measure speed.

## Available to your code

| Name | What it is |
| --- | --- |
| `gl`, `canvas` | WebGL 2 context and its canvas |
| `vertexSource`, `fragmentSource` | Text of the two shader tabs |
| `createProgram(vs, fs)` | Compiles and links a program |
| `mouse` | `x`, `y` in canvas pixels from the top left, and `down` |
| `keys` | A `Set` of pressed keys (click the canvas first) |

Code runs in a Web Worker inside a sandboxed iframe, so it can be stopped at any time and cannot reach the page. This also means there is no real DOM: `new Image()` does not work, so use `fetch` and `createImageBitmap`.

## Tests

```bash
npm test
```

The browser tests need Playwright:

```bash
npm install --no-save playwright && npx playwright install chromium
```

```bash
npm run test:browser
```
