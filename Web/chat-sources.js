'use strict';

function chatBlockText(text, quoted) {
    return quoted ? text.split('\n').map(line => '> ' + line).join('\n') : text;
}

const chatSourceCache = new WeakMap();
const chatFullSources = new WeakSet(), chatPassageSources = new WeakMap();
function chatEntrySource(entry) {
    const cached = chatSourceCache.get(entry);
    const blocks = entry.blocks.filter(block => block.type === 'text');
    if (cached && cached.source.title === entry.title && cached.source.date === entry.date &&
        blocks.length === cached.parts.length && blocks.every((b,i) => b.text === cached.parts[i].text && !!b.quote === cached.parts[i].quote)) return cached.source;
    cached?.release();
    // Old turn receipts share original block strings. Drop a superseded joined copy;
    // reconstitute it only when the writer asks to see that older version.
    const parts = blocks.map(b => ({text:b.text || '',quote:!!b.quote}));
    let joined;
    const source = {entryId:entry.id,title:entry.title,date:entry.date,get text() {
        return joined ??= parts.filter(p => p.text.trim()).map(p => chatBlockText(p.text,p.quote)).join('\n\n');
    }};
    chatFullSources.add(source);
    chatSourceCache.set(entry,{source,parts,release:() => { joined = undefined; }});
    return source;
}

function chatSourcesFor(scope, entryId, passages = [], includedEntries = []) {
    if (scope === 'passages') {
        const full = new Set(includedEntries);
        const complete = entries.filter(e => full.has(e.id)).map(chatEntrySource);
        const selected = passages.filter(p => p.journalId === journalId && !full.has(p.entryId) && p.text.trim())
            .map(passage => {
                const entry = entries.find(e => e.id === passage.entryId), title = entry?.title ?? passage.title, date = entry?.date ?? passage.date;
                const cached = chatPassageSources.get(passage);
                if (cached && cached.title === title && cached.date === date) return cached;
                const source = {entryId:passage.entryId,title,date,text:passage.text};
                chatPassageSources.set(passage,source);
                return source;
            });
        return [...complete,...selected];
    }
    if (!['entry','journal','related'].includes(scope)) return [];
    return entries.filter(e => scope !== 'entry' || e.id === entryId)
        .map(chatEntrySource).filter(s => s.text || s.title.trim());
}

// A writer can pin overlapping selections or pin their entire entry afterward.
// Count the union of the pinned writing, preserving the text as it was selected.
function* chatCountSources(fullEntryIds, passages) {
    const full = new Set(fullEntryIds);
    for (const entry of entries) if (full.has(entry.id)) yield entry;
    const fields = new Map();
    for (const passage of passages) {
        if (passage.journalId !== journalId || full.has(passage.entryId)) continue;
        for (const segment of passage.segments) {
            const key = JSON.stringify([passage.entryId,segment.fieldId]);
            if (!fields.has(key)) fields.set(key,[]);
            fields.get(key).push(segment);
        }
    }
    for (const segments of fields.values()) {
        let prior;
        for (const part of segments.sort((a,b) => a.start - b.start || b.end - a.end)) {
            if (prior && part.start < prior.end) {
                const offset = part.start - prior.start, overlap = Math.min(prior.end - part.start,part.raw.length);
                if (prior.raw.slice(offset,offset + overlap) === part.raw.slice(0,overlap)) {
                    prior.raw += part.raw.slice(overlap);
                    prior.end = Math.max(prior.end,part.end);
                    continue;
                }
            }
            if (prior) yield prior.raw;
            prior = {...part};
        }
        if (prior) yield prior.raw;
    }
}

