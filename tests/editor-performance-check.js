// Exercise the actual editor, sidebar, word counter and canvas in an ephemeral WebKit view.
const state = {journals:[{id:'test',name:'Fixture'}],currentId:'test'};
const rows = Array.from({length:250},(_,i)=>({
    id:'entry-'+i,date:'2025-07-20',title:'Morning '+String.fromCharCode(97+i%26),
    blocks:Array.from({length:20},(_,j)=>({
        id:'p-'+j,type:'text',text:('garden morning fern violet '+String.fromCharCode(97+i%26)+' ').repeat(10).trim()
    }))
}));
loadJournal(state,rows);
const summary = el('count-summary'), stream = el('stream');
async function hasCount(expected) {
    // Start any refresh queued by an edit, then wait for the counter's completion signal.
    await frames(1);
    if (countButton.hasAttribute('aria-busy')) {
        await new Promise(resolve => {
            const observer = new MutationObserver(() => {
                if (countButton.hasAttribute('aria-busy')) return;
                observer.disconnect();
                resolve();
            });
            observer.observe(countButton,{attributes:true,attributeFilter:['aria-busy']});
        });
    }
    assert(summary.textContent===expected,'Expected '+expected+' and saw '+summary.textContent);
}
const journalWords = 250500;
const initial = performance.now();
setCountPreferences({words:true,pages:true,scope:'journal'});
const returned = performance.now()-initial;
assert(countButton.getAttribute('aria-busy')==='true','A cold whole-journal count yields to the editor');
await hasCount('Journal · '+journalWords.toLocaleString()+' words · ≈1,002 pages');

const nearEnd = section(rows.at(-1).id);
stream.scrollTop = nearEnd.offsetTop + 60;
let articleReads = 0;
const bounds = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function() {
    if (this.tagName==='ARTICLE') articleReads++;
    return bounds.call(this);
};
try { stream.dispatchEvent(new Event('scroll')); }
finally { Element.prototype.getBoundingClientRect = bounds; }
assert(active===rows.at(-1).id && articleReads<=10,'Scrolling to the last of 250 entries checks at most ten article bounds');

const oldRowId = 'index-entry-'+rows[50].id, oldRow = el(oldRowId);
el('newEntry').click();
const draft = current(), body = section(draft.id).querySelector('.prose');
body.focus();
getSelection().collapse(body,0);
document.execCommand('insertText',false,'calm');
assert(el(oldRowId)===oldRow && draft.writtenAt && draft.blocks[0].text==='calm',
    'Creating a draft and writing its first word keeps existing sidebar rows');
await hasCount('Journal · 250,501 words · ≈1,003 pages');

setMinimapEnabled(true);
await frames(4);
const text = section(rows[4].id).querySelector('.prose');
text.focus();
getSelection().collapse(text.firstChild,3);
await frames(3);
articleReads = 0;
Element.prototype.getBoundingClientRect = function() {
    if (this.tagName==='ARTICLE' || this.matches('.prose')) articleReads++;
    return bounds.call(this);
};
try {
    document.execCommand('insertText',false,'x');
    await frames(2);
} finally { Element.prototype.getBoundingClientRect = bounds; }
assert(articleReads<20,'A same-line edit with the minimap open leaves unrelated fields alone');
assert(rows[4].blocks[0].text.startsWith('garxden'),'The keystroke is present in the journal');

const short = {id:'short',title:'Sky',date:'2026-01-01',blocks:[paragraph('photography photography photography')]};
loadJournal(state,[short]);
await frames(3);
const canvas = el('minimap').querySelector('canvas'), context = canvas.getContext('2d');
const pixels = () => context.getImageData(0,0,canvas.width,canvas.height).data;
const same = (a,b) => a.length===b.length && a.every((value,i)=>value===b[i]);
const shortField = section(short.id).querySelector('.prose');
shortField.style.minHeight='220px';
setMinimapWidth(240);
await frames(3);
const before = pixels();
shortField.firstChild.data = 'one two six one two six one two six';
shortField.dispatchEvent(new InputEvent('input',{inputType:'insertReplacementText',bubbles:true}));
await frames(3);
const edited = pixels();
document.dispatchEvent(new Event('virtue-minimap-change'));
await frames(3);
const full = pixels();
assert(!same(before,edited) && same(edited,full),'Repainting a sampled line matches a full minimap redraw ('+[canvas.width,canvas.height,before.filter((v,i)=>v!==edited[i]).length,edited.filter((v,i)=>v!==full[i]).length]+')');

const giant = {id:'giant',title:'Counting',date:'2026-01-01',blocks:[paragraph('violet '.repeat(250000).trim())]};
loadJournal(state,[giant]);
setCountPreferences({words:true,scope:'entry'});
assert(countButton.getAttribute('aria-busy')==='true','Counting a single long paragraph also yields');
setCountPreferences({words:false,pages:false});
await frames(3);
assert(summary.textContent==='Word and page counts' && !countButton.hasAttribute('aria-busy'),
    'Hiding counts cancels an in-progress count');
loadJournal(state,[short]);
setCountPreferences({words:true,pages:true,scope:'entry'});
await hasCount('Entry · 10 words · ≈1 page');
return '250,000 body words, '+articleReads+' geometry reads for a same-line key, cold count returned in '+returned.toFixed(1)+' ms.';
