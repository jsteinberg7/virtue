const catalog={journals:[{id:'synthetic',name:'Tables'}],currentId:'synthetic'};
const tableId='imported';
const cell=(text,row,column,extra={})=>({...paragraph(text),table:{id:tableId,row,column,...extra}});
const header=cell('Tides',0,0,{header:true,colSpan:2,fill:'#162D4A'});
const merged=cell('North',1,0,{rowSpan:2}), multi=cell('South',1,1), detail=cell('Bay',1,1), end=cell('East',2,1);
const media={type:'media',id:uid(),table:{...multi.table},items:[{name:'Fixture',type:'image',src:'photos/shore.jpg'}]};
const entry={id:'tables',title:'Synthetic',date:'2026-05-20',blocks:[paragraph('Before'),header,merged,multi,media,detail,end,paragraph('After')]};
loadJournal(catalog,[entry]);
const article=()=>section('tables'), table=()=>article().querySelector('table');
const host=block=>article().querySelector('[data-field="'+block.id+'"]');
const press=(key,shiftKey=false)=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true}));
assert(table().rows.length===3 && table().rows[0].cells[0].tagName==='TH' && table().rows[0].cells[0].colSpan===2 &&
    table().rows[1].cells[0].rowSpan===2 && table().rows[2].cells.length===1,'Imported table preserves headers and horizontal and vertical merges');
assert(getComputedStyle(table().rows[0].cells[0]).backgroundColor==='rgb(22, 45, 74)' &&
    table().rows[1].cells[1].querySelectorAll('.prose,.gallery').length===3,'Cell shading and ordered text and media render in their original cells');
host(multi).focus(); getSelection().collapse(host(multi),0);
document.execCommand('insertText',false,'Far ');
assert(multi.text==='Far South' && multi.table.column===1 && detail.text==='Bay','Typing edits the original cell field');
press('Tab');
assert(document.activeElement===host(end),'Tab moves to the next cell across a merged row');
press('Tab',true);
assert(document.activeElement===host(multi),'Shift-Tab returns to the previous cell');
assert(adjacentField(host(detail),true)===host(end),'Down moves between cells in the same logical column');
press('Tab'); press('Tab');
assert(table().rows.length===4 && document.activeElement===table().rows[3].cells[0].firstElementChild,'Tab at the end adds a row and focuses its first cell');
article().querySelectorAll('.table-controls button')[1].click();
assert(table().rows[0].cells[1].dataset.column==='2' && table().rows[3].cells.length===3 &&
       table().rows[2].cells[1].dataset.column==='2','Adding a column keeps merged cells and appends to each row');
await frames(); await virtueTest.history('undo');
assert(table().rows[3].cells.length===2 && host(multi).textContent==='Far South','Undo removes the added column and keeps existing edits');
await virtueTest.history('redo');
assert(table().rows[3].cells.length===3,'Redo restores the added column');
const trailing=entry.blocks.at(-1);
host(trailing).focus();
command('table');
assert(article().querySelectorAll('table').length===2 && article().querySelectorAll('table')[1].rows.length===2 &&
    document.activeElement===article().querySelectorAll('table')[1].querySelector('.prose'),'Insert table creates a second editable grid and focuses its first cell');
flushJournalSave(true);
const saved=JSON.parse(virtueTest.messages.filter(m=>m.op==='save').at(-1).snapshot);
loadJournal(catalog,saved);
assert(article().querySelectorAll('table').length===2 && table().rows.length===4 && table().rows[0].cells[0].colSpan===2 &&
    host(multi).textContent==='Far South' && table().rows[1].cells[1].querySelector('img'),'Saving and reopening restores the full edited table and media');
const rich=host(multi);
rich.focus();
getSelection().setBaseAndExtent(...textPoint(rich,4),...textPoint(rich,9));
command('quote');
assert(table().rows[1].cells[1].querySelector('blockquote')?.textContent==='South' &&
    current().blocks.find(b=>b.quote)?.table.column===1,'Formatting part of a cell keeps its paragraph blocks inside the original cell');
await frames(); await virtueTest.history('undo');
assert(!!host(multi) && !table().querySelector('blockquote[data-field]'),'Undoing a cell format restores the original paragraph in place');
const restored=current(), beforeRemoval=JSON.stringify(restored.blocks);
restored.bookmarks=[
    {id:'all-inside',kind:'revisit',note:'Check tides',segments:[{fieldId:multi.id,start:0,end:3,raw:'Far'}]},
    {id:'mixed',segments:[{fieldId:restored.blocks[0].id,start:0,end:6,raw:'Before'},
                         {fieldId:header.id,start:0,end:5,raw:'Tides'}]}
];
marksChanged(restored);
const beforeMarks=JSON.stringify(restored.bookmarks);
article().querySelector('.delete-table').click();
assert(article().querySelectorAll('table').length===1 && !host(multi) && restored.bookmarks.length===1 &&
    restored.bookmarks[0].segments[0].raw==='Before' && restored.bookmarks[0].segments.length===1,'Deleting a reopened table removes only the selected table and its saved ranges');
await frames(); await virtueTest.history('undo');
assert(JSON.stringify(restored.blocks)===beforeRemoval && JSON.stringify(restored.bookmarks)===beforeMarks &&
    host(multi).textContent==='Far South' && table().rows[0].cells[0].colSpan===2,'Undo restores the table contents, merged cells, styles, media and saved passages');
const sparse={id:'sparse',title:'Sparse table',date:'2026-05-20',blocks:[cell('A',0,0,{rowSpan:2}),cell('D',1,2)]};
loadJournal(catalog,[sparse]);
const sparseRow=section('sparse').querySelector('table').rows[1];
assert(sparseRow.cells.length===2 && sparseRow.cells[0].classList.contains('table-gap') &&
    sparseRow.cells[0].colSpan===1 && sparseRow.cells[1].dataset.column==='2','Skipped grid columns render beside a vertical merge');
command('table-delete');
assert(sparse.blocks.length===1 && !sparse.blocks[0].table && document.activeElement.dataset.field===sparse.blocks[0].id,
    'Deleting the only table leaves a focused editable paragraph');
return 'Imported spans, shading, multi-block cells, text edits, keyboard navigation, add row and column, undo, creation and persistence.';
