'use strict';

// Timestamps describe the surviving text. A range covers one insertion or adjacent
// insertions in the same second. Journal files never contain a keystroke log.
const writingUndo = new WeakMap();
const writingTargets = new WeakMap();
const writingFields = new WeakMap();
const writingDay = new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'long',month:'long',day:'numeric',year:'numeric'});
const writingMinute = new Intl.DateTimeFormat('en-US',{timeZone:'UTC',hour:'numeric',minute:'2-digit'});
const writingSecond = new Intl.DateTimeFormat('en-US',{timeZone:'UTC',hour:'numeric',minute:'2-digit',second:'2-digit'});
function localWritingTime(date = new Date()) {
    const pad = n => String(n).padStart(2,'0');
    const offset = -date.getTimezoneOffset(), minutes = Math.abs(offset);
    return dateKey(date) + 'T' + [date.getHours(),date.getMinutes(),date.getSeconds()].map(pad).join(':')
        + (offset >= 0 ? '+' : '-') + pad(Math.floor(minutes / 60)) + ':' + pad(minutes % 60);
}

function writingTimeLabel(stamp, exact = false) {
    // Display the author's wall time even when reading the journal in a different time zone.
    const m = stamp?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?(Z|[+-]\d{2}:\d{2})?$/);
    if (!m) return '';
    const date = new Date(m[1] + 'T' + m[2] + (m[3] || ':00') + 'Z');
    if (!Number.isFinite(date.getTime())) return '';
    const day = writingDay.format(date);
    const time = (exact && m[3] ? writingSecond : writingMinute).format(date);
    const zone = exact && m[4] ? (m[4] === 'Z' ? ' UTC' : ' UTC' + m[4]) : '';
    return day + ' at ' + time + zone;
}

function renderWritingDate(label, entry) {
    const day = validEntryDate(entry.date);
    label.dateTime = day ? entry.writtenAt || day : '';
    label.textContent = day ? writingTimeLabel(entry.writtenAt) || fmt(day,{weekday:'long',month:'long',day:'numeric',year:'numeric'}) : 'Undated';
    label.tabIndex = 0;
    label.setAttribute('role','button');
    label.dataset.tip = !day ? 'Set entry date' : entry.inferredDateHeading || entry.importYearConfirmed ? 'Edit entry date' : 'Show writing times';
    label.setAttribute('aria-label',label.textContent + ', ' + label.dataset.tip.toLowerCase());
    label.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
    label.onclick = () => showWritingTimes(entry,label);
    label.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showWritingTimes(entry,label); }
    };
}

function recordWritingStart(entry, stamp = localWritingTime()) {
    if (!entry.awaitingWriting) return;
    delete entry.awaitingWriting;
    delete entry.draftCreatedAt;
    entry.writtenAt = stamp;
    entry.date = stamp.slice(0,10);
    storeTimelineEntry(entry);
    const label = section(entry.id)?.querySelector('time');
    if (label) renderWritingDate(label,entry);
    updateIndexEntry(entry);
}

function rangeTimes(spans, start, end) {
    return (spans || []).filter(s => s[0] < end && s[1] > start)
        .map(([a,b,time]) => [Math.max(start,a)-start,Math.min(end,b)-start,time]);
}

function copyWritingTimes(source, target, start) {
    if (target.text && source.text.slice(start,start + target.text.length) === target.text) {
        sliceBookmarkOrigin(source,target,start);
        const spans = rangeTimes(source.writingTimes,start,start + target.text.length);
        if (spans.length) target.writingTimes = spans;
    }
}

// Shift untouched suffixes, discard replaced characters and coalesce neighboring timestamps.
function replaceWritingTimes(holder, key, start, removed, inserted, replacement) {
    const spans = holder[key] || [], result = [];
    function append(a,b,time) {
        if (b <= a) return;
        const last = result.at(-1);
        if (last && last[1] === a && last[2] === time) last[1] = b;
        else result.push([a,b,time]);
    }
    for (const [a,b,t] of spans) {
        if (a >= start) break;
        append(a,Math.min(b,start),t);
    }
    for (const [a,b,t] of replacement) append(start+a,start+b,t);
    const end = start + removed, delta = inserted - removed;
    for (const [a,b,t] of spans) if (b > end) append(Math.max(a,end) + delta,b + delta,t);
    if (result.length) holder[key] = result;
    else delete holder[key];
}

