// Shared by the web page script, the popup, the PDF reader and the import page.
// Plain script (no modules) so it can run as a content script.
(() => {
    const DEFAULTS = {
        highlight_color: '#ffd54f',
        sort_mode: 'date',
        theme: 'default',
        quote_font: 'cambria',
        ui_font: 'helvetica',
        page_size: '20', // '0' means pageless scrolling
        title_mode: 'always', // page titles: 'always', 'hover' or 'never'
        quicksave_collection: 'favorites',
        excluded_collections: [], // their quotes stay out of All Quotes
        focus_session: null
    };

    const FONTS = {
        garamond: { label: 'Garamond', stack: 'Garamond, "FF Garamond", "Times New Roman", serif' },
        baskerville: { label: 'Baskerville', stack: 'Baskerville, "FF Baskerville", "Baskerville Old Face", "Times New Roman", serif' },
        helvetica: { label: 'Helvetica', stack: '"FF Helvetica", Helvetica, Arial, sans-serif' },
        cambria: { label: 'Cambria', stack: 'Cambria, "Times New Roman", serif' },
        georgia: { label: 'Georgia', stack: 'Georgia, "Times New Roman", serif' },
        palatino: { label: 'Palatino', stack: '"Palatino Linotype", Palatino, "Book Antiqua", serif' },
        times: { label: 'Times New Roman', stack: '"Times New Roman", Times, serif' },
        arial: { label: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
        segoe: { label: 'Segoe UI / System', stack: '"Segoe UI", system-ui, -apple-system, sans-serif' },
        verdana: { label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
        trebuchet: { label: 'Trebuchet MS', stack: '"Trebuchet MS", Tahoma, sans-serif' },
        consolas: { label: 'Consolas (mono)', stack: 'Consolas, "Courier New", monospace' }
    };

    const THEMES = {
        default: 'Default',
        dark: 'Dark',
        'dark-blue': 'Dark + Blue',
        midnight: 'Midnight',
        sepia: 'Sepia',
        forest: 'Forest'
    };

    const storage = {
        get: (keys) => new Promise((resolve, reject) => {
            chrome.storage.local.get(keys, (result) => {
                if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
                else resolve(result || {});
            });
        }),
        set: (values) => new Promise((resolve, reject) => {
            chrome.storage.local.set(values, () => {
                if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
                else resolve();
            });
        })
    };

    const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    function newId() {
        return `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
    }

    // Deterministic id for quotes saved by older versions, so that every copy of
    // the same quote (main list and collections) ends up with the same id.
    function legacyId(q) {
        const s = JSON.stringify([q.text || '', q.url || '', q.savedAt || '']);
        let a = 5381, b = 52711;
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            a = ((a * 33) ^ c) >>> 0;
            b = ((b * 31) ^ c) >>> 0;
        }
        return `h${a.toString(36)}${b.toString(36)}`;
    }

    function asQuote(raw) {
        const q = raw && typeof raw === 'object' ? raw : { text: String(raw || '') };
        if (!q.id) q.id = legacyId(q);
        return q;
    }

    // Returns { saved_snippets, collections } where every quote has an id, the
    // main list holds every quote, and "favorites" exists.
    function normalize(data) {
        const master = (Array.isArray(data.saved_snippets) ? data.saved_snippets : []).filter(Boolean).map(asQuote);
        const ids = new Set(master.map((q) => q.id));
        const collections = {};
        const source = data.collections && typeof data.collections === 'object' ? data.collections : {};
        Object.keys(source).forEach((name) => {
            if (name === '__proto__') return;
            collections[name] = (Array.isArray(source[name]) ? source[name] : []).filter(Boolean).map(asQuote);
            collections[name].forEach((q) => {
                if (!ids.has(q.id)) {
                    ids.add(q.id);
                    master.push({ ...q });
                }
            });
        });
        if (!has(collections, 'favorites')) collections.favorites = [];
        return { saved_snippets: master, collections };
    }

    // All writes to quotes go through here: read, change, write, one at a time.
    let queue = Promise.resolve();
    function mutate(change) {
        const run = queue.then(async () => {
            const raw = await storage.get(['saved_snippets', 'collections', 'focus_session', 'quicksave_collection']);
            const before = JSON.stringify([raw.saved_snippets, raw.collections]);
            const data = normalize(raw);
            data.focus_session = raw.focus_session || null;
            data.quicksave_collection = raw.quicksave_collection || 'favorites';
            const result = change ? change(data) : undefined;
            const out = {};
            if (JSON.stringify([data.saved_snippets, data.collections]) !== before) {
                out.saved_snippets = data.saved_snippets;
                out.collections = data.collections;
            }
            if (data.focus_session !== (raw.focus_session || null)) out.focus_session = data.focus_session;
            if (Object.keys(out).length) await storage.set(out);
            return result;
        });
        queue = run.catch(() => {});
        return run;
    }

    // Save a new highlight. During a focus session it also goes into that
    // session's collection. Highlighting the same passage twice reuses the quote.
    function saveQuote(quote) {
        return mutate((data) => {
            const same = (q) => q.url === quote.url && q.text === quote.text
                && (q.contextBefore || '') === (quote.contextBefore || '')
                && (q.contextAfter || '') === (quote.contextAfter || '')
                && JSON.stringify(q.pdf || null) === JSON.stringify(quote.pdf || null);
            let saved = data.saved_snippets.find(same);
            if (!saved) {
                saved = { ...quote };
                data.saved_snippets.push(saved);
            }
            let focusName = null;
            const session = data.focus_session;
            if (session && has(data.collections, session.collection)) {
                focusName = session.collection;
                const list = data.collections[focusName];
                if (!list.some((q) => q.id === saved.id)) list.push({ ...saved });
            }
            return { id: saved.id, focusName };
        });
    }

    function pageKey(url) {
        const s = String(url || '');
        const i = s.indexOf('#');
        // Keep hash routes (#/ and #!), drop ordinary anchors.
        if (i === -1 || s[i + 1] === '/' || s[i + 1] === '!') return s;
        return s.slice(0, i);
    }

    // ---- Text matching and highlight geometry --------------------------------

    const compact = (text) => String(text || '').replace(/\s+/g, '');

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'SELECT', 'OPTION']);

    function textNodes(root) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                if (!node.nodeValue || !node.parentNode || SKIP_TAGS.has(node.parentNode.nodeName)) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        const nodes = [];
        let node;
        while ((node = walker.nextNode())) nodes.push(node);
        return nodes;
    }

    // The page text with all whitespace removed, plus a map from each character
    // back to its DOM position. Ignoring whitespace lets a quote that spans
    // paragraphs or line breaks still be found.
    function buildIndex(root) {
        const chunks = [];
        const map = [];
        textNodes(root).forEach((node) => {
            const text = node.nodeValue;
            for (let i = 0; i < text.length; i++) {
                if (/\s/.test(text[i])) continue;
                chunks.push(text[i]);
                map.push({ node, offset: i });
            }
        });
        return { str: chunks.join(''), map };
    }

    function findQuoteRange(index, quote) {
        const target = compact(quote.text);
        if (!target) return null;
        const before = compact(quote.contextBefore);
        const after = compact(quote.contextAfter);
        let best = -1, bestScore = -1;
        for (let i = index.str.indexOf(target); i !== -1; i = index.str.indexOf(target, i + 1)) {
            let score = 0;
            if (before && index.str.slice(Math.max(0, i - before.length), i) === before) score++;
            if (after && index.str.slice(i + target.length, i + target.length + after.length) === after) score++;
            if (score > bestScore) { best = i; bestScore = score; }
            if (score === 2) break;
        }
        if (best === -1) return null;
        const start = index.map[best];
        const end = index.map[best + target.length - 1];
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset + 1);
        return range;
    }

    function contrastColor(hex) {
        let h = String(hex || '').replace('#', '');
        if (h.length === 3) h = h.split('').map((c) => c + c).join('');
        const n = parseInt(h, 16);
        if (Number.isNaN(n)) return '#000000';
        const luma = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
        return luma > 0.6 ? '#000000' : '#ffffff';
    }

    function safeUrl(url) {
        const s = String(url || '');
        return /^(https?:|file:|fireflypdf:)/i.test(s) ? s : '';
    }

    function applyAppearance(settings) {
        const root = document.documentElement;
        const theme = has(THEMES, settings.theme) ? settings.theme : 'default';
        const quoteFont = (FONTS[settings.quote_font] || FONTS.cambria).stack;
        root.style.setProperty('--quote-adjust', settings.quote_font === 'garamond' ? '0.46' : 'none');
        const uiFont = (FONTS[settings.ui_font] || FONTS.helvetica).stack;
        root.dataset.theme = theme;
        root.style.setProperty('--quote-font', quoteFont);
        root.style.setProperty('--ui-font', uiFont);
        // Remembered so the next window opens in the right theme without a flash.
        try {
            localStorage.setItem('ff_appearance', JSON.stringify({ theme, quote_font: settings.quote_font, ui_font: settings.ui_font }));
        } catch (e) { /* storage may be blocked */ }
    }

    function applyCachedAppearance() {
        try {
            const cached = JSON.parse(localStorage.getItem('ff_appearance'));
            if (cached) applyAppearance(cached);
        } catch (e) { /* ignore */ }
    }

    // ---- Import / export -----------------------------------------------------

    function cleanImported(raw) {
        const q = {
            text: String(raw.text || ''),
            url: safeUrl(raw.url),
            title: String(raw.title || ''),
            savedAt: raw.savedAt || new Date().toISOString(),
            annotation: String(raw.annotation || ''),
            contextBefore: String(raw.contextBefore || ''),
            contextAfter: String(raw.contextAfter || '')
        };
        if (raw.pdf && Array.isArray(raw.pdf.anchors)) {
            const anchors = raw.pdf.anchors
                .filter((a) => a && [a.page, a.start, a.end].every(Number.isInteger))
                .map(({ page, start, end }) => ({ page, start, end }));
            if (anchors.length) q.pdf = { fingerprint: String(raw.pdf.fingerprint || ''), anchors };
        }
        if (typeof raw.id === 'string') q.id = raw.id;
        return q;
    }

    async function importDatabase(rawText) {
        const text = String(rawText || '').replace(/^﻿/, '').trim();
        if (!text) throw new Error('file is empty.');
        let payload;
        try { payload = JSON.parse(text); } catch (e) { throw new Error('file is not valid JSON.'); }
        const listKey = ['saved_snippets', 'savedQuotes', 'quotes', 'highlights', 'items', 'snippets', 'data']
            .find((k) => Array.isArray(payload?.[k]));
        const list = listKey ? payload[listKey] : Array.isArray(payload) ? payload : [];
        const groups = payload?.collections && typeof payload.collections === 'object' ? payload.collections : {};
        if (!list.length && !Object.keys(groups).length) throw new Error('no quotes found.');

        const key = (q) => [q.text || '', q.url || '', q.savedAt || ''].join('||');
        return mutate((data) => {
            const known = new Map(data.saved_snippets.map((q) => [key(q), q]));
            let added = 0;
            const addToMaster = (raw) => {
                if (!raw || typeof raw !== 'object' || !raw.text) return null;
                const q = cleanImported(raw);
                const existing = known.get(key(q));
                if (existing) return existing;
                if (!q.id || data.saved_snippets.some((s) => s.id === q.id)) q.id = newId();
                data.saved_snippets.push(q);
                known.set(key(q), q);
                added++;
                return q;
            };
            list.forEach(addToMaster);
            Object.keys(groups).forEach((name) => {
                if (name === '__proto__' || !Array.isArray(groups[name])) return;
                if (!has(data.collections, name)) data.collections[name] = [];
                groups[name].forEach((raw) => {
                    const q = addToMaster(raw);
                    if (q && !data.collections[name].some((c) => c.id === q.id)) data.collections[name].push({ ...q });
                });
            });
            return added;
        });
    }

    async function exportDatabase() {
        const data = normalize(await storage.get(['saved_snippets', 'collections']));
        downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
            `fireflybook-quotes-${new Date().toISOString().slice(0, 10)}.db`);
    }

    function downloadBlob(blob, filename) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }

    globalThis.FF = {
        DEFAULTS, FONTS, THEMES, storage, has, newId, normalize, mutate, saveQuote, pageKey,
        compact, textNodes, buildIndex, findQuoteRange, contrastColor, safeUrl,
        applyAppearance, applyCachedAppearance, importDatabase, exportDatabase, downloadBlob
    };
})();
