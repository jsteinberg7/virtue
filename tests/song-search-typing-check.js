const prose = Array(50).fill('tide').join(' ');
const entriesFixture = Array.from({length:250},(_,i)=>({
    id:'day-'+i,title:'Evening walk',date:'2026-12-07',
    blocks:Array.from({length:20},(_,j)=>({id:'p-'+j,type:'text',text:prose}))
}));
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},entriesFixture);
const entry = section('day-80'), note = entry.querySelector('.entry-songs'), field = entry.querySelector('.prose');
const query = el('song-query'), results = el('song-results'), status = el('song-search-status');
field.focus({preventScroll:true}); getSelection().collapse(field.firstChild,0);
note.scrollIntoView({block:'center'}); await frames();
let pressed, openTime;
note.addEventListener('click',()=>{pressed=performance.now();},{capture:true,once:true});
window.addEventListener('click',()=>{
    query.getBoundingClientRect();
    openTime=performance.now()-pressed;
},{once:true});
const box = note.getBoundingClientRect(), x = box.left+box.width/2, y = box.top+box.height/2;
await virtueTest.mouse('down',x,y); await virtueTest.mouse('up',x,y);
assert(Number.isFinite(openTime) && document.activeElement===query,'Clicking the entry’s music note opens a focused search field');
const scroll = el('stream').scrollTop;
const keyTimes = [];
async function type(text) {
    for (const ch of text) {
        const got = new Promise(resolve=>query.addEventListener('input',resolve,{once:true}));
        const start=performance.now();
        await virtueTest.key(ch); await got;
        query.getBoundingClientRect();
        keyTimes.push(performance.now()-start);
    }
}
const requests = () => virtueTest.messages.filter(m=>m.op==='musicSearch');
async function requestFor(text) {
    for (let i=0;i<100;i++) {
        const request=requests().findLast(m=>m.query===text);
        if (request) return request;
        await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw Error('Search request missing for '+text);
}
const tracks=Array.from({length:12},(_,i)=>({
    title:'Across the water '+i,artist:'Sample',trackId:String(100+i),url:'https://music.apple.com/us/song/'+(100+i)
}));
await type('the');
musicSearchResult((await requestFor('the')).id,tracks,'');
assert(results.children.length===tracks.length,'The first catalog response fills the picker');

const queryAll=results.querySelectorAll;
let scans=0,mutations=0;
const updates=new MutationObserver(records=>{mutations+=records.length;});
updates.observe(results,{childList:true,subtree:true});
updates.observe(status,{childList:true,subtree:true,characterData:true});
results.querySelectorAll=function(...args){scans++;return queryAll.apply(this,args);};
try { await type(' strokes'); }
finally {
    delete results.querySelectorAll;
    mutations+=updates.takeRecords().length;
    updates.disconnect();
}
assert(query.value==='the strokes' && document.activeElement===query && el('stream').scrollTop===scroll,
    'Native typing preserves the query, focus and journal scroll position');
assert(scans===0 && mutations<8,'Ordinary typing skips result-button scans and repeated status or result rewrites');
query.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(el('songDialog').open && !entriesFixture[80].attachments?.length,'An old result cannot be attached while refining a query');

const old = await requestFor('the strokes');
await type(' live');
const latest = await requestFor('the strokes live');
musicSearchResult(old.id,[{...tracks[0],title:'Stale recording'}],'');
assert(!results.textContent.includes('Stale recording'),'An out-of-order response does not replace the current choices');
musicSearchResult(latest.id,[{...tracks[0],title:'Live recording'}],'');
query.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
assert(document.activeElement?.matches('.song-result-add') && document.activeElement.textContent.includes('Live recording'),
    'Keyboard navigation reaches a result from the latest query');
query.focus();
const beforeComposition = requests().length;
query.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
query.value='ほ';
query.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
await new Promise(resolve=>setTimeout(resolve,475));
assert(requests().length===beforeComposition,'An unfinished composition stays in the field without searching');
query.value='ほし';
query.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'ほし'}));
query.dispatchEvent(new InputEvent('input',{bubbles:true}));
const committed=await requestFor('ほし');
assert(requests().length===beforeComposition+1,'Completing a composition schedules one search');
dismissSong();
musicSearchResult(committed.id,tracks,'');
assert(!el('songDialog').open && !results.children.length,'A late response after closing the picker stays discarded');
assert(!virtueTest.messages.some(m=>m.op==='save' || m.op==='songMetadata'),'Searching leaves journal data untouched');
return '250,000 words; native note click to layout '+Math.round(openTime)+' ms; native keys to layout '+
    keyTimes.map(Math.round).join(', ')+' ms; '+mutations+' result/status mutations and '+scans+' result-button scans while refining.';