// Details stay collapsed and share the snapshot used by the bridge. Even the
// whole journal has no entry body in the transcript DOM until it is opened.
const chatWordCounts = new WeakMap();
function chatSourceWords(source, metadata) {
    const cached = chatWordCounts.get(source);
    if (cached?.metadata === metadata) return cached.words;
    let words = 0;
    for (const text of metadata ? [source.title,source.text] : [source.text]) {
        for (const part of wordSegmenter.segment(text || '')) if (part.isWordLike) words++;
    }
    chatWordCounts.set(source,{metadata,words});
    return words;
}
function chatContextDetails(label, getSources, metadata = true, note = '') {
    const sourceJournal = journalId;
    const details = node('details','chat-context-details'), summary = node('summary');
    summary.textContent = label;
    details.append(summary);
    details.ontoggle = async () => {
        if (!details.open) { details.querySelector('.chat-context-inside')?.remove(); return; }
        if (details.querySelector('.chat-context-inside')) return;
        const box = node('div','chat-context-inside'), info = node('small');
        details.append(box);
        const sources = await getSources();
        if (sourceJournal !== journalId || !details.open || !box.isConnected) return;
        const words = sources.reduce((sum,source) => sum + (source.unavailable ? 0 : chatSourceWords(source,metadata)),0);
        const amount = sources.length && !sources.some(s => s.unavailable) ? words.toLocaleString() + (words === 1 ? ' word' : ' words') + (metadata ? ' including titles.' : '.') : '';
        info.textContent = [amount,note].filter(Boolean).join(' ');
        if (info.textContent) box.append(info);
        for (const source of sources) {
            const item = node('details','chat-context-source'), header = node('summary');
            header.textContent = [source.title || 'Untitled entry',source.date,chatFullSources.has(source) || source.kind === 'entry' ? 'Full entry' : 'Selection'].filter(Boolean).join(' · ');
            item.append(header);
            item.ontoggle = () => {
                if (!item.open) { item.querySelector('.chat-context-text')?.remove(); return; }
                if (item.querySelector('.chat-context-text')) return;
                const body = node('div','chat-context-text'), count = node('small'), content = node('p');
                if (source.unavailable) {
                    body.textContent = 'The original entry text is unavailable or has changed since this message.';
                    item.append(body); return;
                }
                const text = source.text;
                const words = chatSourceWords(source,metadata);
                count.textContent = words.toLocaleString() + (words === 1 ? ' word' : ' words') + (metadata ? ' including title' : '');
                content.textContent = text;
                const jump = node('button','chat-context-jump');
                jump.type = 'button'; jump.textContent='Go to entry';
                jump.onclick = () => {
                    if (sourceJournal !== journalId) return;
                    const e=entries.find(e=>e.id===source.entryId);
                    if (!e) { jump.textContent='Entry unavailable'; jump.disabled=true; return; }
                    const passage = source.kind==='entry' || chatFullSources.has(source) ? null : chatReferencePassage(e,source.text);
                    if (!passage || !showChatPassage(passage,true)) jumpToEntry(e.id);
                };
                body.append(count,content,jump); item.append(body);
            };
            box.append(item);
        }
    };
    return details;
}

const chatFingerprints = new WeakMap(), chatStoredSources = new WeakMap();
function chatFingerprint(source) {
    if (!chatFingerprints.has(source)) {
        const value = crypto.subtle ? crypto.subtle.digest('SHA-256',new TextEncoder().encode(source.text))
            .then(bytes => Array.from(new Uint8Array(bytes),b => b.toString(16).padStart(2,'0')).join('')).catch(() => null) : Promise.resolve(null);
        chatFingerprints.set(source,value);
    }
    return chatFingerprints.get(source);
}
function storedChatSource(source,changed) {
    const prior = chatStoredSources.get(source);
    if (prior) return prior;
    const ref = {entryId:source.entryId || '',title:source.title || '',date:source.date || '',kind:'selection'};
    if (chatFullSources.has(source)) {
        ref.kind='entry';
        chatFingerprint(source).then(hash => { if (hash) { ref.hash=hash; changed(); } });
    } else ref.text=source.text;
    chatStoredSources.set(source,ref);
    return ref;
}
async function reopenChatSources(refs) {
    const byId = new Map(entries.map(e => [e.id,e]));
    return Promise.all(refs.map(async ref => {
        if (ref.kind === 'selection') return ref;
        const entry = byId.get(ref.entryId), source = entry && chatEntrySource(entry);
        if (source && ref.hash && await chatFingerprint(source) === ref.hash) return {...ref,text:source.text};
        return {...ref,text:'',unavailable:true};
    }));
}

// Native search returns a slice of the same text we sent. Translate its offsets
// back into editable blocks, excluding the quote markers added for the model.
function chatReferencePassage(entry, excerpt, blockId) {
    if (blockId) {
        const text = blockId === 'title' ? entry.title : entry.blocks.find(b => b.id === blockId && b.type === 'text')?.text;
        const start = text?.indexOf(excerpt) ?? -1;
        if (!excerpt || start < 0 || start !== text.lastIndexOf(excerpt)) return null;
        return {journalId,entryId:entry.id,segments:[{fieldId:blockId,start,end:start+excerpt.length,raw:excerpt}]};
    }
    const text = chatEntrySource(entry).text, start = text.indexOf(excerpt);
    if (!excerpt || start < 0 || start !== text.lastIndexOf(excerpt)) return null;
    const end = start + excerpt.length, segments = [];
    let cursor = 0;
    for (const block of entry.blocks) {
        if (block.type !== 'text' || !block.text?.trim()) continue;
        let offset = 0, first, last;
        for (const line of block.quote ? block.text.split('\n') : [block.text]) {
            if (block.quote) cursor += 2;
            const length = Math.min(line.length + 1, block.text.length - offset);
            const from = Math.max(cursor,start), to = Math.min(cursor + length,end);
            if (from < to) {
                first ??= offset + from - cursor;
                last = offset + to - cursor;
            }
            offset += length;
            cursor += length;
        }
        if (first !== undefined) segments.push({fieldId:block.id, start:first, end:last, raw:block.text.slice(first,last)});
        if (cursor >= end) break;
        cursor += 2;
    }
    return segments.length ? {journalId,entryId:entry.id,segments} : null;
}

