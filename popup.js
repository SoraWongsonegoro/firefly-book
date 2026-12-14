FF.applyCachedAppearance();

const PAGE_STEP = 30; // rows added at a time when scrolling pageless
const ANNOTATED = 'annotated'; // fills itself with every quote that has a note
const isFirefox = navigator.userAgent.includes('Firefox');

const state = {
    quotes: [],
    collections: {},
    settings: { ...FF.DEFAULTS },
    tab: 'all',
    detail: null, // { type: 'page', key } or { type: 'collection', name }
    settingsOpen: false,
    query: '',
    selecting: false,
    selected: new Set(),
    limit: PAGE_STEP,
    page: 1,
    total: null, // items in the paged list on screen, or null if there is none
    tabUrl: ''
};

const $ = (id) => document.getElementById(id);

// Turns one of the built-in icon strings below into an element, without innerHTML.
function svgIcon(markup) {
    const source = markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    return document.importNode(new DOMParser().parseFromString(source, 'image/svg+xml').documentElement, true);
}

function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    Object.entries(props).forEach(([key, value]) => {
        if (value === undefined || value === null || value === false) return;
        if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
        else if (key === 'class') el.className = value;
        else if (key === 'text') el.textContent = value;
        else if (key === 'icon') el.prepend(svgIcon(value));
        else if (key in el && key !== 'list') el[key] = value;
        else el.setAttribute(key, value);
    });
    el.append(...children.filter(Boolean));
    return el;
}

const ICONS = {
    star: '<svg viewBox="0 0 24 24"><polygon points="12 2 15.1 8.3 22 9.3 17 14.1 18.2 21 12 17.8 5.8 21 7 14.1 2 9.3 8.9 8.3"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    remove: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><path d="M4 20L20 4"/></svg>',
    pen: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>'
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const time = (q) => new Date(q.savedAt || 0).getTime() || 0;
const dateLabel = (iso) => {
    const d = iso ? new Date(iso) : null;
    return d && !Number.isNaN(d.getTime())
        ? d.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
        : '';
};

// ---- Data -------------------------------------------------------------------

async function load() {
    const raw = await FF.storage.get(['saved_snippets', 'collections', ...Object.keys(FF.DEFAULTS)]);
    const data = FF.normalize(raw);
    state.quotes = data.saved_snippets;
    state.collections = data.collections;
    Object.keys(FF.DEFAULTS).forEach((key) => { state.settings[key] = raw[key] ?? FF.DEFAULTS[key]; });
}

const setSetting = (key, value) => FF.storage.set({ [key]: value });

function quicksaveName() {
    return FF.has(state.collections, state.settings.quicksave_collection) ? state.settings.quicksave_collection : 'favorites';
}

const annotated = () => state.quotes.filter((q) => (q.annotation || '').trim());
const isReserved = (name) => name.toLowerCase() === ANNOTATED.toLowerCase();
const pageSize = () => Number(state.settings.page_size) || 0;

// The slice of a list that belongs on the current page.
function paged(items) {
    const size = pageSize();
    if (!size) return items;
    state.total = items.length;
    state.page = Math.min(state.page, Math.max(1, Math.ceil(items.length / size)));
    return items.slice((state.page - 1) * size, state.page * size);
}

const isExcluded = (name) => (state.settings.excluded_collections || []).includes(name);
const setExcluded = (name, on) => {
    const others = (state.settings.excluded_collections || []).filter((n) => n !== name);
    state.settings.excluded_collections = on ? [...others, name] : others;
    return setSetting('excluded_collections', state.settings.excluded_collections);
};

// What All Quotes lists: everything not filed in an excluded collection.
function allViewQuotes() {
    const hidden = new Set((state.settings.excluded_collections || [])
        .filter((name) => FF.has(state.collections, name))
        .flatMap((name) => state.collections[name].map((q) => q.id)));
    return state.quotes.filter((q) => !hidden.has(q.id));
}

const inCollection = (name, id) => (state.collections[name] || []).some((q) => q.id === id);

function matches(q) {
    const query = state.query.trim().toLowerCase();
    if (!query) return true;
    const hay = [q.text, q.title, q.url, q.annotation].filter(Boolean).join(' ').toLowerCase();
    return query.split(/\s+/).every((term) => hay.includes(term));
}

function sortQuotes(list) {
    return [...list].sort(state.settings.sort_mode === 'alpha'
        ? (a, b) => (a.text || '').localeCompare(b.text || '', undefined, { sensitivity: 'base' })
        : (a, b) => time(b) - time(a));
}

function byName(a, b) {
    return a.localeCompare(b, undefined, { sensitivity: 'base' });
}

function pageGroups() {
    const groups = new Map();
    state.quotes.filter(matches).forEach((q) => {
        const key = q.url ? FF.pageKey(q.url) : '';
        if (!groups.has(key)) groups.set(key, { key, title: q.title || q.url || 'Untitled', url: q.url, quotes: [] });
        groups.get(key).quotes.push(q);
    });
    const latest = (g) => Math.max(...g.quotes.map(time));
    return [...groups.values()].sort(state.settings.sort_mode === 'alpha'
        ? (a, b) => byName(a.title, b.title)
        : (a, b) => latest(b) - latest(a));
}

// The quotes currently listed (empty on the overview screens).
function visibleQuotes() {
    if (state.settingsOpen) return [];
    if (state.detail?.type === 'annotated') return sortQuotes(annotated().filter(matches));
    if (state.detail?.type === 'collection') return sortQuotes((state.collections[state.detail.name] || []).filter(matches));
    if (state.detail?.type === 'page') return sortQuotes(pageGroups().find((g) => g.key === state.detail.key)?.quotes || []);
    return state.tab === 'all' ? sortQuotes(allViewQuotes().filter(matches)) : [];
}

// Delete quotes everywhere, or only take them out of one collection. Both can be undone.
async function removeQuotes(ids, fromCollection = null) {
    const gone = new Set(ids);
    const removed = await FF.mutate((data) => {
        const memberships = [];
        const names = fromCollection ? [fromCollection] : Object.keys(data.collections);
        names.forEach((name) => {
            const list = data.collections[name] || [];
            list.filter((q) => gone.has(q.id)).forEach((q) => memberships.push({ name, q }));
            data.collections[name] = list.filter((q) => !gone.has(q.id));
        });
        let quotes = [];
        if (!fromCollection) {
            quotes = data.saved_snippets.filter((q) => gone.has(q.id));
            data.saved_snippets = data.saved_snippets.filter((q) => !gone.has(q.id));
        }
        return { quotes, memberships };
    });
    const what = plural(ids.length, 'quote');
    toast(fromCollection ? `Removed ${what} from ${fromCollection}` : `Deleted ${what}`, () => FF.mutate((data) => {
        removed.quotes.forEach((q) => {
            if (!data.saved_snippets.some((s) => s.id === q.id)) data.saved_snippets.push(q);
        });
        removed.memberships.forEach(({ name, q }) => {
            if (!FF.has(data.collections, name)) data.collections[name] = [];
            if (!data.collections[name].some((s) => s.id === q.id)) data.collections[name].push(q);
        });
    }));
}

function toggleMembership(name, quote) {
    return FF.mutate((data) => {
        if (!FF.has(data.collections, name)) data.collections[name] = [];
        const list = data.collections[name];
        const i = list.findIndex((q) => q.id === quote.id);
        if (i >= 0) list.splice(i, 1);
        else list.push({ ...(data.saved_snippets.find((q) => q.id === quote.id) || quote) });
        return i < 0;
    });
}

async function createCollection(rawName) {
    const name = String(rawName || '').trim();
    if (!name || name === '__proto__') return null;
    if (isReserved(name)) {
        toast(`"${ANNOTATED}" fills itself from your notes`);
        return null;
    }
    const created = await FF.mutate((data) => {
        if (FF.has(data.collections, name)) return false;
        data.collections[name] = [];
        return true;
    });
    if (!created) toast(`"${name}" already exists`);
    return created ? name : null;
}

async function deleteCollection(name) {
    const ok = await confirmDialog(`Delete collection "${name}"?`, 'The quotes inside stay in your library.', 'Delete');
    if (!ok) return;
    const list = await FF.mutate((data) => {
        const old = data.collections[name] || [];
        delete data.collections[name];
        if (data.focus_session?.collection === name) data.focus_session = null;
        return old;
    });
    const wasExcluded = isExcluded(name);
    if (wasExcluded) await setExcluded(name, false);
    if (state.detail?.name === name) navigate({ detail: null });
    toast(`Deleted "${name}"`, async () => {
        await FF.mutate((data) => { data.collections[name] = list; });
        if (wasExcluded) await setExcluded(name, true);
    });
}

// ---- Feedback and dialogs ---------------------------------------------------

let toastTimer;
function toast(message, undo) {
    const el = $('toast');
    el.replaceChildren(h('span', { text: message }));
    if (undo) {
        el.append(h('button', {
            type: 'button', text: 'Undo',
            onclick: async () => { el.classList.remove('visible'); await undo(); }
        }));
    }
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), undo ? 5000 : 1800);
}

