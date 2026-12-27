'use strict';

function webLink(value) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\x00-\x1f]/u.test(value)) return null;
    try {
        const u = new URL(value);
        return u.hostname && !u.username && !u.password ? u.href : null;
    } catch { return null; }
}

function highlightColor(value) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : null;
}

function highlightInk(color) {
    const [r,g,b] = color.slice(1).match(/../g).map(hex => {
        const channel = parseInt(hex,16)/255;
        return channel <= 0.04045 ? channel/12.92 : ((channel+0.055)/1.055)**2.4;
    });
    // Choose whichever of black and white gives the higher WCAG contrast ratio.
    return 0.2126*r + 0.7152*g + 0.0722*b > 0.179 ? '#000' : '#fff';
}

function pushRun(runs, text, style = {}) {
    if (!text) return;
    const last = runs.at(-1);
    if (last && last.bold === style.bold && last.italic === style.italic && last.href === style.href &&
        last.softBreak === style.softBreak && last.highlightColor === style.highlightColor) last.text += text;
    else runs.push({text, ...style});
}

// Only supported run attributes enter journal data. Source highlights carry an explicit color.
function readRuns(root, positions) {
    const runs = [];
    let offset = 0;
    function emit(text, style) {
        pushRun(runs,text,style);
        offset += text.length;
    }
    function traverse(el, inherited) {
        const children = [...el.childNodes];
        const boundaries = positions && [offset];
        if (positions) positions.set(el,boundaries);
        let previousBlock = false;
        for (const [index, child] of children.entries()) {
            if (positions) boundaries[index] = offset;
            if (child.nodeType === Node.TEXT_NODE) {
                if (previousBlock) emit('\n');
                if (positions) positions.set(child,offset);
                // In a pre-wrap editing host WebKit uses a literal newline for
                // Shift+Return and a block boundary for an ordinary Return.
                if (child.data.includes('\n')) {
                    for (const part of child.data.split(/(\n+)/)) {
                        emit(part,part.startsWith('\n') ? {...inherited,softBreak:true} : inherited);
                    }
                } else emit(child.data,inherited);
                previousBlock = false;
                continue;
            }
            if (child.nodeType !== Node.ELEMENT_NODE) continue;
            const tag = child.tagName;
            const block = ['DIV','P','LI'].includes(tag);
            if (index && (block || previousBlock)) emit('\n');
            previousBlock = block;
            if (tag === 'BR') {
                // A final br is WebKit's caret placeholder on an empty last line.
                if (positions) positions.set(child,[offset]);
                if (index < children.length - 1) emit('\n',{...inherited,softBreak:true});
                continue;
            }
            const style = {...inherited};
            const color = highlightColor(child.dataset.highlightColor);
            if (color) style.highlightColor = color;
            if (['B','STRONG'].includes(tag) || child.style.fontWeight === 'bold' || Number(child.style.fontWeight) >= 600) style.bold = true;
            if (child.style.fontWeight === 'normal' || child.style.fontWeight === '400') delete style.bold;
            if (['I','EM'].includes(tag) || child.style.fontStyle === 'italic') style.italic = true;
            if (child.style.fontStyle === 'normal') delete style.italic;
            if (tag === 'A') {
                const href = webLink(child.getAttribute('href'));
                if (href) style.href = href;
            }
            traverse(child, style);
        }
        if (positions) boundaries[children.length] = offset;
    }
    traverse(root, {});
    return runs;
}

function runBoundary(positions, offset) {
    for (const [node, start] of positions) {
        if (typeof start === 'number' && offset >= start && offset <= start + node.length)
            return [node, offset - start];
    }
    for (const [node, boundaries] of positions) {
        if (!Array.isArray(boundaries)) continue;
        const index = boundaries.indexOf(offset);
        if (index >= 0) return [node, index];
    }
    return null;
}

function storeRuns(block, runs) {
    block.text = runs.map(r => r.text).join('');
    if (runs.some(r => r.bold || r.italic || r.href || r.softBreak || highlightColor(r.highlightColor))) block.runs = runs;
    else delete block.runs;
    return block;
}

function renderedRun(run) {
    let content = document.createTextNode(run.text);
    const color = highlightColor(run.highlightColor);
    if (color) {
        const mark = document.createElement('mark');
        mark.dataset.highlightColor = color;
        mark.style.setProperty('--source-highlight',color);
        mark.style.setProperty('--source-highlight-ink',highlightInk(color));
        mark.append(content);
        content = mark;
    }
    for (const [on, tag] of [[run.bold === true,'strong'],[run.italic === true,'em'],[webLink(run.href),'a']]) {
        if (!on) continue;
        const wrapper = document.createElement(tag);
        if (tag === 'a') { wrapper.href = on; wrapper.title = '⌘-click to open ' + on; }
        wrapper.append(content);
        content = wrapper;
    }
    return content;
}

