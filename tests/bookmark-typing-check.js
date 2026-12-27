const text=Array(20).fill('tide red fox ran up one new hill all day').join(' ');
const data=Array.from({length:250},(_,i)=>{
    const blocks=Array.from({length:5},()=>paragraph(text));
    const bookmarks=Array.from({length:6},(_,j)=>({id:i+'-'+j,segments:[
        {fieldId:blocks[0].id,start:j*40,end:j*40+4,raw:blocks[0].text.slice(j*40,j*40+4)}
    ]}));
    return {id:'e'+i,date:'2026-12-08',title:'Field note '+i,blocks,bookmarks};
});
const catalog={currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
loadJournal(catalog,data);
await frames(2);
const start=performance.now();
openBookmarks(); bookmarkList.getBoundingClientRect();
const openMs=Math.round(performance.now()-start), times=[];
for(const ch of 'field') {
    const tick=performance.now();
    const done=new Promise(resolve=>window.addEventListener('input',event=>{
        assert(event.isTrusted,'Typing goes through the native text field');
        bookmarkList.getBoundingClientRect();
        resolve(Math.round(performance.now()-tick));
    },{once:true}));
    await virtueTest.key(ch);times.push(await done);
}
assert(shownBookmarks.length===1500,'All matches remain available');
const mounted=bookmarkList.querySelectorAll('.bookmark-go').length;
assert(mounted<40,'A broad query keeps a bounded number of accessible rows mounted');
await virtueTest.key('ArrowUp');
assert(chosenBookmark===1499 && bookmarkList.querySelector('.chosen')?.dataset.index==='1499','Arrow keys wrap to the final bookmark');
await virtueTest.key('ArrowDown');
assert(chosenBookmark===0 && bookmarkList.querySelector('.chosen')?.dataset.index==='0','Arrow keys wrap to the first bookmark');
bookmarkList.scrollTop=bookmarkList.scrollHeight;
await frames(3);
assert(bookmarkList.querySelector('[data-index="1499"]') && bookmarkList.querySelectorAll('.bookmark-go').length<40,'The scrollbar reaches the final item');
bookmarkQuery.select();
for (const ch of '249') await virtueTest.key(ch);
assert(shownBookmarks.length===6 && bookmarkList.children.length===6,'Narrowing finds every bookmark in the last entry');
await virtueTest.key('ArrowDown'); await virtueTest.key('\r');
assert(!bookmarkDialog.open && active==='e249' && getSelection().toString()===data[249].bookmarks[1].segments[0].raw,
    'Enter opens the exact selected bookmark, including a result originally offscreen');
assert(!shownBookmarks.length && !bookmarkList.children.length,'Closing clears the private previews');
return '250,000 words, 1,500 bookmarks, native key to layout (ms) '+JSON.stringify({openMs,times,mounted});
