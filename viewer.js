import * as pdfjs from './vendor/pdfjs/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
FF.applyCachedAppearance();

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const PDF_UNITS = 96 / 72; // PDF points to CSS pixels at 100%

let doc = null;       // { pdf, url, title, fingerprint }
let pages = [];       // one entry per page: { num, el, viewport, textDivs, ... }
let quotes = [];      // saved quotes belonging to this document
let zoom = 1.15;
let highlightColor = FF.DEFAULTS.highlight_color;
let observer = null;
let focusTarget = params.get('q');

const saveBtn = document.createElement('button');
saveBtn.type = 'button';
saveBtn.className = 'save-btn';
saveBtn.title = 'Save highlight';
saveBtn.hidden = true;
saveBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>';
document.body.append(saveBtn);

let toastTimer;
function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 2000);
}

function showMessage(text) {
    observer?.disconnect();
    const message = $('message');
    message.querySelector('p').textContent = text;
    $('pages').replaceChildren(message);
}

// ---- Loading ---------------------------------------------------------------

// fetch() can't read file:// addresses, XMLHttpRequest can (if the browser allows it).
function readUrl(url) {
    if (!url.startsWith('file:')) {
        return fetch(url, { credentials: 'include' }).then((r) => {
            if (!r.ok) throw new Error(`The server answered ${r.status}.`);
            return r.arrayBuffer();
        });
    }
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url);
        xhr.responseType = 'arraybuffer';
        xhr.onload = () => resolve(xhr.response);
        xhr.onerror = () => reject(new Error('The browser blocked access to this file.'));
        xhr.send();
    });
}

async function open(data, url, filename) {
    showMessage('Loading…');
    const assets = chrome.runtime.getURL('vendor/pdfjs/');
    const pdf = await pdfjs.getDocument({
        data: new Uint8Array(data),
        standardFontDataUrl: `${assets}standard_fonts/`,
        wasmUrl: `${assets}wasm/`
    }).promise;
    const info = await pdf.getMetadata().catch(() => null);
    const fingerprint = pdf.fingerprints[0];
    doc = {
        pdf,
        fingerprint,
        url: url || `fireflypdf:${fingerprint}`,
        title: (info?.info?.Title || '').trim() || filename || 'PDF document'
    };
    document.title = `${doc.title} — Firefly Book`;
    $('doc-title').textContent = doc.title;
    await loadQuotes();
    await layout();
}

async function openFile(file) {
    if (!file) return;
    try {
        await open(await file.arrayBuffer(), null, file.name);
    } catch (e) {
        showMessage(`Couldn't open that file. ${e.message}`);
    }
}

async function openFromAddress(url) {
    try {
        const name = decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || 'PDF document');
        await open(await readUrl(url), url, name);
    } catch (e) {
        const hint = url.startsWith('file:')
            ? ' Turn on "Allow access to file URLs" for Firefly Book in your extensions page, or choose the file here.'
            : ' You can download it and open the file here instead.';
        showMessage(`Couldn't open this PDF. ${e.message}${hint}`);
    }
}

// ---- Rendering -------------------------------------------------------------

async function layout() {
    observer?.disconnect();
    saveBtn.hidden = true;
    const scale = zoom * PDF_UNITS;
    const fragment = document.createDocumentFragment();
    const current = doc;
    pages = [];
    const first = await doc.pdf.getPage(1);
    const base = first.getViewport({ scale });

    for (let num = 1; num <= doc.pdf.numPages; num++) {
        const el = document.createElement('div');
        el.className = 'page';
        el.dataset.page = num;
        el.style.width = `${base.width}px`;
        el.style.height = `${base.height}px`;
        fragment.append(el);
        pages.push({ num, el, rendering: null, textDivs: null });
    }
    if (doc !== current) return;
    $('pages').replaceChildren(fragment);
    $('zoom-level').textContent = `${Math.round(zoom * 100)}%`;

    // Only draw pages near the screen, so long documents stay quick.
    observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) renderPage(pages[entry.target.dataset.page - 1]);
        });
        updatePageInfo();
    }, { rootMargin: '600px 0px' });
    pages.forEach((p) => observer.observe(p.el));
    updatePageInfo();
    showTarget();
}

