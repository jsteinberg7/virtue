const catalog={currentId:'personal',journals:[{id:'personal',name:'Personal'}]};
const e={id:'entry',title:'A title',date:'2026-01-02',blocks:[
    paragraph('First paragraph'),{...paragraph('Parent'),bulletDepth:1},{...paragraph('Child'),bulletDepth:2},
    {...newTableCell('table',0,0),text:'Left'},{...newTableCell('table',0,1),text:'Right'},
    {id:'photo',type:'media',items:[{type:'image',src:'photos/coast.jpg'}]},paragraph('Last paragraph')]};
e.bookmarks=[{id:'highlight',segments:[{fieldId:'title',start:0,end:1,raw:'A'},
    {fieldId:e.blocks[2].id,start:0,end:5,raw:'Child'}]}];
loadJournal(catalog,[{id:'older',title:'Other',date:'2026-01-01',blocks:[paragraph('Outside')]},e,
    {id:'newer',title:'Other',date:'2026-01-03',blocks:[paragraph('Outside')]}]);
const article=section(e.id), hosts=()=>[...article.querySelectorAll('[data-field]')];
function selectFrom(host) {
    host.focus(); getSelection().collapse(...textPoint(host,0));
    const event=new KeyboardEvent('keydown',{key:'a',metaKey:true,bubbles:true,cancelable:true});
    host.dispatchEvent(event);
    return event.defaultPrevented;
}
const title=hosts()[0];
title.focus();
assert(!selectCurrentEntry(),'Title keeps native Select All');
for (const host of hosts().slice(1)) {
    assert(selectFrom(host),'Select All shortcut handled');
    await frames();
    const selection=getSelection(), range=selection.getRangeAt(0), text=selection.toString();
    assert(!text.includes('A title') && text.includes('First paragraph') && text.includes('Child') && text.includes('Last paragraph') &&
        !text.includes('Outside') && !text.includes('2026'), 'Select only the focused entry body, from '+host.dataset.field+' got '+text);
    assert([...fieldsInWritingRange(range)].length===6,'Each live body field included once, including table cells');
    const data=new DataTransfer();
    document.dispatchEvent(new ClipboardEvent('copy',{clipboardData:data,cancelable:true,bubbles:true}));
    assert(data.getData('text/plain')==='First paragraph\n• Parent\n  • Child\nLeft\tRight\nLast paragraph',
        'Clean body copy with nested list and table. Got '+JSON.stringify(data.getData('text/plain')));
}
const child=hosts()[3];
child.focus(); getSelection().collapse(...textPoint(child,5));
document.execCommand('insertText',false,'!');
const before=JSON.stringify(e);
selectFrom(child);
await virtueTest.key('Backspace');
await frames();
const empty=()=>e.title==='A title' && e.blocks.length===1 && e.blocks[0].text==='' && hosts().length===2 &&
    !article.querySelector('.journal-table,.gallery') && e.bookmarks[0].segments.length===1;
assert(empty() && quoteContext().block===e.blocks[0],'Backspace clears just the body, leaving an editable blank paragraph');
await virtueTest.history('undo');
assert(JSON.stringify(e)===before && article.querySelector('.gallery img') && article.querySelector('.journal-table') &&
    hosts()[3]===child,'Undo restores the body, formatting, table, bookmarks and photo');
await virtueTest.history('undo');
assert(e.blocks[2].text==='Child','Undo before Clear still reaches typing in the bullet');
await virtueTest.history('redo');
await virtueTest.history('redo');
assert(empty(),'Redo clears the body again');
await virtueTest.history('undo');
selectFrom(hosts()[1]);
const del=new InputEvent('beforeinput',{inputType:'deleteContentBackward',bubbles:true,cancelable:true});
document.activeElement.dispatchEvent(del);
assert(del.defaultPrevented && empty(),'Delete via beforeinput clears the selected body');
document.execCommand('insertText',false,'Replacement');
assert(e.blocks[0].text==='Replacement','Typing after Clear edits the blank paragraph');
await virtueTest.history('undo');
await virtueTest.history('undo');
await virtueTest.history('redo');
await virtueTest.history('redo');
assert(e.blocks[0].text==='Replacement','Redo replays typing after clearing');
title.focus();
document.execCommand('selectAll');
assert(getSelection().toString()==='A title','Native title selection is scoped to the title');
await virtueTest.key('Backspace'); await frames();
assert(e.title==='' && e.blocks[0].text==='Replacement','Deleting a selected title leaves the body intact');
selectFrom(hosts()[1]);
await virtueTest.key('Backspace'); await frames();
assert(e.blocks.length===1 && e.blocks[0].text==='', 'Clear also works on a single paragraph');
await virtueTest.history('undo');
assert(e.blocks[0].text==='Replacement','Undo restores a single paragraph');
loadJournal(catalog,[]);
selectCurrentEntry();
await virtueTest.key('Backspace'); await frames();
assert(emptyJournalDraft,'Select All and Backspace in an empty journal does not create an entry');
const input = document.body.appendChild(document.createElement('input'));
input.value='Search term'; input.focus();
assert(!selectCurrentEntry(),'Input retains native select all');
input.remove();
return 'Body Select All, copy, Backspace, native Undo and Redo, title and input scope.';
