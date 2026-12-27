const catalog = {journals:[{id:'personal',name:'Personal'}],currentId:'personal'};
const e = {id:'list',title:'Planning',date:'2026-12-06',blocks:[paragraph('Intro'),paragraph('-'),paragraph('Outro')]};
loadJournal(catalog,[e]);
const article = () => section(e.id);
const rows = () => [...article().querySelectorAll('.prose')];
const depths = () => entries[0].blocks.map(b=>bulletDepth(b));
const hasDepths = expected => depths().join(',')===expected;
function caret(i,start,end=start) {
    const field=rows()[i];
    field.focus();
    getSelection().setBaseAndExtent(...textPoint(field,start),...textPoint(field,end));
}
function key(key,mods={}) {
    return document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...mods}));
}
function insert(value) { document.execCommand('insertText',false,value); }
caret(1,1);
assert(!key(' ') && hasDepths('0,1,0') && document.activeElement===rows()[1], 'Typing dash-space creates a focused first-level bullet');
assert(getComputedStyle(rows()[1]).textIndent==='0px' && getComputedStyle(rows()[1],'::after').content!=='none','Bullet marker is visible with hanging indentation');
const firstItem = rows()[1], intro = rows()[0];
const firstX = () => firstItem.getBoundingClientRect().left;
const startX = firstX(), indent = parseFloat(getComputedStyle(intro).textIndent);
const step = parseFloat(getComputedStyle(firstItem,'::after').width);
assert(indent > 0 && Math.abs(startX-step-intro.getBoundingClientRect().left-indent)<1,
    'The first marker starts at the indented paragraph edge');
setParagraphIndent(false);
assert(Math.abs(firstX()-step-intro.getBoundingClientRect().left)<1,'Flush paragraphs keep the marker at the left margin');
setParagraphIndent(true);
await virtueTest.key('\t');
await frames();
assert(hasDepths('0,2,0') && Math.abs(firstX()-startX-step)<1 && document.activeElement===firstItem,
    'Tab moves the empty first item one level and keeps focus');
key('Tab');
assert(hasDepths('0,3,0'),'Repeated Tab indents a standalone bullet');
key('Tab',{shiftKey:true});
await virtueTest.key('\t',{shift:true});
await frames();
assert(hasDepths('0,1,0') && firstX()===startX,'Shift-Tab returns one level at a time to the original position');
insert('Parent');
await virtueTest.key('\t');
await frames();
assert(hasDepths('0,2,0') && rows()[1].textContent==='Parent' &&
    getSelection().anchorOffset===6 && document.activeElement===rows()[1],
    'Tab after typing in the first bullet moves the whole item without inserting a tab or losing the caret');
await virtueTest.key('\t',{shift:true});
await frames();
assert(hasDepths('0,1,0') && getSelection().anchorOffset===6,'Shift-Tab preserves the caret after typing');
key('Enter');
insert('Child');
key('Tab');
key('Enter');
insert('Grandchild');
key('Tab');
key('Enter');
insert('Second grandchild');
key('Enter');
assert(hasDepths('0,1,2,3,3,3,0'),'Return continues at the current level and Tab reaches two nested levels');
key('Enter');
assert(hasDepths('0,1,2,3,3,2,0'),'Return on an empty nested item backs out by one level');
key('Enter');
insert('Other root');
assert(hasDepths('0,1,2,3,3,1,0'),'An empty item can return to the list root');
caret(2,3);
await frames();
key('Tab',{shiftKey:true});
assert(hasDepths('0,1,1,2,2,1,0') && getSelection().toString()==='' && document.activeElement===rows()[2],
    'Outdenting a parent carries all descendants and leaves neighboring branches in place');
await frames();
await virtueTest.history('undo');
assert(hasDepths('0,1,2,3,3,1,0'),'Native undo restores subtree depths');
await virtueTest.history('redo');
assert(hasDepths('0,1,1,2,2,1,0'),'Native redo reapplies the subtree outdent');
key('Tab');
assert(hasDepths('0,1,2,3,3,1,0'),'Indenting a parent carries its descendants');
caret(5,10);
key('Enter',{shiftKey:true});
insert('Soft');
assert(e.blocks[5].text.endsWith('\nSoft') && depths().length===7 && e.blocks[5].runs.some(r=>r.softBreak),
    'Shift-Return keeps a soft line break in the same item');
const saved=JSON.parse(JSON.stringify(entries));
loadJournal(catalog,saved);
assert(hasDepths('0,1,2,3,3,1,0') && rows()[3].getAttribute('aria-label')==='Bullet, level 3' &&
    entries[0].blocks[5].text.endsWith('\nSoft') && entries[0].blocks[6].text==='Outro','Reload preserves hierarchy and ordinary surrounding prose');
caret(1,0);
key('Backspace');
assert(hasDepths('0,0,1,2,2,1,0'),'Backspace at the beginning of a root item outdents its descendants into a valid list');
const stamp = '2026-12-06T10:00:00-08:00';
const rich = {id:'rich',title:'Rich text',date:'2026-12-06',blocks:[
    {id:'rich-block',type:'text',bulletDepth:1,text:'AlphaBeta',runs:[
        {text:'Alpha',bold:true},{text:'Beta',italic:true,href:'https://example.org/'}],
        writingTimes:[[0,9,stamp]]}],
    bookmarks:[{id:'saved',segments:[{fieldId:'rich-block',start:2,end:7,raw:'phaBe'}]}]};
