const catalog={currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
const records=Array.from({length:5},(_,i)=>({
    id:'past-'+i, date:'2000-02-0'+(i+1), title:'Day '+(i+1), blocks:[paragraph('A short entry.')]
}));
const future={id:'future',date:(new Date().getFullYear()+1)+'-01-01',title:'Looking ahead',blocks:[paragraph('One more entry.')]};
const stream=el('stream');
const row=id=>el('index-entry-'+id);
function visibleArticles() {
    const view=stream.getBoundingClientRect();
    return [...el('entries').querySelectorAll('article')].filter(article=>{
        const box=article.getBoundingClientRect();
        return box.height && box.bottom>view.top+1 && box.top<view.bottom-1;
    });
}
function checkPage(entry,stage) {
    const article=section(entry.id), title=article.querySelector('h1');
    const view=stream.getBoundingClientRect(), top=article.getBoundingClientRect().top;
    const visible=visibleArticles().map(a=>a.dataset.id);
    assert(visible.length===1 && visible[0]===entry.id,stage+' shows only the new entry. Visible: '+visible.join(', '));
    assert(Math.abs(top-view.top)<=1,stage+' aligns the new entry to the top of the writing pane ('+(top-view.top)+' px)');
    const titleBox=title.getBoundingClientRect(), dateBox=article.querySelector('time').getBoundingClientRect();
    assert(dateBox.top>=view.top-1 && dateBox.bottom<=titleBox.top+1 && titleBox.top-view.top<100,
        stage+' shows the title and its date at the top');
}
async function pressKey(key) {
    await virtueTest.key(key);
    await frames(2);
}
for (const order of ['oldest','newest']) {
    for (const middle of [false,true]) {
        setTimelineOrder(order);
        loadJournal(catalog,structuredClone(middle ? records.concat(future) : records));
        row('past-2').click();
        el('newEntry').click();
        await frames(3);
        const entry=current(), article=section(entry.id), stage=order+(middle?' between dates':' with only past entries');
        assert(entry.awaitingWriting && row(entry.id).getAttribute('aria-current')==='true',
            stage+' selects the draft in the sidebar');
        assert(!!article.previousElementSibling===(middle || order==='oldest') &&
            !!article.nextElementSibling===(middle || order==='newest'),stage+' places the draft in chronological order');
        assert(document.activeElement===article.querySelector('h1'),stage+' focuses the title immediately');
        checkPage(entry,stage);

        await pressKey('T');
        assert(entry.title==='T' && !entry.awaitingWriting,stage+' sends the first keystroke to the title');
        checkPage(entry,stage+' after writing starts');
        await pressKey('\r');
        await pressKey('B');
        assert(entry.blocks[0].text==='B' && document.activeElement===article.querySelector('.prose'),
            stage+' continues in the body after Return');

        // Inline insertion rebuilds the article and restores the caret to a new paragraph.
        insertMedia([{type:'image',name:'Synthetic offline attachment'}],null);
        await frames(3);
        assert(!article.isConnected && section(entry.id).contains(document.activeElement),stage+' restores the editor after refresh');
        await pressKey('C');
        assert(entry.blocks.at(-1).text==='C',stage+' accepts typing after refreshing the article');
        checkPage(entry,stage+' after refreshing the article');

        const originalHeight=stream.clientHeight;
        document.body.style.height=(document.body.clientHeight-110)+'px';
        await frames(3);
        assert(stream.clientHeight<originalHeight-100,stage+' shrinks the writing pane');
        checkPage(entry,stage+' in the smaller pane');
        document.body.style.height='';
        await frames(3);
        checkPage(entry,stage+' after expanding the pane again');

        const older=section('past-4'), offset=older.getBoundingClientRect().top-stream.getBoundingClientRect().top;
        assert(order==='oldest'?offset<0:offset>0,stage+' puts the previous day in the expected scroll direction');
        stream.scrollBy(0,offset);
        await frames(3);
        assert(active==='past-4' && visibleArticles().includes(older) && row('past-4').getAttribute('aria-current')==='true',
            stage+' allows scrolling directly from the new page to the previous day');

        row('past-2').click();
        await pressKey('ArrowDown');
        const neighbor=order==='oldest'?'past-3':'past-1';
        assert(active===neighbor && document.activeElement===row(neighbor) &&
            visibleArticles().includes(section(neighbor)),stage+' allows keyboard navigation back through existing entries');
    }
}

if (!matchMedia('(max-width:600px)').matches && sidebarWidthLimit()>=380) {
    setTimelineOrder('oldest');
    loadJournal(catalog,records.map(entry=>({...entry,blocks:[paragraph('A synthetic sentence long enough to wrap several times. '.repeat(8))]})));
    el('newEntry').click();
    await frames(3);
    const entry=current(), first=section('past-0'), originalHeight=first.offsetHeight;
    setSidebarLayout(380,false);
    await frames(3);
    assert(first.offsetHeight>originalHeight,'A wider sidebar wraps older paragraphs onto more lines');
    checkPage(entry,'After older paragraphs wrap');
    setSidebarLayout(220,false);
    await frames(3);
    checkPage(entry,'After widening the writing pane again');
}

command('newFocus');
await frames(3);
const zenEntry=current();
assert(journalIsFocused() && document.activeElement===section(zenEntry.id).querySelector('.prose'),
    'New Zen entry puts the caret directly in the body');
await pressKey('Z');
assert(zenEntry.blocks[0].text==='Z' && visibleArticles().length===1,'Zen keeps the entry isolated while typing');
await pressKey('Escape');
assert(!journalIsFocused() && active===zenEntry.id,'Escape returns to the same new entry in the regular timeline');
return 'Isolated new pages at both ends and between dates, title and body typing, article refresh, resizing, sidebar navigation and Zen.';
