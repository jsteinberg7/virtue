const entry = {id:'day',date:'2026-05-10',title:'Example',blocks:[paragraph('Before'),paragraph('After')]};
const catalog = {currentId:'personal',journals:[{id:'personal',name:'Example'}]};
loadJournal(catalog,[entry]);
const article = section(entry.id), prose = article.querySelector('.prose');
prose.focus();
getSelection().setBaseAndExtent(prose.firstChild,1,prose.firstChild,4);
el('insert-menu-button').click();
el('insert-drawing').click();
const dialog = () => el('drawing-dialog');
const action = name => dialog().querySelector('[data-action="'+name+'"]');
assert(dialog().open && !el('insert-menu').matches(':popover-open'),'Insert opens the drawing sheet');
command('new');
assert(entries.length===1 && current()===entry,'Sheet blocks unrelated journal commands');
action('cancel').click();
assert(!dialog() && getSelection().toString()==='efo' && entry.blocks.length===2,'Cancel preserves selection and paragraph');
function draw() {
    const canvas = dialog().querySelector('canvas'), rect = canvas.getBoundingClientRect();
    for (const type of ['pointerdown','pointerup']) canvas.dispatchEvent(new PointerEvent(type,{
        clientX:rect.x+rect.width/2,clientY:rect.y+rect.height/2,button:0,pointerId:2,bubbles:true
    }));
    action('insert').click();
    return virtueTest.messages.findLast(m=>m.op==='saveDrawing');
}
command('drawing');
const request = draw();
assert(request.entryId===entry.id && request.journalId===catalog.currentId &&
    request.png.startsWith('data:image/png;base64,'),'Send canvas PNG to the correct open library');
finishDrawing('stale',null);
assert(action('insert').disabled,'A stale reply cannot interrupt the save');
finishDrawing(request.requestId,{});
await frames();
assert(!action('insert').disabled && entry.blocks.length===2,'Failed write keeps the canvas open and leaves the journal untouched');
const item = {type:'image',name:'Drawing',src:'../media/'+uid()+'.png'};
action('insert').click();
const respond = () => finishDrawing(virtueTest.messages.findLast(m=>m.op==='saveDrawing').requestId,item);
respond();
await frames();
const snapshot = virtueTest.messages.findLast(m=>m.op==='save').snapshot;
assert(!dialog() && JSON.parse(snapshot)[0].blocks[1].items[0].src===item.src &&
    !snapshot.includes('base64') && entry.blocks[0].text==='Before' && entry.blocks[2].text==='After',
    'Drawing insert saves only the image reference and leaves the selected text intact');
assert(article.querySelector('.gallery img')?.alt==='Drawing','Inline drawing opens in gallery');
await virtueTest.history('undo');
assert(!article.querySelector('.gallery') && entry.blocks.length===2 && entry.blocks[0].text==='Before','Undo drawing insertion');
await virtueTest.history('redo');
assert(article.querySelector('.gallery') && entry.blocks[1].items[0].src===item.src,'Redo reuses saved image');
const end = article.querySelectorAll('.prose')[1];
end.focus();
command('drawing');
draw();
respond();
await frames();
assert(entry.blocks.length===5 && entry.blocks.at(-1).text==='' && document.activeElement.dataset.field===entry.blocks.at(-1).id,
    'The last paragraph gains a writing space after the sketch');
await virtueTest.history('undo');
assert(entry.blocks.length===3 && entry.blocks.at(-1).text==='After','Undo removes added trailing space with drawing');
return 'Draw menu, command, caret, failed write, autosave and native undo/redo';
