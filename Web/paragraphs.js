'use strict';

function setParagraphIndent(enabled) {
    document.documentElement.classList.toggle('flush-paragraphs',enabled === false);
}

function toggleParagraphIndent() {
    const enabled = document.documentElement.classList.contains('flush-paragraphs');
    setParagraphIndent(enabled);
    post({op:'paragraphIndent',enabled});
}

function clearEntryBody(entry,text = '') {
    const article = section(entry.id), original = document.activeElement;
    const replacement = paragraph(text.replace(/\r\n?/g,'\n')), editor = field(entry,replacement);
    const stamp = localWritingTime();
    if (replacement.text.length) replacement.writingTimes = [[0,replacement.text.length,stamp]];
    let blocks, fields, tables, embeds, marks;
    function apply(clear) {
        if (!article.isConnected || !entries.includes(entry)) return;
        if (clear) {
            // Redo of an earlier insertion may have rebuilt a table or gallery.
            blocks = entry.blocks;
            fields = article.querySelectorAll('.prose[data-field]');
            tables = Array.from(article.querySelectorAll('.journal-table'),table => [table,table.dataset.tableId]);
            const byId = new Map(blocks.map(block=>[block.id,block]));
            embeds = Array.from(article.querySelectorAll('h1 ~ [data-block], .journal-table [data-block]'),host => {
                const slot = document.createComment('');
                if (host.contains(servicePlayback?.card ?? null)) stopServicePlayback();
                if (host.contains(openSongPlayer?.button ?? null)) closeSongPlayer();
                unloadLocalMedia(host);
                host.replaceWith(slot);
                return [slot,byId.get(host.dataset.block)];
            });
            marks = (entry.bookmarks || []).flatMap((mark,index) =>
                mark.segments.some(s=>s.fieldId!=='title') ? [{mark,index,segments:mark.segments}] : []);
            for (const {mark} of marks) mark.segments = mark.segments.filter(s=>s.fieldId==='title');
            if (marks.length) entry.bookmarks = entry.bookmarks.filter(mark=>mark.segments.length);
            entry.blocks = [replacement];
            if (replacement.text.trim()) recordWritingStart(entry,stamp);
            if (!editor.isConnected) article.append(editor);
        } else {
            entry.blocks = blocks;
            for (const [slot,block] of embeds) slot.replaceWith(renderEntryBlock(entry,block));
            for (const {mark,index,segments} of marks) {
                mark.segments = segments;
                if (!entry.bookmarks.includes(mark)) entry.bookmarks.splice(index,0,mark);
            }
        }
        for (const host of fields) showParagraph(host,!clear);
        for (const [table,id] of tables) {
            table.hidden = clear;
            table.classList.toggle('journal-table',!clear);
            if (clear) delete table.dataset.tableId;
            else table.dataset.tableId = id;
        }
        showParagraph(editor,clear);
        const focus = clear ? editor : original.isConnected ? original : fields[0];
        focus.focus({preventScroll:true});
        if (clear) getSelection().collapse(...textPoint(editor,replacement.text.length));
        else selectCurrentEntry();
        focus.scrollIntoView({block:'nearest'});
        if (marks.length) marksChanged(entry);
        if (embeds.length) scheduleEntryPlayer();
        if (!el('searchBar').hidden) scan();
        save();
    }
    return performUndoableEdit(()=>apply(false),()=>apply(true),()=>editor.remove());
}