function writingOffset(positions, node, offset) {
    const pos = positions.get(node);
    if (pos === undefined) return null;
    return Array.isArray(pos) ? pos[offset] : pos + offset;
}

function captureWritingTarget(field, event) {
    const range = event.getTargetRanges?.()[0] || (getSelection().rangeCount ? getSelection().getRangeAt(0) : null);
    writingTargets.delete(field);
    if (!range || !field.contains(range.startContainer) || !field.contains(range.endContainer)) return;
    const positions = new Map();
    readRuns(field,positions);
    const start = writingOffset(positions,range.startContainer,range.startOffset);
    const end = writingOffset(positions,range.endContainer,range.endOffset);
    if (Number.isInteger(start) && Number.isInteger(end)) writingTargets.set(field,[start,end]);
}

function writingChange(before, after, target) {
    if (target) {
        const [start,end] = target, inserted = after.length - before.length + end - start;
        if (inserted >= 0 && after.startsWith(before.slice(0,start)) && after.endsWith(before.slice(end)))
            return [start,end - start,inserted];
    }
    let start = 0, end = before.length, next = after.length;
    while (start < end && start < next && before[start] === after[start]) start++;
    while (end > start && next > start && before[end-1] === after[next-1]) { end--; next--; }
    return [start,end-start,next-start];
}

// Native undo can combine many typing events. Fingerprints match those boundaries
// without saving the original text. The transient stack contains coordinate changes only.
function writingFingerprint(text) {
    let hash = 2166136261;
    for (let i=0;i<text.length;i++) hash = Math.imul(hash ^ text.charCodeAt(i),16777619);
    return text.length + '/' + (hash >>> 0);
}

function restoreWritingTimes(holder,key,history,fingerprint,undo) {
    let index = history.cursor;
    while (undo ? index > 0 : index < history.steps.length) {
        const step = history.steps[undo ? --index : index++];
        if ((undo ? step.before : step.after) !== fingerprint) continue;
        while (history.cursor !== index) {
            const s = history.steps[undo ? --history.cursor : history.cursor++];
            if (undo) replaceWritingTimes(holder,key,s.start,s.inserted,s.removed,s.oldTimes);
            else replaceWritingTimes(holder,key,s.start,s.removed,s.inserted,s.newTimes);
        }
        return true;
    }
    return false;
}

function recordWritingEdit(entry, block, field, before, after, type) {
    const target = writingTargets.get(field);
    writingTargets.delete(field);
    if (before === after) return;
    const holder = block || entry, key = block ? 'writingTimes' : 'titleWritingTimes';
    const history = writingUndo.get(holder) || {steps:[],cursor:0};
    const undo = type === 'historyUndo', redo = type === 'historyRedo';
    const fingerprint = writingFingerprint(after);
    if ((undo || redo) && restoreWritingTimes(holder,key,history,fingerprint,undo)) return;
    const [start,removed,inserted] = writingChange(before,after,target);
    const stamp = localWritingTime();
    const oldTimes = rangeTimes(holder[key],start,start + removed);
    const newTimes = inserted && !undo && !redo ? [[0,inserted,stamp]] : [];
    replaceWritingTimes(holder,key,start,removed,inserted,newTimes);
    if (undo || redo) { writingUndo.delete(holder); return; }
    if (after.trim()) recordWritingStart(entry,stamp);
    history.steps.splice(history.cursor);
    history.steps.push({before:writingFingerprint(before),after:fingerprint,start,removed,inserted,oldTimes,newTimes});
    if (history.steps.length > 512) history.steps.shift();
    history.cursor = history.steps.length;
    writingUndo.set(holder,history);
}

