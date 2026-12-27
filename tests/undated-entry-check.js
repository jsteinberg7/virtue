const catalog = {currentId:'import',journals:[{id:'import',name:'Import'}]};
const make = (id,date,title=id)=>({id,date,title,blocks:[paragraph('Synthetic fixture')]});
const source = make('first','2022-03-14');
const unknown = make('missing','','Partial heading (Tuesday,');
const others = Array.from({length:50},(_,i)=>make('row-'+i,'2025-01-02'));
const end = make('last','2026-11-15');
const original = [source,unknown,...others,end];
loadJournal(catalog,original);
const before=JSON.stringify(entries);
const picker=el('import-date'), input=el('import-date-value'), apply=picker.querySelector('button');
const dateButton = id=>section(id).querySelector('time');
function choose(date) {
    input.value=date;
    input.dispatchEvent(new Event('input'));
    apply.click();
}
virtueTest.clearMessages();
assert(!window.editUndatedEntry('last') && !window.editUndatedEntry('missing-target') && !timeDialog.matches(':popover-open'),
    'Old review actions for dated or missing entries cannot change the journal');
assert(window.editUndatedEntry(unknown.id) && active===unknown.id && !picker.hidden && document.activeElement===input &&
    input.type==='date' && !input.value && apply.disabled,'Review opens a blank calendar at the correct entry');
choose('2025-02-29');
assert(apply.disabled && !unknown.date && timeDialog.matches(':popover-open'),'Impossible dates cannot be submitted');
input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
assert(!timeDialog.matches(':popover-open') && JSON.stringify(entries)===before && !saveTimer,'Cancel does not edit the import');
dateButton('missing').click();
assert(!picker.hidden && timeDialog.matches(':popover-open'),'Clicking Undated also opens the date picker');
choose('2024-02-29');
await frames(3);
function checkFollow() {
    const row=el('index-entry-missing');
    const label=dateButton('missing'), view=el('stream').getBoundingClientRect(), index=el('index').getBoundingClientRect();
    assert(active==='missing' && row.classList.contains('active') && label.getBoundingClientRect().top>=view.top &&
        label.getBoundingClientRect().bottom<=view.bottom && row.getBoundingClientRect().top>=index.top && row.getBoundingClientRect().bottom<=index.bottom,
        'Editor and sidebar follow the corrected entry');
    assert(Array.from(el('entries').children,a=>a.dataset.id).join()===Array.from(el('index').querySelectorAll('[data-id]'),a=>a.dataset.id).join(),
        'Timeline and sidebar have identical order after a date change');
}
checkFollow();
assert(dateButton('missing').dateTime==='2024-02-29' && section('first').nextElementSibling===section('missing') &&
    !el('index-year-undated') && el('index-year-2024') && !window.editUndatedEntry('missing'),
    'Date anchors move immediately and stale review actions are inert');
document.execCommand('undo');
assert(JSON.stringify(entries)===before && el('index-year-undated'),'Undo returns the original entry to Undated');
document.execCommand('redo');
assert(unknown.date==='2024-02-29' && !el('index-year-undated'),'Redo repositions the same entry');
setTimelineOrder('newest');
dateButton('missing').click();
assert(input.value==='2024-02-29' && apply.disabled,'The assigned date can be corrected');
choose('2027-01-01');
await frames(3);
checkFollow();
assert(el('entries').firstElementChild===section('missing') && !el('index-year-2024'),'Newest-first order respects the new date');
flushJournalSave();
const saved=JSON.parse(virtueTest.messages.findLast(m=>m.op==='save').snapshot);
assert(saved[1].id==='missing' && saved[1].date==='2027-01-01' && saved[1].title===unknown.title && !saved[1].writtenAt,
    'Persistent source order stays intact and the date does not invent a start time');
loadJournal(catalog,saved);
assert(dateButton('missing').dateTime==='2027-01-01','The chosen date survives reload');
loadJournal(catalog,[make('partial','','Notes (2/29)')]);
dateButton('partial').click();
assert(!el('import-year').hidden,'Partial headings retain their year shortcut');
el('choose-import-date').click();
choose('2024-02-29');
assert(current().date==='2024-02-29' && current().title==='Notes' && current().inferredDateHeading==='Notes (2/29)',
    'Full picker can complete a partial heading while retaining the original');
const inferred = {...make('timed','2025-01-01'),writtenAt:'2025-01-01T13:30:04-08:00',inferredDateHeading:'Timed (1/1)'};
loadJournal(catalog,[inferred]);
dateButton(inferred.id).click();
el('choose-import-date').click();
choose('2026-01-03');
assert(inferred.writtenAt==='2026-01-03T13:30:04-08:00' && dateButton(inferred.id).textContent.includes('2026'),
    'Correcting a date preserves the original time and zone without leaving a stale label');
return 'Direct calendar, conditional year shortcut, timeline follow, undo, autosave and reload';