// WebKit cannot safely edit across independent editing hosts. Keep each table
// cell and each side of an embedded object separate while joining ordinary prose.
function replaceSelectedPassage(entry, first, start, last, end, replacementText = '') {
    const article = section(entry.id), left = entry.blocks.indexOf(first), right = entry.blocks.indexOf(last);
    if (!article || !entries.includes(entry) || left < 0 || left >= right ||
        first.type !== 'text' || last.type !== 'text' || typeof replacementText !== 'string' ||
        !Number.isInteger(start) || start < 0 || start > first.text.length ||
        !Number.isInteger(end) || end < 0 || end > last.text.length) return false;
    const text = replacementText.replace(/\r\n?/g,'\n'), caret = start + text.length;
    const before = entry.blocks.slice(left,right+1), after = [], groups = [];
    const hosts = () => new Map(Array.from(article.querySelectorAll('.prose[data-field]'),n=>[n.dataset.field,n]));
    const live = hosts(), removed = new Set();
    let group;
    for (const block of before) {
        if (block.type !== 'text') {
            after.push(block);
            group = null;
            continue;
        }
        const host = live.get(block.id);
        if (!host || writingFields.get(host)?.block !== block) return false;
        if (!group || host.parentNode !== group.nodes[0].parentNode) {
            group = {block:paragraph(''),nodes:[]};
            if (block.table) group.block.table = block.table;
            groups.push(group);
            after.push(group.block);
        }
        removed.add(block.id);
        group.nodes.push(host);
    }
    const head = groups[0].block, tail = groups.at(-1).block;
    const prefix = sliceParagraphRuns(readRuns(live.get(first.id)),0,start);
    const suffix = sliceParagraphRuns(readRuns(live.get(last.id)),end,last.text.length);
    const stamp = localWritingTime();
    if (text) prefix.push({text});
    if (head === tail) prefix.push(...suffix);
    storeRuns(head,prefix);
    if (head !== tail) storeRuns(tail,suffix);
    const shift = head === tail ? caret : 0;
    if (head.text.slice(0,caret) !== first.text.slice(0,start)+text || tail.text.slice(shift) !== last.text.slice(end)) return false;
    head.writingTimes = rangeTimes(first.writingTimes,0,start);
    replaceWritingTimes(head,'writingTimes',start,0,text.length,text ? [[0,text.length,stamp]] : []);
    replaceWritingTimes(tail,'writingTimes',shift,0,last.text.length-end,rangeTimes(last.writingTimes,end,last.text.length));
    const style = (target,source) => {
        if (source.quote) target.quote = true;
        if (bulletDepth(source)) target.bulletDepth = bulletDepth(source);
    };
    const removeLines = !start && !end && !text && head===tail;
    style(head,removeLines ? last : first);
    if (removeLines && bulletDepth(head)) {
        const depth = Math.min(bulletDepth(head),1+bulletDepth(entry.blocks[left-1]));
        head.bulletDepth = depth;
    }
    if (tail !== head) style(tail,last);
    const depth = bulletDepth(last);
    const children = depth > bulletDepth(tail) ? bulletDescendants(entry,right,depth).map(b=>[b,bulletDepth(b)]) : [];
    const backward = document.activeElement === live.get(last.id);
    const edges = [[first,0,start,head,0],[last,end,last.text.length,tail,shift]];
    const inserted = new Set(groups.map(g=>g.block.id));
    let marks = [];
    function mapMarks(edit) {
        const ids = edit ? removed : inserted;
        const touched = (entry.bookmarks || []).flatMap((mark,index)=>
            mark.segments.some(s=>ids.has(s.fieldId)) ? [{mark,index,segments:mark.segments}] : []);
        for (const {mark,segments} of touched) {
            mark.segments = segments.flatMap(s=>{
                if (!ids.has(s.fieldId)) return [s];
                return edges.flatMap(([original,a,b,updated,base])=>{
                    const source = edit ? original : updated, dest = edit ? updated : original;
                    if (s.fieldId !== source.id) return [];
                    const delta = edit ? base-a : a-base;
                    const start = Math.max(edit ? a : base,s.start) + delta;
                    const end = Math.min(edit ? b : base+b-a,s.end) + delta;
                    return start < end ? [{fieldId:dest.id,start,end,raw:dest.text.slice(start,end)}] : [];
                });
            });
        }
        if (touched.length) entry.bookmarks = entry.bookmarks.filter(m=>m.segments.length);
        // Restore clipped and completely removed segments on the inverse step.
        for (const {mark,index,segments} of marks) {
            mark.segments = segments;
            if (!entry.bookmarks.includes(mark)) entry.bookmarks.splice(index,0,mark);
        }
        marks = touched;
    }
    function apply(edit) {
        const from = edit ? before : after, to = edit ? after : before;
        const index = entry.blocks.indexOf(from[0]);
        if (!article.isConnected || !entries.includes(entry) || index < 0 ||
            !from.every((block,i)=>entry.blocks[index+i]===block)) return;
        const visible = hosts();
        for (const g of groups) {
            // Other structural history steps can rebuild table cells.
            if (edit) g.nodes = g.nodes.map(n=>visible.get(writingFields.get(n).block.id));
            else g.editor = visible.get(g.block.id);
            if (!g.nodes.every(Boolean) || (!edit && !g.editor)) return;
        }
        for (const g of groups) {
            g.editor ??= field(entry,g.block);
            if (edit && !g.editor.isConnected) g.nodes[0].before(g.editor);
            if (!edit && !g.nodes[0].isConnected) g.editor.before(...g.nodes);
            for (const n of g.nodes) showParagraph(n,!edit);
            showParagraph(g.editor,edit);
        }
        entry.blocks.splice(index,from.length,...to);
        for (const [child,level] of children) {
            child.bulletDepth = edit ? level-depth+bulletDepth(tail) : level;
            renderBullet(visible.get(child.id),child);
        }
        mapMarks(edit);
        const firstHost = groups[0].nodes[0], lastHost = groups.at(-1).nodes.at(-1);
        const focus = edit ? groups[0].editor : backward ? lastHost : firstHost;
        focus.focus({preventScroll:true});
        if (edit) getSelection().collapse(...textPoint(focus,caret));
        else {
            const anchor = passagePoint(firstHost,start), extent = passagePoint(lastHost,end);
            setPassageRange(backward ? extent : anchor,backward ? anchor : extent);
        }
        focus.scrollIntoView({block:'nearest'});
        if (entry.bookmarks?.length || bookmarkPaint.has(entry.id)) marksChanged(entry);
        if (!el('searchBar').hidden) scan();
        if (edit && text.trim()) recordWritingStart(entry,stamp);
        save();
    }
    return performUndoableEdit(()=>apply(false),()=>apply(true),()=>groups.forEach(g=>g.editor?.remove()));
}
