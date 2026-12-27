const catalog={currentId:'personal',journals:[{id:'personal',name:'Synthetic'}]};
const stamp='2026-01-01T00:00:00Z', later='2026-01-01T00:03:00Z';
const a={...paragraph('One two'),bulletDepth:1,runs:[{text:'One two',bold:true}],writingTimes:[[0,7,stamp]]};
const b=paragraph('Third');
const c={...paragraph('Four five'),bulletDepth:2,runs:[{text:'Four five',italic:true,href:'https://example.org/'}],writingTimes:[[0,9,later]]};
const child={...paragraph('Child'),bulletDepth:3};
const mark=(block,start,end)=>({fieldId:block.id,start,end,raw:block.text.slice(start,end)});
const e={id:'one',title:'Synthetic',date:'2026-01-01',blocks:[a,b,c,child],bookmarks:[
    {id:'m',kind:'revisit',note:'Note',segments:[mark(a,0,6),mark(b,0,5),mark(c,0,8)]},
    {id:'lost',segments:[mark(b,1,4)]},
    {id:'kept',segments:[mark(child,2,4)]}
]};
loadJournal(catalog,[e]);
const hosts=()=>[...section(e.id).querySelectorAll('.prose[data-field]')];
const prior=hosts();
prior[2].focus();
getSelection().setBaseAndExtent(...textPoint(prior[2],4),...textPoint(prior[0],3));
const before=JSON.stringify(e);
assert(replaceSelectedPassage(e,a,3,c,4,' / '),'Replacement accepted');
const merged=e.blocks[0], changed=JSON.stringify(e);
assert(merged.text==='One /  five' && merged.runs[0].bold && merged.runs[2].italic && merged.runs[2].href==='https://example.org/',
    'Formatting survives at both edges');
assert(quoteContext()?.start===6 && quoteContext()?.end===6 && e.blocks.length===2 && merged.bulletDepth===1 && child.bulletDepth===2,
    'One undoable edit joins nested list lines and positions the caret');
assert(merged.writingTimes[0][2]===stamp && merged.writingTimes[1][0]===3 && merged.writingTimes[1][1]===6 &&
    merged.writingTimes[2][0]===6 && merged.writingTimes[2][2]===later,'Inserted text has a fresh time and surviving text keeps its time');
assert(e.bookmarks.length===2 && e.bookmarks[0].segments.length===2 && e.bookmarks[0].segments[0].raw==='One' &&
    e.bookmarks[0].segments[1].raw===' fiv' && e.bookmarks[0].segments[1].fieldId===merged.id && e.bookmarks[0].note==='Note',
    'Bookmark segments cannot bleed into deleted or new text');
await virtueTest.history('undo');
assert(before===JSON.stringify(e) && hosts().every((h,i)=>h===prior[i]),'Undo restores hosts, bookmarks, and timing exactly');
await virtueTest.history('redo');
assert(changed===JSON.stringify(e) && quoteContext().start===6,'Redo restores edited passage and caret');
await virtueTest.history('undo');
assert(!replaceSelectedPassage(e,c,0,a,0) && !replaceSelectedPassage(e,a,0,c,300) && JSON.stringify(e)===before,
    'Reversed and stale endpoints cannot mutate the journal');
const x=paragraph('ABCDE'), y=paragraph('FGHIJ'), media={id:'photo',type:'media',items:[{type:'image',src:'photos/coast.jpg'}]};
const left={...newTableCell('t',0,0),text:'One'}, right={...newTableCell('t',0,1),text:'Two'};
e.blocks=[x,media,left,right,y];
e.bookmarks=[];
loadJournal(catalog,[e]);
const original=JSON.stringify(e), gallery=section(e.id).querySelector('.gallery');
hosts()[0].focus();
assert(replaceSelectedPassage(e,x,2,y,3,''),'Delete across objects');
assert(e.blocks[0].text==='AB' && e.blocks.at(-1).text==='IJ' && e.blocks[1]===media && gallery.isConnected &&
    e.blocks[2].table.column===0 && e.blocks[3].table.column===1 && hosts().map(n=>n.textContent).join('|')==='AB|||IJ',
    'Table shape and media survive deleting selected text');
await virtueTest.history('undo');
assert(JSON.stringify(e)===original && hosts().map(n=>n.textContent).join('|')==='ABCDE|One|Two|FGHIJ','Undo across objects');
hosts()[1].focus();
assert(replaceSelectedPassage(e,left,1,right,2,'x\r\ny') && e.blocks[2].text==='Ox\ny' && e.blocks[3].text==='o',
    'Multiline replacement into a table does not merge cells');
await virtueTest.history('undo');
assert(JSON.stringify(e)===original,'Undo across table cells');
return 'Cross-field replacement, deletion, rich text, bookmarks, timestamps, table cells, media and native undo.';
