class CodeEditor {
    constructor(textarea, options = {}) {
        this.ta = textarea;
        this.indentUnit = options.indentUnit || '    ';
        this.maxLength = options.maxLength || 100000;
        this.highlightLimit = options.highlightLimit || 60000;
        this.syncLimit = 20000;
        this.tabEscape = false;
        this.lastLineCount = -1;
        this.highlightFrame = 0;
        this.statusFrame = 0;
        this.build();
        this.bind();
        this.update();
    }

    static escapeHtml(text) {
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    build() {
        const ta = this.ta;
        const root = document.createElement('div');
        root.className = 'code-editor';

        const toolbar = document.createElement('div');
        toolbar.className = 'ce-toolbar';
        const actions = [
            ['Indent', () => this.indent()],
            ['Outdent', () => this.outdent()],
            ['Undo', () => this.undo()],
            ['Redo', () => this.redo()]
        ];
        actions.forEach(([label, fn]) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-secondary btn-sm';
            btn.textContent = label;
            btn.addEventListener('mousedown', (e) => e.preventDefault());
            btn.addEventListener('click', () => {
                ta.focus();
                fn();
            });
            toolbar.appendChild(btn);
        });

        const scroll = document.createElement('div');
        scroll.className = 'ce-scroll';

        const gutter = document.createElement('div');
        gutter.className = 'ce-gutter';
        gutter.setAttribute('aria-hidden', 'true');
        gutter.addEventListener('mousedown', (e) => {
            e.preventDefault();
            ta.focus();
        });

        const body = document.createElement('div');
        body.className = 'ce-body';

        const stack = document.createElement('div');
        stack.className = 'ce-stack';

        const pre = document.createElement('pre');
        pre.className = 'ce-highlight';
        pre.setAttribute('aria-hidden', 'true');
        const code = document.createElement('code');
        pre.appendChild(code);

        const status = document.createElement('div');
        status.className = 'ce-status';
        const pos = document.createElement('span');
        const size = document.createElement('span');
        status.append(pos, size);

        ta.parentNode.insertBefore(root, ta);
        ta.className = 'ce-input';
        ta.setAttribute('spellcheck', 'false');
        ta.setAttribute('autocapitalize', 'off');
        ta.setAttribute('autocomplete', 'off');
        ta.setAttribute('autocorrect', 'off');
        ta.setAttribute('wrap', 'off');
        ta.setAttribute('rows', '1');
        ta.setAttribute('aria-label', 'Lua source');

        stack.append(pre, ta);
        body.append(gutter, stack);
        scroll.appendChild(body);
        root.append(toolbar, scroll, status);

        this.root = root;
        this.scroller = scroll;
        this.gutter = gutter;
        this.code = code;
        this.posEl = pos;
        this.sizeEl = size;
    }

    bind() {
        const ta = this.ta;
        ta.addEventListener('input', (e) => {
            this.autoDedent(e);
            this.update();
        });
        ta.addEventListener('keydown', (e) => this.onKeyDown(e));
        ta.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
        ta.addEventListener('blur', () => { this.tabEscape = false; });
        ['keyup', 'click', 'focus', 'touchend'].forEach(ev => {
            ta.addEventListener(ev, () => this.scheduleStatus());
        });
        document.addEventListener('selectionchange', () => {
            if (document.activeElement === ta) this.scheduleStatus();
        });
    }

    hasPrism() {
        return typeof Prism !== 'undefined' && Prism.languages && Prism.languages.lua && typeof Prism.highlight === 'function';
    }

    update() {
        const text = this.ta.value;
        const lines = text.split('\n').length;
        if (lines !== this.lastLineCount) {
            this.lastLineCount = lines;
            let nums = '1';
            for (let i = 2; i <= lines; i++) nums += '\n' + i;
            this.gutter.textContent = nums;
        }
        if (text.length <= this.syncLimit) {
            this.highlight();
        } else if (!this.highlightFrame) {
            this.highlightFrame = requestAnimationFrame(() => {
                this.highlightFrame = 0;
                this.highlight();
            });
        }
        this.updateStatus();
    }

    highlight() {
        const text = this.ta.value;
        const useHighlight = this.hasPrism() && text.length <= this.highlightLimit;
        this.root.classList.toggle('ce-plain', !useHighlight);
        let html;
        if (useHighlight) {
            try {
                html = Prism.highlight(text, Prism.languages.lua, 'lua');
            } catch (e) {
                html = CodeEditor.escapeHtml(text);
            }
        } else {
            html = CodeEditor.escapeHtml(text);
        }
        this.code.innerHTML = html + '\n';
    }

    scheduleStatus() {
        if (this.statusFrame) return;
        this.statusFrame = requestAnimationFrame(() => {
            this.statusFrame = 0;
            this.updateStatus();
        });
    }

    updateStatus() {
        const ta = this.ta;
        const text = ta.value;
        const pos = ta.selectionStart || 0;
        const before = text.slice(0, pos);
        const line = before.split('\n').length;
        const col = pos - (before.lastIndexOf('\n') + 1) + 1;
        const total = this.lastLineCount < 0 ? text.split('\n').length : this.lastLineCount;
        this.posEl.textContent = `Ln ${line}, Col ${col} · ${total} lines`;
        this.sizeEl.textContent = `${text.length.toLocaleString('en-US')} / ${this.maxLength.toLocaleString('en-US')}`;
        this.sizeEl.classList.toggle('ce-over', text.length > this.maxLength);
    }

