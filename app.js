const CONFIG = {
    user: 'simplyIeaf',
    repo: 'simplyIeaf.github.io',
    branch: 'main',
    cacheBuster: () => Date.now()
};

const utils = {
    debounce(func, wait) {
        let timeout;
        return function(...args) {
            const context = this;
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(context, args), wait);
        };
    },
    
    safeBtoa(str) {
        try {
            return btoa(unescape(encodeURIComponent(str)));
        } catch(e) {
            return btoa(str);
        }
    },
    
    safeAtob(str) {
        try {
            return decodeURIComponent(escape(atob(str)));
        } catch(e) {
            return atob(str);
        }
    },

    sanitizeTitle(title) {
        return title.toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .substring(0, 100);
    },

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    },

    escapeAttr(text) {
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    },

    validateTitle(title) {
        if (!title || title.trim().length === 0) return 'Title is required';
        if (title.length > 100) return 'Title must be less than 100 characters';
        const sanitized = this.sanitizeTitle(title);
        if (!sanitized) return 'Title must contain at least one letter or number';
        if (sanitized.includes('..') || sanitized.includes('/') || sanitized.includes('\\')) {
            return 'Invalid title characters';
        }
        const reserved = ['con', 'prn', 'aux', 'nul'];
        if (reserved.includes(sanitized.toLowerCase())) return 'Invalid title';
        return null;
    },

    validateCode(code) {
        if (!code || code.trim().length === 0) return 'Code is required';
        if (code.length > 100000) return 'Code is too large (max 100KB)';
        return null;
    },

    isExpired(data) {
        if (!data || !data.expiration) return false;
        const exp = new Date(data.expiration);
        if (isNaN(exp.getTime())) return false;
        return exp.getTime() <= Date.now();
    },

    toDateTimeLocal(isoString) {
        const date = new Date(isoString);
        if (isNaN(date.getTime())) return '';
        const offset = date.getTimezoneOffset() * 60000;
        return new Date(date.getTime() - offset).toISOString().slice(0, 16);
    },
    
    formatDisplayTime(isoString, timezone) {
        const date = new Date(isoString);
        if (isNaN(date.getTime())) return 'Invalid date';
        try {
            return date.toLocaleString('en-US', {
                timeZone: timezone || undefined,
                weekday: 'short',
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                timeZoneName: 'short'
            });
        } catch(e) {
            return date.toLocaleString();
        }
    }
};