function renderPage(page) {
    if (page.rendering) return page.rendering;
    page.rendering = (async () => {
        const pdfPage = await doc.pdf.getPage(page.num);
        const scale = zoom * PDF_UNITS;
        const viewport = pdfPage.getViewport({ scale });
        page.el.style.width = `${viewport.width}px`;
        page.el.style.height = `${viewport.height}px`;
        page.el.style.setProperty('--total-scale-factor', scale);
        page.el.style.setProperty('--scale-round-x', '1px');
        page.el.style.setProperty('--scale-round-y', '1px');

        const canvas = document.createElement('canvas');
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        const marks = document.createElement('div');
        marks.className = 'marks';
        const textDiv = document.createElement('div');
        textDiv.className = 'textLayer';
        page.el.replaceChildren(canvas, marks, textDiv);

        await pdfPage.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null }).promise;
        const textLayer = new pdfjs.TextLayer({ textContentSource: await pdfPage.getTextContent(), container: textDiv, viewport });
        await textLayer.render();
        const end = document.createElement('div');
        end.className = 'endOfContent';
        textDiv.append(end);
        // Keeps a drag over blank space from selecting the whole page.
        textDiv.addEventListener('mousedown', () => textDiv.classList.add('selecting'));
        page.textDiv = textDiv;
        page.marks = marks;
        await addLinks(page, pdfPage, viewport);
        page.ready = true;
        drawMarks(page);
    })().catch((e) => { page.rendering = null; console.warn('Could not draw page', page.num, e); });
    return page.rendering;
}

// ---- Links ----------------------------------------------------------------

// Links are found by position instead of being laid over the text, so the
// words inside a link can still be selected and highlighted.
async function addLinks(page, pdfPage, viewport) {
    const found = await pdfPage.getAnnotations().catch(() => []);
    const links = found.filter((a) => a.subtype === 'Link' && (a.dest || /^(https?|mailto):/i.test(a.url || '')))
        .map((a) => {
            const [x1, y1] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]);
            const [x2, y2] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]);
            return {
                url: a.dest ? '' : a.url, dest: a.dest,
                left: Math.min(x1, x2), right: Math.max(x1, x2), top: Math.min(y1, y2), bottom: Math.max(y1, y2)
            };
        });
    if (!links.length) return;

    const linkAt = (e) => {
        const box = page.el.getBoundingClientRect();
        const x = e.clientX - box.left, y = e.clientY - box.top;
        return links.find((l) => x >= l.left && x <= l.right && y >= l.top && y <= l.bottom);
    };
    let down = null;
    page.textDiv.addEventListener('mousedown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    page.textDiv.addEventListener('mousemove', (e) => {
        const link = linkAt(e);
        page.textDiv.classList.toggle('over-link', !!link);
        // Show where a web link really goes before it is clicked.
        page.textDiv.title = link?.url || '';
    });
    const follow = (e) => {
        const link = linkAt(e);
        const dragged = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
        if (!link || dragged || !window.getSelection().isCollapsed) return;
        e.preventDefault();
        if (link.url) window.open(link.url, '_blank', 'noopener,noreferrer');
        else goToDestination(link.dest).catch((err) => console.warn('Could not follow link', err));
    };
    page.textDiv.addEventListener('click', follow);
    page.textDiv.addEventListener('auxclick', (e) => { if (e.button === 1) follow(e); });
}

// A link to another place in the same document.
async function goToDestination(dest) {
    const target = typeof dest === 'string' ? await doc.pdf.getDestination(dest) : dest;
    if (!target) return;
    const [ref, kind] = target;
    const index = typeof ref === 'object' ? await doc.pdf.getPageIndex(ref) : ref;
    const page = pages[index];
    if (!page) return;
    await renderPage(page);
    let top = 0;
    const y = kind?.name === 'XYZ' ? target[3] : kind?.name === 'FitH' ? target[2] : null;
    if (typeof y === 'number') {
        const pdfPage = await doc.pdf.getPage(index + 1);
        top = pdfPage.getViewport({ scale: zoom * PDF_UNITS }).convertToViewportPoint(0, y)[1];
    }
    const header = document.querySelector('header').offsetHeight;
    window.scrollTo({ top: page.el.getBoundingClientRect().top + window.scrollY + top - header - 8 });
}