let onModalClose = null;
function openModal(dialog, onClose) {
    closeModal();
    $('modal').replaceChildren(dialog);
    $('modal').hidden = false;
    onModalClose = onClose || null;
}

function closeModal() {
    const done = onModalClose;
    onModalClose = null;
    if (done) done();
    $('modal').hidden = true;
    $('modal').replaceChildren();
}

function confirmDialog(title, message, action) {
    return new Promise((resolve) => {
        let answer = false;
        openModal(h('div', { class: 'dialog' },
            h('h3', { text: title }),
            h('p', { text: message }),
            h('div', { class: 'btn-row' },
                h('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: closeModal }),
                h('button', { class: 'btn primary', type: 'button', text: action, onclick: () => { answer = true; closeModal(); } }))
        ), () => resolve(answer));
    });
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const area = h('textarea', { value: text });
        document.body.append(area);
        area.select();
        document.execCommand('copy');
        area.remove();
    }
}

function fullText(q, opts = { source: true, url: true, date: true }) {
    return [
        `"${q.text}"`,
        q.annotation ? `Note: ${q.annotation}` : null,
        opts.source && q.title ? `Source: ${q.title}` : null,
        opts.url && /^https?:|^file:/.test(q.url || '') ? `URL: ${q.url}` : null,
        opts.date && q.savedAt ? `Saved: ${dateLabel(q.savedAt)}` : null
    ].filter(Boolean).join('\n');
}

// ---- Rendering --------------------------------------------------------------

function marked(text) {
    const terms = state.query.trim().split(/\s+/).filter(Boolean)
        .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const fragment = document.createDocumentFragment();
    if (!terms.length) {
        fragment.append(String(text || ''));
        return fragment;
    }
    // split() with a capture group puts the matches at the odd positions.
    String(text || '').split(new RegExp(`(${terms.join('|')})`, 'gi')).forEach((part, i) => {
        fragment.append(i % 2 ? h('mark', { class: 'search-highlight', text: part }) : part);
    });
    return fragment;
}

function sourceHref(q) {
    const url = FF.safeUrl(q.url);
    if (!q.pdf) return url;
    const viewer = chrome.runtime.getURL('viewer.html');
    const file = url.startsWith('fireflypdf:') ? '' : `file=${encodeURIComponent(url)}&`;
    return `${viewer}?${file}q=${encodeURIComponent(q.id)}`;
}

function sourceLabel(q) {
    const label = q.title || q.url || '';
    return q.pdf ? `${label} · p. ${q.pdf.anchors[0]?.page}` : label;
}

function actionButton(icon, title, run, extraClass = '') {
    return h('button', {
        type: 'button', class: `icon-btn ${extraClass}`, title, 'aria-label': title, icon: ICONS[icon],
        onclick: (e) => { e.stopPropagation(); run(); }
    });
}

let painting = null; // true/false while drag-selecting

