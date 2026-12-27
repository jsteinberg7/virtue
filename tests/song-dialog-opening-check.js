const sample = Array(35).fill('tide').join(' ');
const journal = Array.from({length:300}, (_,i) => ({
    id:'day-'+i, date:'2020-04-04', title:'Harbor',
    blocks:Array.from({length:24}, (_,j) => ({id:'p-'+j,type:'text',text:sample}))
}));
const entry = journal[150];
entry.attachments = [{id:'track',type:'song',url:'https://music.amazon.com/tracks/B000000000',title:'On the water'}];
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},journal);
const article = section(entry.id), note = article.querySelector('.entry-songs'), add = el('entry-attachments-song');
const tray = el('entry-attachments-dialog'), picker = el('songDialog'), stream = el('stream');
const timings = [];
async function clickAndMeasure(control, visibleControl) {
    let start, elapsed;
    control.addEventListener('click',()=>{start=performance.now();},{capture:true,once:true});
    window.addEventListener('click',()=>{
        visibleControl.getBoundingClientRect();
        elapsed=performance.now()-start;
    },{once:true});
    const rect=control.getBoundingClientRect(), x=rect.left+rect.width/2, y=rect.top+rect.height/2;
    assert(control.contains(document.elementFromPoint(x,y)),'Dialog opener is visible');
    await virtueTest.mouse('down',x,y);
    await virtueTest.mouse('up',x,y);
    assert(Number.isFinite(elapsed) && elapsed<300,'An attachment panel opens in under 300 ms with 252,000 words');
    timings.push(Math.round(elapsed));
}
note.scrollIntoView({block:'center'});
await frames();
const scrollTop=stream.scrollTop;
await clickAndMeasure(note,add);
assert(tray.open && !picker.open && tray.contains(document.activeElement),'The music note opens the Songs list and puts focus inside');
const panel=tray.getBoundingClientRect(), action=add.getBoundingClientRect();
assert(panel.bottom-action.bottom>=12 && panel.right-action.right>=12,'The Add song action has padding below and beside it');
await clickAndMeasure(add,el('song-query'));
assert(tray.open && picker.open && document.activeElement===el('song-query'),'Add song opens the search field above its owning list');
await virtueTest.key('Escape'); await frames();
assert(!picker.open && tray.open && document.activeElement===add,'Escape returns from the song picker to Add song');
await virtueTest.key('Escape'); await frames();
assert(!tray.open && document.activeElement===note,'A second Escape returns to the music note');
const photos=article.querySelector('.entry-attachments');
await clickAndMeasure(photos,el('entry-attachments-files'));
assert(tray.open && el('entry-attachments-song').hidden && !el('entry-attachments-files').hidden,'The separate photo and file actions use the lightweight list');
await virtueTest.key('Escape'); await frames();
assert(!tray.open && document.activeElement===photos && Math.abs(stream.scrollTop-scrollTop)<2,'The editor keeps its place across the panels');
assert(!virtueTest.messages.some(m=>['chooseEntryAttachments','chooseSongFile','musicSearch','songMetadata'].includes(m.op)),
    'Opening a panel alone never starts a picker or music lookup');
return '252,000 words; native click to layout in ms (Songs, Add song, Photos and files): '+timings.join(', ');
