const noon=new Date(2026,7,15,15,40);
const OldDate=Date;
window.Date=class extends OldDate {
    constructor(...args) { if (args.length) super(...args); else super(noon); }
    static now() { return noon.getTime(); }
};
const data={id:'test',title:'Demo',date:dateKey(noon),blocks:[{...paragraph('Morning notes'),writingTimes:[[0,13,localWritingTime(noon)]]}]};
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},[data]);
await frames(4);
const offer=()=>document.querySelector('.time-break-suggestion button');
assert(!offer(),'No suggestion on original typing session');
noon.setHours(18);
window.dispatchEvent(new Event('focus'));
await frames(4);
assert(offer() && offer().textContent.includes('6:40'),'Returning in the evening offers a divider');
const click=async el=>{
    const box=el.getBoundingClientRect();
    const x=box.left+box.width/2,y=box.top+box.height/2;
    assert(document.elementFromPoint(x,y)===el,'Button is visible');
    await virtueTest.mouse('down',x,y); await virtueTest.mouse('up',x,y); await frames(4);
};
await click(offer());
assert(!offer() && data.blocks[1].type==='timeBreak','Click the evening suggestion');
await virtueTest.key('X');
await frames(4);
assert(data.blocks[2].text.toLowerCase()==='x','Type immediately after accepting the break');
command('ideas'); await frames(3);
await virtueTest.key('a');
await virtueTest.key('b');
await virtueTest.key('\r');
await frames(3);
assert(virtueTest.messages.findLast(m=>m.op==='ideas')?.text==='ab','Return saves an idea without changing the active entry');
window.Date=OldDate;
return 'Native mouse, focus after pause, immediate writing and keyboard idea capture';