function paint(card, id, on) {
    if (on) state.selected.add(id);
    else state.selected.delete(id);
    card.querySelector('.sel-checkbox').checked = on;
    updateHotbar();
}

function quoteCard(q, showTitle) {
    const card = h('article', { class: 'snippet-card', tabIndex: 0, 'data-id': q.id });
    const quickName = quicksaveName();
    const quick = inCollection(quickName, q.id);
    const detail = state.detail;

    let title = null;
    if (showTitle && state.settings.title_mode !== 'never' && sourceLabel(q)) {
        card.classList.add('has-title');
        const href = sourceHref(q);
        const found = state.query && (q.title || '').toLowerCase().includes(state.query.trim().toLowerCase());
        title = h(href ? 'a' : 'span', {
            class: `snippet-title${found ? ' match' : ''}`, href: href || null, target: '_blank', rel: 'noopener',
            onclick: (e) => e.stopPropagation()
        }, marked(sourceLabel(q)));
    }

    const inDetail = detail?.type === 'collection';
    const actions = state.selecting ? null : h('div', { class: 'card-actions' },
        actionButton('star', quick ? `Remove from ${quickName}` : `Quicksave to ${quickName}`, async () => {
            const added = await toggleMembership(quickName, q);
            toast(added ? `Saved to ${quickName}` : `Removed from ${quickName}`);
        }, quick ? 'filled' : ''),
        actionButton('copy', 'Copy text', async () => {
            await copyText(q.text);
            const tip = card.querySelector('.copy-tooltip');
            tip.classList.add('visible');
            setTimeout(() => tip.classList.remove('visible'), 1200);
        }),
        actionButton('folder', 'Add to collections', () => openCollectionsModal(q)),
        inDetail
            ? actionButton('remove', 'Remove from this collection', () => removeQuotes([q.id], detail.name))
            : actionButton('trash', 'Delete', () => removeQuotes([q.id])));

    card.append(...[title, actions, h('div', { class: 'snippet-text' }, marked(q.text))].filter(Boolean));

    const flags = h('div', { class: 'card-flags' });
    if (quick) flags.append(h('span', { title: `In ${quickName}`, icon: ICONS.star.replace('<svg', '<svg class="filled"') }));
    if ((q.annotation || '').trim()) flags.append(h('span', { title: 'Has annotation', icon: ICONS.pen }));
    card.append(flags, h('div', { class: 'copy-tooltip', text: 'Copied!' }));

    if (state.selecting) {
        const on = state.selected.has(q.id);
        card.classList.add('selecting');
        card.prepend(h('input', { type: 'checkbox', class: 'sel-checkbox', checked: on, tabIndex: -1 }));
        card.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || e.target.closest('a')) return;
            e.preventDefault();
            painting = !state.selected.has(q.id);
            paint(card, q.id, painting);
        });
        card.addEventListener('mouseenter', () => { if (painting !== null) paint(card, q.id, painting); });
        card.addEventListener('keydown', (e) => {
            if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); paint(card, q.id, !state.selected.has(q.id)); }
        });
    } else {
        card.addEventListener('click', () => openQuoteModal(q));
        card.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === card) openQuoteModal(q); });
    }
    return card;
}

let observer = null;
function quoteList(view, quotes, showTitle) {
    const list = h('div');
    if (pageSize()) {
        paged(quotes).forEach((q) => list.append(quoteCard(q, showTitle)));
        view.append(list);
        return;
    }
    const sentinel = h('div', { class: 'sentinel' });
    let shown = 0;
    const more = (upTo) => {
        const next = quotes.slice(shown, upTo);
        next.forEach((q) => list.append(quoteCard(q, showTitle)));
        shown += next.length;
    };
    more(state.limit);
    view.append(list, sentinel);
    observer = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting && shown < quotes.length) {
            state.limit += PAGE_STEP;
            more(state.limit);
        }
    }, { root: view, rootMargin: '300px' });
    observer.observe(sentinel);
}

const empty = (text) => h('p', { class: 'empty-msg', text });

function row(className, onOpen, ...children) {
    return h('div', {
        class: className, tabIndex: 0, onclick: onOpen,
        onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(); }
    }, ...children);
}

const meta = (title, count, extra) => h('div', { class: 'meta' },
    h('div', { class: 'title' }, marked(title)), h('div', { class: 'count', text: count }), extra);

function detailHead(title, extra) {
    return h('div', { class: 'detail-head' },
        h('button', { type: 'button', class: 'btn', text: '← Back', onclick: () => navigate({ detail: null }) }),
        h('h2', {}, title), extra);
}

function renderPages(view) {
    const groups = pageGroups();
    if (state.detail) {
        const group = groups.find((g) => g.key === state.detail.key);
        if (!group) {
            view.append(detailHead(''), empty('Nothing left to show for this page.'));
            return;
        }
        const q = group.quotes[0];
        const href = q.pdf ? sourceHref(q).replace(/[?&]q=[^&]*$/, '') : FF.safeUrl(group.url);
        view.append(detailHead(h(href ? 'a' : 'span', {
            href: href || null, target: '_blank', rel: 'noopener',
            text: `${plural(group.quotes.length, 'Highlight')} in ${group.title}`
        })));
        quoteList(view, sortQuotes(group.quotes), false);
        return;
    }
    if (!groups.length) return view.append(empty(state.query ? 'No saved quotes match your search.' : 'No saved quotes yet.'));
    paged(groups).forEach((g) => view.append(row('page-item', () => navigate({ detail: { type: 'page', key: g.key } }),
        meta(g.title, plural(g.quotes.length, 'Highlight')), h('div', { class: 'chev', text: '›' }))));
}

