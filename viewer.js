(function () {
    const RAW_ROOT = 'https://raw.githubusercontent.com/simplyIeaf/simplyIeaf.github.io/refs/heads/main/scripts/';
    const tag = document.currentScript;
    const filename = tag.getAttribute('data-filename');
    const scriptId = tag.getAttribute('data-script-id');
    const preferred = tag.getAttribute('data-source') === 'github' ? 'github' : 'local';

    function sourceUrl(kind) {
        const bust = '?v=' + Date.now();
        if (kind === 'github') return RAW_ROOT + scriptId + '/raw/' + encodeURIComponent(filename) + bust;
        return 'raw/' + encodeURIComponent(filename) + bust;
    }

    async function fetchCode() {
        const order = preferred === 'github' ? ['github', 'local'] : ['local', 'github'];
        for (const kind of order) {
            try {
                const res = await fetch(sourceUrl(kind), { cache: 'no-cache' });
                if (res.ok) return await res.text();
            } catch (e) {}
        }
        return null;
    }

    async function loadScript() {
        const el = document.getElementById('code-display');
        const code = await fetchCode();
        if (code === null) {
            el.textContent = '-- Error loading source';
            return;
        }
        el.textContent = code;
        if (typeof Prism !== 'undefined') {
            try {
                Prism.highlightElement(el);
            } catch (e) {}
        }
    }

    function flash(btn, text) {
        const original = btn.dataset.label || btn.innerText;
        btn.dataset.label = original;
        btn.innerText = text;
        clearTimeout(btn._flashTimer);
        btn._flashTimer = setTimeout(() => { btn.innerText = original; }, 2000);
    }

    function fallbackCopy(text) {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '0';
        area.style.left = '0';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.focus();
        area.select();
        area.setSelectionRange(0, text.length);
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch (e) {
            ok = false;
        }
        document.body.removeChild(area);
        return ok;
    }

    window.copyScript = async function (btn) {
        const code = document.getElementById('code-display').textContent;
        let ok = false;
        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(code);
                ok = true;
            } catch (e) {
                ok = false;
            }
        }
        if (!ok) ok = fallbackCopy(code);
        flash(btn, ok ? 'Copied!' : 'Copy failed');
    };

    window.downloadScript = function () {
        const code = document.getElementById('code-display').textContent;
        const url = URL.createObjectURL(new Blob([code], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    loadScript();

    if (typeof lucide !== 'undefined') {
        try {
            lucide.createIcons();
        } catch (e) {}
    }
})();
