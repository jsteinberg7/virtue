const data = Array.from({length:18}, (_, i) => ({
    id:'e' + i, title:'Entry ' + i, date:(2024 + Math.floor(i / 6)) + '-12-07',
    blocks:[paragraph('A short journal entry.')]
}));
loadJournal({journals:[{id:'personal',name:'Sample'}],currentId:'personal'}, data);
await frames();

const index = el('index'), stream = el('stream');
const row = i => index.querySelector('button[data-id="' + data[i].id + '"]');
const groupNames = () => Array.from(index.querySelectorAll('[role=group]'), group =>
    el(group.getAttribute('aria-labelledby')).textContent);
function selectedRow(i) {
    const button = row(i);
    return document.activeElement === button && button.classList.contains('active') &&
        active === data[i].id && section(active).classList.contains('current-entry');
}
function press(key, options = {}) {
    const event = new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true, ...options});
    document.activeElement.dispatchEvent(event);
    return event;
}
async function click(target) {
    const rect = target.getBoundingClientRect();
    const x = rect.left + 5, y = rect.top + rect.height / 2;
    assert(target.contains(document.elementFromPoint(x,y)), 'Mouse target is visible');
    await virtueTest.mouse('down',x,y);
    await virtueTest.mouse('up',x,y);
}

assert(active===data[12].id && document.activeElement === section(active).querySelector('.prose'),
    'The first source entry on the newest day gets the initial caret');
assert(groupNames().join() === '2024,2025,2026', 'The default groups the oldest years first');
const labels=[...index.querySelectorAll('[role=group]')].map(group=>group.getAttribute('aria-labelledby'));
assert(new Set(labels).size===labels.length && labels.every(id=>el(id)), 'Each year has a distinct accessible heading ID');
assert([...index.querySelectorAll('button[data-id]')].every((button,i) => button === row(i)),
    'Each sidebar row corresponds to the same-position entry in the journal');
assert([...el('entries').children].every((entry,i) => entry.dataset.id === data[i].id),
    'The editor stream preserves the journal order');
row(1).scrollIntoView({block:'nearest',inline:'nearest'});
await click(row(1).querySelector('strong'));
assert(selectedRow(1), 'Clicking an entry title in the sidebar gives its row keyboard focus');
press('ArrowDown');
assert(selectedRow(2), 'Down selects and focuses the next row');
press('ArrowDown', {repeat:true});
assert(selectedRow(3), 'Holding Down continues through entries');
press('ArrowUp');
assert(selectedRow(2), 'Up selects and focuses the previous row');
for (const modifier of ['altKey','ctrlKey','metaKey','shiftKey']) {
    const event = press('ArrowDown', {[modifier]:true});
    assert(!event.defaultPrevented && selectedRow(2), modifier + ' with Down leaves sidebar navigation alone');
}
press('ArrowUp');
press('ArrowUp');
press('ArrowUp', {repeat:true});
await frames();
assert(selectedRow(0), 'Up stays on the first entry');

const last = data.length - 1;
for (let i = 1; i <= last; i++) {
    const priorTop=stream.scrollTop;
    press('ArrowDown',{repeat:i > 1});
    assert(selectedRow(i) && stream.scrollTop>=priorTop-1,'Down follows document order without scrolling back up at row ' + i);
    if (data[i-1].date.slice(0,4)!==data[i].date.slice(0,4)) {
        const top=stream.scrollTop;
        press('ArrowUp');
        assert(selectedRow(i-1) && stream.scrollTop<=top+1,'Up crosses the year heading to the previous document entry');
        press('ArrowDown');
    }
}
press('ArrowDown', {repeat:true});
await frames(4);
const article = section(data[last].id);
const view = stream.getBoundingClientRect();
assert(stream.scrollTop > 0 && Math.abs(stream.scrollHeight - stream.clientHeight - stream.scrollTop) < 2 &&
    article.getBoundingClientRect().top > view.top + 60, 'The short final entry reaches the bottom scroll limit');
