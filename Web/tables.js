'use strict';

function tableCellInfo(block) {
    const cell = block?.table;
    return cell && typeof cell.id === 'string' && cell.id &&
        Number.isInteger(cell.row) && cell.row >= 0 && cell.row < 65534 &&
        Number.isInteger(cell.column) && cell.column >= 0 && cell.column < 1000 ? cell : null;
}

function cellSpan(value, max) {
    return Number.isInteger(value) && value > 0 ? Math.min(value,max) : 1;
}

function newTableCell(id,row,column) {
    return {...paragraph(''),table:{id,row,column}};
}

function tableExtent(blocks) {
    let rows = 0, columns = 0;
    for (const {table:cell} of blocks) {
        rows = Math.max(rows,cell.row + cellSpan(cell.rowSpan,65534-cell.row));
        columns = Math.max(columns,cell.column + cellSpan(cell.colSpan,1000-cell.column));
    }
    return {rows,columns};
}

function tableControls(entry,id) {
    const controls = node('div','table-controls');
    for (const axis of ['row','column']) {
        const add = node('button');
        add.type = 'button';
        add.textContent = 'Add ' + axis;
        add.onclick = () => extendJournalTable(entry,id,axis);
        controls.append(add);
    }
    const remove = node('button','delete-table');
    remove.type = 'button';
    remove.textContent = 'Delete table';
    remove.onclick = () => deleteJournalTable(entry,id);
    controls.append(remove);
    return controls;
}

function deleteJournalTable(entry,id) {
    const blocks = entry.blocks.filter(b=>tableCellInfo(b)?.id===id);
    const first = entry.blocks.indexOf(blocks[0]);
    if (first < 0) return;
    const following = entry.blocks[first+blocks.length];
    const removedIds = new Set(blocks.map(b=>b.id));
    const remaining = entry.blocks.filter(b=>!removedIds.has(b.id));
    const tail = remaining.at(-1)?.type==='text' ? null : paragraph('');
    const touched = (entry.bookmarks || []).flatMap((mark,index)=>
        mark.segments.some(s=>removedIds.has(s.fieldId)) ? [{mark,index,segments:mark.segments.slice()}] : []);
    const original = entry.blocks.find(b=>b.id===target && removedIds.has(b.id)) || blocks.find(b=>b.type==='text');
    function apply(remove) {
        const article = section(entry.id);
        if (!article || !entries.includes(entry)) return;
        if (remove) {
            entry.blocks = entry.blocks.filter(b=>!removedIds.has(b.id));
            for (const {mark} of touched) mark.segments=mark.segments.filter(s=>!removedIds.has(s.fieldId));
            if (touched.length) entry.bookmarks=entry.bookmarks.filter(m=>m.segments.length);
            article.querySelector('[data-table-id="'+CSS.escape(id)+'"]')?.remove();
            if (tail) { entry.blocks.push(tail); article.append(field(entry,tail)); }
            const nearby=entry.blocks.slice(first).find(b=>b.type==='text') || entry.blocks.slice().reverse().find(b=>b.type==='text');
            if (nearby) focusTableField(entry,nearby);
        } else {
            if (tail) {
                entry.blocks=entry.blocks.filter(b=>b!==tail);
                article.querySelector('[data-field="'+tail.id+'"]')?.remove();
            }
            const nextIndex=following ? entry.blocks.indexOf(following) : entry.blocks.length;
            const at=nextIndex<0 ? Math.min(first,entry.blocks.length) : nextIndex;
            entry.blocks=entry.blocks.slice(0,at).concat(blocks,entry.blocks.slice(at));
            const next=following && article.querySelector('[data-field="'+CSS.escape(following.id)+'"],[data-block="'+CSS.escape(following.id)+'"]');
            article.insertBefore(makeJournalTable(entry,blocks),next?.closest('.journal-table') || next || null);
            for (const {mark,index,segments} of touched) {
                mark.segments=segments.slice();
                if (!entry.bookmarks.includes(mark)) entry.bookmarks.splice(index,0,mark);
            }
            if (original) focusTableField(entry,original);
        }
        if (touched.length) marksChanged(entry);
        if (!el('searchBar').hidden) scan();
        save();
    }
    performUndoableEdit(()=>apply(false),()=>apply(true));
}

