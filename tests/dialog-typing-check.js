// A CSS custom highlight can leak into modal headings in WebKit even when its Range
// stays inside an editor field. Read real painted pixels, including a positive control.
const rows = Array.from({length:250},(_,i) => ({
    id:'day-'+i, title:'A morning walk', date:'2026-12-07',
    blocks:Array.from({length:20},(_,j) => ({id:'line-'+j,type:'text',text:Array(50).fill('walk').join(' ')}))
}));
const first = rows[0];
first.bookmarks = [{id:'my-mark',segments:[{fieldId:'line-0',start:0,end:4,raw:'walk'}]}];
loadJournal({currentId:'m',journals:[{id:'m',name:'Sample'}]},rows);
await frames();
const field = section(first.id).querySelector('.prose');
const [highlight] = CSS.highlights.get('bookmarks');
const marked = new Range();
marked.setStart(highlight.startContainer,highlight.startOffset);
marked.setEnd(highlight.endContainer,highlight.endOffset);
const markRect = marked.getBoundingClientRect();
assert(marked.toString() === 'walk' && field.contains(marked.startContainer),'The synthetic bookmark covers only its journal passage');
const markColor = await virtueTest.dominantColor(markRect);
const fieldRect = field.getBoundingClientRect();
const fieldColor = await virtueTest.dominantColor({x:fieldRect.x+1,y:markRect.y,width:2,height:markRect.height});
assert(markColor !== fieldColor,'The bookmarked passage visibly keeps its highlight');

async function checkHeading(heading,dialog) {
    const range = new Range();
    range.selectNodeContents(heading);
    const box = range.getBoundingClientRect();
    const background = await virtueTest.dominantColor({x:box.right+6,y:box.top,width:3,height:box.height});
    const label = await virtueTest.dominantColor(box);
    assert(label === background && label !== markColor,dialog+' heading keeps its dialog background');
}
field.focus(); getSelection().collapse(field.firstChild,4);
command('bookmarks');
await frames(); await checkHeading(el('bookmark-title'),'Bookmarks');
el('bookmark-close').click();
command('song'); el('song-link-tab').click();
el('song-url').value = 'https://music.amazon.com/albums/B000000001?trackAsin=B000000002';
const name = el('song-name');
name.focus();
await frames(); await checkHeading(el('song-heading'),'Add song');

const originalQuery = document.querySelector, originalRange = journalTextRange;
let globalQueries = 0, journalSelections = 0, inputs = 0;
const times = [];
document.querySelector = function(...args) { globalQueries++; return originalQuery.apply(this,args); };
journalTextRange = function(...args) { journalSelections++; return originalRange(...args); };
const title = 'midnight';
try {
    for (const ch of title) {
        const received = new Promise(resolve => name.addEventListener('input',resolve,{once:true}));
        const start = performance.now();
        await virtueTest.key(ch);
        await received;
        times.push(performance.now()-start);
        inputs++;
    }
    await frames();
} finally {
    document.querySelector = originalQuery;
    journalTextRange = originalRange;
}
assert(name.value === title && inputs === title.length,'Every native keystroke reaches the optional song title in order');
assert(!globalQueries && !journalSelections,'Typing in the song title skips document-wide selectors and journal selections');
assert(!virtueTest.messages.some(m => ['save','musicSearch'].includes(m.op)),'Song-title keystrokes do not autosave the journal or search the catalog');
return '250,000 words; native key to input event '+times.join(', ')+' ms';