const timeDialog = el('writing-times');
// TreeWalker treats articles as transparent and skips galleries, dates and other controls.
// Moving between field siblings also skips the potentially large formatted subtree inside each field.
function* fieldsInWritingRange(range) {
    const stream = el('entries');
    if (!stream.contains(range.startContainer) || !stream.contains(range.endContainer)) return;
    if (range.startContainer === range.endContainer && range.startContainer.nodeName === 'ARTICLE') {
        for (const field of range.startContainer.querySelectorAll('[data-field]')) {
            if (writingFields.has(field) && range.intersectsNode(field)) yield field;
        }
        return;
    }
    const walker = document.createTreeWalker(stream,NodeFilter.SHOW_ELEMENT,{acceptNode(element) {
        if (writingFields.has(element) && element.hasAttribute('data-field')) return NodeFilter.FILTER_ACCEPT;
        return element.tagName === 'ARTICLE' ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
    }});
    function edge(container, offset, backwards) {
        const element = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
        const field = element.closest('[data-field]');
        if (field) return field;
        if (range.collapsed) return null;
        // Select All and selections around media can have article or stream boundary points.
        const child = container.childNodes[backwards ? offset-1 : offset];
        walker.currentNode = child || container;
        if (writingFields.has(child)) return child;
        if (child?.nodeName === 'ARTICLE') {
            const nested = backwards ? walker.lastChild() : walker.firstChild();
            if (nested) return nested;
        }
        return backwards ? walker.previousSibling() : walker.nextSibling();
    }
    const first = edge(range.startContainer,range.startOffset,false);
    const last = edge(range.endContainer,range.endOffset,true);
    if (!first || !last || (first !== last && !(first.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING))) return;
    walker.currentNode = first;
    for (let field = first; field; field = walker.nextSibling()) {
        yield field;
        if (field === last) break;
    }
}

function writingFieldOffsets(field, range, length) {
    let positions;
    function offset(container, index, outside) {
        if (!field.contains(container)) return outside;
        if (container === field) {
            if (!index) return 0;
            if (index === field.childNodes.length) return length;
        }
        // In a plain paragraph, WebKit already supplies its UTF-16 string offset.
        // The same shortcut works inside an initial chain of formatting wrappers.
        if (container.nodeType === Node.TEXT_NODE) {
            let first = container;
            while (first !== field && !first.previousSibling) first = first.parentNode;
            if (first === field) return index;
        }
        if (!positions) {
            positions = new Map();
            readRuns(field,positions);
        }
        return writingOffset(positions,container,index);
    }
    return [offset(range.startContainer,range.startOffset,0),offset(range.endContainer,range.endOffset,length)];
}

// Surviving writing ranges stay sorted and non-overlapping after edits, splits and undo.
function firstWritingSpan(spans, start) {
    let low = 0, high = spans.length;
    while (low < high) {
        const mid = Math.floor((low+high)/2);
        if (spans[mid][1] <= start) low = mid+1;
        else high = mid;
    }
    return low;
}

// Edits, splits and undo replace the span array. Keep at most one summary per live array.
const wholeFieldTimes = new WeakMap();

