'use strict';

// Formatting, pasting and saving all use readRuns. Its offsets include the
// implicit newlines WebKit represents with divs and brs while a user types.
function quoteContext() {
    const selected = selectedProse();
    if (!selected) return null;
    const {field, range} = selected;
    const entry = entries.find(e => e.id === field.closest('article').dataset.id);
    const block = entry.blocks.find(b => b.id === field.dataset.field);
    const positions = new Map();
    const runs = readRuns(field, positions);
    function offset(node, i) {
        const position = positions.get(node);
        return typeof position === 'number' ? position + i : position[i];
    }
    return {entry, block, field, range, runs, text:runs.map(r => r.text).join(''),
            start:offset(range.startContainer,range.startOffset), end:offset(range.endContainer,range.endOffset)};
}

function sliceParagraphRuns(runs, start, end) {
    const result = [];
    let pos = 0;
    for (const run of runs) {
        const next = pos + run.text.length;
        if (next > start && pos < end) {
            result.push({...run,text:run.text.slice(Math.max(0,start-pos), end-pos)});
        }
        pos = next;
        if (pos >= end) break;
    }
    return result;
}

function sliceParagraph(source, runs, start, end, quote) {
    const block = storeRuns(paragraph(''),sliceParagraphRuns(runs,start,end));
    if (source.table) block.table = source.table;
    copyWritingTimes(source,block,start);
    if (quote) block.quote = true;
    if (quote && source.ideaId && block.text && !start) block.ideaId = source.ideaId;
    return block;
}

function textPoint(field, offset) {
    const positions = new Map();
    readRuns(field,positions);
    return runBoundary(positions,offset) || [field,field.childNodes.length];
}

// A real WebKit edit in this offscreen field puts a structural action between
// the surrounding typing operations in the same native Undo/Redo menu.
const structuralSteps = new Set();
function resetStructuralHistory() {
    for (const step of structuralSteps) step.marker.remove();
    structuralSteps.clear();
}
function performUndoableEdit(undo, redo, discard = null, host = document.body) {
    // Each action gets a distinct editing host so WebKit cannot merge two removals
    // as consecutive typing. A modal needs its marker inside the active dialog.
    const marker = node('input','structural-undo-input');
    marker.tabIndex = -1;
    marker.setAttribute('aria-hidden','true');
    host.append(marker);
    const step = {marker,applied:true,discard};
    marker.oninput = event => {
        if (event.inputType === 'historyUndo' && step.applied) {
            step.applied = false;
            undo();
        } else if (event.inputType === 'historyRedo' && !step.applied) {
            step.applied = true;
            redo();
        }
    };
    const previous = document.activeElement;
    post({op:'structuralUndoBoundary',journalId});
    marker.focus({preventScroll:true});
    if (!document.execCommand('insertText',false,'1')) {
        marker.remove();
        previous?.focus({preventScroll:true});
        return false;
    }
    post({op:'structuralUndoBoundary',journalId});
    // Starting a new edit abandons the undos that could previously be redone.
    for (const old of structuralSteps) {
        if (!old.applied) {
            old.discard?.();
            old.marker.remove();
            structuralSteps.delete(old);
        }
    }
    structuralSteps.add(step);
    redo();
    return true;
}

// Detaching an editing host drops its WebKit typing history. Hide it from
// layout and editor selectors while the corresponding undo step is live.
function showParagraph(host, visible) {
    host.hidden = !visible;
    host.classList.toggle('prose',visible);
    if (visible) host.dataset.field = writingFields.get(host).block.id;
    else delete host.dataset.field;
}

function replaceForQuote(entry, removed, blocks, focusBlock, start, end = start, descendants = []) {
    replaceParagraphs(entry,removed ? [removed] : [],blocks,focusBlock,start,end,{descendants});
}