assert(selectedRow(last), 'Down at the final entry keeps the selection and focus there after scrolling');
const buttonBox = row(last).getBoundingClientRect(), indexBox = index.getBoundingClientRect();
assert(buttonBox.top >= indexBox.top - 1 && buttonBox.bottom <= indexBox.bottom + 1,
    'The focused sidebar row scrolls into view');
if (matchMedia('(max-width:600px)').matches) {
    assert(index.scrollLeft > 0 && buttonBox.left >= indexBox.left - 1 && buttonBox.right <= indexBox.right + 1,
        'The horizontal year rail brings the focused entry into view');
}

await click(article.querySelector('h1'));
assert(document.activeElement === article.querySelector('h1'), 'Clicking the entry title returns focus to the editor');
press('ArrowDown');
assert(document.activeElement === article.querySelector('.prose') && active === data[last].id,
    'Down in the entry title moves the caret into the same entry');

const title = article.querySelector('h1'), originalRow = row(last);
title.textContent = 'Updated title';
title.dispatchEvent(new InputEvent('input',{inputType:'insertText',bubbles:true}));
assert(row(last) === originalRow && row(last).querySelector('strong').textContent === 'Updated title',
    'Editing a title updates its sidebar row in place');
const state = {journals:[{id:'business',name:'Work'}],currentId:'business'};
loadJournal(state,[]);
const draft = entries[0];
assert(groupNames().join() === dateKey(new Date()).slice(0,4), 'A new journal groups its draft under the current year');
recordWritingStart(draft,'2001-02-03T09:00:00-08:00');
assert(groupNames().join() === '2001','A draft moves to its actual writing year when writing begins');
const body = section(draft.id).querySelector('.prose');
body.textContent = 'First entry';
body.dispatchEvent(new InputEvent('input',{inputType:'insertText',bubbles:true}));
el('newEntry').click();
assert(groupNames().join() === ['2001',dateKey(new Date()).slice(0,4)].join(),
    'Adding an entry creates a current-year group and retains existing groups');

const today=dateKey(new Date());
const item=(id,date,writtenAt)=>({
    id,date,title:id,blocks:[paragraph('A synthetic entry. '.repeat(80))],
    ...(writtenAt ? {writtenAt} : {})
});
const oldest=['old','older-year','day-before','same-A','same-B','earlier','morning','evening-A','evening-B',
    'recent','today-no-time','today-timed','no-date','bad-date'];
const newest=['today-timed','today-no-time','recent','evening-A','evening-B','morning','same-A','same-B','earlier',
    'day-before','older-year','old','no-date','bad-date'];
const oldestYears=['2019','2020','2021','2025',today.slice(0,4),'Undated'];
const newestYears=[...oldestYears.slice(0,-1)].reverse().concat('Undated');
const existing=[item('recent','2025-04-03'),item('no-date',''),item('earlier','2020-02-02'),
    item('today-timed',today,today+'T00:00:00'),item('bad-date','2021-02-30'),item('today-no-time',today)];
const imported=[item('old','2019-01-01'),item('same-A','2020-02-02'),item('same-B','2020-02-02'),
    item('evening-A','2021-05-05','2021-05-05T20:00:00+03:00'),item('day-before','2020-02-01'),
    item('older-year','2019-04-04'),item('morning','2021-05-05','2021-05-05T09:00:00-08:00'),
    item('evening-B','2021-05-05','2021-05-05T20:00:00+03:00')];
function checkDocument(expected, years, stage) {
    const rows=[...index.querySelectorAll('button[data-id]')].map(row=>row.dataset.id);
    const articles=[...el('entries').children].map(article=>article.dataset.id);
    assert(rows.join()===expected.join(),stage+' sidebar order: '+rows.join());
    assert(articles.join()===expected.join(),stage+' editor order: '+articles.join());
    assert(groupNames().join()===years.join(),stage+' year headings: '+groupNames().join());
}
async function checkArrows(expected, stage) {
    el('index-entry-'+expected[0]).click();
    for (const key of ['ArrowDown','ArrowUp']) {
        const forward=key==='ArrowDown';
        const direction=forward ? 1 : -1;
        for (const wanted of (forward ? expected.slice(1) : expected.slice(0,-1).reverse())) {
            const before=stream.scrollTop;
            await virtueTest.key(key);
            assert(active===wanted && document.activeElement===el('index-entry-'+wanted) &&
                direction*(stream.scrollTop-before)>=-1,stage+' '+key+' reaches '+wanted+' in document order');
        }
    }
}
loadJournal(state,structuredClone(existing));
checkDocument(['earlier','recent','today-no-time','today-timed','no-date','bad-date'],
    ['2020','2025',today.slice(0,4),'Undated'],'Mixed existing journal');