function* inspectSelectionTime(range) {
    let tracked = 0, total = 0, first = null, last = null, firstTime = 0, lastTime = 0, work = 0;
    const selectedEntries = [];
    for (const field of fieldsInWritingRange(range)) {
        if (++work % 128 === 0) yield;
        const {entry,block} = writingFields.get(field);
        const length = ((block ? block.text : entry.title) || '').length;
        let [start,end] = writingFieldOffsets(field,range,length);
        if (start == null || end == null) continue;
        if (range.collapsed) { start = Math.min(start,Math.max(0,length-1)); end = Math.min(length,start+1); }
        if (end <= start) continue;
        if (selectedEntries.at(-1) !== entry) selectedEntries.push(entry);
        total += end - start;
        const spans = block ? block.writingTimes : entry.titleWritingTimes;
        if (!spans?.length) continue;
        const whole = start === 0 && end === length;
        let summary = whole && wholeFieldTimes.get(spans);
        if (!summary || summary.length !== length) {
            summary = {length,tracked:0,first:null,last:null,firstTime:0,lastTime:0};
            for (let i = firstWritingSpan(spans,start); i < spans.length && spans[i][0] < end; i++) {
                const [a,b,stamp] = spans[i];
                summary.tracked += Math.min(end,b)-Math.max(start,a);
                if (stamp !== summary.first && stamp !== summary.last) {
                    const time = Date.parse(stamp);
                    if (!summary.first || time < summary.firstTime) { summary.first = stamp; summary.firstTime = time; }
                    if (!summary.last || time > summary.lastTime) { summary.last = stamp; summary.lastTime = time; }
                }
                if (++work % 128 === 0) yield;
            }
            if (whole) wholeFieldTimes.set(spans,summary);
        }
        tracked += summary.tracked;
        if (summary.first && (!first || summary.firstTime < firstTime)) { first = summary.first; firstTime = summary.firstTime; }
        if (summary.last && (!last || summary.lastTime > lastTime)) { last = summary.last; lastTime = summary.lastTime; }
    }
    return total ? {first,last,partial:tracked < total,caret:range.collapsed,entries:selectedEntries} : null;
}

const compactWritingDay = new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'});

function writingClock(stamp,seconds = true) {
    const parts = stamp?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?(Z|[+-]\d{2}:\d{2})?$/);
    if (!parts) return null;
    const date = new Date(parts[1] + 'T' + parts[2] + (parts[3] || ':00') + 'Z');
    if (!Number.isFinite(date.getTime())) return null;
    return {day:compactWritingDay.format(date),clock:(seconds && parts[3] ? writingSecond : writingMinute).format(date),
            zone:parts[4] === 'Z' ? 'UTC' : parts[4] ? 'UTC'+parts[4] : ''};
}

function writingTimeRange(firstStamp, lastStamp, includeDate) {
    const first = writingClock(firstStamp), last = lastStamp !== firstStamp && writingClock(lastStamp);
    if (!first) return '';
    const separateDays = last && first.day !== last.day;
    const separateZones = last && first.zone !== last.zone;
    const clock = (point,day,zone) => (day ? point.day + ' · ' : '') + point.clock + (zone && point.zone ? ' ' + point.zone : '');
    const start = clock(first,includeDate || separateDays,separateZones);
    return last ? start + ' – ' + clock(last,separateDays,separateZones) : start;
}

function setTimeSummary(label, value, note = '') {
    el('import-year').hidden = el('import-date').hidden = true;
    el('writing-time-label').textContent = label;
    el('writing-time-details').textContent = value;
    const extra = el('writing-time-note');
    extra.hidden = !note;
    extra.textContent = note;
}

// Maintain source order for future import comparisons. Only the timeline and sidebar move.
function setEntryDate(entry, day) {
    if (!entries.includes(entry) || !validEntryDate(day) || day.startsWith('0000-') || day === entry.date) return;
    hideWritingTimes();
    const parts = partialImportHeading(entry,true);
    const previous = {date:entry.date,title:entry.title,writtenAt:entry.writtenAt,
        inferredDateHeading:entry.inferredDateHeading,importYearConfirmed:entry.importYearConfirmed};
    function apply(undo) {
        const article = section(entry.id);
        if (!article || !entries.includes(entry)) return;
        const title = entry.title;
        if (undo) {
            for (const [key,value] of Object.entries(previous)) {
                if (value === undefined) delete entry[key];
                else entry[key] = value;
            }
        } else {
            if (parts) setImportedDay(entry,parts,day);
            else entry.date = day;
            if (entry.writtenAt?.startsWith(previous.date+'T')) entry.writtenAt = day + entry.writtenAt.slice(10);
            entry.importYearConfirmed = true;
        }
        if (entry.title !== title) {
            article.querySelector('h1').textContent = entry.title;
            el('index-entry-'+entry.id).querySelector('strong').textContent = entry.title;
            paintBookmarks(entry);
        }
        const label = article.querySelector('time');
        renderWritingDate(label,entry);
        select(entry.id);
        updateIndexEntry(entry);
        label.focus({preventScroll:true});
        scrollToEntry(entry.id);
        revealIndexRow();
        save();
    }
    if (!performUndoableEdit(()=>apply(true),()=>apply(false))) apply(false);
}