function storeTitleRuns(entry, field) {
    const runs = [];
    for (const run of readRuns(field))
        pushRun(runs,run.text,run.highlightColor ? {highlightColor:run.highlightColor} : {});
    entry.title = runs.map(r=>r.text).join('');
    if (runs.some(r=>r.highlightColor)) entry.titleRuns = runs;
    else delete entry.titleRuns;
}

function renderTextBlock(field, block) {
    const hasRuns = Array.isArray(block.runs) && block.runs.every(r => r && typeof r.text === 'string') &&
        block.runs.map(r=>r.text).join('') === block.text;
    appendParagraphRuns(field,hasRuns ? block.runs : [{text:block.text}]);
}

function appendParagraphRuns(field, runs) {
    const multiline = runs.some(r => !r.softBreak && r.text.includes('\n'));
    let line = multiline ? field.appendChild(document.createElement('div')) : field;
    function endLine() {
        if (!line.lastChild || line.lastChild.textContent.endsWith('\n')) line.append(document.createElement('br'));
    }
    for (const run of runs) {
        const pieces = run.softBreak ? [run.text] : run.text.split('\n');
        for (const [index,text] of pieces.entries()) {
            if (index) {
                endLine();
                line = field.appendChild(document.createElement('div'));
            }
            if (text) line.append(renderedRun({...run,text}));
        }
    }
    if (multiline || line.lastChild) endLine();
}

function selectedProse() {
    const sel = getSelection();
    if (!sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const element = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
    const field = element.closest('#entries .prose');
    if (!field || !field.contains(range.endContainer) || document.activeElement !== field) return null;
    return {field, range, element};
}

function virtueFormat(kind) {
    if (!['bold','italic'].includes(kind) || !selectedProse()) return false;
    document.execCommand('styleWithCSS', false, false);
    return document.execCommand(kind, false);
}

let capturedLink = null;
function virtueLinkTarget() {
    capturedLink = null;
    const context = selectedProse();
    if (!context) return null;
    const {field,element} = context, range = context.range.cloneRange();
    const anchor = element.closest('a');
    if (anchor && anchor.contains(range.endContainer)) range.selectNodeContents(anchor);
    capturedLink = {field,range};
    return {url:anchor?.getAttribute('href') || '', label:range.toString()};
}

function virtueSetLink(value) {
    const url = typeof value === 'string' ? value.trim() : '';
    const href = webLink(url);
    if (url && !href) return false;
    if (!capturedLink || !capturedLink.field.isConnected) return false;
    const {field,range} = capturedLink;
    if (!field.contains(range.startContainer) || !field.contains(range.endContainer)) return false;
    capturedLink = null;
    field.focus({preventScroll:true});
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    if (!href) return document.execCommand('unlink',false);
    if (!range.collapsed) return document.execCommand('createLink',false,href);
    const link = renderedRun({text:url,href});
    return document.execCommand('insertHTML',false,link.outerHTML);
}

function pasteProse(text) {
    // Paste plain text in the editor's current typeface; turn literal web URLs
    // into clickable links without importing the source application's HTML.
    text = text.replace(/\r\n?/g,'\n');
    const segments = [], urls = /https?:\/\/[^\s<>"']+/giu;
    let pos=0;
    for (const m of text.matchAll(urls)) {
        let label=m[0].replace(/[.,!?;:]+$/u,'');
        while (label.endsWith(')') && label.split(')').length > label.split('(').length) label=label.slice(0,-1);
        const href=webLink(label);
        if (!href) continue;
        segments.push({text:text.slice(pos,m.index)}, {text:label,href});
        pos=m.index+label.length;
    }
    if (!segments.length) { document.execCommand('insertText',false,text); return; }
    segments.push({text:text.slice(pos)});
    const safe=document.createElement('div');
    // WebKit's clipboard fragment convention joins the first and last
    // paragraphs to the surrounding text while preserving edge newlines.
    const edgeBreak = () => Object.assign(document.createElement('br'),{className:'Apple-interchange-newline'});
    const leading = text.startsWith('\n'), trailing = text.endsWith('\n');
    if (leading) segments[0].text = segments[0].text.slice(1);
    if (trailing) segments.at(-1).text = segments.at(-1).text.slice(0,-1);
    appendParagraphRuns(safe,segments);
    if (leading) safe.prepend(edgeBreak());
    if (trailing) safe.append(edgeBreak());
    document.execCommand('insertHTML',false,safe.innerHTML);
}

document.getElementById('entries').addEventListener('click', e=>{
    const a=e.target.closest('.prose a[href]');
    if (!a) return;
    e.preventDefault();
    const url=webLink(a.getAttribute('href'));
    if (e.metaKey && url) post({op:'openLink',url});
});
document.getElementById('entries').addEventListener('drop',e=>{
    const body=e.target.closest('.prose');
    if (!body || !e.dataTransfer || e.dataTransfer.files.length) return;
    e.preventDefault();
    const position=document.caretRangeFromPoint(e.clientX,e.clientY);
    if (!position || !body.contains(position.startContainer)) return;
    body.focus();const selection=getSelection();selection.removeAllRanges();selection.addRange(position);
    pasteProse(e.dataTransfer.getData('text/plain'));
});
