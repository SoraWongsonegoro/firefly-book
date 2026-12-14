(() => {
    const isValid = () => {
        try { return !!chrome.runtime?.id; } catch (e) { return false; }
    };

    const popupBtn = document.createElement('button');
    popupBtn.type = 'button';
    popupBtn.className = 'ts-ext-save-btn';
    popupBtn.setAttribute('aria-label', 'Save highlight');
    popupBtn.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M8 9h8M8 13h8M8 17h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
    `;
    document.documentElement.appendChild(popupBtn);

    let pendingRange = null;
    let highlightColor = FF.DEFAULTS.highlight_color;

    function styleMark(el) {
        // 'transparent' = invisible highlight: leave the text styling alone.
        const invisible = highlightColor === 'transparent' || highlightColor === 'none';
        el.style.backgroundColor = invisible ? 'transparent' : highlightColor;
        el.style.color = invisible ? 'inherit' : FF.contrastColor(highlightColor);
        el.style.padding = invisible ? '0' : '0 0.1em';
        el.style.borderRadius = invisible ? '0' : '2px';
    }

    const marksFor = (id) => document.querySelectorAll(`mark.ts-ext-highlight[data-ff-id="${CSS.escape(id)}"]`);

    function highlightRange(range, id) {
        const root = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
            ? range.commonAncestorContainer.parentNode
            : range.commonAncestorContainer;
        // Work out every slice before touching the DOM: wrapping moves the range.
        const slices = FF.textNodes(root)
            .filter((node) => range.intersectsNode(node))
            .map((node) => ({
                node,
                start: node === range.startContainer ? range.startOffset : 0,
                end: node === range.endContainer ? range.endOffset : node.nodeValue.length
            }))
            .filter(({ node, start, end }) => {
                if (end <= start) return false;
                const piece = node.nodeValue.slice(start, end);
                // Skip the indentation between list items, table rows and so on.
                return /\S/.test(piece) || (!piece.includes('\n') && !/^(UL|OL|TABLE|TBODY|THEAD|TR)$/.test(node.parentNode.nodeName));
            });

        slices.forEach(({ node, start, end }) => {
            if (end < node.nodeValue.length) node.splitText(end);
            const target = start > 0 ? node.splitText(start) : node;
            const mark = document.createElement('mark');
            mark.className = 'ts-ext-highlight';
            mark.dataset.ffId = id;
            styleMark(mark);
            target.parentNode.insertBefore(mark, target);
            mark.appendChild(target);
        });
    }

    function removeHighlight(mark) {
        const parent = mark.parentNode;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        mark.remove();
        parent.normalize();
    }

    // The sentence just before and after the selection, within its block.
    function getQuoteContext(range) {
        const empty = { before: '', after: '' };
        try {
            let el = range.commonAncestorContainer;
            if (el.nodeType === Node.TEXT_NODE) el = el.parentNode;
            if (el.closest('h1,h2,h3,h4,h5,h6,header')) return empty;
            const block = el.closest('p, li, blockquote, article, section, td, dd, dt');
            if (!block) return empty;

            const pre = document.createRange();
            pre.selectNodeContents(block);
            pre.setEnd(range.startContainer, range.startOffset);
            const post = document.createRange();
            post.selectNodeContents(block);
            post.setStart(range.endContainer, range.endOffset);

            const clean = (r) => r.toString().replace(/\s+/g, ' ');
            const sentences = (t) => t.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
            const preText = clean(pre);
            const postText = clean(post);
            let before = sentences(preText).pop() || '';
            let after = sentences(postText)[0] || '';
            if (before && /\s$/.test(preText)) before += ' ';
            if (after && /^\s/.test(postText)) after = ' ' + after;
            return { before, after };
        } catch (e) {
            return empty;
        }
    }

    const isEditable = (node) => {
        const el = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
        return !!el && (el.isContentEditable || !!el.closest?.('input, textarea, select'));
    };

    function selectedRange() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.toString().trim()) return null;
        if (isEditable(selection.anchorNode) || isEditable(document.activeElement)) return null;
        return selection.getRangeAt(0);
    }

    function hideButton() {
        popupBtn.style.display = 'none';
        pendingRange = null;
    }

    function save(range) {
        const text = range.toString().replace(/[ \t]*\n\s*/g, ' ').trim();
        if (!text || !isValid()) return;
        const context = getQuoteContext(range);
        const id = FF.newId();
        const quote = {
            id,
            text,
            title: document.title || 'Untitled Page',
            url: window.location.href,
            savedAt: new Date().toISOString(),
            contextBefore: context.before,
            contextAfter: context.after
        };
        highlightRange(range, id);
        window.getSelection().removeAllRanges();
        hideButton();
        FF.saveQuote(quote).then(({ id: savedId }) => {
            // Same passage saved before: point the new marks at the existing quote.
            if (savedId !== id) marksFor(id).forEach((m) => { m.dataset.ffId = savedId; });
        }).catch((e) => console.warn('Firefly Book could not save:', e.message));
    }

    // Only react to real input: a web page can fake events with scripts.
    document.addEventListener('mouseup', (e) => {
        if (!e.isTrusted || popupBtn.contains(e.target)) return;
        const { clientX, clientY } = e;
        // Wait a tick: clicking inside a selection clears it just after mouseup.
        setTimeout(() => {
            const range = selectedRange();
            if (!range) return hideButton();
            pendingRange = range.cloneRange();
            const SIZE = 42, GAP = 8;
            let top = clientY - SIZE - GAP;
            if (top < 0) top = clientY + GAP;
            const left = Math.max(2, Math.min(clientX - SIZE / 2, window.innerWidth - SIZE - 18));
            const base = document.documentElement.getBoundingClientRect();
            const positioned = getComputedStyle(document.documentElement).position !== 'static';
            popupBtn.style.top = `${top + (positioned ? -base.top : window.scrollY)}px`;
            popupBtn.style.left = `${left + (positioned ? -base.left : window.scrollX)}px`;
            popupBtn.style.display = 'inline-flex';
        }, 0);
    });

    document.addEventListener('mousedown', (e) => {
        if (!popupBtn.contains(e.target)) hideButton();
    });

    document.addEventListener('keydown', (e) => {
        if (e.isTrusted && (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
            const range = selectedRange();
            if (!range) return;
            e.preventDefault();
            save(range);
        }
    }, true);

    popupBtn.addEventListener('mousedown', (e) => e.preventDefault());
    popupBtn.addEventListener('click', (e) => {
        if (!e.isTrusted) return;
        if (!isValid()) return popupBtn.remove();
        if (pendingRange) save(pendingRange);
    });

    // ---- Restore highlights, and keep the page in step with the library -------

    let pending = [];

    function attemptRestore() {
        pending = pending.filter((quote) => {
            if (marksFor(quote.id).length) return false;
            try {
                const range = FF.findQuoteRange(FF.buildIndex(document.body), quote);
                if (!range) return true;
                highlightRange(range, quote.id);
                return false;
            } catch (e) {
                return true;
            }
        });
    }

    async function sync() {
        if (!isValid()) return;
        const data = FF.normalize(await FF.storage.get(['saved_snippets', 'collections']));
        const here = FF.pageKey(window.location.href);
        const quotes = data.saved_snippets.filter((q) => q.text && FF.pageKey(q.url) === here);
        const ids = new Set(data.saved_snippets.map((q) => q.id));
        document.querySelectorAll('mark.ts-ext-highlight[data-ff-id]').forEach((mark) => {
            if (!ids.has(mark.dataset.ffId)) removeHighlight(mark);
        });
        pending = quotes.filter((q) => !marksFor(q.id).length);
        attemptRestore();
    }

    async function init() {
        const settings = await FF.storage.get(['highlight_color']);
        highlightColor = settings.highlight_color || FF.DEFAULTS.highlight_color;
        await sync();

        // Content that renders after load: retry for a while when it changes.
        if (pending.length) {
            let timer = null;
            const observer = new MutationObserver(() => {
                clearTimeout(timer);
                timer = setTimeout(() => {
                    attemptRestore();
                    if (!pending.length) observer.disconnect();
                }, 400);
            });
            observer.observe(document.body, { childList: true, subtree: true, characterData: true });
            setTimeout(() => observer.disconnect(), 20000);
            setTimeout(attemptRestore, 1200);
        }

        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local') return;
            if (changes.highlight_color) {
                highlightColor = changes.highlight_color.newValue || FF.DEFAULTS.highlight_color;
                document.querySelectorAll('mark.ts-ext-highlight').forEach(styleMark);
            }
            if (changes.saved_snippets) sync().catch(() => {});
        });
    }

    // The browser's own PDF viewer can't be highlighted, so offer ours.
    function offerPdfReader() {
        const bar = document.createElement('button');
        bar.type = 'button';
        bar.className = 'ts-ext-pdf-btn';
        bar.textContent = 'Highlight this PDF in Firefly Book';
        bar.addEventListener('click', (e) => {
            if (e.isTrusted && isValid()) chrome.runtime.sendMessage({ type: 'ff-open-pdf' });
        });
        document.documentElement.appendChild(bar);
    }

    if (document.contentType === 'application/pdf') offerPdfReader();
    else init().catch(() => { /* extension context invalidated */ });
})();