function showImportDate(entry) {
    const form = el('import-date'), input = el('import-date-value'), button = form.querySelector('button');
    setTimeSummary('Entry date','',entry.inferredDateHeading && !entry.importYearConfirmed ?
        'Date inferred from nearby entries' : '');
    form.hidden = false;
    input.value = validEntryDate(entry.date);
    input.oninput = () => { button.disabled = !input.validity.valid || !validEntryDate(input.value) || input.value === entry.date; };
    input.oninput();
    form.onsubmit = event => {
        event.preventDefault();
        if (!button.disabled) setEntryDate(entry,input.value);
    };
}

function editUndatedEntry(id) {
    const entry = entries.find(item=>item.id===id);
    if (!entry || validEntryDate(entry.date) || !jumpToImportItem(id)) return false;
    hideWritingTimes();
    showWritingTimes(entry,section(id).querySelector('time'),true);
    return true;
}

function showImportYear(entry) {
    const form = el('import-year'), input = el('import-year-value'), button = form.querySelector('button');
    const parts = partialImportHeading(entry);
    const suffix = parts ? '-' + parts[2].padStart(2,'0') + '-' + parts[3].padStart(2,'0') : entry.date.slice(4);
    const label = parts ? fmt('2000'+suffix,{month:'long',day:'numeric'}) : fmt(entry.date,{month:'long',day:'numeric',year:'numeric'});
    setTimeSummary('Imported date',label,parts ? 'Year missing in the original' :
        entry.importYearConfirmed ? '' : 'Year inferred from nearby entries');
    form.hidden = false;
    input.value = entry.date.slice(0,4);
    input.oninput = () => {
        const day = input.value + suffix;
        button.disabled = input.value==='0000' || !validEntryDate(day) || day===entry.date;
    };
    input.oninput();
    form.onsubmit = event => {
        event.preventDefault();
        if (!button.disabled) setEntryDate(entry,input.value + suffix);
    };
    el('choose-import-date').onclick = () => {
        showImportDate(entry);
        placeWritingTimes();
        el('import-date-value').focus({preventScroll:true});
    };
}

function renderWritingTimes(entry, info) {
    if (!info) {
        if (incompleteWeekdayHeading(entry.inferredDateHeading)) {
            showImportDate(entry);
            return;
        }
        if (entry.inferredDateHeading || partialImportHeading(entry)) {
            showImportYear(entry);
            return;
        }
        if (!validEntryDate(entry.date) || entry.importYearConfirmed) {
            showImportDate(entry);
            return;
        }
        setTimeSummary('Entry started',writingTimeRange(entry.writtenAt,entry.writtenAt,false)
            || (entry.awaitingWriting ? 'When you start writing' : 'Time unavailable'));
        return;
    }
    let label = info.caret ? 'Text at cursor' : 'Selected text';
    if (info.entries.length > 1) label += ' · ' + info.entries.length + ' entries';
    const value = writingTimeRange(info.first,info.last,true);
    setTimeSummary(label,value || 'Time unavailable',info.partial && value ? 'Some text has no timestamp' : '');
}

let writingQuery, writingAnchor, writingTrigger;
function hideWritingTimes() {
    writingQuery = writingAnchor = writingTrigger = null;
    el('import-year').onsubmit = el('import-date').onsubmit = null;
    el('import-year-value').oninput = el('import-date-value').oninput = null;
    el('choose-import-date').onclick = null;
    timeDialog.removeAttribute('aria-busy');
    if (timeDialog.matches(':popover-open')) timeDialog.hidePopover();
}

