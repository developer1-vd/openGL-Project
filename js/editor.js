'use strict';
/* A small code editor: a transparent textarea over highlighted text. */
class Editor {
  constructor(root, { onInput, onRun }) {
    this.gutter = root.querySelector('.gutter');
    this.paint = root.querySelector('.paint');
    this.input = root.querySelector('textarea');
    this.marks = new Map();
    this.language = 'js';
    let releaseTab = false;

    this.input.addEventListener('input', () => { this.render(); onInput(this.input.value); });
    this.input.addEventListener('scroll', () => this.syncScroll());
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onRun(); return; }
      if (event.key === 'Escape') { releaseTab = true; return; } // Esc, then Tab leaves the editor
      if (event.key === 'Tab' && !event.shiftKey && !releaseTab) { event.preventDefault(); this.insert('  '); }
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        const before = this.input.value.slice(0, this.input.selectionStart);
        const indent = before.slice(before.lastIndexOf('\n') + 1).match(/^[ \t]*/)[0];
        this.insert('\n' + indent + (/[{([]\s*$/.test(before) ? '  ' : ''));
      }
      releaseTab = false;
    });
  }

  insert(text) {
    // execCommand keeps the browser's own undo history working.
    if (!document.execCommand('insertText', false, text)) {
      this.input.setRangeText(text, this.input.selectionStart, this.input.selectionEnd, 'end');
      this.input.dispatchEvent(new Event('input'));
    }
  }

  open(text, language) {
    this.language = language;
    this.input.value = text;
    this.input.scrollTop = this.input.scrollLeft = 0;
    this.render();
  }

  setMarks(marks) { this.marks = marks; this.renderGutter(); }

  goTo(line) {
    const lines = this.input.value.split('\n');
    const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    this.input.focus();
    this.input.setSelectionRange(start, start + (lines[line - 1] || '').length);
    const height = parseFloat(getComputedStyle(this.input).lineHeight);
    this.input.scrollTop = Math.max(0, (line - 1) * height - this.input.clientHeight / 3);
    this.input.scrollLeft = 0;
    this.syncScroll();
  }

  syncScroll() {
    this.paint.style.transform = `translate(${-this.input.scrollLeft}px, ${-this.input.scrollTop}px)`;
    this.gutter.scrollTop = this.input.scrollTop;
  }

  render() {
    const keywords = this.language === 'js'
      ? /^(?:const|let|var|function|return|if|else|for|while|of|in|new|class|this|true|false|null|undefined|break|continue|throw|try|catch|switch|case|default)$/
      : /^(?:in|out|uniform|precision|highp|mediump|lowp|void|float|int|uint|bool|[biu]?vec[234]|mat[234]|sampler\w+|if|else|for|while|return|struct|layout|const|discard|flat)$/;
    const tokens = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|^#[^\n]*)|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?)|(\b\d[\w.]*)|([A-Za-z_]\w*)/gm;
    const text = this.input.value;
    const out = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(tokens)) {
      const kind = m[1] ? 'comment' : m[2] ? 'string' : m[3] ? 'number'
        : keywords.test(m[4]) ? 'keyword' : /^(gl_\w+|[A-Z][A-Z0-9_]{2,})$/.test(m[4]) ? 'constant' : null;
      if (!kind) continue;
      out.append(text.slice(last, m.index));
      const span = document.createElement('span');
      span.className = 't-' + kind;
      span.textContent = m[0];
      out.append(span);
      last = m.index + m[0].length;
    }
    out.append(text.slice(last) + '\n');
    this.paint.replaceChildren(out);
    this.renderGutter();
    this.syncScroll();
  }

  renderGutter() {
    const count = this.input.value.split('\n').length;
    this.gutter.replaceChildren(...Array.from({ length: count }, (_, i) => {
      const row = document.createElement('div');
      row.textContent = i + 1;
      const severity = this.marks.get(i + 1);
      if (severity) row.className = 'mark-' + severity;
      return row;
    }));
    this.gutter.scrollTop = this.input.scrollTop;
  }
}