function renderCollections(view) {
    if (state.detail?.type === 'annotated') {
        view.append(detailHead(ANNOTATED));
        const notes = sortQuotes(annotated().filter(matches));
        if (notes.length) quoteList(view, notes, true);
        else view.append(empty(state.query ? 'No annotated quotes match your search.' : 'Add an annotation to any quote and it appears here automatically.'));
        return;
    }
    if (state.detail) {
        const name = state.detail.name;
        if (!FF.has(state.collections, name)) {
            state.detail = null;
            return renderCollections(view);
        }
        const excluded = isExcluded(name);
        const exclude = h('button', {
            type: 'button', class: `round-btn${excluded ? ' on' : ''}`, id: 'exclude-btn', icon: excluded ? ICONS.eyeOff : ICONS.eye,
            'data-tip': excluded ? 'Excluded from All Quotes. Click to include' : 'Exclude from All Quotes',
            'aria-label': excluded ? 'Include in All Quotes' : 'Exclude from All Quotes',
            onclick: async () => {
                await setExcluded(name, !excluded);
                toast(excluded ? `“${name}” is back in All Quotes` : `“${name}” is excluded from All Quotes`);
            }
        });
        view.append(detailHead(name, h('div', { class: 'head-tools' }, exclude, name === 'favorites' ? null : h('button', {
            type: 'button', class: 'round-btn', 'data-tip': 'Delete collection', 'aria-label': 'Delete collection', icon: ICONS.trash,
            onclick: () => deleteCollection(name)
        }))));
        const quotes = sortQuotes(state.collections[name].filter(matches));
        if (!quotes.length) return view.append(empty(state.query ? 'No quotes in this collection match your search.' : 'No quotes in this collection yet.'));
        quoteList(view, quotes, true);
        return;
    }

    const input = h('input', { class: 'text-input', placeholder: 'New collection name...', 'aria-label': 'New collection name' });
    view.append(h('form', {
        class: 'new-collection',
        onsubmit: async (e) => { e.preventDefault(); if (await createCollection(input.value)) input.value = ''; }
    }, input, h('button', { class: 'btn primary', type: 'submit', text: 'Create' })));

    const query = state.query.trim().toLowerCase();
    const latest = (name) => Math.max(0, ...state.collections[name].map(time));
    const names = Object.keys(state.collections)
        .filter((n) => !query || n.toLowerCase().includes(query) || state.collections[n].some(matches))
        .sort(state.settings.sort_mode === 'alpha' ? byName : (a, b) => latest(b) - latest(a));
    const notes = annotated();
    const showNotes = !query || ANNOTATED.toLowerCase().includes(query) || notes.some(matches);
    if (!names.length && !showNotes) return view.append(empty('No collections match your search.'));

    const grid = h('div', { id: 'collections-list' });
    if (showNotes) {
        grid.append(row('collection-card', () => navigate({ detail: { type: 'annotated' } }),
            meta(ANNOTATED, plural(notes.length, 'Highlight'), h('div', { class: 'badge', text: 'Automatic' })),
            h('div', { class: 'chev', text: '›' })));
    }
    names.forEach((name) => {
        const badges = [
            name === quicksaveName() ? 'Quicksave' : null,
            name === state.settings.focus_session?.collection ? 'Focus' : null,
            isExcluded(name) ? 'Excluded' : null
        ].filter(Boolean).join(' · ');
        grid.append(row('collection-card', () => navigate({ detail: { type: 'collection', name } }),
            meta(name, plural(state.collections[name].length, 'Highlight'), badges ? h('div', { class: 'badge', text: badges }) : null),
            h('div', { class: 'chev', text: '›' }),
            name === 'favorites' ? null : actionButton('trash', 'Delete collection', () => deleteCollection(name), 'remove')));
    });
    view.append(grid);
}

const SWATCHES = ['#e74c3c', '#3498db', '#ffd54f', '#66bb6a', '#ff8a65', '#f06292', '#9575cd', '#ffffff', '#000000'];
const THEME_PREVIEWS = {
    default: ['#ffffff', '#c21b1b'], dark: ['#1f1f1f', '#c21b1b'], 'dark-blue': ['#1d1f23', '#2563eb'],
    midnight: ['#161e33', '#5b5bd6'], sepia: ['#fbf6ea', '#9a4a24'], forest: ['#ffffff', '#2f6b3f']
};

function select(key, options, value) {
    return h('select', { id: `setting-${key}`, onchange: (e) => setSetting(key, e.target.value) },
        ...options.map(([v, label]) => h('option', { value: v, text: label, selected: v === value })));
}

const setting = (label, control) => h('label', { class: 'row' }, h('span', { text: label }), control);