loadJournal(catalog,[rich]);
const editable=section(rich.id).querySelector('.prose');
editable.focus();
getSelection().collapse(...textPoint(editable,5));
key('Enter');
assert(rich.blocks.length===2 && rich.blocks[1].bulletDepth===1 && rich.blocks[0].runs[0].bold &&
    rich.blocks[1].runs[0].href==='https://example.org/' && rich.blocks[1].writingTimes[0][2]===stamp &&
    rich.bookmarks[0].segments.map(s=>s.raw).join('')==='phaBe','Splitting preserves rich runs, character timestamps and bookmarked text');
await frames();
await virtueTest.history('undo');
assert(rich.blocks.length===1 && rich.blocks[0].id==='rich-block' && rich.bookmarks[0].segments[0].raw==='phaBe',
    'Undo reunites the original text block and bookmark');
const plain={id:'plain',date:'2026-12-06',title:'Mixed',blocks:[paragraph('Preceding paragraph\n*')]};
loadJournal(catalog,[plain]);
const host=section('plain').querySelector('.prose');
host.focus(); getSelection().collapse(...textPoint(host,plain.blocks[0].text.length));
key(' ');
assert(plain.blocks.length===2 && plain.blocks[0].text==='Preceding paragraph' && plain.blocks[1].bulletDepth===1 && !plain.blocks[1].text,
    'An asterisk at the start of a new line converts only that line');
key('Enter');
assert(!plain.blocks[1].bulletDepth && !document.activeElement.classList.contains('bullet'),'Empty Return exits a root item');
command('palette');
commandQuery.value='bulleted list';
commandQuery.dispatchEvent(new Event('input',{bubbles:true}));
commandQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(!commandDialog.open && plain.blocks[1].bulletDepth===1 && document.activeElement.classList.contains('bullet'),
    'Choosing Bulleted list in the command palette restores the editor selection and starts a list');
const parent=Object.assign(paragraph('AlphaBeta'),{bulletDepth:1}), child=Object.assign(paragraph('Nested'),{bulletDepth:2}),
    grandchild=Object.assign(paragraph('Deep'),{bulletDepth:3}), next=Object.assign(paragraph('Sibling'),{bulletDepth:1});
const family={id:'family',title:'Outline',date:'2026-12-06',blocks:[parent,child,grandchild,next]};
loadJournal(catalog,[family]);
const familyFields=()=>[...section('family').querySelectorAll('.prose')];
function familyCaret(index,offset) {
    const field=familyFields()[index]; field.focus(); getSelection().collapse(...textPoint(field,offset));
}
familyCaret(0,5);
key('Tab');
assert(hasDepths('2,3,4,1') && quoteContext().start===5,'Tab on the first block moves only its subtree and keeps the caret');
await virtueTest.history('undo');
assert(hasDepths('1,2,3,1') && quoteContext().start===5,'One undo restores the first subtree and caret');
key('Enter');
assert(family.blocks.map(b=>b.text).join('|')==='Alpha|Nested|Deep|Beta|Sibling' &&
    family.blocks[1]===child && family.blocks[2]===grandchild && document.activeElement===familyFields()[3] &&
    familyFields().every((field,i)=>field.dataset.field===family.blocks[i].id),'Splitting a parent keeps both generations of children and moves the caret to its new sibling');
familyCaret(3,2);
const multiline=new DataTransfer(); multiline.setData('text/plain',' first\r\nsecond\nhttps://example.org/last ');
document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:multiline,bubbles:true,cancelable:true}));
assert(family.blocks[3].text==='Be first\nsecond\nhttps://example.org/last ta' && family.blocks[3].runs.some(r=>r.href==='https://example.org/last') &&
    family.blocks[4]===next && hasDepths('1,2,3,1,1'),'Multiline paste keeps every character, the surrounding item and nearby branches');
familyCaret(0,5);
key('Enter');
assert(family.blocks[0].text==='Alpha' && family.blocks[1]===child && family.blocks[2]===grandchild && family.blocks[3].text==='' &&
    document.activeElement===familyFields()[3],'Return after a parent continues the list beyond its descendants');
familyCaret(0,0);
key('Enter');
assert(family.blocks[0].text==='' && family.blocks[1].text==='Alpha' && family.blocks[2]===child && family.blocks[3]===grandchild,
    'Return before a parent inserts above it and keeps descendants with the populated parent');
const clipped=Object.assign(paragraph('before selected after'),{bulletDepth:1}), bookmarked={id:'clipped',title:'Memo',date:'2026-12-06',blocks:[clipped],
    bookmarks:[{id:'remember',segments:[{fieldId:clipped.id,start:7,end:15,raw:'selected'}]}]};
loadJournal(catalog,[bookmarked]);
const clipHost=section(bookmarked.id).querySelector('.prose'); clipHost.focus();
getSelection().setBaseAndExtent(...textPoint(clipHost,7),...textPoint(clipHost,15));
key('Enter');
assert(bookmarked.blocks.map(b=>b.text).join('|')==='before | after' && !bookmarked.bookmarks.length,'Return replaces only the selected text');
await frames();
await virtueTest.history('undo');
assert(bookmarked.blocks.length===1 && bookmarked.blocks[0]===clipped && bookmarked.bookmarks[0]?.segments[0].raw==='selected',
    'Undo restores the original paragraph and its wholly selected bookmark');
return 'List markers, two nested levels, subtree moves, parent splits, multiline paste, native undo/redo, rich splits and reload.';
