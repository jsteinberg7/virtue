const catalog={currentId:'personal',journals:[{id:'personal',name:'Test'}]};
const item=(text,bulletDepth)=>({...paragraph(text),bulletDepth});
const sample={id:'outline',title:'Test',date:'2026-01-01',blocks:[]};
function outline(...blocks) {
    sample.blocks=blocks;
    delete sample.bookmarks;
    loadJournal(catalog,[sample]);
}
function caret(index,offset=0,end=offset) {
    const host=section(sample.id).querySelectorAll('.prose')[index];
    host.focus();
    getSelection().setBaseAndExtent(...textPoint(host,offset),...textPoint(host,end));
}
const shape=()=>sample.blocks.map(b=>bulletDepth(b)+'/'+b.text).join('|');
async function backspace() { await virtueTest.key('Backspace'); await frames(); }
outline(item('A',1),item('B',2),item('C',3),item('word',4));
caret(3);
await backspace();
assert(shape()==='1/A|2/B|3/Cword' && quoteContext().start===1 && quoteContext().block===sample.blocks[2],
    'Backspace joins the fourth level to the previous line in one press and leaves the caret at the join');
await backspace();
assert(shape()==='1/A|2/B|3/word','Further deletion works normally at the join');
await backspace();
assert(shape()==='1/A|2/Bword','Backspace continues up the list without getting stuck');
const stamp='2026-12-22T12:13:14-08:00';
const left={...item('Text',1),runs:[{text:'Text',bold:true}],writingTimes:[[0,4,stamp]]};
const right={...item('Link',2),runs:[{text:'Link',href:'https://example.org/'}],writingTimes:[[0,4,'2026-12-22T12:14:00-08:00']]};
outline(left,right,item('deep',3),item('next',2));
sample.bookmarks=[{id:'mark',kind:'revisit',note:'Remember',segments:[{fieldId:right.id,start:1,end:4,raw:'ink'}]}];
caret(1);
await backspace();
const merged=sample.blocks[0];
assert(shape()==='1/TextLink|2/deep|2/next' && merged.runs[0].bold && merged.runs[1].href==='https://example.org/',
    'Joined list item retains link, bold formatting and children without skipping a depth');
assert(sample.bookmarks[0].segments[0].start===5 && sample.bookmarks[0].segments[0].fieldId===merged.id &&
    merged.writingTimes[1][0]===4 && merged.writingTimes[1][1]===8,'Bookmarks and timestamps move with the text');
await virtueTest.history('undo');
assert(shape()==='1/Text|2/Link|3/deep|2/next' && quoteContext().block===right && quoteContext().start===0 &&
    sample.bookmarks[0].segments[0].fieldId===right.id && sample.bookmarks[0].segments[0].start===1,'Undo restores both lines, caret and bookmark');
await virtueTest.history('redo');
assert(sample.blocks[0]===merged && quoteContext().start===4 && sample.bookmarks[0].segments[0].start===5,'Redo rejoins in one step');
assert(selectCurrentEntry() && [...fieldsInWritingRange(getSelection().getRangeAt(0))].length===3,'Select All excludes title and hidden undo hosts');
outline(item('Keep',1),item('',1),item('Next',1));
caret(1);
await backspace();
assert(shape()==='1/Keep|1/Next' && quoteContext().start===4,'An empty sibling disappears and returns to the previous line');
outline(paragraph('Text'),item('Start',1));
caret(1);
await backspace();
assert(shape()==='0/Text|0/Start','First list item unlists');
await backspace();
assert(shape()==='0/TextStart' && quoteContext().start===4,'Deletion continues through the paragraph boundary');
outline(item('First',1),item('Second',1));
caret(1,0,3);
await backspace();
assert(shape()==='1/First|1/ond','Selected characters delete normally');
caret(1);
const del=new InputEvent('beforeinput',{inputType:'deleteContentBackward',bubbles:true,cancelable:true});
document.activeElement.dispatchEvent(del);
assert(del.defaultPrevented && shape()==='1/Firstond','beforeinput supports the same boundary without keydown');
outline({...item('Cell',1),table:{id:'t',row:0,column:0}},{...item('Neighbor',1),table:{id:'t',row:0,column:1}});
caret(1);
await backspace();
assert(sample.blocks.length===2 && sample.blocks[1].text==='Neighbor','Backspace cannot merge different table cells');
return 'Nested Backspace, repeated deletion, native Undo and Redo, timestamps, links, bookmarks and cell boundaries.';
