'use strict';
(() => {
  const $ = (selector) => document.querySelector(selector);
  const TABS = { js: 'JavaScript', vertex: 'Vertex shader', fragment: 'Fragment shader' };
  const STORAGE_KEY = 'opengl-playground';
  const HANG_MS = 6000;
  const api = typeof WebGL2RenderingContext === 'undefined' ? [] : (() => {
    const names = [];
    for (const key in WebGL2RenderingContext.prototype) names.push(key);
    return names;
  })();

  let sources = { js: '', vertex: '', fragment: '' };
  let tab = 'js';
  let staticIssues = [];
  const runtimeIssues = new Map();

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ------------------------------------------------------------------ editor

  let lintTimer = 0;
  const editor = new Editor($('#editor'), {
    onRun: run,
    onInput(text) {
      sources[tab] = text;
      save();
      clearTimeout(lintTimer);
      lintTimer = setTimeout(lint, 300);
    },
  });

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(sources)); } catch { /* storage is optional */ }
  }

  function selectTab(name) {
    tab = name;
    for (const button of document.querySelectorAll('[data-tab]')) button.setAttribute('aria-selected', button.dataset.tab === name);
    editor.input.setAttribute('aria-label', TABS[name] + ' code');
    editor.open(sources[name], name === 'js' ? 'js' : 'glsl');
    updateMarks();
  }

  function load(next) {
    stop();
    sources = { js: next.js, vertex: next.vertex, fragment: next.fragment };
    runtimeIssues.clear();
    selectTab('js');
    lint();
  }

  // ------------------------------------------------------------------ issues

  function lint() {
    staticIssues = Linter.lint(sources, api);
    renderIssues();
  }

  function allIssues() {
    const rank = { error: 0, warning: 1, info: 2 };
    return [...staticIssues, ...runtimeIssues.values()].sort((a, b) => rank[a.severity] - rank[b.severity]);
  }

  function updateMarks() {
    const marks = new Map();
    for (const issue of allIssues()) {
      if (issue.tab === tab && issue.line && !marks.has(issue.line)) marks.set(issue.line, issue.severity);
    }
    editor.setMarks(marks);
  }

  function renderIssues() {
    const issues = allIssues();
    const list = $('#issues');
    list.replaceChildren(...issues.map((issue) => {
      const row = el('li', 'issue ' + issue.severity);
      const head = el('div', 'issue-head');
      head.append(el('span', 'severity', { error: 'Error', warning: 'Warning', info: 'Note' }[issue.severity]), el('strong', '', issue.title));
      if (issue.count > 1) head.append(el('span', 'count', issue.count + ' times'));
      if (issue.line && TABS[issue.tab]) {
        const link = el('button', 'link', TABS[issue.tab] + ', line ' + issue.line);
        link.onclick = () => { if (tab !== issue.tab) selectTab(issue.tab); editor.goTo(issue.line); };
        head.append(link);
      }
      row.append(head);
      if (issue.detail) row.append(el('p', '', issue.detail));
      return row;
    }));
    $('#no-issues').hidden = issues.length > 0;
    $('#no-issues').textContent = !$('#bug-finder').checked
      ? 'The bug finder is off, so only the code itself is checked.'
      : runner ? 'No problems found so far.' : 'No problems in the code. Press Run to check it on the GPU.';
    const serious = issues.filter((i) => i.severity !== 'info').length;
    $('#issue-count').textContent = serious || '';
    $('#issue-count').hidden = !serious;
    updateMarks();
  }

  // ------------------------------------------------------------------ runner

  let runner = null; // { frame, lastPong, timer }

  function setStatus(text, kind) {
    $('#status').textContent = text;
    $('#status').dataset.kind = kind || '';
  }

  function send(message) { if (runner) runner.frame.contentWindow.postMessage(message, '*'); }

  function stop() {
    if (!runner) return;
    clearInterval(runner.timer);
    runner.frame.remove(); // also ends the worker inside it
    runner = null;
    $('#stop').disabled = $('#capture').disabled = true;
    $('#placeholder').hidden = false;
    setStatus('Stopped');
  }

  function run() {
    stop();
    runtimeIssues.clear();
    $('#trace').replaceChildren();
    $('#state').replaceChildren();
    // An opaque origin keeps shared code away from this page and its storage.
    const frame = el('iframe');
    frame.title = 'Rendered output';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.srcdoc = '<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden;background:#000}canvas{display:block;width:100%;height:100%;object-fit:contain;touch-action:none}</style><canvas></canvas><script>(' + glFrameMain + ')()<\/script>';
    $('#placeholder').hidden = true;
    $('#stage').append(frame);
    runner = { frame, lastPong: Date.now(), timer: setInterval(watchdog, 1000) };
    $('#stop').disabled = $('#capture').disabled = false;
    setStatus('Starting');
    lint();
  }

  /** User code can loop forever. It is in a worker, so we can still end it. */
  function watchdog() {
    if (document.hidden) { runner.lastPong = Date.now(); return; }
    if (Date.now() - runner.lastPong > HANG_MS) {
      stop();
      setStatus('Stopped: not responding', 'error');
      runtimeIssues.set('hang', { severity: 'error', tab: 'js', line: null, title: 'The program stopped responding', detail: 'It was ended after ' + HANG_MS / 1000 + ' seconds. Look for a loop that never finishes.' });
      renderIssues();
      return;
    }
    send({ type: 'ping' });
    if (!$('#panel-state').hidden) send({ type: 'state' });
  }

  window.addEventListener('message', ({ source, data }) => {
    if (!runner || source !== runner.frame.contentWindow || !data) return;
    switch (data.type) {
      case 'frame-ready':
        runner.lastPong = Date.now();
        send({ type: 'start', worker: '(' + glWorkerMain + ')()', sources, options: { bugFinder: $('#bug-finder').checked } });
        break;
      case 'started': runner.lastPong = Date.now(); setStatus('Running', 'ok'); break;
      case 'pong': runner.lastPong = Date.now(); break;
      case 'fps': setStatus(data.fps ? 'Running, ' + Number(data.fps) + ' fps' : 'Running', 'ok'); break;
      case 'logs': for (const entry of data.logs) print(entry.level, entry.text); break;
      case 'result': print(data.ok ? 'result' : 'error', data.text); break;
      case 'issues':
        for (const issue of data.issues) {
          if (!runtimeIssues.has(issue.key) && issue.severity === 'error') print('error', issue.title + (issue.line ? ' (' + TABS[issue.tab] + ', line ' + issue.line + ')' : ''));
          runtimeIssues.set(issue.key, issue);
        }
        renderIssues();
        break;
      case 'trace': renderTrace(data); break;
      case 'state': renderState(data.state); break;
      case 'fatal': stop(); setStatus('Could not start', 'error'); print('error', data.text); break;
    }
  });

  function renderTrace({ title, calls }) {
    const list = el('ol');
    for (const item of calls) {
      const row = el('li', item.error ? 'failed' : '');
      row.append(el('code', '', item.call));
      if (item.error) row.append(el('span', 'severity', item.error));
      if (item.line) {
        const link = el('button', 'link', 'line ' + item.line);
        link.onclick = () => { if (tab !== 'js') selectTab('js'); editor.goTo(item.line); };
        row.append(link);
      }
      list.append(row);
    }
    $('#trace').replaceChildren(el('h3', '', title + ': ' + calls.length + (calls.length === 1 ? ' call' : ' calls')), list);
  }

  function renderState(state) {
    $('#state').replaceChildren(...Object.entries(state).flatMap(([key, value]) => [el('dt', '', key), el('dd', '', String(value))]));
  }

  // ----------------------------------------------------------------- console

  const output = $('#output');
  const history = [];
  let historyAt = 0;
  let lastLine = null;

  function print(level, text) {
    text = String(text);
    const atEnd = output.scrollHeight - output.scrollTop - output.clientHeight < 30;
    if (lastLine && lastLine.level === level && lastLine.text === text && level !== 'input') {
      lastLine.badge.textContent = ++lastLine.count;
      lastLine.badge.hidden = false;
      return;
    }
    const row = el('div', 'line ' + level);
    const badge = el('span', 'count');
    badge.hidden = true;
    row.append(el('span', 'text', text), badge);
    output.append(row);
    lastLine = { level, text, badge, count: 1 };
    while (output.childElementCount > 1000) output.firstChild.remove();
    if (atEnd) output.scrollTop = output.scrollHeight;
  }

  function clearConsole() { output.replaceChildren(); lastLine = null; }

  const COMMANDS = {
    '.help': () => print('info', [
      'Type any JavaScript. It runs inside the program, so gl, canvas and your own variables are available.',
      'For example: gl.getParameter(gl.VERSION)',
      '',
      '.run      run the program',
      '.stop     stop it',
      '.bugs     list what the bug finder found',
      '.state    show the current GL state',
      '.caps     show GPU limits and extensions',
      '.clear    clear the console',
      '',
      'Tab completes gl. names. Up and Down step through earlier commands.',
    ].join('\n')),
    '.run': run,
    '.stop': stop,
    '.clear': clearConsole,
    '.bugs': () => {
      const issues = allIssues();
      if (!issues.length) print('info', 'No problems found.');
      for (const i of issues) print({ error: 'error', warning: 'warn', info: 'info' }[i.severity], i.title + (i.line ? ' (' + TABS[i.tab] + ', line ' + i.line + ')' : '') + (i.detail ? '\n' + i.detail : ''));
    },
    '.state': () => { if (needRunner()) { selectPanel('state'); } },
    '.caps': () => { if (needRunner()) send({ type: 'caps' }); },
  };

  function needRunner() {
    if (!runner) print('warn', 'Nothing is running. Press Run first.');
    return Boolean(runner);
  }

  const prompt = $('#prompt');
  $('#console-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const code = prompt.value.trim();
    if (!code) return;
    history.push(code);
    historyAt = history.length;
    prompt.value = '';
    print('input', code);
    if (Object.hasOwn(COMMANDS, code)) COMMANDS[code]();
    else if (/^\.\w+$/.test(code)) print('warn', 'Unknown command. Type .help for the list.');
    else if (needRunner()) send({ type: 'eval', code });
  });

  prompt.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      historyAt = Math.min(history.length, Math.max(0, historyAt + (event.key === 'ArrowUp' ? -1 : 1)));
      prompt.value = history[historyAt] || '';
    } else if (event.key === 'Tab' && !event.shiftKey) {
      const before = prompt.value.slice(0, prompt.selectionStart);
      const m = before.match(/\bgl\.(\w+)$/);
      if (!m) return;
      const matches = api.filter((n) => n.startsWith(m[1])).sort();
      if (!matches.length) return;
      event.preventDefault();
      let common = matches[0];
      while (!matches.every((n) => n.startsWith(common))) common = common.slice(0, -1);
      if (common.length > m[1].length) prompt.setRangeText(common.slice(m[1].length), before.length, before.length, 'end');
      else if (matches.length > 1) print('info', matches.slice(0, 40).join('  ') + (matches.length > 40 ? '  …' : ''));
    }
  });

  // ------------------------------------------------------------------ panels

  function selectPanel(name) {
    for (const button of document.querySelectorAll('[data-panel]')) {
      const on = button.dataset.panel === name;
      button.setAttribute('aria-selected', on);
      $('#panel-' + button.dataset.panel).hidden = !on;
    }
    if (name === 'state') send({ type: 'state' });
    if (name === 'console') output.scrollTop = output.scrollHeight;
  }

  // ----------------------------------------------------------------- sharing

  function encode(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decode(text) {
    try {
      const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
      const value = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
      return ['js', 'vertex', 'fragment'].every((k) => typeof value[k] === 'string') ? value : null;
    } catch { return null; }
  }

  async function share() {
    const url = location.href.split('#')[0] + '#code=' + encode(sources);
    try { window.history.replaceState(null, '', url); } catch { location.hash = 'code=' + encode(sources); }
    try {
      await navigator.clipboard.writeText(url);
      print('info', 'Link copied. It contains all three files.');
    } catch {
      print('info', 'Copy the link from the address bar. It contains all three files.');
    }
    selectPanel('console');
  }

  // ------------------------------------------------------------------- setup

  for (const button of document.querySelectorAll('[data-tab]')) button.onclick = () => selectTab(button.dataset.tab);
  for (const button of document.querySelectorAll('[data-panel]')) button.onclick = () => selectPanel(button.dataset.panel);
  $('#run').onclick = run;
  $('#stop').onclick = stop;
  $('#share').onclick = share;
  $('#clear').onclick = clearConsole;
  $('#capture').onclick = () => send({ type: 'capture' });
  $('#bug-finder').onchange = () => { if (runner) run(); else renderIssues(); };

  const picker = $('#examples');
  for (const name of new Set(EXAMPLES.map((e) => e.group))) {
    const group = el('optgroup');
    group.label = name;
    for (const example of EXAMPLES.filter((e) => e.group === name)) group.append(new Option(example.name, example.id));
    picker.append(group);
  }
  picker.onchange = () => {
    const example = EXAMPLES.find((e) => e.id === picker.value);
    const untouched = EXAMPLES.some((e) => ['js', 'vertex', 'fragment'].every((k) => e[k] === sources[k]));
    picker.value = '';
    if (!untouched && !confirm('Replace your code with this example?')) return;
    load(example);
    save();
    run();
  };

  function openShared() {
    const m = location.hash.match(/^#code=(.+)$/);
    if (!m) return false;
    const shared = decode(m[1]);
    if (!shared) { print('error', 'This share link is damaged and could not be opened.'); return false; }
    load(shared); // someone else's code: wait for the user to press Run
    print('info', 'Opened shared code. Read it, then press Run.');
    return true;
  }
  window.addEventListener('hashchange', openShared);

  print('info', 'Type .help for commands.');
  if (!openShared()) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { /* start fresh */ }
    const usable = saved && ['js', 'vertex', 'fragment'].every((k) => typeof saved[k] === 'string');
    load(usable ? saved : EXAMPLES[0]);
    if (!usable) run(); // saved code might be what froze the GPU last time
  }
})();