    lineStart(index) {
        if (index <= 0) return 0;
        return this.ta.value.lastIndexOf('\n', index - 1) + 1;
    }

    lineEnd(index) {
        const end = this.ta.value.indexOf('\n', index);
        return end === -1 ? this.ta.value.length : end;
    }

    insertText(text) {
        const ta = this.ta;
        ta.focus();
        let ok = false;
        try {
            ok = document.execCommand('insertText', false, text);
        } catch (e) {
            ok = false;
        }
        if (!ok) {
            ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }

    opensBlock(lineText) {
        const clean = lineText.replace(/--.*$/, '');
        return /(\b(then|do|else|repeat)|\{|\(|\bfunction\b[^\n]*\))\s*$/.test(clean);
    }

    autoDedent(e) {
        if (e.inputType !== 'insertText' || e.isComposing) return;
        const ta = this.ta;
        if (ta.selectionStart !== ta.selectionEnd) return;
        const pos = ta.selectionStart;
        const text = ta.value;
        const start = this.lineStart(pos);
        const lineEnd = this.lineEnd(pos);
        if (lineEnd !== pos) return;
        const line = text.slice(start, pos);
        const m = line.match(/^([ \t]+)(end|else|elseif|until|\}|\))$/);
        if (!m) return;
        const ws = m[1];
        const unit = this.indentUnit.length;
        let remove = 0;
        if (ws.endsWith('\t')) remove = 1;
        else remove = Math.min(unit, ws.length);
        if (!remove) return;
        ta.setSelectionRange(start, start + remove);
        let ok = false;
        try {
            ok = document.execCommand('delete');
        } catch (err) {
            ok = false;
        }
        if (!ok) {
            ta.setRangeText('', start, start + remove, 'end');
        }
        ta.setSelectionRange(pos - remove, pos - remove);
    }

    onBeforeInput(e) {
        if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
        if (e.isComposing) return;
        const ta = this.ta;
        const start = ta.selectionStart;
        const lineText = ta.value.slice(this.lineStart(start), start);
        let indent = lineText.match(/^[ \t]*/)[0];
        if (this.opensBlock(lineText)) indent += this.indentUnit;
        e.preventDefault();
        this.insertText('\n' + indent);
    }

    onKeyDown(e) {
        if (e.isComposing) return;
        if (e.key === 'Escape') {
            this.tabEscape = true;
            return;
        }
        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (this.tabEscape) {
                this.tabEscape = false;
                return;
            }
            e.preventDefault();
            if (e.shiftKey) this.outdent();
            else this.indent();
            return;
        }
        this.tabEscape = false;
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === ']') {
            e.preventDefault();
            this.indent(true);
        } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '[') {
            e.preventDefault();
            this.outdent();
        }
    }

    indent(forceBlock = false) {
        const ta = this.ta;
        const unit = this.indentUnit;
        const s = ta.selectionStart;
        const e = ta.selectionEnd;
        if (s === e && !forceBlock) {
            const col = s - this.lineStart(s);
            this.insertText(' '.repeat(unit.length - (col % unit.length)));
            return;
        }
        const blockStart = this.lineStart(s);
        let blockEnd = e;
        if (e > s && ta.value[e - 1] === '\n') blockEnd = e - 1;
        blockEnd = this.lineEnd(blockEnd);
        const lines = ta.value.slice(blockStart, blockEnd).split('\n');
        let changed = 0;
        const out = lines.map((l, i) => {
            if (!l.length) return l;
            changed++;
            return unit + l;
        });
        const firstChanged = lines[0].length > 0;
        ta.setSelectionRange(blockStart, blockEnd);
        this.insertText(out.join('\n'));
        const newStart = s + (firstChanged ? unit.length : 0);
        const newEnd = e + unit.length * changed;
        ta.setSelectionRange(newStart, Math.max(newStart, newEnd));
        this.scheduleStatus();
    }

    outdent() {
        const ta = this.ta;
        const unit = this.indentUnit;
        const s = ta.selectionStart;
        const e = ta.selectionEnd;
        const blockStart = this.lineStart(s);
        let blockEnd = e;
        if (e > s && ta.value[e - 1] === '\n') blockEnd = e - 1;
        blockEnd = this.lineEnd(blockEnd);
        const lines = ta.value.slice(blockStart, blockEnd).split('\n');
        let total = 0;
        let first = 0;
        const out = lines.map((l, i) => {
            const m = l.match(new RegExp('^(\\t| {1,' + unit.length + '})'));
            const removed = m ? m[0].length : 0;
            if (i === 0) first = removed;
            total += removed;
            return l.slice(removed);
        });
        if (!total) return;
        ta.setSelectionRange(blockStart, blockEnd);
        this.insertText(out.join('\n'));
        const newStart = Math.max(blockStart, s - first);
        const newEnd = Math.max(newStart, e - total);
        ta.setSelectionRange(newStart, newEnd);
        this.scheduleStatus();
    }

    undo() {
        this.ta.focus();
        document.execCommand('undo');
    }

    redo() {
        this.ta.focus();
        document.execCommand('redo');
    }

    getValue() {
        return this.ta.value;
    }

    setValue(value) {
        this.ta.value = value == null ? '' : String(value);
        this.scroller.scrollTop = 0;
        this.scroller.scrollLeft = 0;
        try { this.ta.setSelectionRange(0, 0); } catch (e) {}
        this.lastLineCount = -1;
        this.update();
    }

    refresh() {
        this.lastLineCount = -1;
        this.update();
    }

    focus() {
        this.ta.focus();
    }
}

window.CodeEditor = CodeEditor;
