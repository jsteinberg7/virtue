'use strict';

function bulletDepth(block) {
    return block && !block.quote && Number.isSafeInteger(block.bulletDepth) && block.bulletDepth > 0 ? block.bulletDepth : 0;
}

function renderBullet(field, block) {
    const depth = bulletDepth(block);
    field.classList.toggle('bullet',depth > 0);
    if (depth) {
        field.style.setProperty('--bullet-level',String(depth));
        field.dataset.bulletMarker = ['•','◦','▪'][(depth-1)%3];
        field.setAttribute('aria-label','Bullet, level ' + depth);
    } else {
        field.style.removeProperty('--bullet-level');
        delete field.dataset.bulletMarker;
        field.setAttribute('aria-label',block.quote ? 'Quote' : 'Entry text');
    }
}

function bulletDescendants(entry, index, depth) {
    let end = index + 1;
    while (end < entry.blocks.length && bulletDepth(entry.blocks[end]) > depth) end++;
    return entry.blocks.slice(index+1,end);
}

function shiftBullet(ctx, delta) {
    const {entry,block,field} = ctx, range = ctx.range.cloneRange(), depth = bulletDepth(block);
    const index = entry.blocks.indexOf(block);
    const subtree = [block,...bulletDescendants(entry,index,depth)];
    const levels = subtree.map(bulletDepth);
    function apply(offset) {
        const article = section(entry.id);
        if (!article || !entries.includes(entry)) return;
        const hosts = new Map(Array.from(article.querySelectorAll('.prose[data-field]'),n=>[n.dataset.field,n]));
        for (const [i,item] of subtree.entries()) {
            const level = levels[i] + offset;
            if (level > 0) item.bulletDepth = level;
            else delete item.bulletDepth;
            const host = hosts.get(item.id);
            if (host) renderBullet(host,item);
        }
        const host = hosts.get(block.id);
        if (host) {
            host.focus({preventScroll:true});
            if (host === field && field.contains(range.commonAncestorContainer)) {
                const sel = getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
            }
        }
        save();
    }
    performUndoableEdit(() => apply(0),() => apply(delta));
}

function beginBullet(ctx, typedMarker) {
    const {entry,block,runs,text,start,end} = ctx;
    const left = text.slice(0,start).lastIndexOf('\n') + 1;
    const newline = text.indexOf('\n',end), right = newline < 0 ? text.length : newline;
    if (typedMarker && (start !== end || !/^[-*]$/.test(text.slice(left,start)))) return false;
    const bodyStart = typedMarker ? start : left, parts = [];
    if (left) parts.push(sliceParagraph(block,runs,0,left-1,false));
    const item = sliceParagraph(block,runs,bodyStart,right,false);
    item.bulletDepth = 1;
    parts.push(item);
    if (right < text.length) parts.push(sliceParagraph(block,runs,right+1,text.length,false));
    replaceForQuote(entry,block,parts,item,start-bodyStart,end-bodyStart);
    return true;
}

function toggleBulletList() {
    const ctx = quoteContext();
    if (!ctx || ctx.block.quote) return false;
    const depth = bulletDepth(ctx.block);
    if (depth) shiftBullet(ctx,-depth);
    else beginBullet(ctx,false);
    return true;
}

// Each paragraph has a separate WebKit editing host. Join at the model
// boundary so native deletion can continue from the exact splice point.
function joinPreviousLine(ctx) {
    const {entry,block,field,runs} = ctx;
    const index = entry.blocks.indexOf(block);
    const prior = entry.blocks[index-1];
    if (prior?.type !== 'text' || prior.quote) return false;
    const depth = bulletDepth(block), previousDepth = bulletDepth(prior);
    // Preserve first-item unlisting. Another Backspace can then join the prose.
    if (depth && !previousDepth && ctx.text.length) return false;
    const previous = section(entry.id).querySelector('.prose[data-field="'+CSS.escape(prior.id)+'"]');
    if (!previous || previous.closest('td,th') !== field.closest('td,th')) return false;

    const joined = storeRuns(paragraph(''),[...readRuns(previous),...runs]);
    if (joined.text !== prior.text + block.text) return false;
    const offset = prior.text.length;
    if (previousDepth) joined.bulletDepth = previousDepth;
    joined.writingTimes = rangeTimes(prior.writingTimes,0,offset);
    replaceWritingTimes(joined,'writingTimes',offset,0,block.text.length,block.writingTimes || []);
    // Model a join as the inverse of a split, local to this undo step.
    const origins = new Map([[prior,{source:joined,offset:0}],[block,{source:joined,offset}]]);
    const children = depth > previousDepth ? bulletDescendants(entry,index,depth)
        .map(child=>[child,bulletDepth(child)]) : [];
    function updateChildren(merged) {
        for (const [child,level] of children) {
            child.bulletDepth = merged ? level - depth + previousDepth : level;
            const host = section(entry.id).querySelector('.prose[data-field="'+CSS.escape(child.id)+'"]');
            if (host) renderBullet(host,child);
        }
    }
    replaceParagraphs(entry,[prior,block],[joined],joined,offset,offset,{origins,updateChildren});
    return true;
}

function bulletInput(event) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const field = event.target.closest('.prose:not(.quote)');
    if (!field) return;
    const key = event.type === 'keydown', action = key ? event.key : event.inputType;
    if (!event.shiftKey && (action === 'Backspace' || action === 'deleteContentBackward')) {
        const sel = getSelection();
        if (!sel.isCollapsed || sel.anchorOffset !== 0) return;
        const ctx = quoteContext();
        if (!ctx || ctx.start !== 0 || ctx.end !== 0) return;
        if (joinPreviousLine(ctx)) event.preventDefault();
        else if (bulletDepth(ctx.block)) {
            event.preventDefault();
            shiftBullet(ctx,-1);
        }
        return;
    }
    if (!field.classList.contains('bullet')) {
        if (!(action === ' ' || action === 'insertText' && event.data === ' ')) return;
        const sel = getSelection();
        if (!sel.isCollapsed || sel.anchorNode?.nodeType === Node.TEXT_NODE &&
            !['-','*'].includes(sel.anchorNode.data[sel.anchorOffset-1])) return;
        const ctx = quoteContext();
        if (ctx && beginBullet(ctx,true)) event.preventDefault();
        return;
    }
    if (action === 'Tab') {
        const selection = selectedProse();
        if (selection) {
            event.preventDefault();
            shiftBullet({...writingFields.get(field),field,range:selection.range},event.shiftKey ? -1 : 1);
        }
        return;
    }
    if (action === 'Enter' && event.shiftKey) {
        event.preventDefault();
        document.execCommand('insertLineBreak');
        return;
    }
    if (event.shiftKey || !['Enter','insertParagraph'].includes(action)) return;
    const ctx = quoteContext();
    if (!ctx) return;
    event.preventDefault();
    if (!ctx.text.length) { shiftBullet(ctx,-1); return; }
    const left = sliceParagraph(ctx.block,ctx.runs,0,ctx.start,false);
    const right = sliceParagraph(ctx.block,ctx.runs,ctx.end,ctx.text.length,false);
    const depth = bulletDepth(ctx.block);
    left.bulletDepth = right.bulletDepth = depth;
    const descendants = ctx.start ? bulletDescendants(ctx.entry,ctx.entry.blocks.indexOf(ctx.block),depth) : [];
    replaceForQuote(ctx.entry,ctx.block,[left,right],right,0,0,descendants);
}
el('entries').addEventListener('keydown',bulletInput);
el('entries').addEventListener('beforeinput',bulletInput);