function placeWritingTimes() {
    if (!writingAnchor || !timeDialog.matches(':popover-open')) return;
    const rect = writingAnchor.getBoundingClientRect();
    const stream = el('stream').getBoundingClientRect();
    const visible = rect.height && rect.bottom > stream.top && rect.top < stream.bottom;
    const x = visible ? rect.left : stream.left + 18;
    const bottom = visible ? rect.bottom : stream.top + 12, top = visible ? rect.top : bottom;
    const width = timeDialog.offsetWidth, height = timeDialog.offsetHeight;
    timeDialog.style.left = Math.max(8,Math.min(x,innerWidth-width-8)) + 'px';
    const y = bottom + 6 + height <= innerHeight-8 ? bottom + 6 : top - height - 6;
    timeDialog.style.top = Math.max(8,Math.min(y,innerHeight-height-8)) + 'px';
}

function showWritingTimes(entry, trigger, fullDate = false) {
    const previous = writingTrigger;
    if (timeDialog.matches(':popover-open')) {
        hideWritingTimes();
        if (!trigger || trigger === previous) return;
    }
    const selection = getSelection(), journal = entries;
    const range = !entry && selection.rangeCount && el('entries').contains(selection.anchorNode) &&
        el('entries').contains(selection.focusNode) ? selection.getRangeAt(0).cloneRange() : null;
    const fallback = entry || current();
    if (!fallback) return;
    writingTrigger = trigger || document.activeElement;
    if (range && selection.focusNode.nodeType === Node.TEXT_NODE) {
        // Only measure the active endpoint. Laying out the full range can be expensive on Select All.
        writingAnchor = document.createRange();
        writingAnchor.setStart(selection.focusNode,selection.focusOffset);
        writingAnchor.collapse(true);
    } else writingAnchor = trigger || section(fallback.id)?.querySelector('time') || el('entries');
    function display() {
        if (!timeDialog.matches(':popover-open')) timeDialog.showPopover();
        placeWritingTimes();
    }
    if (!range) {
        if (fullDate) showImportDate(fallback);
        else renderWritingTimes(fallback,null);
        display();
        if (!el('import-date').hidden) el('import-date-value').focus({preventScroll:true});
        return;
    }
    const query = inspectSelectionTime(range);
    writingQuery = query;
    function advance() {
        const deadline = performance.now() + 6;
        do {
            const step = query.next();
            if (step.done) {
                writingQuery = null;
                renderWritingTimes(fallback,step.value);
                timeDialog.removeAttribute('aria-busy');
                display();
                return;
            }
        } while (performance.now() < deadline);
        if (!timeDialog.matches(':popover-open')) {
            setTimeSummary('Selected text','Checking writing time…');
            timeDialog.setAttribute('aria-busy','true');
            display();
        }
        setTimeout(() => {
            if (writingQuery !== query) return;
            if (journal !== entries) { hideWritingTimes(); return; }
            advance();
        },0);
    }
    advance();
}

el('close-writing-times').onmousedown = event => event.preventDefault();
el('close-writing-times').onclick = () => {
    const trigger = writingTrigger, hadFocus = timeDialog.contains(document.activeElement);
    hideWritingTimes();
    if (hadFocus && trigger?.isConnected) trigger.focus({preventScroll:true});
};
window.addEventListener('keydown',event => {
    if (!timeDialog.matches(':popover-open')) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        el('close-writing-times').click();
    } else if (!timeDialog.contains(event.target) && !['Shift','Control','Meta','Alt','Tab'].includes(event.key)) hideWritingTimes();
},true);
document.addEventListener('pointerdown',event => {
    if (timeDialog.matches(':popover-open') && !timeDialog.contains(event.target) &&
        !event.target.closest('article > time,#formatTime')) hideWritingTimes();
},true);
el('entries').addEventListener('beforeinput',hideWritingTimes,true);
el('stream').addEventListener('scroll',placeWritingTimes,{passive:true});
window.addEventListener('resize',placeWritingTimes);
el('formatTime').onclick = () => { if (restoreBookmark(formatBookmark)) showWritingTimes(); };