function renderSettings(view) {
    const s = state.settings;
    const fontOptions = Object.entries(FF.FONTS).map(([key, f]) => [key, f.label]);
    const color = s.highlight_color;
    const transparent = color === 'transparent';
    const fileInput = h('input', {
        type: 'file', id: 'import-input', accept: '.db,.json,.txt,application/json,text/plain', hidden: true,
        onchange: async (e) => {
            const file = e.target.files[0];
            e.target.value = '';
            if (!file) return;
            try { toast(`Import complete — ${plural(await FF.importDatabase(await file.text()), 'new quote')} added.`); }
            catch (err) { toast(`Import failed: ${err.message}`); }
        }
    });

    view.append(h('div', { class: 'settings' },
        detailHead('Settings'),
        h('section', {},
            h('h3', { text: 'Appearance' }),
            h('div', { class: 'themes' }, ...Object.entries(FF.THEMES).map(([key, label]) => h('button', {
                type: 'button', class: `theme-chip${s.theme === key ? ' on' : ''}`, 'data-theme-name': key,
                onclick: () => setSetting('theme', key)
            }, h('i', { style: `background: linear-gradient(135deg, ${THEME_PREVIEWS[key][0]} 60%, ${THEME_PREVIEWS[key][1]} 60%)` }), label))),
            setting('Quote font', select('quote_font', fontOptions, s.quote_font)),
            setting('Font for everything else', select('ui_font', fontOptions, s.ui_font)),
            setting('Page titles', select('title_mode', [['always', 'Always show'], ['hover', 'Show on hover'], ['never', 'Never show']], s.title_mode))),
        h('section', {},
            h('h3', { text: 'Quotes' }),
            setting('Quicksave (★) sends quotes to', select('quicksave_collection',
                Object.keys(state.collections).sort(byName).map((n) => [n, n]), quicksaveName())),
            setting('Sort order', select('sort_mode', [['date', 'Date'], ['alpha', 'A–Z']], s.sort_mode)),
            setting('Quotes per page', select('page_size', [['20', '20'], ['50', '50'], ['100', '100'], ['0', 'Pageless scroll']], s.page_size))),
        h('section', {},
            h('h3', { text: 'Highlight color' }),
            h('div', { class: 'swatches' },
                ...SWATCHES.map((c) => h('button', {
                    type: 'button', class: `color-swatch${c === color ? ' on' : ''}`, title: c, style: `background:${c}`,
                    onclick: () => setSetting('highlight_color', c)
                })),
                h('input', { type: 'color', title: 'Custom color', value: transparent ? '#ffd54f' : color, onchange: (e) => setSetting('highlight_color', e.target.value) })),
            h('label', { class: 'check' },
                h('input', { type: 'checkbox', checked: transparent, onchange: (e) => setSetting('highlight_color', e.target.checked ? 'transparent' : '#ffd54f') }),
                'Transparent highlight (invisible on page)')),
        h('section', {},
            h('h3', { text: 'Your data' }),
            h('p', { class: 'fine', text: 'Imported quotes are merged into your library; duplicates are skipped.', style: 'margin:0 0 12px' }),
            h('div', { class: 'btn-row' },
                h('button', { type: 'button', class: 'btn primary', text: 'Export database', onclick: async () => { await FF.exportDatabase(); toast('Export complete.'); } }),
                h('button', {
                    type: 'button', class: 'btn outline', text: 'Import database',
                    // Firefox closes the popup when a file dialog opens, so import happens in a tab there.
                    onclick: () => (isFirefox ? openTab(chrome.runtime.getURL('settings.html')) : fileInput.click())
                }),
                h('button', {
                    type: 'button', class: 'btn outline', text: 'Reset all data',
                    onclick: async () => {
                        const ok = await confirmDialog('Reset data?', 'This permanently deletes ALL saved quotes and collections and cannot be undone.', 'Delete everything');
                        if (!ok) return;
                        await FF.storage.set({ saved_snippets: [], collections: { favorites: [] }, focus_session: null, excluded_collections: [] });
                        toast('All data has been reset.');
                    }
                })),
            fileInput)));
}

function updateChrome() {
    const s = state.settings;
    FF.applyAppearance(s);
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', !state.settingsOpen && t.dataset.tab === state.tab));
    $('settings-btn').classList.toggle('on', state.settingsOpen);
    $('select-mode-btn').classList.toggle('on', state.selecting);
    $('select-mode-btn').setAttribute('aria-pressed', state.selecting);

    document.body.classList.toggle('titles-hover', s.title_mode === 'hover');

    const session = s.focus_session;
    const active = session && FF.has(state.collections, session.collection);
    $('focus-banner').hidden = !active;
    $('focus-btn').classList.toggle('on', !!active);
    if (active) {
        const n = state.collections[session.collection].filter((q) => time(q) >= new Date(session.startedAt).getTime()).length;
        const mins = Math.max(0, Math.round((Date.now() - new Date(session.startedAt).getTime()) / 60000));
        const elapsed = mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
        $('focus-banner').querySelector('.banner-text').textContent =
            `Focus session — saving to “${session.collection}” · ${plural(n, 'highlight')} · ${elapsed}`;
    }

    const looksPdf = /^(https?|file):/.test(state.tabUrl) && (/\.pdf($|[?#])/i.test(state.tabUrl) || /arxiv\.org\/pdf\//.test(state.tabUrl));
    $('pdf-banner').hidden = !looksPdf;
}

function updateHotbar() {
    $('selection-hotbar').hidden = !state.selecting;
    if (!state.selecting) return;
    const visible = visibleQuotes();
    $('hotbar-count').textContent = `${state.selected.size} selected`;
    $('hotbar-select-all').textContent = visible.length && visible.every((q) => state.selected.has(q.id)) ? 'Deselect all' : 'Select all';
}

function render(animate = false) {
    const view = $('view');
    const scroll = animate ? 0 : view.scrollTop;
    observer?.disconnect();
    view.replaceChildren();
    state.total = null;
    if (state.settingsOpen) renderSettings(view);
    else if (state.tab === 'all') {
        const quotes = sortQuotes(allViewQuotes().filter(matches));
        if (quotes.length) quoteList(view, quotes, true);
        else view.append(empty(state.query ? 'No saved quotes match your search.'
            : state.quotes.length ? 'All your quotes are in collections you excluded from this view.'
                : 'No saved quotes yet. Select some text on any page, then click the save icon.'));
    } else if (state.tab === 'by-site') renderPages(view);
    else renderCollections(view);
    view.scrollTop = scroll;
    view.classList.remove('enter');
    if (animate) {
        void view.offsetWidth; // restart the animation
        view.classList.add('enter');
    }
    updatePager();
    updateChrome();
    updateHotbar();
}

function updatePager() {
    const size = pageSize();
    const total = state.total;
    $('pager-row').hidden = !size || total === null || total === 0;
    if ($('pager-row').hidden) return;
    $('pager-info').textContent = `${(state.page - 1) * size + 1}-${Math.min(total, state.page * size)} of ${total}`;
    $('pager-prev').disabled = state.page <= 1;
    $('pager-next').disabled = state.page * size >= total;
}

function changePage(delta) {
    state.page += delta;
    render();
    $('view').scrollTop = 0;
}

function navigate(changes) {
    Object.assign(state, { settingsOpen: false, limit: PAGE_STEP, page: 1 }, changes);
    state.selected.clear();
    render(true);
}

// ---- Modals -----------------------------------------------------------------

function openQuoteModal(q, random) {
    const current = () => state.quotes.find((s) => s.id === q.id) || q;
    const context = h('div', { class: 'context' }, q.contextBefore || '', h('strong', { text: q.text }), q.contextAfter || '');
    const noteArea = h('div');
    let input = null;

    // Leaving the field only stores the note: redrawing on blur would move the
    // buttons out from under the pointer and swallow the click.
    const commit = (redraw) => {
        if (!input) return;
        const value = input.value.trim();
        if (value !== (current().annotation || '')) {
            q.annotation = value;
            FF.mutate((data) => {
                [data.saved_snippets, ...Object.values(data.collections)].forEach((list) =>
                    list.forEach((s) => { if (s.id === q.id) s.annotation = value; }));
            });
        }
        if (redraw === true) {
            input = null;
            drawNote(value);
        }
    };
    const edit = () => {
        input = h('textarea', { class: 'note-input', rows: 2, value: current().annotation || '', placeholder: 'Add a note, then press Enter to save…' });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(true); }
        });
        input.addEventListener('blur', () => commit());
        noteArea.replaceChildren(input);
        input.focus();
    };
    const drawNote = (note) => noteArea.replaceChildren(note
        ? h('div', { class: 'note', onclick: edit }, h('span', { icon: ICONS.pen }), h('span', { text: note }))
        : h('button', { type: 'button', class: 'note-add', onclick: edit, icon: ICONS.pen }, ' Add annotation'));
    drawNote(current().annotation);

    const href = sourceHref(q);
    const quickName = quicksaveName();
    const star = h('button', { type: 'button', class: 'btn', text: inCollection(quickName, q.id) ? `★ In ${quickName}` : `☆ Save to ${quickName}` });
    star.addEventListener('click', async () => {
        const added = await toggleMembership(quickName, q);
        star.textContent = added ? `★ In ${quickName}` : `☆ Save to ${quickName}`;
    });

    openModal(h('div', { class: 'dialog wide' },
        random ? h('h3', { text: 'A random quote' }) : null,
        h('div', { class: 'scroll' }, context, noteArea,
            q.savedAt ? h('div', { class: 'fine', text: `Saved on ${dateLabel(q.savedAt)}` }) : null,
            sourceLabel(q) ? h(href ? 'a' : 'span', { class: 'fine', href: href || null, target: '_blank', rel: 'noopener', text: sourceLabel(q) }) : null),
        h('div', { class: 'btn-row' },
            h('button', { type: 'button', class: 'btn strong', text: 'Copy highlight', onclick: async () => { commit(); await copyText(fullText(current())); toast('Copied!'); } }),
            h('button', { type: 'button', class: 'btn outline', text: 'Save as PNG', onclick: () => { saveQuoteAsPng(q); toast('PNG saved!'); } }),
            star),
        h('div', { class: 'btn-row' },
            random ? h('button', { type: 'button', class: 'btn primary', text: 'Another one', onclick: random }) : null,
            h('button', { type: 'button', class: 'btn', text: 'Close', onclick: closeModal }))
    ), () => commit());
}

