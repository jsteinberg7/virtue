// Keep the corpus and gestures identical when comparing two WebKit builds.
const entriesCount = 250, blocksPerEntry = 20, wordsPerBlock = 50;
const wordCount = entriesCount * blocksPerEntry * wordsPerBlock;
const words = Array(wordsPerBlock).fill('fern').join(' ');
const epoch = Date.UTC(2026, 0, 1);
const stamp = i => new Date(epoch + (wordCount - 1 - i) * 1000).toISOString().replace('.000', '');
const rows = Array.from({length:entriesCount}, (_,i) => ({
    id:'day-'+i, title:'Day '+i, date:'2026-01-01',
    blocks:Array.from({length:blocksPerEntry}, (_,j) => {
        const block = {id:'p-'+j,type:'text',text:words};
        if (i === 1 && j === 0) return block; // One imported paragraph has no writing history.
        const first = (i*blocksPerEntry + j)*wordsPerBlock;
        block.writingTimes = Array.from({length:wordsPerBlock}, (_,k) =>
            [k*5, Math.min(words.length,(k+1)*5), stamp(first+k)]);
        return block;
    })
}));
loadJournal({journals:[{id:'personal',name:'Sample'}],currentId:'personal'},rows);
await frames();
const first = section(rows[0].id).querySelector('.prose');
const dialog = el('writing-times'), details = el('writing-time-details');

function selection(from, start, to, end) {
    from.focus({preventScroll:true});
    getSelection().setBaseAndExtent(from.firstChild, start, to.firstChild, end);
}
function selectAllEntries() {
    const range = document.createRange();
    range.selectNodeContents(el('entries'));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
}
function containsTimes(...values) { return values.every(value => details.textContent.includes(value)); }
async function ready(check) {
    if (dialog.matches(':popover-open') && check()) return;
    await new Promise(resolve => {
        const observer = new MutationObserver(() => {
            if (dialog.matches(':popover-open') && check()) { observer.disconnect(); resolve(); }
        });
        observer.observe(dialog,{subtree:true,childList:true,characterData:true,attributes:true});
    });
}
const samples = {};
async function openAndMeasure(name, open, check) {
    const t = performance.now();
    open();
    if (!dialog.matches(':popover-open')) throw Error(name+' did not open its popover');
    if (name === 'whole journal') {
        (samples['command returned'] ||= []).push(performance.now()-t);
        dialog.getBoundingClientRect();
        (samples['popover laid out'] ||= []).push(performance.now()-t);
    }
    await ready(check);
    dialog.getBoundingClientRect(); // Include layout before the answer can be displayed.
    (samples[name] ||= []).push(performance.now()-t);
    el('close-writing-times').click();
}
const caretTime = writingTimeRange(stamp(2),stamp(2),true);
const shortRange = writingTimeRange(stamp(5),stamp(2),true);
const fullRange = writingTimeRange(stamp(wordCount-1),stamp(0),true);
const label = el('writing-time-label'), note = el('writing-time-note');
const caret = () => label.textContent==='Text at cursor' && containsTimes(caretTime);
const short = () => label.textContent==='Selected text' && containsTimes(shortRange);
const whole = () => label.textContent==='Selected text · 250 entries' && containsTimes(fullRange) &&
    !note.hidden && note.textContent==='Some text has no timestamp';
for (let i=0; i<3; i++) {
    selection(first,10,first,10);
    await openAndMeasure('caret',()=>command('writingTimes'),caret);
    selection(first,10,first,30);
    refreshFormatBar();
    assert(!el('formatBar').hidden,'Selection offers its clock action');
    await openAndMeasure('highlight',()=>el('formatTime').click(),short);
}
selection(first,10,first,30);
command('palette');
commandQuery.value = 'show writing times';
commandQuery.dispatchEvent(new Event('input'));
commandResults.querySelector('[role="option"]').click();
await ready(short);
assert(short(), 'The command palette keeps the highlighted range');
el('close-writing-times').click();

for (let i=0; i<4; i++) {
    selectAllEntries();
    await openAndMeasure('whole journal',()=>command('writingTimes'),whole);
}

// Count structural work separately so timings do not include instrumentation overhead.
const intersects = Range.prototype.intersectsNode, runs = readRuns;
let intersections = 0, fieldsRead = 0, spansRead = 0;
const block = rows[0].blocks[0], savedSpans = block.writingTimes;
try {
    Range.prototype.intersectsNode = function(field) { intersections++; return intersects.call(this,field); };
    readRuns = function(...args) { fieldsRead++; return runs(...args); };
    block.writingTimes = new Proxy(savedSpans,{get(target,key,receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) spansRead++;
        return Reflect.get(target,key,receiver);
    }});
    selection(first,10,first,10);
    command('writingTimes'); await ready(caret);
    assert(intersections <= 20, 'A caret lookup checks a bounded number of fields');
    assert(spansRead <= 16, 'A caret lookup skips unrelated timestamp spans');
    el('close-writing-times').click();
    selectAllEntries();
    fieldsRead = 0;
    command('writingTimes'); await ready(whole);
    assert(fieldsRead <= 4, 'A multi-entry lookup reads only boundary DOM text');
    el('close-writing-times').click();
} finally {
    Range.prototype.intersectsNode = intersects;
    readRuns = runs;
    block.writingTimes = savedSpans;
}
// A canceled background scan must not overwrite a subsequent request for an entry's start time.
for (const entry of rows) for (const item of entry.blocks) {
    if (item.writingTimes) item.writingTimes = item.writingTimes.slice();
}
selectAllEntries();
command('writingTimes');
el('close-writing-times').click();
section(rows[1].id).querySelector('time').click();
await frames(2);
assert(dialog.matches(':popover-open') && !dialog.hasAttribute('aria-busy') && label.textContent === 'Entry started' &&
    details.textContent === 'Time unavailable','Closing a large query leaves the next entry request intact');
el('close-writing-times').click();

const median = times => [...times].sort((a,b)=>a-b)[Math.floor(times.length/2)].toFixed(1)+' ms';
const report = Object.entries(samples).map(([name,times]) => times.length === 4
    ? name+' '+times[0].toFixed(1)+' ms first / '+median(times.slice(1))+' repeat median'
    : name+' '+median(times));
return wordCount+' body words, '+(wordCount-wordsPerBlock)+' timed spans; '+report.join(', ');
