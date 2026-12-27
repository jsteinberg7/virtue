const catalog = {currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
const entry = (id,title,date) => ({id,title,date,blocks:[paragraph('Synthetic prose')]});
const source = entry('draft','Current','2026-05-05');
const recent = entry('recent','Station <img>','2026-05-02');
const older = entry('older','Café station','2024-01-29');
const undated = entry('unknown','','');
loadJournal(catalog,[source,undated,older,recent]);
await frames();
const field = section(source.id).querySelector('.prose');
field.focus();
getSelection().collapse(...textPoint(field,4));
const picks = [];
const open = () => openReferencePicker(item => picks.push(item),source.id);
const query = () => el('reference-query');
const rows = () => [...el('reference-results').querySelectorAll('[role=option]')];
const filter = text => {
    query().value = text;
    query().dispatchEvent(new Event('input',{bubbles:true}));
};
assert(open() && document.activeElement===query(),'Search gets focus on open');
assert(!open(),'A second picker cannot open');
assert(rows().length===3 && rows()[0].firstChild.textContent===recent.title &&
    !rows()[0].querySelector('img') && rows()[2].textContent.includes('Untitled'),
    'Only other entries appear, newest first, with title text rendered safely');
await virtueTest.key('ArrowDown');
assert(rows()[1].getAttribute('aria-selected')==='true' &&
    query().getAttribute('aria-activedescendant')===rows()[1].id,'Arrows change the active option');
await virtueTest.key('ArrowUp');
await virtueTest.key('\r');
assert(picks.length===1 && picks[0]===recent && document.activeElement===field &&
    getSelection().anchorOffset===4,'Enter returns the entry with the editor caret restored');
open();
filter('synthetic prose');
await virtueTest.key('\r');
assert(!rows().length && !query().hasAttribute('aria-activedescendant') && picks.length===1,
    'Body text is not searched and empty results do not activate stale entries');
filter('2024-01-29');
assert(rows().length===1,'ISO dates are searchable');
filter('1/29/2024');
assert(rows().length===1,'Numeric dates are searchable');
filter('January cafe 2024');
assert(rows().length===1 && rows()[0].textContent.includes(older.title),'Month, title and year match together');
await virtueTest.key('Escape');
assert(!el('reference-picker') && picks.length===1 && document.activeElement===field &&
    getSelection().anchorOffset===4,'Escape cancels and restores the original caret');
open();
const pos = rows()[1].getBoundingClientRect();
await virtueTest.mouse('down',pos.left+20,pos.top+10);
await virtueTest.mouse('up',pos.left+20,pos.top+10);
assert(picks.length===2 && picks[1]===older,'Click chooses the correct entry');
loadJournal(catalog,[source]);
open();
assert(!rows().length && el('reference-results').textContent.includes('No other entries'),
    'Single-entry journals have an explicit empty state');
el('reference-picker').querySelector('button').click();
assert(!el('reference-picker') && picks.length===2,'Close button cancels without inserting');
const many = Array.from({length:300},(_,i)=>entry('id-'+i,'Notes '+i,'2026-06-01'));
loadJournal(catalog,[source,...many]);
open();
assert(rows().length<=60,'Long result lists render in batches');
const results = el('reference-results');
results.scrollTop = results.scrollHeight;
results.dispatchEvent(new Event('scroll'));
assert(rows().length>60,'Scrolling reveals more results');
filter('notes 299');
assert(rows().length===1 && rows()[0].firstChild.textContent==='Notes 299','Search includes later batches');
filter('');
await virtueTest.key('ArrowUp');
await virtueTest.key('\r');
assert(picks.at(-1)===many.at(-1),'Wrapping reaches the last entry even across result batches');
open();
await virtueTest.mouse('down',10,10);
await virtueTest.mouse('up',10,10);
assert(!el('reference-picker') && picks.length===3,'Backdrop cancels without selecting an entry');
return 'entry reference picker, title and date search, keyboard, click, cancel';