let lastRandom = null;
function showRandom() {
    const pool = state.detail?.type === 'collection' ? state.collections[state.detail.name] || []
        : state.detail?.type === 'annotated' ? annotated() : allViewQuotes();
    if (!pool.length) return toast('Save a quote first.');
    const choices = pool.length > 1 ? pool.filter((q) => q.id !== lastRandom) : pool;
    const q = choices[Math.floor(Math.random() * choices.length)];
    lastRandom = q.id;
    openQuoteModal(q, showRandom);
}

function openCollectionsModal(quote) {
    const list = h('div', { class: 'scroll' });
    const draw = () => list.replaceChildren(...Object.keys(state.collections).sort(byName).map((name) => {
        const on = inCollection(name, quote.id);
        return h('button', {
            type: 'button', class: `choice${on ? ' on' : ''}`,
            onclick: async () => { await toggleMembership(name, quote); await load(); draw(); }
        }, h('span', { text: name }), h('span', { text: on ? '✓' : '' }));
    }));
    draw();
    const input = h('input', { class: 'text-input', placeholder: 'New collection...', style: 'flex:1' });
    openModal(h('div', { class: 'dialog' },
        h('h3', { text: 'Add to collections' }), list,
        h('form', {
            class: 'btn-row',
            onsubmit: async (e) => {
                e.preventDefault();
                const name = await createCollection(input.value);
                if (!name) return;
                await toggleMembership(name, quote);
                await load();
                input.value = '';
                draw();
            }
        }, input, h('button', { class: 'btn', type: 'submit', text: 'Add', style: 'flex:0' })),
        h('button', { type: 'button', class: 'btn primary', text: 'Done', onclick: closeModal })));
}

function selectedQuotes() {
    return visibleQuotes().filter((q) => state.selected.has(q.id));
}

function openBulkMoveModal() {
    const ids = selectedQuotes().map((q) => q.id);
    if (!ids.length) return;
    const source = state.detail?.type === 'collection' ? state.detail.name : null;
    const move = async (destination) => {
        await FF.mutate((data) => {
            const list = data.collections[destination] || (data.collections[destination] = []);
            data.saved_snippets.filter((q) => ids.includes(q.id)).forEach((q) => {
                if (!list.some((s) => s.id === q.id)) list.push({ ...q });
            });
            if (source) data.collections[source] = data.collections[source].filter((q) => !ids.includes(q.id));
        });
        closeModal();
        setSelecting(false);
        toast(`${source ? 'Moved' : 'Added'} ${plural(ids.length, 'quote')} to ${destination}`);
    };
    openModal(h('div', { class: 'dialog' },
        h('h3', { text: source ? 'Move to collection' : 'Add to collection' }),
        h('div', { class: 'scroll' }, ...Object.keys(state.collections).filter((n) => n !== source).sort(byName)
            .map((name) => h('button', { type: 'button', class: 'choice', text: name, onclick: () => move(name) }))),
        h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: closeModal })));
}

