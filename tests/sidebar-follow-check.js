const catalog={currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
const records=Array.from({length:96},(_,i)=>({
    id:'day-'+i, title:'Visit '+i, date:(2010+Math.floor(i/12))+'-'+String(i%12+1).padStart(2,'0')+'-05',
    blocks:i%12===5 ? Array.from({length:8},(_,n)=>paragraph('Longer entry, paragraph '+n+'.')) : [paragraph('A short entry.')]
}));
const stream=el('stream'), index=el('index'), toggle=el('sidebar-toggle');
function row(id) { return el('index-entry-'+id); }
function inView(id) {
    const box=row(id).getBoundingClientRect(), view=index.getBoundingClientRect();
    return box.width>0 && box.height>0 && box.top>=view.top-1 && box.bottom<=view.bottom+1 &&
        box.left>=view.left-1 && box.right<=view.right+1;
}
function activeIs(id) {
    return active===id && section(id).classList.contains('current-entry') && row(id).classList.contains('active') &&
        row(id).getAttribute('aria-current')==='true' && index.querySelectorAll('[aria-current="true"]').length===1;
}
async function scrollBody(y) {
    stream.scrollTop=y;
    stream.dispatchEvent(new Event('scroll'));
    await frames(3);
}
function articleTop(id) {
    return stream.scrollTop+section(id).getBoundingClientRect().top-stream.getBoundingClientRect().top;
}
for (const order of ['oldest','newest']) {
    setTimelineOrder(order);
    loadJournal(catalog,structuredClone(records));
    await frames(3);
    const ids=Array.from(el('entries').children,entry=>entry.dataset.id);
    assert(ids[0]===records[order==='oldest' ? 0 : records.length-1].id,'The test starts in '+order+' order');
    const newest=records.at(-1).id, newestBox=section(newest).querySelector('h1').getBoundingClientRect();
    const streamBox=stream.getBoundingClientRect();
    assert(activeIs(newest) && inView(newest) && newestBox.top>=streamBox.top-1 && newestBox.bottom<=streamBox.bottom+1 &&
        document.activeElement===section(newest).querySelector('.prose'),
        'Opening shows the newest title and sidebar row with its editor focused in '+order+' order');
    const caret=document.activeElement, selection=getSelection(), node=selection.anchorNode, offset=selection.anchorOffset;
    const caretIntact=()=>document.activeElement===caret && selection.anchorNode===node && selection.anchorOffset===offset;
    const destination=ids[73], earlier=ids[16], last=ids.at(-1);
    assert(!inView(destination),'The later row starts outside the sidebar in '+order+' order');
    await scrollBody(articleTop(destination));
    assert(activeIs(destination) && inView(destination) && caretIntact(),
        'Scrolling the writing pane down reveals its active sidebar row without taking the caret in '+order+' order');
    assert(!inView(earlier),'The earlier row is beyond the opposite edge after scrolling');
    await scrollBody(articleTop(earlier));
    assert(activeIs(earlier) && inView(earlier) && caretIntact(),
        'Scrolling back up brings the active sidebar row into view in '+order+' order');

    const bodyTop=stream.scrollTop;
    index.scrollTop=index.scrollHeight;
    index.scrollLeft=index.scrollWidth;
    index.dispatchEvent(new Event('scroll'));
    await frames(3);
    assert(!inView(earlier) && activeIs(earlier) && stream.scrollTop===bodyTop && caretIntact(),
        'Browsing the sidebar alone can leave the current row without moving the writing pane or its caret');
    await scrollBody(stream.scrollHeight);
    const lastBox=section(last).getBoundingClientRect();
    assert(Math.abs(stream.scrollHeight-stream.clientHeight-stream.scrollTop)<=2 && lastBox.top>streamBox.top+60,
        'The short final entry shares the bottom viewport with earlier entries');
    assert(activeIs(last) && inView(last) && caretIntact(),'At the end of the writing pane the short final entry is selected and visible');
    await scrollBody(0);
    assert(activeIs(ids[0]) && inView(ids[0]) && caretIntact(),'Returning to the top reveals the first row again');

    toggle.click(); await frames(2);
    assert(toggle.getAttribute('aria-expanded')==='false','The sidebar is collapsed for the hidden-list case');
    await scrollBody(articleTop(destination));
    assert(activeIs(destination) && caretIntact(),'The editor tracks the active entry while the sidebar is collapsed');
    toggle.click(); await frames(3);
    assert(toggle.getAttribute('aria-expanded')==='true' && inView(destination) && activeIs(destination) && caretIntact(),
        'Reopening the sidebar reveals the row reached while it was hidden without moving focus');
}
setTimelineOrder('oldest');
const illustrated=structuredClone(records);
illustrated[0].blocks.push({type:'media',id:'gallery',items:[{type:'image',src:'photos/coast.jpg',name:'Demo coast'}]});
loadJournal(catalog,illustrated);
const photo=section(illustrated[0].id).querySelector('img');
await photo.decode();
await frames(3);
const title=section(illustrated.at(-1).id).querySelector('h1').getBoundingClientRect(), view=stream.getBoundingClientRect();
assert(activeIs(illustrated.at(-1).id) && title.top>=view.top-1 && title.bottom<=view.bottom+1,
    'Earlier inline photos can finish loading without pushing the newest title out of view');
return 'Long-journal sidebar following in both directions and sort orders, short terminal entries, independent rail browsing, stable caret, and reopening.';
