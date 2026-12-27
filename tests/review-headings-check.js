const catalog={currentId:'test',journals:[{id:'test',name:'Test'}]};
const entry=(id,...blocks)=>({id,title:'Archive '+id,date:'2022-03-01',blocks:blocks.map(x=>typeof x==='string' ? paragraph(x) : x)});
const fragment='Sample? (Tuesday,';
const plan='Plan (Monday, April 20th, at 12:03 AM):';
const full='Trip (Tuesday, May 3rd, 2022, at 8 PM):';
const controls=entry('ordinary','We talked about April 20th.','Score (4/10)','Impossible (February 30th, 2023):',
    {...paragraph(full),quote:true},{...paragraph(plan),bulletDepth:1},{...paragraph(fragment),table:{id:'t',row:0,column:0}});
const archive=entry('spring',fragment,full,'Trail (10/28/23):','4/19/2021: Early Walk:',plan+'\nNotes\n  '+plan);
loadJournal(catalog,[controls,archive]);
const before=JSON.stringify(entries);
virtueTest.clearMessages();
function review() {
    command('palette');
    commandQuery.value='review possible headings';
    commandQuery.dispatchEvent(new Event('input'));
    assert(pickerItems[0]?.id==='review-headings','The command palette finds Review possible headings');
    runRow(0);
}
review();
assert(commandDialog.open && pickerItems.length===6 && pickerItems.every(item=>item.entry===archive),
    'Review includes full, partial, yearless, hour-only and compact dates, excluding ordinary and non-prose blocks');
commandQuery.value='plan spring';
commandQuery.dispatchEvent(new Event('input'));
assert(pickerItems.length===2,'Filter combines the source title and heading text');
commandQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
commandQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
assert(!commandDialog.open && active===archive.id && getSelection().toString()===plan &&
    chatSelection()[0].segments[0].start===archive.blocks.at(-1).text.lastIndexOf(plan),
    'Keyboard navigation selects the exact later occurrence');
assert(JSON.stringify(entries)===before && !virtueTest.messages.some(m=>['save','startAgentTurn','chatAgentTool'].includes(m.op)),
    'Review does not edit or ask a model');
loadJournal(catalog,[entry('many',...Array(85).fill(full))]);
review();
assert(pickerItems.length===41,'Pages keep the result list bounded');
runRow(40); runRow(40);
assert(pickerItems.length===6 && commandResults.textContent.includes('81–85 of 85'),'All headings are reachable');
dismissPalette();
loadJournal(catalog,[controls]);
review();
assert(!pickerItems.length && commandResults.textContent.includes('No possible headings'),'A fresh check clears previous results');
return 'Read-only review of possible missed headings, filtering, paging and exact jumps';