function openCopyModal() {
    const quotes = selectedQuotes();
    if (!quotes.length) return;
    const box = (label) => h('input', { type: 'checkbox', checked: true, 'data-label': label });
    const boxes = { source: box('source'), url: box('url'), date: box('date') };
    openModal(h('div', { class: 'dialog' },
        h('h3', { text: 'Copy options' }),
        h('label', { class: 'check' }, boxes.source, 'Include source name'),
        h('label', { class: 'check' }, boxes.url, 'Include URL'),
        h('label', { class: 'check' }, boxes.date, 'Include date saved'),
        h('div', { class: 'btn-row' },
            h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: closeModal }),
            h('button', {
                type: 'button', class: 'btn strong', text: 'Copy',
                onclick: async () => {
                    const opts = { source: boxes.source.checked, url: boxes.url.checked, date: boxes.date.checked };
                    await copyText(quotes.map((q) => fullText(q, opts)).join('\n\n---\n\n'));
                    closeModal();
                    setSelecting(false);
                    toast(`Copied ${plural(quotes.length, 'quote')}`);
                }
            }))));
}

function openFocusModal() {
    if (state.settings.focus_session && FF.has(state.collections, state.settings.focus_session.collection)) {
        return toast('A focus session is already running.');
    }
    const NEW = '\u0000new';
    const picker = h('select', { id: 'focus-collection' },
        h('option', { value: NEW, text: '+ New collection' }),
        ...Object.keys(state.collections).sort(byName).map((n) => h('option', { value: n, text: n })));
    const input = h('input', {
        class: 'text-input', id: 'focus-name',
        value: `Focus ${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })}`
    });
    picker.addEventListener('change', () => { input.hidden = picker.value !== NEW; });
    openModal(h('form', {
        class: 'dialog',
        onsubmit: async (e) => {
            e.preventDefault();
            const name = picker.value === NEW ? input.value.trim() : picker.value;
            if (!name || name === '__proto__') return input.focus();
            if (picker.value === NEW && isReserved(name)) return toast(`"${ANNOTATED}" fills itself from your notes`);
            await FF.mutate((data) => {
                if (!FF.has(data.collections, name)) data.collections[name] = [];
                data.focus_session = { collection: name, startedAt: new Date().toISOString() };
            });
            closeModal();
        }
    },
        h('h3', { text: 'Start a focus session' }),
        h('p', { text: 'Every highlight you make until you end the session is also saved to this collection.' }),
        picker, input,
        h('div', { class: 'btn-row' },
            h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: closeModal }),
            h('button', { type: 'submit', class: 'btn primary', text: 'Start' }))));
}

function openInfoModal() {
    const p = (title, text) => [h('h4', { text: title }), h('p', { text })];
    openModal(h('div', { class: 'dialog wide' },
        h('h3', { text: 'How to use' }),
        h('div', { class: 'scroll', id: 'info-content' },
            ...p('Highlight', 'Select text on any web page and click the save icon that appears, or press Ctrl+Shift+S (Cmd+Shift+S on a Mac).'),
            h('img', { src: 'images/step 1.png', alt: 'Selecting text on a page' }),
            h('img', { src: 'images/step 2.png', alt: 'The saved highlight' }),
            ...p('PDFs', 'Click the PDF icon at the top to open the Firefly reader, then highlight the same way. For a PDF saved on your computer, use Open file in the reader.'),
            ...p('Exclude', 'Open a collection and click the eye icon to keep its quotes out of that view. They stay in the collection.'),
            ...p('Annotated', 'Any quote you add a note to shows up in the annotated collection by itself.'),
            ...p('Your quotes', 'Hover over a quote to quicksave (★), copy, file or delete it. Settings can show page titles always, on hover, or never. Click a quote for its context, notes and PNG export. Random shows you one at random.'),
            ...p('Focus session', 'Pick a collection and start. Everything you highlight goes there as well until you end the session.'),
            ...p('Many at once', 'Click the Select icon, then click or drag over quotes. Move, save, copy or delete them from the bar at the bottom.'),
            ...p('Make it yours', 'Settings has themes, fonts, highlight colors, sort order, quotes per page, the quicksave collection, and import or export.')),
        h('button', { type: 'button', class: 'btn primary', text: 'Got it!', onclick: closeModal })));
}

// ---- PNG export -------------------------------------------------------------

function wrapCanvasText(ctx, text, maxWidth) {
    const lines = [];
    let line = '';
    text.split(/\s+/).forEach((word) => {
        // Break words that are wider than the whole card (long links and the like).
        while (ctx.measureText(word).width > maxWidth) {
            let n = word.length;
            while (n > 1 && ctx.measureText(word.slice(0, n)).width > maxWidth) n--;
            if (line) lines.push(line);
            lines.push(word.slice(0, n));
            word = word.slice(n);
            line = '';
        }
        const test = line ? `${line} ${word}` : word;
        if (line && ctx.measureText(test).width > maxWidth) {
            lines.push(line);
            line = word;
        } else {
            line = test;
        }
    });
    if (line) lines.push(line);
    return lines;
}

async function saveQuoteAsPng(q) {
    const size = 900, pad = 64, width = size - pad * 2;
    const canvas = h('canvas', { width: size, height: size });
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const font = (FF.FONTS[state.settings.quote_font] || FF.FONTS.cambria).stack;
    const title = q.title || 'Saved Quote';
    const sans = (FF.FONTS[state.settings.ui_font] || FF.FONTS.helvetica).stack;
    // Make sure bundled fonts are ready before drawing with them.
    await Promise.all(['400', 'italic 400', '700'].map((v) => document.fonts.load(`${v} 40px ${v === 'italic 400' ? font : sans}`, q.text + title))).catch(() => {});

    ctx.fillStyle = '#c81b21';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#a5161f';
    ctx.fillRect(0, 0, size, 120);
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#fff';
    ctx.font = `700 22px ${sans}`;
    wrapCanvasText(ctx, title.toUpperCase(), width).slice(0, 2).forEach((line, i) => ctx.fillText(line, pad, 32 + i * 32));
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(pad / 2, 140, size - pad, 3);

    // Shrink long quotes until they fit between the header and the footer.
    let fontSize = 40, lines;
    do {
        ctx.font = `italic ${fontSize}px ${font}`;
        lines = wrapCanvasText(ctx, `“${q.text}”`, width);
    } while (lines.length * fontSize * 1.3 > 540 && --fontSize > 12);
    const room = Math.floor(540 / (fontSize * 1.3));
    if (lines.length > room) lines = [...lines.slice(0, room - 1), `${lines[room - 1]}…”`];
    ctx.fillStyle = '#fff';
    lines.forEach((line, i) => ctx.fillText(line, pad, 170 + i * fontSize * 1.3));

    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = `18px ${sans}`;
    wrapCanvasText(ctx, `quote from ${title}`, width).slice(0, 2).forEach((line, i) => ctx.fillText(line, pad, size - pad - 60 + i * 26));
    if (q.savedAt) {
        ctx.font = `14px ${sans}`;
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.fillText(`Saved on ${new Date(q.savedAt).toLocaleDateString()}`, pad, size - pad);
    }
    const name = title.replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 80) || 'quote';
    canvas.toBlob((blob) => { if (blob) FF.downloadBlob(blob, `${name}.png`); }, 'image/png');
}