// Native import delivers new source records followed by the prior journal.
const merged=[...imported,...existing];
const raw=JSON.stringify(merged);
virtueTest.clearMessages();
loadJournal(state,JSON.parse(raw)); await frames();
checkDocument(oldest,oldestYears,'Imported journal');
assert(active==='today-timed','Reopening selects the latest dated and timed entry ahead of undated records');
await checkArrows(oldest,'Oldest first');
const focused=section('morning').querySelector('.prose');
focused.focus(); getSelection().setBaseAndExtent(focused.firstChild,2,focused.firstChild,11);
const selected=getSelection().toString();
setTimelineOrder('newest'); await frames();
checkDocument(newest,newestYears,'Switching to newest first');
assert(active==='morning' && document.activeElement===focused && getSelection().toString()===selected,
    'Switching order preserves the focused editor, selected text and active entry');
await checkArrows(newest,'Newest first');
flushJournalSave();
assert(!virtueTest.messages.some(message=>message.op==='save') && JSON.stringify(entries)===raw,
    'Opening, browsing and reordering a mixed journal preserves its stored records and schedules no save');

for (const [order,base,years] of [['oldest',oldest,oldestYears],['newest',newest,newestYears]]) {
    setTimelineOrder(order);
    loadJournal(state,JSON.parse(raw)); await frames();
    for (const [requested,expected] of [['newest',newest],['oldest',oldest],['editor',base]]) {
        const listing=performVirtueTool('list_entries',{order:requested});
        assert(listing.order===(requested==='editor' ? order : requested) &&
            listing.items.map(row=>row.id).join()===expected.join(),
            requested+' listing respects timestamps, stable ties and undated rows in the '+order+' editor');
    }
    checkDocument(base,years,'Reopen '+order);
    assert(active==='today-timed' && section(active).contains(document.activeElement),
        'The initial caret opens the latest entry in '+order+' order');
    el('newEntry').click(); await frames();
    let fresh=current();
    assert(fresh.awaitingWriting && fresh.date===today && !base.includes(fresh.id) &&
        section(fresh.id).contains(document.activeElement),'New entry gets editor focus in '+order);
    const expected=base.slice();
    expected.splice(order==='oldest' ? base.indexOf('no-date') : 0,0,fresh.id);
    checkDocument(expected,years,'New draft '+order);
    assert(JSON.stringify(entries.filter(entry=>entry.id!==fresh.id))===raw,'Adding one draft preserves every old record in '+order);
    flushJournalSave();
    const draftSnapshot=virtueTest.messages.findLast(message=>message.op==='save').snapshot;
    loadJournal(state,JSON.parse(draftSnapshot)); await frames();
    checkDocument(expected,years,'Unwritten draft after reopen '+order);
    fresh=entries.find(entry=>entry.id===fresh.id);
    assert(fresh.awaitingWriting && !fresh.writtenAt,'Reopening an unwritten draft preserves its pending start time');
    const field=section(fresh.id).querySelector('.prose');
    field.focus(); getSelection().collapse(field,0);
    document.execCommand('insertText',false,'Today I wrote.');
    assert(fresh.writtenAt && fresh.blocks[0].text==='Today I wrote.','First writing reaches the new entry');
    checkDocument(expected,years,'New entry after first keystroke '+order);
    flushJournalSave();
    const snapshot=virtueTest.messages.findLast(message=>message.op==='save').snapshot;
    assert(JSON.stringify(JSON.parse(snapshot).filter(entry=>entry.id!==fresh.id))===raw,'Saving preserves source order of the original imported entries');
    loadJournal(state,JSON.parse(snapshot)); await frames();
    checkDocument(expected,years,'Written entry after reopen '+order);
}
setTimelineOrder('oldest');
const changing=item('unfinished','2020-12-31'); changing.awaitingWriting=true;
loadJournal(state,[item('before','2019-12-31'),changing,item('after','2019-01-01')]);
recordWritingStart(changing,'2019-07-01T12:00:00-08:00');
checkDocument(['after','unfinished','before'],['2019'],'Writing in a draft on a different calendar day');
for (const [order,sourceIds] of [['oldest',['later','earlier']],['newest',['earlier','later']]]) {
    setTimelineOrder(order);
    const dates={earlier:'2019-01-01',later:'2020-01-01'};
    loadJournal(state,sourceIds.map(id=>item(id,dates[id])));
    el('newEntry').click();
    const fresh=current().id;
    const stored=order==='oldest' ? [fresh,...sourceIds] : [...sourceIds,fresh];
    flushJournalSave();
    const saved=JSON.parse(virtueTest.messages.findLast(message=>message.op==='save').snapshot);
    assert(saved.map(entry=>entry.id).join()===stored.join(),'New writing respects an already sorted file even when viewing in reverse');
    loadJournal(state,saved);
    const visible=order==='oldest' ? ['earlier','later',fresh] : [fresh,'later','earlier'];
    checkDocument(visible,order==='oldest' ? ['2019','2020',today.slice(0,4)] : [today.slice(0,4),'2020','2019'],
        'Viewing a file stored in reverse of '+order);
    assert(performVirtueTool('list_entries',{limit:10}).items.map(row=>row.id).join()===visible.join(),
        'The paginated journal listing follows the visible '+order+' order');
}
const olderDraft=active;
el('newEntry').click(); await frames();
const newerDraft=active;
const repeatedDrafts=[newerDraft,olderDraft,'later','earlier'];
checkDocument(repeatedDrafts,[today.slice(0,4),'2020','2019'],'Two successive same-day drafts in newest-first');
flushJournalSave();
const pendingDrafts=JSON.parse(virtueTest.messages.findLast(message=>message.op==='save').snapshot);
loadJournal(state,pendingDrafts);
checkDocument(repeatedDrafts,[today.slice(0,4),'2020','2019'],'Reopening with two saved unwritten drafts');
assert(active===newerDraft,'The latest draft creation time breaks a same-day tie');
setTimelineOrder('oldest');
checkDocument([...repeatedDrafts].reverse(),['2019','2020',today.slice(0,4)],'Two pending drafts in oldest-first');
const nextYear=String(Number(today.slice(0,4))+1);
loadJournal(state,[item('backdated','2019-02-01'),item('future',nextYear+'-01-01'),item('unknown','')]);
el('newEntry').click();
const between=active;
checkDocument(['backdated',between,'future','unknown'],['2019',today.slice(0,4),nextYear,'Undated'],
    'A new entry fits between older and future-dated writing');
setTimelineOrder('newest');
checkDocument(['future',between,'backdated','unknown'],[nextYear,today.slice(0,4),'2019','Undated'],
    'Future-dated writing stays ahead of a new entry in newest-first');
for (const order of ['oldest','newest']) {
    setTimelineOrder(order);
    loadJournal(state,[item('invalid','2020-02-30'),item('missing','')]);
    assert(active==='invalid','An entirely undated journal opens its first source entry in '+order);
    const latest=item('photo-only','2025-04-03');
    latest.blocks=[{id:'gallery',type:'media',items:[]}];
    loadJournal(state,[item('older','2023-04-03'),latest,item('same-day','2025-04-03')]);
    assert(active==='photo-only' && document.activeElement===section(active).querySelector('h1'),
        'A tied latest entry without a text block opens with its title focused in '+order);
}
return 'Chronological editor and sidebar, stable day/time ties, undated entries last, protected source order, same-day drafts, reopen and native arrow navigation.';