const app = {
    db: null,
    dbSha: null,
    token: null,
    currentUser: null,
    currentFilter: 'all',
    actionInProgress: false,
    currentEditingId: null,
    originalTitle: null,
    originalScriptId: null,
    currentBotId: null,
    isLoading: false,
    searchQuery: '',
    sortMode: 'created',
    pendingEditorCode: null,
    suggestionIndex: -1,
    suggestionItems: null,
    fuse: null,
    fuseItems: null,
    scheduledTimers: {},
    dbFromCache: false,
    cachedRaw: null,
    cleanSnapshot: null,
    loadFailurePlaceholder: null,
    draftTimer: null,
    
    async init() {
        try {
            const savedSort = localStorage.getItem('script_sort');
            if (savedSort) this.sortMode = savedSort;
        } catch(e) {}
        this.renderFromCache();
        const sessionValid = await this.loadSession();
        await this.loadDatabase();
        await this.handleRouting();
        window.addEventListener('hashchange', () => this.handleRouting());
        
        this.debouncedRender = utils.debounce(() => this.renderList(), 120);
        this.debouncedUpdateSuggestions = utils.debounce(() => this.updateSuggestions(), 80);
        this.initEventListeners();
        this.initEditorGuards();
        this.initAdminKeyboard();
        
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                const modal = document.getElementById('login-modal');
                if (modal && modal.style.display === 'flex') this.toggleLoginModal();
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                if (location.hash === '#admin') {
                    const activeTab = document.querySelector('.tab-btn.active');
                    if (!activeTab) return;
                    const activeTabName = activeTab.textContent.toLowerCase();
                    if (activeTabName.includes('add new')) {
                        this.saveScript();
                    } else if (activeTabName.includes('bots') || activeTabName.includes('create bot')) {
                        this.saveBot();
                    }
                }
            }
        });

        this.startSessionRefresh();
        this.startBotScheduler();

        this.refreshIcons();
    },

    initEditorGuards() {
        const editorTab = document.getElementById('admin-tab-editor');
        if (editorTab) {
            editorTab.addEventListener('input', () => this.saveDraftSoon());
            editorTab.addEventListener('change', () => this.saveDraftSoon());
        }
        window.addEventListener('beforeunload', (e) => {
            this.saveDraft();
            if (this.isEditingDirty()) {
                e.preventDefault();
                e.returnValue = '';
            }
        });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) this.saveDraft();
        });
    },

    initAdminKeyboard() {
        ['admin-list', 'bots-list'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('keydown', (e) => {
                if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('admin-item')) {
                    e.preventDefault();
                    e.target.click();
                }
            });
        });
    },

    editorSnapshot() {
        const value = (id) => {
            const el = document.getElementById(id);
            return el ? el.value : '';
        };
        return JSON.stringify([value('edit-title'), value('edit-visibility'), value('edit-desc'), value('edit-expiration'), this.getEditorCode()]);
    },

    markEditorClean() {
        this.cleanSnapshot = this.editorSnapshot();
    },

    isEditorVisible() {
        const tab = document.getElementById('admin-tab-editor');
        const view = document.getElementById('view-admin');
        return !!tab && tab.style.display === 'block' && !!view && view.style.display !== 'none';
    },

    isEditingDirty() {
        return !!this.currentEditingId && this.isEditorVisible() && this.cleanSnapshot !== null && this.editorSnapshot() !== this.cleanSnapshot;
    },

    saveDraftSoon() {
        if (this.currentEditingId || !this.currentUser) return;
        clearTimeout(this.draftTimer);
        this.draftTimer = setTimeout(() => this.saveDraft(), 700);
    },

    saveDraft() {
        if (this.currentEditingId || !this.currentUser || !this.isEditorVisible()) return;
        const snapshot = this.editorSnapshot();
        try {
            if (snapshot === JSON.stringify(['', 'PUBLIC', '', '', ''])) {
                localStorage.removeItem('draft_new_script');
            } else {
                localStorage.setItem('draft_new_script', snapshot);
            }
        } catch(e) {}
    },

    clearDraft() {
        clearTimeout(this.draftTimer);
        try { localStorage.removeItem('draft_new_script'); } catch(e) {}
    },

    restoreDraft() {
        let raw = null;
        try { raw = localStorage.getItem('draft_new_script'); } catch(e) {}
        if (!raw) return false;
        let draft;
        try { draft = JSON.parse(raw); } catch(e) { return false; }
        if (!Array.isArray(draft) || draft.length !== 5) return false;
        const set = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.value = value;
        };
        set('edit-title', String(draft[0] || ''));
        if (['PUBLIC', 'PRIVATE', 'UNLISTED'].includes(draft[1])) set('edit-visibility', draft[1]);
        set('edit-desc', String(draft[2] || ''));
        set('edit-expiration', String(draft[3] || ''));
        this.setEditorCode(String(draft[4] || ''));
        this.showToast('Restored your unsaved draft', 'info');
        return true;
    },

    async confirmAction(title, text, confirmText = 'Confirm') {
        if (typeof Swal !== 'undefined') {
            const result = await Swal.fire({
                title,
                text,
                showCancelButton: true,
                confirmButtonText: confirmText,
                cancelButtonText: 'Cancel'
            });
            return result.isConfirmed;
        }
        return confirm(`${title}\n${text}`);
    },

    async describeApiError(res, fallback) {
        let detail = '';
        try {
            const data = await res.clone().json();
            detail = data && data.message ? String(data.message) : '';
        } catch(e) {}
        if (res.status === 409) return 'The database changed on GitHub since you loaded it. Reload the page and try again.';
        if (res.status === 401) return 'Your GitHub token is invalid or expired. Log in again.';
        if (res.status === 403) return /rate limit/i.test(detail) ? 'GitHub rate limit reached. Try again in a minute.' : 'GitHub refused the request. Check that your token can write to this repo.';
        if (res.status === 404) return `${fallback} (not found, check the repo and token access)`;
        if (res.status === 422) return `${fallback} (GitHub rejected the data${detail ? ': ' + detail : ''})`;
        return `${fallback} (${res.status}${detail ? ': ' + detail : ''})`;
    },

    async fetchRemoteDatabase() {
        try {
            const url = `https://api.github.com/repos/${CONFIG.user}/${CONFIG.repo}/contents/database.json?t=${CONFIG.cacheBuster()}`;
            const res = await fetch(url, { headers: { 'Authorization': `token ${this.token}` } });
            if (!res.ok) return null;
            const file = await res.json();
            const db = JSON.parse(utils.safeAtob(file.content));
            if (!db.scripts) db.scripts = {};
            if (!db.bots) db.bots = {};
            return { db, sha: file.sha };
        } catch(e) {
            return null;
        }
    },

    findTitleConflict(title, newId, ignoreKey) {
        const scripts = (this.db && this.db.scripts) || {};
        for (const key of Object.keys(scripts)) {
            if (key === ignoreKey) continue;
            if (key === title || utils.sanitizeTitle(key) === newId) return key;
        }
        return null;
    },

    readDbCache() {
        try { return localStorage.getItem('db_cache_v1'); } catch(e) { return null; }
    },

    writeDbCache(content) {
        try { localStorage.setItem('db_cache_v1', content); } catch(e) {}
    },

    renderFromCache() {
        if (this.db) return;
        const raw = this.readDbCache();
        if (!raw) return;
        try {
            const db = JSON.parse(raw);
            if (!db || typeof db.scripts !== 'object' || db.scripts === null) return;
            if (!db.bots) db.bots = {};
            this.db = db;
            this.dbFromCache = true;
            this.cachedRaw = raw;
            this.buildSearchIndex();
            this.renderList();
        } catch(e) {
            this.db = null;
            this.dbFromCache = false;
        }
    },

    fuseSearch(q) {
        if (!this.fuse) return null;
        if (this._fuseQuery === q && this._fuseResult) return this._fuseResult;
        const result = this.fuse.search(q);
        this._fuseQuery = q;
        this._fuseResult = result;
        return result;
    },

    startSessionRefresh() {
        setInterval(() => {
            if (this.token && this.currentUser) {
                const expiry = localStorage.getItem('gh_token_expiry');
                if (expiry && Date.now() >= parseInt(expiry)) {
                    this.logout(true);
                }
            }
        }, 60000);
    },
    
    startBotScheduler() {
        setTimeout(() => this.checkScheduledBots(), 1000);
        setInterval(() => this.checkScheduledBots(), 30000);
    },
    
    initEventListeners() {
        const searchInput = document.getElementById('search');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                this.searchQuery = e.target.value;
                this.debouncedRender();
                this.debouncedUpdateSuggestions();
            });
            searchInput.addEventListener('focus', () => this.updateSuggestions());
            searchInput.addEventListener('keydown', (e) => this.handleSearchKeys(e));
            searchInput.addEventListener('blur', () => {
                setTimeout(() => this.hideSuggestions(), 150);
            });
        }
    },

    updateSuggestions() {
        const box = document.getElementById('search-suggestions');
        const input = document.getElementById('search');
        if (!box || !input || !this.db) return;
        const q = this.searchQuery.trim().toLowerCase();
        if (!q || document.activeElement !== input) {
            this.hideSuggestions();
            return;
        }
        
        const scripts = Object.entries(this.db.scripts || {})
            .map(([title, data]) => ({ title, ...data }))
            .filter(s => {
                if (utils.isExpired(s)) return false;
                if (s.visibility === 'PRIVATE' && !this.currentUser) return false;
                if (s.visibility === 'UNLISTED' && !this.currentUser) return false;
                return true;
            });
        
        let matches;
        if (this.fuse) {
            matches = this.fuseSearch(q).map(r => r.item).slice(0, 8);
        } else {
            matches = scripts
                .filter(s => s.title.toLowerCase().includes(q))
                .slice(0, 8);
        }
        
        if (matches.length === 0) {
            this.hideSuggestions();
            return;
        }
        
        box.innerHTML = '';
        this.suggestionIndex = -1;
        this.suggestionItems = [];
        
        const showAll = document.createElement('div');
        showAll.className = 'suggestion-item suggestion-showall';
        showAll.textContent = `Search all for "${this.searchQuery.trim()}"`;
        showAll.setAttribute('data-title', '');
        showAll.onmousedown = (e) => { e.preventDefault(); this.applySearchSuggestion(null); };
        box.appendChild(showAll);
        this.suggestionItems.push(showAll);
        
        matches.forEach(s => {
            const item = document.createElement('div');
            item.className = 'suggestion-item';
            const idx = s.title.toLowerCase().indexOf(q);
            const before = utils.escapeHtml(idx >= 0 ? s.title.slice(0, idx) : s.title);
            const match = idx >= 0 ? utils.escapeHtml(s.title.slice(idx, idx + q.length)) : '';
            const after = idx >= 0 ? utils.escapeHtml(s.title.slice(idx + q.length)) : '';
            item.innerHTML = `<span class="suggestion-title">${before}<b>${match}</b>${after}</span>` +
                (s.visibility !== 'PUBLIC' ? `<span class="vis-dot vis-dot-inline vis-${s.visibility.toLowerCase()}" title="${s.visibility}"></span>` : '');
            item.setAttribute('data-title', utils.escapeAttr(s.title));
            item.onmousedown = (e) => { e.preventDefault(); this.applySearchSuggestion(s.title); };
            box.appendChild(item);
            this.suggestionItems.push(item);
        });
        
        box.style.display = 'block';
    },

    applySearchSuggestion(title) {
        const input = document.getElementById('search');
        if (input && title) {
            input.value = title;
            this.searchQuery = title;
        }
        this.hideSuggestions();
        this.renderList();
    },

    hideSuggestions() {
        const box = document.getElementById('search-suggestions');
        if (box) {
            box.style.display = 'none';
            box.innerHTML = '';
        }
        this.suggestionIndex = -1;
        this.suggestionItems = null;
    },

    highlightSuggestion() {
        if (!this.suggestionItems) return;
        this.suggestionItems.forEach((item, i) => {
            item.classList.toggle('active', i === this.suggestionIndex);
        });
    },

    handleSearchKeys(e) {
        const box = document.getElementById('search-suggestions');
        if (!box || box.style.display === 'none' || !this.suggestionItems || this.suggestionItems.length === 0) return;
        const count = this.suggestionItems.length;
        
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            this.suggestionIndex = (this.suggestionIndex + 1) % count;
            this.highlightSuggestion();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            this.suggestionIndex = (this.suggestionIndex - 1 + count) % count;
            this.highlightSuggestion();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const el = this.suggestionItems[this.suggestionIndex];
            this.applySearchSuggestion(el ? el.getAttribute('data-title') : null);
        } else if (e.key === 'Escape') {
            this.hideSuggestions();
            e.target.blur();
        }
    },
    
    initEditor() {
        if (window.codeEditor) return;
        const textarea = document.getElementById('edit-code');
        if (textarea && typeof CodeEditor !== 'undefined') {
            window.codeEditor = new CodeEditor(textarea, { maxLength: 100000 });
        }
        if (this.pendingEditorCode != null) {
            this.setEditorCode(this.pendingEditorCode);
            this.pendingEditorCode = null;
        }
    },

    setEditorCode(code) {
        if (window.codeEditor) {
            window.codeEditor.setValue(code);
            return;
        }
        const textarea = document.getElementById('edit-code');
        if (textarea) {
            textarea.value = code;
        } else {
            this.pendingEditorCode = code;
        }
    },

    getEditorCode() {
        if (window.codeEditor) return window.codeEditor.getValue();
        const textarea = document.getElementById('edit-code');
        return textarea ? textarea.value : '';
    },

    async loadScriptContent(s) {
        const path = `scripts/${utils.sanitizeTitle(s.title)}/raw/${s.filename}`;
        const url = `https://api.github.com/repos/${CONFIG.user}/${CONFIG.repo}/contents/${path}`;
        let status = null;
        
        const attempt = async (useAuth) => {
            const headers = {};
            if (useAuth && this.token) headers['Authorization'] = `token ${this.token}`;
            const res = await fetch(url, { headers });
            status = res.status;
            if (!res.ok) return { ok: false };
            const file = await res.json();
            return { ok: true, code: utils.safeAtob(file.content) };
        };
        
        try {
            const r = await attempt(true);
            if (r.ok) return r;
        } catch (err) {}
        try {
            const r = await attempt(false);
            if (r.ok) return r;
        } catch (err) {}
        
        return { ok: false, status };
    },

    describeLoadError(status, s) {
        if (status === 404) return `-- File not found (${s.filename ? s.filename : s.title})`;
        if (status === 401) return '-- Invalid auth token — please log in again';
        if (status === 403 || status === 429) return '-- GitHub rate limit reached — try again in a minute';
        return '-- Could not fetch script content from GitHub';
    },

    async loadSession() {
        try {
            const storedToken = localStorage.getItem('gh_token');
            const storedUser = localStorage.getItem('gh_user');
            const tokenExpiry = localStorage.getItem('gh_token_expiry');
            
            if (storedToken && storedUser && tokenExpiry) {
                const now = Date.now();
                if (now < parseInt(tokenExpiry)) {
                    this.token = storedToken;
                    this.currentUser = JSON.parse(storedUser);
                    
                    if (this.currentUser.login.toLowerCase() !== CONFIG.user.toLowerCase()) {
                        this.logout(true);
                        return false;
                    }
                    
                    const authValid = await this.validateAdminAccess();
                    if (!authValid) return false;
                    
                    this.updateUIForLoggedInUser();
                    return true;
                } else {
                    this.logout(true);
                }
            }
        } catch(e) {
            console.error('Session load error:', e);
        }
        return false;
    },

    updateUIForLoggedInUser() {
        document.getElementById('auth-section').style.display = 'none';
        document.getElementById('user-section').style.display = 'flex';
        const privateFilter = document.getElementById('private-filter');
        const unlistedFilter = document.getElementById('unlisted-filter');
        if (privateFilter) privateFilter.style.display = 'flex';
        if (unlistedFilter) unlistedFilter.style.display = 'flex';
        this.positionSortSelect();
    },

    saveSession() {
        if (this.token && this.currentUser) {
            try {
                const expiry = Date.now() + (30 * 24 * 60 * 60 * 1000);
                localStorage.setItem('gh_token', this.token);
                localStorage.setItem('gh_user', JSON.stringify(this.currentUser));
                localStorage.setItem('gh_token_expiry', expiry.toString());
            } catch(e) {
                console.error('Session save error:', e);
                this.showToast('Failed to save session', 'error');
            }
        }
    },

    toggleLoginModal() {
        const modal = document.getElementById('login-modal');
        const opening = modal.style.display !== 'flex';
        modal.style.display = opening ? 'flex' : 'none';
        document.getElementById('login-error').style.display = 'none';
        if (opening) {
            const panel = modal.querySelector('.modal');
            if (panel) {
                this.animate(panel, { opacity: [0, 1], scale: [0.96, 1] }, { duration: 0.22, easing: 'ease-out' });
            }
            document.getElementById('auth-token').focus();
        }
    },

    async login() {
        if (this.actionInProgress) return;
        this.actionInProgress = true;
        
        try {
            const token = document.getElementById('auth-token').value.trim();
            if (!token) {
                this.showLoginError('Token is required');
                return;
            }
            
            this.token = token;
            const success = await this.verifyToken(false);
            if (success) {
                this.saveSession();
                this.toggleLoginModal();
                document.getElementById('auth-token').value = '';
                await this.loadDatabase();
                this.showToast('Logged in successfully!', 'success');
            }
        } finally {
            this.actionInProgress = false;
        }
    },

    showLoginError(message) {
        const err = document.getElementById('login-error');
        err.textContent = message;
        err.style.display = 'block';
        this.actionInProgress = false;
    },
    
    showToast(message, type = 'success') {
        if (typeof Toastify !== 'undefined') {
            Toastify({
                text: message,
                duration: 3000,
                gravity: "top",
                position: "right",
                className: 'toast-' + type,
                stopOnFocus: true
            }).showToast();
        } else {
            alert(message);
        }
    },

    async logout(silent = false) {
        if (!silent && !(await this.confirmAction('Log out?', 'You will need your token to log back in.', 'Log out'))) {
            return;
        }
        
        try {
            localStorage.removeItem('gh_token');
            localStorage.removeItem('gh_user');
            localStorage.removeItem('gh_token_expiry');
        } catch(e) {}
        
        this.token = null;
        this.currentUser = null;
        this.db = null;
        this.dbSha = null;
        this.fuse = null;
        this.fuseItems = null;
        
        Object.values(this.scheduledTimers).forEach(timer => clearTimeout(timer));
        this.scheduledTimers = {};
        
        document.getElementById('auth-section').style.display = 'block';
        document.getElementById('user-section').style.display = 'none';
        const privateFilter = document.getElementById('private-filter');
        const unlistedFilter = document.getElementById('unlisted-filter');
        if (privateFilter) privateFilter.style.display = 'none';
        if (unlistedFilter) unlistedFilter.style.display = 'none';
        this.positionSortSelect();
        
        location.href = '#';
        
        if (!silent) {
            this.showToast('Logged out successfully', 'success');
            setTimeout(() => location.reload(), 1000);
        }
    },

    async verifyToken(silent) {
        try {
            const res = await fetch('https://api.github.com/user', {
                headers: { 'Authorization': `token ${this.token}` }
            });
            
            if (!res.ok) throw new Error('Invalid token');
            
            const user = await res.json();
            if (user.login.toLowerCase() !== CONFIG.user.toLowerCase()) {
                throw new Error(`Token belongs to ${user.login}, not ${CONFIG.user}.`);
            }
            
            this.currentUser = user;
            this.updateUIForLoggedInUser();
            return true;
        } catch (e) {
            if (!silent) this.showLoginError(e.message);
            this.token = null;
            try {
                localStorage.removeItem('gh_token');
                localStorage.removeItem('gh_user');
                localStorage.removeItem('gh_token_expiry');
            } catch(err) {}
            return false;
        }
    },

    async loadDatabase() {
        try {
            this.isLoading = true;
            const list = document.getElementById('admin-list');
            if (this.currentUser && list) {
                list.innerHTML = `<div style="text-align:center;padding:20px"><div class="spinner"></div><p>Loading...</p></div>`;
            }
            
            let content;
            if (this.token) {
                const url = `https://api.github.com/repos/${CONFIG.user}/${CONFIG.repo}/contents/database.json?t=${CONFIG.cacheBuster()}`;
                const res = await fetch(url, { headers: { 'Authorization': `token ${this.token}` } });
                
                if (res.status === 404) {
                    this.db = { scripts: {}, bots: {} };
                    this.dbSha = null;
                    this.buildSearchIndex();
                    this.renderList();
                    if (list) list.innerHTML = `<div class="empty-admin-state"><p>No scripts yet</p></div>`;
                    return;
                }
                
                if (!res.ok) throw new Error(`Failed to load database: ${res.status}`);
                
                const file = await res.json();
                this.dbSha = file.sha;
                content = utils.safeAtob(file.content);
            } else {
                const res = await fetch(`database.json?t=${CONFIG.cacheBuster()}`, { cache: 'no-store' });
                if (!res.ok) throw new Error(`Failed to load database: ${res.status}`);
                this.dbSha = null;
                content = await res.text();
            }
            
            try {
                this.db = JSON.parse(content);
                if (!this.db.scripts) this.db.scripts = {};
                if (!this.db.bots) this.db.bots = {};
                const unchanged = this.dbFromCache && this.cachedRaw === content && !this.currentUser;
                this.dbFromCache = false;
                this.cachedRaw = content;
                this.writeDbCache(content);

                Object.keys(this.scheduledTimers).forEach(id => clearTimeout(this.scheduledTimers[id]));
                this.scheduledTimers = {};

                Object.entries(this.db.bots).forEach(([botId, bot]) => {
                    if (bot.scheduled && bot.scheduledTime && !bot.sent && !bot.cancelled) {
                        this.scheduleBotTimer(botId, bot);
                    }
                });
                
                if (unchanged) {
                    this.buildSearchIndex();
                    return;
                }
                
            } catch(parseError) {
                console.error('Database parse error:', parseError);
                this.db = { scripts: {}, bots: {} };
                this.dbFromCache = false;
            }
            
            this.buildSearchIndex();
            this.renderList();
            this.renderAdminList();
            
        } catch (e) {
            console.error("DB Error", e);
            const list = document.getElementById('admin-list');
            if (list) {
                list.innerHTML = `<div class="empty-admin-state">
                    <p style="color:var(--color-danger)">Error: ${utils.escapeHtml(e.message)}</p>
                    <button class="btn btn-sm" onclick="app.loadDatabase()" style="margin-top:10px">Retry</button>
                </div>`;
            }
            this.showToast(`Error: ${e.message}`, 'error');
        } finally {
            this.isLoading = false;
        }
    },

    scheduleBotTimer(botId, bot) {
        if (this.scheduledTimers[botId]) {
            clearTimeout(this.scheduledTimers[botId]);
            delete this.scheduledTimers[botId];
        }

        if (bot.sent || bot.cancelled || bot.isProcessing || !bot.scheduled) return;

        const scheduledDate = new Date(bot.scheduledTime);
        const delay = scheduledDate.getTime() - Date.now();

        if (isNaN(delay)) return;

        if (delay <= 0) {
            if (delay > -300000) this.triggerScheduledBot(botId);
            return;
        }

        const MAX_BROWSER_DELAY = 2147483647;
        if (delay > MAX_BROWSER_DELAY) return;

        this.scheduledTimers[botId] = setTimeout(() => {
            this.triggerScheduledBot(botId);
            delete this.scheduledTimers[botId];
        }, delay);
    },

    commitDatabase(message) {
        if (this.dbFromCache) return Promise.reject(new Error('Still loading the database, try again in a moment'));
        return fetch(`https://api.github.com/repos/${CONFIG.user}/${CONFIG.repo}/contents/database.json`, {
            method: 'PUT',
            headers: {
                'Authorization': `token ${this.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                message: message,
                content: utils.safeBtoa(JSON.stringify(this.db, null, 2)),
                sha: this.dbSha
            })
        });
    },

    async dispatchBotWorkflow(botId) {
        return fetch(
            `https://api.github.com/repos/${CONFIG.user}/${CONFIG.repo}/actions/workflows/discord-bot.yml/dispatches`,
            {
                method: 'POST',
                headers: {
                    'Authorization': `token ${this.token}`,
                    'Accept': 'application/vnd.github.v3+json',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    ref: CONFIG.branch,
                    inputs: { botId: botId }
                })
            }
        );
    },

    async triggerScheduledBot(botId) {
        try {
            const bot = this.db.bots[botId];
            if (!bot || bot.sent || bot.cancelled || bot.isProcessing) return;

            bot.isProcessing = true;

            const workflowResponse = await this.dispatchBotWorkflow(botId);

            if (workflowResponse.status === 204) {
                bot.status = 'processing';
                bot.lastTriggered = new Date().toISOString();
                bot.isProcessing = false;
                setTimeout(() => this.loadDatabase(), 5000);
            } else {
                const errorText = await workflowResponse.text();
                bot.isProcessing = false;
                bot.lastError = `Workflow trigger failed: ${workflowResponse.status}`;
            }
        } catch (error) {
            if (this.db.bots[botId]) {
                this.db.bots[botId].isProcessing = false;
                this.db.bots[botId].lastError = error.message;
            }
        }
    },

    checkScheduledBots() {
        if (!this.currentUser || !this.db) return;
        const now = Date.now();
        Object.entries(this.db.bots || {}).forEach(([botId, bot]) => {
            if (bot.scheduled && bot.scheduledTime && !bot.sent && !bot.cancelled && !bot.isProcessing) {
                const scheduledTime = new Date(bot.scheduledTime).getTime();
                const timeDiff = scheduledTime - now;
                if (timeDiff > 0 && timeDiff <= 300000) {
                    if (!this.scheduledTimers[botId]) this.scheduleBotTimer(botId, bot);
                } else if (timeDiff <= 0 && timeDiff > -300000 && !this.scheduledTimers[botId]) {
                    this.triggerScheduledBot(botId);
                }
            }
        });
    },

    async sendBotNow(botId) {
        if (!this.currentUser || !this.db || !this.db.bots[botId]) return false;
        const bot = this.db.bots[botId];
        if (bot.isProcessing || bot.sent) return false;

        bot.isProcessing = true;

        try {
            const workflowResponse = await this.dispatchBotWorkflow(botId);

            if (workflowResponse.status === 204) {
                bot.status = 'processing';
                bot.isProcessing = false;
                
                const dbRes = await this.commitDatabase(`Trigger bot: ${bot.title}`);

                if (dbRes.ok) {
                    const newDbData = await dbRes.json();
                    this.dbSha = newDbData.content.sha;
                    this.showToast('Triggered! Checking GitHub...', 'success');
                    return true;
                }
            } else {
                throw new Error(`GitHub Error: ${workflowResponse.status}`);
            }
            return false;
        } catch (error) {
            bot.isProcessing = false;
            this.showToast(`Error: ${error.message}`, 'error');
            return false;
        }
    },

    async saveBot() {
        if (!this.requireLogin()) return;
        const titleInput = document.getElementById('bot-title');
        const messageInput = document.getElementById('bot-message');
        const scheduleInput = document.getElementById('bot-schedule');
        const scheduleTimeInput = document.getElementById('bot-schedule-time');
        const timezoneInput = document.getElementById('bot-timezone');
        const saveBtn = document.querySelector('.bot-actions .btn:last-child');
        
        if (!titleInput || !messageInput || !saveBtn) return;
        
        const title = titleInput.value.trim();
        const message = messageInput.value.trim();
        const schedule = scheduleInput ? scheduleInput.checked : false;
        const scheduleTime = scheduleTimeInput ? scheduleTimeInput.value : '';
        const timezone = timezoneInput ? timezoneInput.value : Intl.DateTimeFormat().resolvedOptions().timeZone;
        
        if (!title || !message) {
            this.showToast('Title and message are required', 'error');
            return;
        }
        
        if (schedule && !scheduleTime) {
            this.showToast('Please pick a scheduled time', 'error');
            return;
        }
        
        if (this.actionInProgress) return;
        this.actionInProgress = true;
        saveBtn.disabled = true;
        
        try {
            const botId = this.currentBotId || `bot_${Date.now()}`;
            const now = new Date().toISOString();
            let scheduledTimeUTC = null;

            if (schedule && scheduleTime) {
                const localDate = new Date(scheduleTime);
                if (localDate < new Date()) {
                    this.showToast('Time cannot be in the past', 'error');
                    this.actionInProgress = false;
                    saveBtn.disabled = false;
                    return;
                }
                scheduledTimeUTC = localDate.toISOString();
            }

            const botData = {
                id: botId,
                title: title,
                message: message,
                scheduled: schedule,
                scheduledTime: scheduledTimeUTC,
                timezone: timezone,
                created: now,
                sent: false,
                status: schedule ? 'scheduled' : 'pending',
                sentTime: null,
                cancelled: false,
                isProcessing: false
            };

            this.db.bots[botId] = botData;

            const dbRes = await this.commitDatabase(`Update bot: ${title}`);

            if (!dbRes.ok) throw new Error('Database update failed');

            const newDbData = await dbRes.json();
            this.dbSha = newDbData.content.sha;

            if (schedule) {
                this.showToast(`Scheduled successfully`, 'success');
                await this.loadDatabase();
            } else {
                await this.sendBotNow(botId);
            }

        } catch(e) {
            this.showToast(`Error: ${e.message}`, 'error');
        } finally {
            saveBtn.disabled = false;
            this.actionInProgress = false;
        }
    },

    renderList() {
        const list = document.getElementById('script-list');
        if (!list || !this.db) return;
        
        const scripts = Object.entries(this.db.scripts || {}).map(([title, data]) => ({ title, ...data }));
        const filtered = this.filterLogic(scripts);
        const sorted = this.sortLogic(filtered);
        
        const sortSelect = document.getElementById('sort-select');
        if (sortSelect) sortSelect.value = this.sortMode;
        
        if (sorted.length === 0) {
            list.innerHTML = `<div class="empty-state">
                <h2>No scripts found</h2>
                <p>Try adjusting your search or filter</p>
            </div>`;
            return;
        }
        
        const fmt = this.cardDateFormat || (this.cardDateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));
        list.innerHTML = sorted.map(s => {
            const scriptId = utils.sanitizeTitle(s.title);
            const dateValue = s.updated && s.updated !== s.created ? s.updated : s.created;
            const date = fmt.format(new Date(dateValue));
            const vis = (s.visibility || 'PUBLIC').toLowerCase();
            const dot = vis !== 'public' ? `<span class="vis-dot vis-${vis}" title="${utils.escapeAttr(vis.charAt(0).toUpperCase() + vis.slice(1))}"></span>` : '';
            const desc = s.description ? `<p class="card-description">${utils.escapeHtml(s.description.substring(0, 120))}${s.description.length > 120 ? '...' : ''}</p>` : '';
            return `<a class="script-card" href="scripts/${scriptId}/">
                ${dot}
                <div class="card-content">
                    <div class="card-header-section">
                        <h3 class="script-title">${utils.escapeHtml(s.title)}</h3>
                    </div>
                    ${desc}
                </div>
                <div class="card-meta">${date}</div>
            </a>`;
        }).join('');
        this.animateListIn('#script-list', '.script-card');
    },

    buildSearchIndex() {
        this._fuseQuery = null;
        this._fuseResult = null;
        try {
            if (typeof Fuse !== 'undefined' && this.db) {
                const items = Object.entries(this.db.scripts || {}).map(([title, data]) => ({ title, ...data }));
                this.fuseItems = items;
                this.fuse = new Fuse(items, {
                    keys: [
                        { name: 'title', weight: 0.7 },
                        { name: 'description', weight: 0.3 }
                    ],
                    threshold: 0.4,
                    ignoreLocation: true,
                    minMatchCharLength: 2
                });
            } else {
                this.fuse = null;
                this.fuseItems = null;
            }
        } catch (e) {
            console.error('Fuse init error:', e);
            this.fuse = null;
            this.fuseItems = null;
        }
    },

    searchScripts(query) {
        if (!this.fuse) return null;
        const q = query.trim().toLowerCase();
        if (!q) return null;
        try {
            return new Set(this.fuseSearch(q).map(r => r.item.title));
        } catch (e) {
            return null;
        }
    },

    filterLogic(scripts) {
        const query = this.searchQuery.trim().toLowerCase();
        const fuzzyMatch = this.searchScripts(query);
        return scripts.filter(s => {
            if (utils.isExpired(s)) return false;
            if (fuzzyMatch && !fuzzyMatch.has(s.title)) return false;
            if (query && !fuzzyMatch && !s.title.toLowerCase().includes(query)) return false;
            if (s.visibility === 'PRIVATE' && !this.currentUser) return false;
            if (s.visibility === 'UNLISTED' && !this.currentUser) return false;
            if (this.currentFilter === 'private' && s.visibility !== 'PRIVATE') return false;
            if (this.currentFilter === 'public' && s.visibility !== 'PUBLIC') return false;
            if (this.currentFilter === 'unlisted' && s.visibility !== 'UNLISTED') return false;
            return true;
        });
    },

    positionSortSelect() {
        const select = document.getElementById('sort-select');
        if (!select) return;
        const anchor = this.currentUser
            ? document.getElementById('unlisted-filter')
            : document.querySelector('.sidebar-link[data-filter="public"]');
        if (!anchor) return;
        const parent = anchor.parentNode;
        if (select.previousElementSibling !== anchor) {
            parent.insertBefore(select, anchor.nextSibling);
        }
    },

    reduceMotion() {
        try {
            return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch (e) {
            return false;
        }
    },

    refreshIcons() {
        if (typeof lucide !== 'undefined') {
            try {
                lucide.createIcons();
            } catch (e) {
                console.error('Lucide icons error:', e);
            }
        }
    },

    animate(targets, vars, options) {
        if (typeof Motion === 'undefined' || this.reduceMotion()) return;
        try {
            Motion.animate(targets, vars, options || { duration: 0.3, easing: 'ease-out' });
        } catch (e) {
            console.error('Motion error:', e);
        }
    },

    animateListIn(rootSelector, itemSelector) {
        if (typeof Motion === 'undefined' || typeof Motion.animate !== 'function') return;
        if (this.reduceMotion()) return;
        const list = document.querySelector(rootSelector);
        if (!list) return;
        const items = list.querySelectorAll(itemSelector);
        if (!items.length) return;
        const limit = Math.min(items.length, 12);
        for (let i = 0; i < limit; i++) {
            const el = items[i];
            try {
                Motion.animate(el, { opacity: [0, 1], y: [8, 0] }, {
                    duration: 0.2,
                    easing: 'ease-out',
                    delay: i * 0.02
                });
            } catch (e) {}
        }
    },

    requireLogin() {
        if (this.token && this.currentUser) return true;
        this.toggleLoginModal();
        return false;
    },

    async validateAdminAccess() {
        if (!this.token || !this.currentUser) {
            this.logout(true);
            return false;
        }
        const now = Date.now();
        if (this._authValidUntil && now < this._authValidUntil) return true;
        try {
            const res = await fetch('https://api.github.com/user', {
                headers: { 'Authorization': `token ${this.token}` }
            });
            if (res.ok) {
                const user = await res.json();
                if (user.login && user.login.toLowerCase() === CONFIG.user.toLowerCase()) {
                    this._authValidUntil = now + 60000;
                    return true;
                }
                this.logout(true);
                return false;
            }
            if (res.status === 401 || res.status === 403) {
                this.logout(true);
                return false;
            }
            return true;
        } catch (e) {
            return true;
        }
    },

    sortLogic(scripts) {
        const mode = this.sortMode || 'created';
        const copy = [...scripts];
        switch (mode) {
            case 'updated':
                return copy.sort((a, b) => new Date(b.updated || b.created || 0) - new Date(a.updated || a.created || 0));
            case 'az':
                return copy.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
            case 'za':
                return copy.sort((a, b) => b.title.localeCompare(a.title, undefined, { sensitivity: 'base' }));
            default:
                return copy.sort((a, b) => new Date(b.created || 0) - new Date(a.created || 0));
        }
    },

    setSort(mode) {
        this.sortMode = mode;
        try { localStorage.setItem('script_sort', mode); } catch(e) {}
        this.renderList();
    },

    filterCategory(cat, e) {
        if (e) {
            e.preventDefault();
            document.querySelectorAll('.sidebar-link').forEach(l => l.classList.remove('active'));
            if (e.currentTarget.classList.contains('sidebar-link')) e.currentTarget.classList.add('active');
        }
        this.currentFilter = cat;
        this.renderList();
    },

    async switchAdminTab(tab, opts = {}) {
        if (!this.requireLogin()) {
            location.hash = '';
            return false;
        }
        if (!opts.force && this.isEditingDirty()) {
            const leave = await this.confirmAction('Discard changes?', 'You have unsaved changes to this script.', 'Discard');
            if (!leave) return false;
            this.markEditorClean();
        }
        const authValid = await this.validateAdminAccess();
        if (!authValid) return false;
        
        this.renderAdminTab(tab);
        if (tab === 'create' && !opts.skipDraft) this.restoreDraft();
        return true;
    },

    renderAdminTab(tab) {
        document.querySelectorAll('.admin-tab').forEach(t => t.style.display = 'none');
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        
        let target = null;
        if (tab === 'list') {
            target = document.getElementById('admin-tab-list');
            this.renderAdminList();
        } else if (tab === 'bots') {
            target = document.getElementById('admin-tab-bots');
            this.renderBotsList();
        } else if (tab === 'create-bot') {
            target = document.getElementById('admin-tab-bot-editor');
            this.resetBotEditor();
        } else {
            target = document.getElementById('admin-tab-editor');
            if (tab === 'create') {
                this.resetEditor();
            }
            this.initEditor();
            if (window.codeEditor) window.codeEditor.refresh();
        }
        
        if (target) {
            target.style.display = 'block';
            this.animate(target, { opacity: [0, 1], y: [6, 0] }, { duration: 0.2, easing: 'ease-out' });
        }
        const btn = document.querySelector(`.tab-btn[data-tab="${tab === 'create-bot' ? 'bots' : tab}"]`);
        if (btn) btn.classList.add('active');
        this.refreshIcons();
    },

    async renderAdminList() {
        if (!this.currentUser || !this.db) return;
        const list = document.getElementById('admin-list');
        const scripts = Object.entries(this.db.scripts || {}).map(([title, data]) => ({ title, ...data }));
        const sorted = scripts.sort((a, b) => new Date(b.updated || b.created || 0) - new Date(a.updated || a.created || 0));
        const botsCount = Object.keys(this.db.bots || {}).length;
        document.getElementById('total-stats').textContent = `${scripts.length} Scripts, ${botsCount} Bots`;
        if (sorted.length === 0) {
            list.innerHTML = `<div class="empty-admin-state"><p>No scripts yet. Click "Add New" to create your first script.</p></div>`;
            return;
        }
        list.innerHTML = sorted.map(s => {
            const updated = s.updated ? new Date(s.updated).toLocaleDateString() : new Date(s.created).toLocaleDateString();
            const expired = utils.isExpired(s);
            const expDate = expired ? `Expired ${new Date(s.expiration).toLocaleDateString()}` : `Updated ${updated}`;
            return `<div class="admin-item" role="button" tabindex="0" data-script-title="${utils.escapeAttr(s.title)}" onclick="app.populateEditor(this.getAttribute('data-script-title'))">
                <div class="admin-item-left">
                    <strong>${utils.escapeHtml(s.title)}</strong>
                    <div class="admin-meta">
                        <span class="badge badge-sm ${expired ? 'badge-expired' : 'badge-' + s.visibility.toLowerCase()}">${expired ? 'Expired' : s.visibility}</span>
                        <span class="text-muted">${expDate}</span>
                    </div>
                </div>
                <div class="admin-item-right">
                    <button class="item-delete" onclick="event.stopPropagation(); app.deleteScriptConfirmation(this.closest('.admin-item').getAttribute('data-script-title'))" title="Delete script" aria-label="Delete script">
                        <i data-lucide="trash-2" width="16" height="16"></i>
                    </button>
                    <i data-lucide="chevron-right" class="item-chevron" width="18" height="18"></i>
                </div>
            </div>`;
        }).join('');
        this.initSwipeToDelete();
        this.refreshIcons();
        this.animateListIn('#admin-list', '.admin-item');
    },

    renderBotsList() {
        if (!this.currentUser || !this.db) return;
        const list = document.getElementById('bots-list');
        const bots = Object.entries(this.db.bots || {}).map(([id, data]) => ({ id, ...data }));
        const sorted = bots.sort((a, b) => new Date(b.created || 0) - new Date(a.created || 0));
        
        if (sorted.length === 0) {
            list.innerHTML = `<div class="empty-admin-state"><p>No bots yet. Click "Create Bot" to add one.</p></div>`;
            return;
        }
        
        list.innerHTML = sorted.map(b => {
            let status = 'Pending', statusClass = 'status-pending', timeInfo = 'Pending';
            if (b.cancelled) { status = 'Cancelled'; statusClass = 'status-cancelled'; } 
            else if (b.sent) { status = 'Sent'; statusClass = 'status-sent'; timeInfo = `Sent: ${new Date(b.sentTime).toLocaleString()}`; } 
            else if (b.scheduled) { status = 'Scheduled'; statusClass = 'status-scheduled'; timeInfo = `Scheduled: ${utils.formatDisplayTime(b.scheduledTime, b.timezone)}`; }
            
            return `<div class="admin-item" role="button" tabindex="0" data-bot-id="${b.id}" onclick="app.populateBotEditor('${b.id}')">
                <div class="admin-item-left">
                    <strong>${utils.escapeHtml(b.title)}</strong>
                    <div class="admin-meta">
                        <span class="bot-status ${statusClass}">${status}</span>
                        <span class="text-muted">${timeInfo}</span>
                    </div>
                </div>
                <div class="admin-item-right">
                    <button class="item-delete" onclick="event.stopPropagation(); app.deleteBotConfirmation(this.closest('.admin-item').getAttribute('data-bot-id'))" title="Cancel bot" aria-label="Cancel bot">
                        <i data-lucide="trash-2" width="16" height="16"></i>
                    </button>
                    <i data-lucide="chevron-right" class="item-chevron" width="18" height="18"></i>
                </div>
            </div>`;
        }).join('');
        this.initSwipeToDelete();
        this.refreshIcons();
        this.animateListIn('#bots-list', '.admin-item');
    },

    initSwipeToDelete() {
        const adminItems = document.querySelectorAll('.admin-item');
        const SWIPE_THRESHOLD = 8;
        const DELETE_THRESHOLD = 100;

        adminItems.forEach(item => {
            let startX = null, isSwiping = false, dragging = false, suppressClick = false;

            item.addEventListener('pointerdown', (e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                if (e.target.closest('.item-delete')) return;
                startX = e.clientX;
                isSwiping = false;
                dragging = true;
                item.style.transition = 'none';
                item.classList.add('swiping');
                try { item.setPointerCapture(e.pointerId); } catch(err) {}
            });

            item.addEventListener('pointermove', (e) => {
                if (!dragging || startX === null) return;
                const diff = e.clientX - startX;
                if (Math.abs(diff) > SWIPE_THRESHOLD) {
                    isSwiping = true;
                    if (diff > 0) {
                        item.style.transform = `translateX(${Math.min(diff, 100)}px)`;
                        item.style.backgroundColor = 'rgba(239, 68, 68, 0.1)';
                    }
                }
            });

            item.addEventListener('pointerup', (e) => {
                if (!dragging) return;
                dragging = false;
                item.classList.remove('swiping');

                const diff = e.clientX - startX;
                startX = null;

                if (isSwiping) {
                    suppressClick = true;
                    item.style.transition = 'transform 0.3s ease, background-color 0.3s ease, opacity 0.3s ease';
                    if (diff > DELETE_THRESHOLD) {
                        item.style.transform = 'translateX(300px)';
                        item.style.opacity = '0';
                        item.classList.add('swipe-delete');
                        setTimeout(() => {
                            const scriptTitle = item.getAttribute('data-script-title');
                            const botId = item.getAttribute('data-bot-id');
                            if (scriptTitle) this.deleteScriptConfirmation(scriptTitle);
                            else if (botId) this.deleteBotConfirmation(botId);
                        }, 300);
                    } else {
                        item.style.transform = '';
                        item.style.backgroundColor = '';
                    }
                    e.preventDefault();
                } else {
                    item.style.transition = '';
                    item.style.transform = '';
                    item.style.backgroundColor = '';
                }
                isSwiping = false;
            });

            item.addEventListener('pointercancel', () => {
                dragging = false;
                isSwiping = false;
                startX = null;
                item.style.transition = '';
                item.style.transform = '';
                item.style.backgroundColor = '';
                item.classList.remove('swiping');
            });

            item.addEventListener('click', (e) => {
                if (suppressClick) {
                    e.preventDefault();
                    e.stopPropagation();
                    suppressClick = false;
                }
            });
        });
    },

    async deleteScriptConfirmation(scriptTitle) {
        if (!scriptTitle || !this.db.scripts[scriptTitle]) {
            this.showToast('Script not found', 'error');
            await this.loadDatabase();
            return;
        }

        let shouldDelete = false;
        if (typeof Swal !== 'undefined') {
            const result = await Swal.fire({
                title: 'Delete Script',
                text: `Are you sure you want to delete "${scriptTitle}"?`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Delete',
                cancelButtonText: 'Cancel',
                confirmButtonColor: '#ef4444'
            });
            shouldDelete = result.isConfirmed;
        } else {
            shouldDelete = confirm(`Delete "${scriptTitle}"?`);
        }

        if (shouldDelete) await this.deleteScriptLogic(scriptTitle);
        else await this.loadDatabase();
    },

    async deleteBotConfirmation(botId) {
        if (!botId || !this.db.bots[botId]) return;

        const bot = this.db.bots[botId];
        let shouldDelete = false;
        if (typeof Swal !== 'undefined') {
            const result = await Swal.fire({
                title: 'Cancel Bot',
                text: `Are you sure you want to cancel "${bot.title}"?`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Cancel Bot',
                cancelButtonText: 'Keep',
                confirmButtonColor: '#ef4444'
            });
            shouldDelete = result.isConfirmed;
        } else {
            shouldDelete = confirm(`Cancel bot "${bot.title}"?`);
        }

        if (shouldDelete) await this.deleteBotLogic(botId);
        else await this.loadDatabase();
    },

    async deleteScriptLogic(scriptTitle) {
        if (this.actionInProgress) return;
        this.actionInProgress = true;
        
        try {
            const script = this.db.scripts[scriptTitle];
            if (!script) throw new Error('Script not found');
            
            const scriptId = utils.sanitizeTitle(scriptTitle);
            delete this.db.scripts[scriptTitle];
            
            const dbRes = await this.commitDatabase(`Remove ${scriptTitle}`);
            
            if (dbRes.ok) {
                const newDbData = await dbRes.json();
                this.dbSha = newDbData.content.sha;
                await this.deleteScriptFiles(scriptId, script.filename);
                this.showToast('Script deleted', 'success');
                await this.loadDatabase();
                if (this.currentEditingId === scriptTitle) {
                    this.resetEditor();
                    await this.switchAdminTab('list', { force: true });
                }
            } else {
                throw new Error(await this.describeApiError(dbRes, 'Failed to update database'));
            }
            
        } catch(e) {
            console.error('Delete error:', e);
            this.showToast(`Error: ${e.message}`, 'error');
            await this.loadDatabase();
        } finally {
            this.actionInProgress = false;
        }
    },

    async deleteScriptFiles(scriptId, filename) {
        try {
            const filesToDelete = [
                `scripts/${scriptId}/index.html`,
                `scripts/${scriptId}/raw/${filename}`
            ];

            for (const path of filesToDelete) {
                const url = `https://api.github.com/repos/${CONFIG.user}/${CONFIG.repo}/contents/${path}`;
                const res = await fetch(url, { headers: { 'Authorization': `token ${this.token}` } });
                if (res.ok) {
                    const fileData = await res.json();
                    await fetch(url, {
                        method: 'DELETE',
                        headers: { 
                            'Authorization': `token ${this.token}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            message: `Delete script file: ${path}`,
                            sha: fileData.sha,
                            branch: CONFIG.branch
                        })
                    });
                }
            }
        } catch (e) {
            console.error('Error explicitly deleting script files:', e);
        }
    },

    async deleteBotLogic(botId) {
        if (this.actionInProgress) return;
        this.actionInProgress = true;
        
        try {
            if (this.scheduledTimers[botId]) {
                clearTimeout(this.scheduledTimers[botId]);
                delete this.scheduledTimers[botId];
            }
            
            if (this.db.bots[botId]) {
                this.db.bots[botId].cancelled = true;
                this.db.bots[botId].status = 'cancelled';
                
                const dbRes = await this.commitDatabase(`Cancel bot: ${this.db.bots[botId].title}`);
                
                if (dbRes.ok) {
                    const newDbData = await dbRes.json();
                    this.dbSha = newDbData.content.sha;
                    this.showToast('Bot cancelled', 'success');
                    await this.loadDatabase();
                } else throw new Error('Failed to update database');
            }
        } catch(e) {
            this.showToast(`Error: ${e.message}`, 'error');
            await this.loadDatabase();
        } finally {
            this.actionInProgress = false;
        }
    },

    resetEditor() {
        document.getElementById('editor-heading').textContent = 'Create New Script';
        document.getElementById('edit-title').value = '';
        document.getElementById('edit-visibility').value = 'PUBLIC';
        
        const editDesc = document.getElementById('edit-desc');
        if (editDesc) editDesc.value = '';
        
        const editExpiration = document.getElementById('edit-expiration');
        if (editExpiration) editExpiration.value = '';
        
        this.loadFailurePlaceholder = null;
        this.setEditorCode('');
        
        const saveBtn = document.querySelector('.editor-actions .btn:last-child');
        if (saveBtn) saveBtn.textContent = 'Publish';
        
        const deleteBtn = document.querySelector('.btn-delete');
        if (deleteBtn) deleteBtn.remove();
        
        const viewBtn = document.querySelector('.btn-view-script');
        if (viewBtn) viewBtn.remove();
        
        this.currentEditingId = null;
        this.originalTitle = null;
        this.originalScriptId = null;
        this.pendingEditorCode = null;
        this.markEditorClean();
    },

    resetBotEditor() {
        document.getElementById('bot-editor-heading').textContent = 'Create New Bot';
        document.getElementById('bot-title').value = '';
        document.getElementById('bot-message').value = '';
        document.getElementById('bot-schedule').checked = false;
        document.getElementById('bot-schedule-time').value = '';
        document.getElementById('bot-timezone').value = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const saveBtn = document.querySelector('.bot-actions .btn:last-child');
        if (saveBtn) saveBtn.textContent = 'Send Bot';
        this.currentBotId = null;
        this.toggleScheduleFields();
    },

    toggleScheduleFields() {
        const scheduleCheckbox = document.getElementById('bot-schedule');
        const scheduleFields = document.getElementById('schedule-fields');
        if (scheduleCheckbox && scheduleFields) {
            scheduleFields.style.display = scheduleCheckbox.checked ? 'block' : 'none';
            if (scheduleCheckbox.checked) {
                document.getElementById('bot-schedule-time').min = utils.toDateTimeLocal(new Date().toISOString());
            }
        }
    },

    async populateEditor(title) {
        if (!this.currentUser || !this.db || !this.db.scripts[title]) return;
        const s = this.db.scripts[title];
        
        const switched = await this.switchAdminTab('create', { skipDraft: true });
        if (!switched || !this.currentUser) return;

        this.currentEditingId = title;
        this.originalTitle = title;
        this.originalScriptId = utils.sanitizeTitle(title);
        
        document.getElementById('editor-heading').textContent = `Edit: ${title}`;
        document.getElementById('edit-title').value = s.displayTitle || s.title;
        document.getElementById('edit-visibility').value = s.visibility;
        
        const editDesc = document.getElementById('edit-desc');
        if (editDesc) editDesc.value = s.description || '';
        
        const editExpiration = document.getElementById('edit-expiration');
        if (editExpiration) editExpiration.value = utils.toDateTimeLocal(s.expiration);
        
        const result = await this.loadScriptContent(s);
        if (result.ok) {
            this.loadFailurePlaceholder = null;
            this.setEditorCode(result.code);
        } else {
            const message = this.describeLoadError(result.status, s);
            this.loadFailurePlaceholder = message;
            this.setEditorCode(message);
        }
        this.markEditorClean();
        
        const saveBtn = document.querySelector('.editor-actions .btn:last-child');
        if (saveBtn) saveBtn.textContent = 'Update Script';
        
        const actionButtons = document.querySelector('.action-buttons');
        let deleteBtn = document.querySelector('.btn-delete');
        if (!deleteBtn && actionButtons) {
            deleteBtn = document.createElement('button');
            deleteBtn.className = 'btn btn-delete';
            deleteBtn.innerHTML = `<i data-lucide="trash-2" width="14" height="14"></i> Delete`;
            deleteBtn.onclick = () => this.deleteScriptConfirmation(title);
            actionButtons.appendChild(deleteBtn);
            this.refreshIcons();
        }
    },

    async populateBotEditor(botId) {
        if (!this.currentUser || !this.db || !this.db.bots[botId]) return;
        const bot = this.db.bots[botId];
        
        if (bot.sent) {
            this.showToast('Cannot edit sent posts', 'error');
            this.switchAdminTab('bots');
            return;
        }
        
        const switched = await this.switchAdminTab('create-bot');
        if (!switched || !this.currentUser) return;
        this.currentBotId = botId;
        
        document.getElementById('bot-editor-heading').textContent = `Edit Bot: ${bot.title}`;
        document.getElementById('bot-title').value = bot.title;
        document.getElementById('bot-message').value = bot.message;
        document.getElementById('bot-schedule').checked = bot.scheduled || false;
        
        if (bot.scheduledTime) {
            document.getElementById('bot-schedule-time').value = utils.toDateTimeLocal(bot.scheduledTime);
        }
        
        document.getElementById('bot-timezone').value = bot.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        
        const saveBtn = document.querySelector('.bot-actions .btn:last-child');
        if (saveBtn) saveBtn.textContent = bot.scheduled ? 'Update Schedule' : 'Send Now';
        this.toggleScheduleFields();
    },

    async saveScript() {
        if (!this.token || !this.currentUser || !this.db) {
            this.showToast('Please login first.', 'error');
            return;
        }
        
        if (this.actionInProgress) return;
        this.actionInProgress = true;
        
        const titleInput = document.getElementById('edit-title');
        const visibilityInput = document.getElementById('edit-visibility');
        const descInput = document.getElementById('edit-desc');
        const saveBtn = document.querySelector('.editor-actions .btn:last-child');
        
        if (!titleInput || !visibilityInput || !saveBtn) {
            this.showToast('Form elements not found', 'error');
            this.actionInProgress = false;
            return;
        }
        
        const title = titleInput.value.trim();
        const visibility = visibilityInput.value;
        const code = this.getEditorCode();
        const desc = descInput ? descInput.value.trim() : '';
        const expirationInput = document.getElementById('edit-expiration');
        const expiration = expirationInput && expirationInput.value
            ? new Date(expirationInput.value).toISOString()
            : null;
        const originalBtnText = saveBtn.textContent;
        
        const titleError = utils.validateTitle(title);
        const codeError = utils.validateCode(code);
        
        if (titleError || codeError) {
            this.showToast(titleError || codeError, 'error');
            this.actionInProgress = false;
            return;
        }
        
        const isEditing = !!this.currentEditingId;
        const newScriptId = utils.sanitizeTitle(title);
        const filename = newScriptId + '.txt';
        
        if (isEditing && this.loadFailurePlaceholder && code === this.loadFailurePlaceholder) {
            this.showToast('The original script could not be loaded, so saving is blocked. Reopen the script and try again.', 'error');
            this.actionInProgress = false;
            return;
        }
        
        if (!isEditing || newScriptId !== this.originalScriptId || title !== this.originalTitle) {
            const clash = this.findTitleConflict(title, newScriptId, isEditing ? this.originalTitle : null);
            if (clash) {
                this.showToast(`A script named "${clash}" already exists`, 'error');
                this.actionInProgress = false;
                return;
            }
        }
        
        saveBtn.disabled = true;
        saveBtn.textContent = isEditing ? 'Updating...' : 'Publishing...';
        
        try {
            let originalCreationDate = new Date().toISOString();
            if (isEditing && this.db.scripts[this.originalTitle]) {
                originalCreationDate = this.db.scripts[this.originalTitle].created;
            }
            
            const scriptData = {
                title: title,
                displayTitle: title,
                visibility: visibility,
                description: desc,
                expiration: expiration,
                filename: filename,
                size: code.length,
                created: originalCreationDate,
                updated: new Date().toISOString()
            };
            
            const renamed = isEditing && !!this.originalScriptId && this.originalScriptId !== newScriptId;
            const oldKey = this.originalTitle;
            const oldEntry = isEditing && this.db.scripts[oldKey] ? this.db.scripts[oldKey] : null;
            const oldFilename = (oldEntry && oldEntry.filename) || `${this.originalScriptId}.txt`;
            const oldScriptId = this.originalScriptId;
            
            await this.createScriptFiles(newScriptId, filename, code, isEditing, this.originalScriptId, title);
            
            const applyChange = () => {
                if (isEditing && oldKey && oldKey !== title) {
                    delete this.db.scripts[oldKey];
                }
                this.db.scripts[title] = scriptData;
            };
            applyChange();
            
            const message = `${isEditing ? 'Update' : 'Add'} ${title}`;
            let dbRes = await this.commitDatabase(message);
            
            if (dbRes.status === 409 || dbRes.status === 422) {
                const remote = await this.fetchRemoteDatabase();
                if (remote) {
                    this.db = remote.db;
                    this.dbSha = remote.sha;
                    applyChange();
                    dbRes = await this.commitDatabase(message);
                }
            }
            
            if (!dbRes.ok) {
                if (!isEditing || renamed) {
                    await this.deleteScriptFiles(newScriptId, filename);
                }
                throw new Error(await this.describeApiError(dbRes, 'Failed to update database'));
            }
            
            const newDbData = await dbRes.json();
            this.dbSha = newDbData.content.sha;
            
            if (renamed) {
                await this.deleteScriptFiles(oldScriptId, oldFilename);
            }
            
            this.showToast(`${isEditing ? 'Updated' : 'Published'} successfully!`, 'success');
            
            this.currentEditingId = title;
            this.originalTitle = title;
            this.originalScriptId = newScriptId;
            this.loadFailurePlaceholder = null;
            this.markEditorClean();
            if (!isEditing) this.clearDraft();
            
            document.getElementById('editor-heading').textContent = `Edit: ${title}`;
            saveBtn.textContent = 'Update Script';
            await this.loadDatabase();
            
        } catch(e) {
            this.showToast(`Error: ${e.message}`, 'error');
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = originalBtnText;
            this.actionInProgress = false;
        }
    },

    async createScriptFiles(scriptId, filename, code, isEditing, oldScriptId = null, displayTitle = null) {
        const scriptDir = `scripts/${scriptId}`;
        const rawDir = `${scriptDir}/raw`;
        const indexPath = `${scriptDir}/index.html`;
        const rawFilePath = `${rawDir}/${filename}`;
        
        const now = new Date();
        const formattedDate = now.toLocaleDateString('en-US', {
            month: '2-digit', day: '2-digit', year: 'numeric'
        });
        
        const escapedTitle = utils.escapeHtml(displayTitle || scriptId);
        
        const scriptViewerHTML = `<!DOCTYPE html>
<html lang="en">
<head>
    <script>
        if (window.location.pathname.endsWith('index.html')) {
            window.location.replace(window.location.pathname.replace(/index\.html$/, '') + window.location.search + window.location.hash);
        }
    </script>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapedTitle} - Leaf's Scripts</title>
    <link rel="icon" type="image/png" href="../../assets/favicon.png">
    <link rel="stylesheet" href="../../style.css">
    <link href="https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/themes/prism-tomorrow.min.css" rel="stylesheet" />
    <link href="https://fonts.googleapis.com/css2?family=Fredoka:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body>
    <nav class="navbar">
        <div class="nav-content">
            <div class="nav-left">
                <a href="../../" class="brand" style="text-decoration: none; color: inherit;">
                    <img src="../../assets/pfp.png" class="nav-icon" alt="Icon">
                    <span class="nav-title">Leaf's Scripts</span>
                </a>
            </div>
            <div class="nav-right">
                <a href="../../" class="btn btn-secondary btn-sm">Back</a>
            </div>
        </div>
    </nav>
    
    <div class="container">
        <div class="script-header-lg">
            <div>
                <h1>${escapedTitle}</h1>
                <div class="meta-row">
                    <span class="meta-badge">
                        <i data-lucide="calendar" width="14" height="14"></i>
                        <span>${formattedDate}</span>
                    </span>
                </div>
            </div>
        </div>

        <div class="code-box">
            <div class="toolbar">
                <div class="file-info">raw/${filename}</div>
                <div class="toolbar-right">
                    <button class="btn btn-sm" onclick="downloadScript()">Download</button>
                    <button class="btn btn-sm" onclick="copyScript(this)">Copy</button>
                    <a href="https://raw.githubusercontent.com/${CONFIG.user}/${CONFIG.repo}/refs/heads/${CONFIG.branch}/scripts/${scriptId}/raw/${filename}" class="btn btn-secondary btn-sm" target="_blank">Raw</a>
                </div>
            </div>
            <pre><code id="code-display" class="language-lua">Loading...</code></pre>
        </div>
    </div>

    <script src="https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/prism.min.js"></script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/components/prism-lua.min.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/lucide@0.462.0/dist/umd/lucide.min.js"></script>
    <script src="../../viewer.js" data-filename="${filename}" data-script-id="${scriptId}" data-source="github"></script>
</body>
</html>`;
        
        await this.createOrUpdateFile(indexPath, scriptViewerHTML, 'text/html');
        await this.createOrUpdateFile(rawFilePath, code, 'text/plain');
    },

    async createOrUpdateFile(path, content, contentType) {
        const url = `https://api.github.com/repos/${CONFIG.user}/${CONFIG.repo}/contents/${path}`;
        const getRes = await fetch(url, { headers: { 'Authorization': `token ${this.token}` } });
        
        let sha = null;
        if (getRes.ok) {
            const existingFile = await getRes.json();
            sha = existingFile.sha;
        }
        
        const body = {
            message: `Create/update ${path}`,
            content: utils.safeBtoa(content),
            branch: CONFIG.branch
        };
        if (sha) body.sha = sha;
        
        const putRes = await fetch(url, {
            method: 'PUT',
            headers: { 
                'Authorization': `token ${this.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });
        
        if (!putRes.ok) throw new Error(await this.describeApiError(putRes, `Failed to save ${path}`));
    },

    async handleRouting() {
        if (this._ignoreHashChange) {
            this._ignoreHashChange = false;
            return;
        }
        const hash = location.hash.slice(1);
        if (hash !== 'admin' && this.isEditingDirty()) {
            const leave = await this.confirmAction('Discard changes?', 'You have unsaved changes to this script.', 'Discard');
            if (!leave) {
                this._ignoreHashChange = true;
                location.hash = 'admin';
                return;
            }
            this.markEditorClean();
        }
        document.querySelectorAll('.view-section').forEach(el => el.style.display = 'none');
        window.scrollTo(0, 0);
        
        if (hash === 'admin') {
            if (!this.currentUser || !this.token) {
                this.toggleLoginModal();
                location.hash = '';
                return;
            }
            const authValid = await this.validateAdminAccess();
            if (!authValid) return;
            document.getElementById('view-admin').style.display = 'block';
            this.switchAdminTab('list');
        } else {
            document.getElementById('view-home').style.display = 'block';
            this.refreshIcons();
        }
    }
};

function navigate(path) {
    if (path === 'admin' && !app.currentUser) {
        app.toggleLoginModal();
        return;
    }
    location.hash = path;
}

window.addEventListener('DOMContentLoaded', () => {
    app.init();
});

window.app = app;
window.navigate = navigate;