// ---- Wiring -----------------------------------------------------------------

function openTab(url) {
    if (chrome.tabs?.create) chrome.tabs.create({ url });
    else window.open(url, '_blank');
}

function openReader() {
    const viewer = chrome.runtime.getURL('viewer.html');
    const isDoc = /^(https?|file):/.test(state.tabUrl) && (/\.pdf($|[?#])/i.test(state.tabUrl) || /arxiv\.org\/pdf\//.test(state.tabUrl));
    openTab(isDoc ? `${viewer}?file=${encodeURIComponent(state.tabUrl)}` : viewer);
}

function setSelecting(on) {
    state.selecting = on;
    state.selected.clear();
    render();
}

function initUI() {
    document.querySelectorAll('.tab').forEach((tab) => {
        tab.addEventListener('click', () => navigate({ tab: tab.dataset.tab, detail: null }));
    });
    $('search-input').addEventListener('input', (e) => {
        state.query = e.target.value;
        state.limit = PAGE_STEP;
        state.page = 1;
        state.settingsOpen = false;
        render();
        $('view').scrollTop = 0;
    });
    $('settings-btn').addEventListener('click', () => {
        state.selecting = false;
        navigate({ settingsOpen: !state.settingsOpen, detail: null });
    });
    $('pager-prev').addEventListener('click', () => changePage(-1));
    $('pager-next').addEventListener('click', () => changePage(1));
    $('info-btn').addEventListener('click', openInfoModal);
    $('random-btn').addEventListener('click', showRandom);
    $('focus-btn').addEventListener('click', openFocusModal);
    $('focus-end').addEventListener('click', async () => {
        const session = state.settings.focus_session;
        await setSetting('focus_session', null);
        toast(`Session ended. Highlights are in “${session.collection}”.`);
    });
    $('focus-view').addEventListener('click', () => {
        navigate({ tab: 'collections', detail: { type: 'collection', name: state.settings.focus_session.collection } });
    });
    $('pdf-btn').addEventListener('click', openReader);
    $('pdf-banner-open').addEventListener('click', openReader);
    $('select-mode-btn').addEventListener('click', () => {
        state.settingsOpen = false;
        setSelecting(!state.selecting);
    });
    $('hotbar-select-all').addEventListener('click', () => {
        const visible = visibleQuotes();
        const all = visible.every((q) => state.selected.has(q.id));
        visible.forEach((q) => (all ? state.selected.delete(q.id) : state.selected.add(q.id)));
        render();
    });
    $('hotbar-move').addEventListener('click', openBulkMoveModal);
    $('hotbar-copy').addEventListener('click', openCopyModal);
    $('hotbar-export').addEventListener('click', () => {
        const quotes = selectedQuotes();
        if (!quotes.length) return;
        FF.downloadBlob(new Blob([quotes.map((q) => fullText(q)).join('\n\n')], { type: 'text/plain' }),
            `quotes-${new Date().toISOString().slice(0, 10)}.txt`);
        setSelecting(false);
    });
    $('hotbar-delete').addEventListener('click', async () => {
        const ids = selectedQuotes().map((q) => q.id);
        if (!ids.length) return;
        const from = state.detail?.type === 'collection' ? state.detail.name : null;
        const ok = await confirmDialog(`${from ? 'Remove' : 'Delete'} ${plural(ids.length, 'quote')}?`,
            from ? `They stay in your library; only “${from}” loses them.` : 'They are removed from your library and all collections.',
            from ? 'Remove' : 'Delete');
        if (!ok) return;
        setSelecting(false);
        removeQuotes(ids, from);
    });

    // Close on a click that both starts and ends on the backdrop.
    let downOnBackdrop = false;
    $('modal').addEventListener('mousedown', (e) => { downOnBackdrop = e.target === $('modal'); });
    $('modal').addEventListener('click', (e) => { if (downOnBackdrop && e.target === $('modal')) closeModal(); });
    document.addEventListener('mouseup', () => { painting = null; });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (!$('modal').hidden) { e.preventDefault(); closeModal(); }
            else if (state.settingsOpen) { e.preventDefault(); navigate({}); }
            else if (state.selecting) { e.preventDefault(); setSelecting(false); }
        } else if (e.key === '/' && !e.target.closest('input, textarea, select')) {
            e.preventDefault();
            $('search-input').focus();
        }
    });
}

async function start() {
    initUI();
    await FF.mutate(); // one-time tidy-up of data saved by older versions
    await load();
    render(true);
    // Stay live: highlights made while this window is open show up immediately.
    chrome.storage.onChanged.addListener(async (changes, area) => {
        if (area !== 'local') return;
        await load();
        render();
    });
    setInterval(updateChrome, 30000);
    if (chrome.tabs?.query) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            state.tabUrl = tabs?.[0]?.url || '';
            updateChrome();
        });
    }
}

document.addEventListener('DOMContentLoaded', start);