function journalTextRange() {
    const selection = getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0), stream = el('entries');
    return stream.contains(range.startContainer) && stream.contains(range.endContainer) ? range : null;
}

function chatFieldContents(field) {
    const positions = new Map();
    const text = readRuns(field, positions).map(run => run.text).join('');
    return {text, positions};
}

function chatSelection() {
    const range = journalTextRange();
    if (!range) return [];
    const passages = [];
    const parent = range.commonAncestorContainer;
    const within = (parent.nodeType === Node.ELEMENT_NODE ? parent : parent.parentElement).closest('article');
    for (const article of within ? [within] : el('entries').querySelectorAll('article')) {
        if (!range.intersectsNode(article)) continue;
        const entry = entries.find(e => e.id === article.dataset.id);
        if (!entry) continue;
        const segments = [], parts = [];
        for (const field of article.querySelectorAll('[data-field]')) {
            if (!range.intersectsNode(field)) continue;
            const {text, positions} = chatFieldContents(field);
            const offset = (node, index) => {
                const boundary = positions.get(node);
                return Array.isArray(boundary) ? boundary[index] : boundary + index;
            };
            const start = field.contains(range.startContainer) ? offset(range.startContainer, range.startOffset) : 0;
            const end = field.contains(range.endContainer) ? offset(range.endContainer, range.endOffset) : text.length;
            const raw = text.slice(start, end);
            if (!raw.trim()) continue;
            segments.push({fieldId:field.dataset.field, start, end, raw,...(field.classList.contains('quote') ? {quoted:true} : {})});
            parts.push(chatBlockText(raw, field.classList.contains('quote')));
        }
        if (segments.length) passages.push({
            entryId:entry.id, title:entry.title, date:entry.date, journalId,
            key:JSON.stringify([entry.id, segments]), segments, text:parts.join('\n\n')
        });
    }
    return passages;
}

function clearChatReference() { CSS.highlights.delete('chat-reference'); }
for (const event of ['pointerdown','keydown','beforeinput']) el('entries').addEventListener(event,clearChatReference);

function showChatPassage(passage, highlight = false) {
    clearChatReference();
    if (passage.journalId !== journalId) return false;
    const article = section(passage.entryId);
    if (!article) return false;
    select(passage.entryId);
    article.scrollIntoView({block:'nearest'});
    const endpoints = [];
    for (const segment of passage.segments) {
        const field = article.querySelector('[data-field="' + CSS.escape(segment.fieldId) + '"]');
        if (!field) return false;
        const {text, positions} = chatFieldContents(field);
        let start = segment.start;
        if (text.slice(start, segment.end) !== segment.raw) {
            start = text.indexOf(segment.raw);
            if (start < 0 || start !== text.lastIndexOf(segment.raw)) return false;
        }
        const from = runBoundary(positions, start), to = runBoundary(positions, start + segment.raw.length);
        if (!from || !to) return false;
        endpoints.push({field, from, to});
    }
    if (!endpoints.length) return false;
    const first = endpoints[0], last = endpoints.at(-1);
    first.field.focus({preventScroll:true});
    const range = document.createRange();
    range.setStart(...first.from);
    range.setEnd(...last.to);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    // WebKit clamps the native selection to one editing host. A search excerpt
    // can span several paragraphs, each of which is independently editable.
    if (highlight && endpoints.length > 1) {
        const marks = new Highlight();
        for (const {from,to} of endpoints) {
            const part = document.createRange();
            part.setStart(...from);
            part.setEnd(...to);
            marks.add(part);
        }
        CSS.highlights.set('chat-reference',marks);
    }
    const rect = range.getBoundingClientRect(), stream = el('stream'), viewport = stream.getBoundingClientRect();
    if (rect.top < viewport.top || rect.bottom > viewport.bottom)
        stream.scrollTop += rect.top - viewport.top - viewport.height / 3;
    selectedEntryScrollTop = stream.scrollTop;
    return true;
}