// Positions are stored as character counts that ignore whitespace, so they don't
// depend on zoom level or line breaks.
function rangeFor(page, start, end) {
    const index = FF.buildIndex(page.textDiv);
    const first = index.map[start];
    const last = index.map[end - 1];
    if (!first || !last) return null;
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset + 1);
    return range;
}

function drawMarks(page) {
    if (!page.ready) return;
    page.marks.replaceChildren();
    if (highlightColor === 'transparent') return;
    const box = page.el.getBoundingClientRect();
    quotes.forEach((quote) => {
        (quote.pdf?.anchors || []).filter((a) => a.page === page.num).forEach((anchor) => {
            const range = rangeFor(page, anchor.start, anchor.end);
            if (!range) return;
            const rects = [];
            FF.textNodes(page.textDiv).filter((n) => range.intersectsNode(n)).forEach((node) => {
                const piece = document.createRange();
                piece.setStart(node, node === range.startContainer ? range.startOffset : 0);
                piece.setEnd(node, node === range.endContainer ? range.endOffset : node.nodeValue.length);
                rects.push(...piece.getClientRects());
            });
            rects.filter((r) => r.width > 0.5).forEach((r) => {
                const mark = document.createElement('div');
                mark.dataset.ffId = quote.id;
                Object.assign(mark.style, {
                    left: `${r.left - box.left}px`, top: `${r.top - box.top}px`,
                    width: `${r.width}px`, height: `${r.height}px`, background: highlightColor,
                    opacity: '0.6'
                });
                page.marks.append(mark);
            });
        });
    });
}

async function loadQuotes() {
    if (!doc) return;
    const data = FF.normalize(await FF.storage.get(['saved_snippets', 'collections']));
    quotes = data.saved_snippets.filter((q) => q.pdf
        && (q.pdf.fingerprint === doc.fingerprint || FF.pageKey(q.url) === FF.pageKey(doc.url)));
    pages.forEach(drawMarks);
}

// Jump to the quote the reader was opened for.
async function showTarget() {
    if (!focusTarget) return;
    const quote = quotes.find((q) => q.id === focusTarget);
    focusTarget = null;
    const page = pages[(quote?.pdf.anchors[0]?.page || 0) - 1];
    if (!page) return;
    page.el.scrollIntoView();
    await renderPage(page);
    const mark = page.marks.querySelector(`[data-ff-id="${CSS.escape(quote.id)}"]`);
    if (!mark) return;
    mark.scrollIntoView({ block: 'center' });
    page.marks.querySelectorAll(`[data-ff-id="${CSS.escape(quote.id)}"]`).forEach((m) => m.classList.add('flash'));
}

function updatePageInfo() {
    if (!doc) return;
    const middle = window.innerHeight / 3;
    const page = pages.find((p) => p.el.getBoundingClientRect().bottom > middle) || pages[pages.length - 1];
    if (page) $('page-info').textContent = `${page.num} / ${pages.length}`;
}

// ---- Saving ----------------------------------------------------------------

// The part of the selection that falls on each page.
function selectionPieces() {
    const selection = window.getSelection();
    if (!selection.rangeCount || !selection.toString().trim()) return [];
    const range = selection.getRangeAt(0);
    return pages.filter((p) => p.ready && range.intersectsNode(p.textDiv)).map((page) => {
        const index = FF.buildIndex(page.textDiv);
        let start = -1, end = -1;
        index.map.forEach(({ node, offset }, i) => {
            if (range.comparePoint(node, offset) >= 0 && range.comparePoint(node, offset + 1) <= 0) {
                if (start === -1) start = i;
                end = i + 1;
            }
        });
        if (start === -1) return null;
        return { page, index, start, end };
    }).filter(Boolean);
}

// The text of part of a page, with line breaks kept as newlines.
function rawText({ page, index, start, end }) {
    const range = rangeFor(page, start, end);
    if (!range) return index.str.slice(start, end);
    if (range.startContainer === range.endContainer) return range.toString();
    const fragment = range.cloneContents();
    fragment.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    return fragment.textContent;
}

// Line breaks become spaces, and words hyphenated across two lines are joined again.
const tidy = (text) => text.replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ');

const readableText = (piece) => tidy(rawText(piece)).trim();