function replaceParagraphs(entry, oldBlocks, blocks, focusBlock, start, end,
                           {descendants = [], origins, updateChildren} = {}) {
    const removed = oldBlocks[0];
    const article = section(entry.id);
    const index = removed ? entry.blocks.indexOf(removed) : 0;
    if (!article || index < 0) return;
    const oldNodes = oldBlocks.map(b => article.querySelector('[data-field="'+CSS.escape(b.id)+'"]'));
    if (oldNodes.some(n => !n)) return;
    const cell = oldNodes[0]?.closest('td,th');
    if (cell) for (const block of blocks) block.table=removed.table;
    const newNodes = blocks.map(block => field(entry,block));
    const original = document.activeElement;
    const range = insertionRange(original,null);
    const oldSelection = range && [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
    const dest = newNodes[blocks.indexOf(focusBlock)];
    const newSelection = [...textPoint(dest,start),...textPoint(dest,end)];
    const deletedMarks = oldBlocks.length === 1 && entry.bookmarks?.length ? bookmarkOffsets(entry,removed.id).filter(mark => {
        const kept = blocks.reduce((total,b) => {
            const origin = bookmarkOrigins.get(b);
            if (origin?.source !== removed) return total;
            return total + Math.max(0,Math.min(mark.end,origin.offset+b.text.length)-Math.max(mark.start,origin.offset));
        },0);
        return kept < mark.end-mark.start;
    }) : [];
    const following = entry.blocks[index + oldNodes.length + descendants.length];
    // A split list item keeps its children between the original parent and its new sibling.
    // Only the split fields participate in caret and bookmark remapping.
    const before = {blocks:oldBlocks,order:descendants.length ? [...oldBlocks,...descendants] : oldBlocks,
        nodes:oldNodes,focus:original,selection:oldSelection};
    const after = {blocks,order:descendants.length ? [blocks[0],...descendants,blocks[1]] : blocks,
        nodes:newNodes,focus:dest,selection:newSelection};

    function apply(from, to) {
        const live = section(entry.id);
        if (!live || !entries.includes(entry)) return;
        const nextIndex = following ? entry.blocks.indexOf(following) : entry.blocks.length;
        const at = from.order.length ? entry.blocks.indexOf(from.order[0]) : nextIndex;
        if (at < 0 || !from.order.every((b,i) => entry.blocks[at+i] === b)) return;
        const nodeFor = block => live.querySelector('[data-field="'+CSS.escape(block.id)+'"],[data-block="'+CSS.escape(block.id)+'"]');
        const nextBlock = entry.blocks[at+from.order.length];
        const nextNode = nextBlock && nodeFor(nextBlock);
        const firstChild = descendants.length && nodeFor(descendants[0]);
        remapBookmarkBlocks(entry,from.blocks,to.blocks,origins);
        updateChildren?.(to === after);
        entry.blocks.splice(at,from.order.length,...to.order);
        if (to === before && deletedMarks.length) {
            const kept = bookmarkOffsets(entry,removed.id).filter(s => !deletedMarks.some(m =>
                m.id === s.id && s.start >= m.start && s.end <= m.end));
            restoreBookmarkOffsets(entry,removed.id,[...kept,...deletedMarks],removed.text);
        }
        from.blocks.forEach(b => {
            const n = nodeFor(b);
            if (n) showParagraph(n,false);
        });
        to.nodes.forEach((n,i) => {
            if (!live.contains(n)) {
                const next=(i === 0 && firstChild) || nextNode;
                if (cell) cell.insertBefore(n,next?.parentElement===cell ? next : null);
                else live.insertBefore(n,next?.closest('.journal-table') || next || null);
            }
            showParagraph(n,true);
        });
        if (to.focus.isConnected) {
            to.focus.focus({preventScroll:true});
            const s = to.selection;
            if (s && to.focus.contains(s[0]) && to.focus.contains(s[2])) {
                getSelection().setBaseAndExtent(...s);
            }
            if (!to.focus.matches('h1')) to.focus.scrollIntoView({block:'nearest'});
        }
        if (entry.bookmarks?.length || bookmarkPaint.has(entry.id)) marksChanged(entry);
        if (!el('searchBar').hidden) scan();
        save();
    }
    performUndoableEdit(() => apply(after,before), () => apply(before,after), () => {
        for (const n of newNodes) if (n.hidden) n.remove();
    });
}

function changeQuote(ctx, marker = false) {
    const {entry, block, runs, text, start, end} = ctx;
    const quoting = !block.quote;
    let left = start, right = end;
    if (start === end) {
        left = block.quote ? 0 : text.slice(0,start).lastIndexOf('\n') + 1;
        const newline = text.indexOf('\n',end);
        right = !block.quote && newline >= 0 ? newline : text.length;
    }
    if (marker && text.slice(left,start) !== '>') return false;
    const contentStart = left + (marker ? 1 : 0);
    const selected = sliceParagraph(block,runs,contentStart,right,quoting);
    const parts = [];
    // A boundary between two blocks already renders as a paragraph break.
    if (left) parts.push(sliceParagraph(block,runs,0,left - (text[left-1] === '\n' ? 1 : 0),block.quote));
    parts.push(selected);
    if (right < text.length) parts.push(sliceParagraph(block,runs,right + (text[right] === '\n' ? 1 : 0),text.length,block.quote));
    replaceForQuote(entry,block,parts,selected,start-contentStart,end-contentStart);
    return true;
}

function toggleQuote() {
    const ctx = quoteContext();
    if (ctx) return changeQuote(ctx);
    const title = document.activeElement.closest('h1[data-field="title"]');
    if (!title) return false;
    const entry = entries.find(e => e.id === title.closest('article').dataset.id);
    const first = entry.blocks[0];
    const quote = {...paragraph(''),quote:true};
    replaceForQuote(entry,first?.type === 'text' && !first.text && !first.table ? first : null,[quote],quote,0);
    return true;
}

function quoteInput(event) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const editor = event.target.closest('.prose');
    if (!editor) return;
    const isKey = event.type === 'keydown';
    const action = isKey ? event.key : event.inputType;
    if (isKey && action === 'Enter' && event.shiftKey && editor.classList.contains('quote')) {
        event.preventDefault();
        document.execCommand('insertLineBreak');
        return;
    }
    if (isKey && (event.shiftKey || !['Enter','Backspace',' '].includes(action))) return;
    const isQuote = editor.classList.contains('quote');
    if (!isQuote) {
        if (!(action === ' ' || action === 'insertText' && event.data === ' ')) return;
        const sel = getSelection();
        if (!sel.isCollapsed || sel.anchorNode?.nodeType === Node.TEXT_NODE &&
            sel.anchorNode.data[sel.anchorOffset-1] !== '>') return;
        const ctx = quoteContext();
        if (ctx && changeQuote(ctx,true)) event.preventDefault();
        return;
    }
    if (!['Enter','Backspace','insertParagraph','deleteContentBackward'].includes(action)) return;
    const ctx = quoteContext();
    if (!ctx) return;
    if (action === 'Backspace' || action === 'deleteContentBackward') {
        if (ctx.start === 0 && ctx.end === 0) { event.preventDefault(); changeQuote(ctx); }
        return;
    }
    event.preventDefault();
    const after = sliceParagraph(ctx.block,ctx.runs,ctx.end,ctx.text.length,false);
    const parts = ctx.start ? [sliceParagraph(ctx.block,ctx.runs,0,ctx.start,true),after] : [after];
    replaceForQuote(ctx.entry,ctx.block,parts,after,0);
}
el('entries').addEventListener('keydown',quoteInput);
el('entries').addEventListener('beforeinput',quoteInput);
