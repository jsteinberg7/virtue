const entry={id:'drag',title:'Untouched title',date:'2026-01-02',blocks:[
    paragraph('Keep start'),{...paragraph('Parent'),bulletDepth:1},
    {...paragraph('Child'),bulletDepth:2},paragraph('End here')]};
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},[
    {id:'other',title:'Neighbor',date:'2026-01-01',blocks:[paragraph('Outside')]},entry]);
await frames(3);

// Send local AppKit events at actual glyph positions. Setting a DOM range
// directly would bypass WebKit’s native clamp to one editing host.
function point(index,offset) {
    const field=section(entry.id).querySelectorAll('.prose')[index];
    const caret=new Range();
    caret.setStart(...textPoint(field,offset));
    caret.collapse(true);
    const rect=caret.getBoundingClientRect();
    const x=rect.left, y=rect.top+rect.height/2;
    assert(rect.height && field.contains(document.elementFromPoint(x,y)),'Visible caret '+index+'/'+offset);
    return [x,y];
}
async function drag(from,to) {
    const direction=Math.sign(to[0]-from[0]);
    await virtueTest.mouse('down',...point(...from));
    for (let i=from[0]+direction;i!==to[0];i+=direction) await virtueTest.mouse('drag',...point(i,2));
    await virtueTest.mouse('drag',...point(...to));
    assert(getSelection().toString().includes('Child'),'Selection spans multiple blocks before the mouse button is released');
    await virtueTest.mouse('up',...point(...to));
}
function checkSelection(first,last) {
    const sel=getSelection();
    const selected=sel.toString().trim().replace(/\s+/g,' ');
    assert(selected===first+' Parent Child '+last,'Exact drag range across both bullet levels, got '+JSON.stringify(selected));
    const data=new DataTransfer();
    document.dispatchEvent(new ClipboardEvent('copy',{clipboardData:data,cancelable:true,bubbles:true}));
    const copied=data.getData('text/plain');
    assert(copied===first+'\n• Parent\n  • Child\n'+last,'Copied just the dragged text and list markers, got '+JSON.stringify(copied));
}

const first=section(entry.id).querySelector('.prose');
first.focus();
getSelection().collapse(...textPoint(first,10));
await virtueTest.key('x');
await frames();
assert(entry.blocks[0].text==='Keep startx','Typing before dragging updates the first paragraph');

await drag([0,5],[3,3]);
checkSelection('startx','End');
const before=JSON.stringify(entry);
await virtueTest.key('Backspace');
await frames();
assert(entry.blocks.length===1 && entry.blocks[0].text==='Keep  here' && entry.title==='Untouched title',
    'Backspace keeps both unselected ends and the title');
await virtueTest.history('undo');
assert(JSON.stringify(entry)===before,'One Undo restores the drag deletion and both bullet levels');

await virtueTest.history('undo');
assert(entry.blocks[0].text==='Keep start','Undo still reaches the native typing before the drag');

await drag([3,8],[0,0]);
checkSelection('Keep start','End here');
const longEntry={...entry,blocks:Array.from({length:36},(_,i)=>paragraph('Line '+i))};
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},[longEntry]);
await frames(3);
const stream=el('stream'), bounds=stream.getBoundingClientRect();
const edge=[bounds.left+bounds.width/2,bounds.bottom-2];
const from=point(0,0);
await virtueTest.mouse('down',...from);
await virtueTest.mouse('drag',...edge);
const top=stream.scrollTop, length=getSelection().toString().length;
await frames(8);
assert(stream.scrollTop>top && getSelection().toString().length>length,
    'Holding the pointer by the bottom edge scrolls the article and extends the selection');
await virtueTest.mouse('up',...edge);
const released=stream.scrollTop;
await frames(3);
assert(released===stream.scrollTop && getSelection().toString().startsWith('Line 0') &&
    [...section(entry.id).querySelectorAll('.prose')].every(field=>field.isContentEditable),
    'Releasing the mouse stops scrolling and leaves all paragraphs editable');
return 'Native forward and reverse mouse selection through nested bullets, copy, Backspace, Undo and edge scrolling.';