function makeJournalTable(entry,blocks) {
    const wrapper = node('div','journal-table');
    const id = blocks[0].table.id;
    wrapper.dataset.tableId = id;
    const viewport = node('div','table-viewport'), table = node('table');
    table.setAttribute('aria-label','Journal table');
    table.createTBody();
    viewport.append(table);
    wrapper.append(viewport,tableControls(entry,id));
    appendTableFields(entry,table,blocks);
    return wrapper;
}

function appendTableFields(entry,table,blocks) {
    const body = table.tBodies[0], {rows} = tableExtent(blocks);
    while (body.rows.length < rows) body.insertRow();
    const cells = new Map();
    for (const cell of table.querySelectorAll('[data-column]'))
        cells.set(cell.parentElement.sectionRowIndex + ':' + cell.dataset.column,cell);
    for (const block of blocks) {
        const info = block.table, key = info.row + ':' + info.column;
        let cell = cells.get(key);
        if (!cell) {
            cell = node(info.header ? 'th' : 'td');
            cell.dataset.column = info.column;
            cell.rowSpan = cellSpan(info.rowSpan,65534-info.row);
            cell.colSpan = cellSpan(info.colSpan,1000-info.column);
            if (info.header) cell.scope = 'col';
            if (/^#[0-9a-f]{6}$/i.test(info.fill)) {
                cell.style.backgroundColor = info.fill;
                const rgb = [1,3,5].map(i=>parseInt(info.fill.slice(i,i+2),16)/255)
                    .map(v=>v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
                cell.style.setProperty('--cell-ink', rgb[0]*.2126 + rgb[1]*.7152 + rgb[2]*.0722 > .179 ? '#111' : '#fff');
            }
            body.rows[info.row].append(cell);
            cells.set(key,cell);
        }
        const host = renderEntryBlock(entry,block);
        if (host) cell.append(host);
    }
    alignTableColumns(table);
}

// Word rows may start after a skipped grid column. HTML only infers the gaps
// occupied by an earlier rowspan, so supply the remaining leading cells.
function alignTableColumns(table) {
    const occupiedUntil = new Uint32Array(1000);
    for (const row of table.rows) {
        for (const gap of row.querySelectorAll('.table-gap')) gap.remove();
        let cursor = 0;
        for (const cell of Array.from(row.cells)) {
            const column = Number(cell.dataset.column);
            while (cursor < column) {
                if (occupiedUntil[cursor] > row.sectionRowIndex) { cursor++; continue; }
                const start = cursor++;
                while (cursor < column && occupiedUntil[cursor] <= row.sectionRowIndex) cursor++;
                const gap = node('td','table-gap');
                gap.colSpan = cursor-start;
                gap.setAttribute('aria-hidden','true');
                row.insertBefore(gap,cell);
            }
            cursor = column+cell.colSpan;
            occupiedUntil.fill(row.sectionRowIndex+cell.rowSpan,column,cursor);
        }
    }
}

function focusTableField(entry,block) {
    const host = section(entry.id)?.querySelector('[data-field="'+CSS.escape(block.id)+'"]');
    if (!host) return;
    host.focus({preventScroll:true});
    getSelection().collapse(host,0);
    host.scrollIntoView({block:'nearest',inline:'nearest'});
}

function insertJournalTable() {
    const entry = current();
    if (!entry) return;
    const anchor = entry.blocks.find(b=>b.id===target);
    let index = anchor ? entry.blocks.indexOf(anchor)+1 : 0;
    while (anchor?.table && entry.blocks[index]?.table?.id === anchor.table.id) index++;
    const id = uid(), cells = [newTableCell(id,0,0),newTableCell(id,0,1),newTableCell(id,1,0),newTableCell(id,1,1)];
    const tail = index === entry.blocks.length ? paragraph('') : null;
    const added = tail ? [...cells,tail] : cells;
    const following = entry.blocks[index];
    const original = document.activeElement;
    function apply(insert) {
        const article = section(entry.id);
        if (!article || !entries.includes(entry)) return;
        if (insert) {
            const at = following ? entry.blocks.indexOf(following) : entry.blocks.length;
            if (at < 0) return;
            entry.blocks.splice(at,0,...added);
            const next = following && article.querySelector('[data-field="'+CSS.escape(following.id)+'"],[data-block="'+CSS.escape(following.id)+'"]');
            const wrapper = makeJournalTable(entry,cells);
            article.insertBefore(wrapper,next?.closest('.journal-table') || next || null);
            if (tail) wrapper.after(field(entry,tail));
            recordWritingStart(entry);
            focusTableField(entry,cells[0]);
        } else {
            const at = entry.blocks.indexOf(cells[0]);
            if (at < 0) return;
            entry.blocks.splice(at,added.length);
            article.querySelector('[data-table-id="'+id+'"]')?.remove();
            if (tail) article.querySelector('[data-field="'+tail.id+'"]')?.remove();
            if (original.isConnected) original.focus({preventScroll:true});
        }
        save();
    }
    performUndoableEdit(()=>apply(false),()=>apply(true));
}

function extendJournalTable(entry,id,axis) {
    const existing = entry.blocks.filter(b=>tableCellInfo(b)?.id===id);
    if (!existing.length) return;
    const {rows,columns} = tableExtent(existing);
    const isRow = axis === 'row';
    if (isRow ? rows >= 65534 : columns >= 1000) return;
    const additions = Array.from({length:isRow ? columns : rows},(_,i)=>
        newTableCell(id,isRow ? rows : i,isRow ? i : columns));
    const expanded = existing.concat(additions).sort((a,b)=>a.table.row-b.table.row || a.table.column-b.table.column);
    const original = document.activeElement;
    function apply(grow) {
        const root = section(entry.id)?.querySelector('[data-table-id="'+CSS.escape(id)+'"] table');
        const at = entry.blocks.indexOf(existing[0]);
        if (!root || at < 0) return;
        const count = grow ? existing.length : expanded.length;
        entry.blocks = entry.blocks.slice(0,at).concat(grow ? expanded : existing,entry.blocks.slice(at+count));
        if (grow) {
            appendTableFields(entry,root,additions);
            recordWritingStart(entry);
            focusTableField(entry,additions[0]);
        } else {
            if (isRow) root.tBodies[0].deleteRow(rows);
            else for (const row of root.rows) row.querySelector('[data-column="'+columns+'"]')?.remove();
            alignTableColumns(root);
            if (original.isConnected) original.focus({preventScroll:true});
        }
        save();
    }
    performUndoableEdit(()=>apply(false),()=>apply(true));
}

function navigateTable(event) {
    if (event.key !== 'Tab' || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
    const host = event.target.closest('[data-field]'), cell = host?.closest('td,th'), wrapper = cell?.closest('.journal-table');
    if (!wrapper) return;
    const entry = writingFields.get(host)?.entry;
    if (!entry) return;
    const cells = Array.from(wrapper.querySelectorAll('[data-column]'));
    const next = cells[cells.indexOf(cell)+(event.shiftKey ? -1 : 1)];
    const destination = next?.querySelector('[data-field]');
    if (destination) {
        event.preventDefault();
        destination.focus();
        getSelection().collapse(destination,0);
    } else if (!next && !event.shiftKey) {
        event.preventDefault();
        extendJournalTable(entry,wrapper.dataset.tableId,'row');
    }
}
el('entries').addEventListener('keydown',navigateTable,true);
el('insert-table').onclick = insertJournalTable;
