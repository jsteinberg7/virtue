const journal={currentId:'demo',journals:[{id:'demo',name:'Demo'}]};
const entry={id:'body',title:'Title',date:'2026-02-01',blocks:[
    paragraph('First part'),{...paragraph('Second'),bulletDepth:1},paragraph('Third part')]};
loadJournal(journal,[entry]);
function fields(){return [...section(entry.id).querySelectorAll('.prose[data-field]')]}
function partial(){
    const [a,,b]=fields();
    a.focus();
    setPassageRange(passagePoint(a,6),passagePoint(b,5));
}
function clip(kind,text) {
    const data=new DataTransfer();
    if (text) data.setData('text/plain',text);
    document.activeElement.dispatchEvent(new ClipboardEvent(kind,{bubbles:true,cancelable:true,clipboardData:data}));
    return data.getData('text/plain');
}
const first=JSON.stringify(entry);
partial();
assert(clip('cut')==='part\n• Second\nThird' && entry.blocks[0].text==='First  part','Cut exact passage');
await virtueTest.history('undo');
assert(JSON.stringify(entry)===first,'Undo cut');
partial();
clip('paste','fresh');
assert(entry.blocks.length===1 && entry.blocks[0].text==='First fresh part','Replace by paste');
await virtueTest.history('undo');
partial();
await virtueTest.key('x');
await frames();
assert(entry.blocks.length===1 && entry.blocks[0].text==='First x part','Replace by typing, got '+entry.blocks.map(b=>b.text));
await virtueTest.history('undo');
assert(JSON.stringify(entry)===first,'Undo replacement');
fields()[1].focus();
selectCurrentEntry();
await virtueTest.key('y');
await frames();
assert(entry.title==='Title' && entry.blocks.length===1 && entry.blocks[0].text==='y','Cmd+A and type replaces only body');
await virtueTest.history('undo');
assert(JSON.stringify(entry)===first,'Undo full replacement');
return 'Cut, paste and typing over a partial selection or the whole entry, undo and title protection.';