function contextFor(page, start, end) {
    const index = FF.buildIndex(page.textDiv);
    const all = rawText({ page, index, start: 0, end: index.str.length });
    // Map the whitespace-free offsets onto positions in the raw text.
    const at = (count) => {
        let i = 0;
        for (let seen = 0; i < all.length && seen < count; i++) if (!/\s/.test(all[i])) seen++;
        return i;
    };
    const sentences = (t) => t.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    const pre = tidy(all.slice(0, at(start)));
    const post = tidy(all.slice(at(end)));
    let before = (sentences(pre).pop() || '').slice(-300);
    let after = (sentences(post)[0] || '').slice(0, 300);
    if (before && /\s$/.test(pre)) before += ' ';
    if (after && /^\s/.test(post)) after = ` ${after}`;
    return { before, after };
}

async function save() {
    const pieces = selectionPieces();
    if (!pieces.length) return;
    const text = pieces.map(readableText).join(' ').trim();
    const first = pieces[0];
    const last = pieces[pieces.length - 1];
    const quote = {
        id: FF.newId(),
        text,
        title: doc.title,
        url: doc.url,
        savedAt: new Date().toISOString(),
        contextBefore: contextFor(first.page, first.start, first.end).before,
        contextAfter: contextFor(last.page, last.start, last.end).after,
        pdf: { fingerprint: doc.fingerprint, anchors: pieces.map((p) => ({ page: p.page.num, start: p.start, end: p.end })) }
    };
    window.getSelection().removeAllRanges();
    saveBtn.hidden = true;
    try {
        const { focusName } = await FF.saveQuote(quote);
        toast(focusName ? `Saved to “${focusName}”` : 'Highlight saved');
        await loadQuotes();
    } catch (e) {
        toast(`Could not save: ${e.message}`);
    }
}

// ---- Wiring ----------------------------------------------------------------

document.addEventListener('mouseup', (e) => {
    document.querySelectorAll('.textLayer.selecting').forEach((el) => el.classList.remove('selecting'));
    if (saveBtn.contains(e.target)) return;
    const { pageX, pageY, clientY } = e;
    setTimeout(() => {
        if (!selectionPieces().length) { saveBtn.hidden = true; return; }
        saveBtn.hidden = false;
        saveBtn.style.left = `${Math.max(2, pageX - 21)}px`;
        saveBtn.style.top = `${clientY > 110 ? pageY - 52 : pageY + 10}px`;
    }, 0);
});
document.addEventListener('mousedown', (e) => { if (!saveBtn.contains(e.target)) saveBtn.hidden = true; });
saveBtn.addEventListener('mousedown', (e) => e.preventDefault());
saveBtn.addEventListener('click', save);
document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
    }
});

function setZoom(next) {
    const value = Math.min(3, Math.max(0.5, Math.round(next * 100) / 100));
    if (value === zoom || !doc) return;
    const anchor = pages.find((p) => p.el.getBoundingClientRect().bottom > 100);
    zoom = value;
    layout().then(() => { if (anchor) pages[anchor.num - 1].el.scrollIntoView(); });
}

$('zoom-in').addEventListener('click', () => setZoom(zoom + 0.15));
$('zoom-out').addEventListener('click', () => setZoom(zoom - 0.15));
$('open-btn').addEventListener('click', () => $('file-input').click());
$('message-open').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); openFile(e.dataTransfer.files[0]); });
window.addEventListener('scroll', updatePageInfo, { passive: true });

let settings = { ...FF.DEFAULTS };
async function applySettings() {
    settings = { ...FF.DEFAULTS, ...(await FF.storage.get(Object.keys(FF.DEFAULTS))) };
    FF.applyAppearance(settings);
    highlightColor = settings.highlight_color;
}

chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    await applySettings();
    await loadQuotes();
});

await applySettings();
const address = params.get('file');
if (address && /^(https?|file):/i.test(address)) {
    await openFromAddress(address);
} else if (focusTarget) {
    const data = FF.normalize(await FF.storage.get(['saved_snippets', 'collections']));
    const quote = data.saved_snippets.find((q) => q.id === focusTarget);
    if (quote) showMessage(`This quote is from “${quote.title}”, a file on your computer. Choose it to jump to the highlight.`);
}
