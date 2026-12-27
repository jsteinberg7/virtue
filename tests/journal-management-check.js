const one = {id:'one',name:'Personal'}, two = {id:'two',name:'Notes <img>'};
const both = {currentId:'one', journals:[one,two]};
const single = {currentId:'one', journals:[one], archivedJournals:[two]};
const data = [{id:'sample',title:'Draft',date:'2026-03-01',blocks:[paragraph('synthetic')]}];
loadJournal(both,data);
await frames();
const before = section('sample');
journalSwitcher.click();
el('journal-manage').click();
const visible = () => el('journal-visible').querySelectorAll('button');
const more = id => el('journal-management-list').querySelector('.journal-more[data-id="' + id + '"]');
const menu = el('journal-actions-menu'), archive = el('journal-archive-toggle');
const item = label => [...menu.children].find(button => button.textContent === label);
function choose(id,label) {
    more(id).click();
    item(label).click();
}
assert(visible().length===2 && el('journal-archive').hidden && !el('journal-visible').querySelector('img'),'Names stay plain text');
assert(menu.hidden && more('one').getAttribute('aria-haspopup')==='menu' && more('two').getAttribute('aria-label').includes(two.name),
    'Each row has one named actions button');
more('one').focus();
await virtueTest.key('ArrowDown');
assert(!menu.hidden && document.activeElement===item('Rename') && !item('Delete…'),'Visible journal menu opens on Rename without Delete');
await virtueTest.key('ArrowUp');
assert(document.activeElement===item('Archive'),'Arrow keys wrap between actions');
await virtueTest.key('Escape');
assert(menu.hidden && document.activeElement===more('one') && more('one').getAttribute('aria-expanded')==='false','Escape closes just the menu');
await virtueTest.key('ArrowUp');
assert(document.activeElement===item('Archive'),'Up opens the last enabled action');
document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));
assert(menu.hidden && document.activeElement===more('two'),'Tab closes the menu and moves to the next journal');
virtueTest.clearMessages();
choose('one','Rename');
const name = el('journal-rename-name');
assert(document.activeElement===name && name.value===one.name && name.selectionStart===0 && name.selectionEnd===one.name.length,
    'Rename selects the existing name');
name.value='   ';
await virtueTest.key('\r');
assert(name.getAttribute('aria-invalid')==='true' && !el('journal-error').hidden,'A blank name stays editable');
await virtueTest.key('Escape');
assert(!el('journal-rename') && document.activeElement===more('one') && el('journal-error').hidden,'Escape cancels rename');
choose('one','Rename');
await virtueTest.key('\r');
assert(!el('journal-rename') && !virtueTest.messages.some(m=>m.op==='renameJournal'),'Unchanged and canceled names make no requests');
choose('one','Rename');
const input = el('journal-rename-name');
input.value=two.name;
await virtueTest.key('\r');
journalError('There’s already a journal with that name.');
assert(document.activeElement===input && !input.readOnly && input.value===two.name && el('journal-label').textContent===one.name,
    'A rejected rename keeps the draft and original label');
virtueTest.clearMessages();
save();
input.value='  Home <img>  ';
await virtueTest.key('\r');
el('journal-rename').requestSubmit();
await virtueTest.key('Escape');
const renames = virtueTest.messages.filter(m=>['save','renameJournal'].includes(m.op));
assert(renames.length===2 && renames[0].op==='save' && renames[1].op==='renameJournal' && renames[1].id==='one' &&
    renames[1].fromJournalId==='one' && renames[1].name==='Home <img>' && input.readOnly && input.isConnected,
    'Save before one trimmed rename and wait for confirmation');
one.name=renames[1].name;
journalCatalogUpdated(both,'one');
assert(el('journal-label').textContent===one.name && !el('journal-label').querySelector('img') &&
    journalSwitcher.getAttribute('aria-label').includes(one.name) && document.activeElement===more('one') &&
    section('sample')===before && journalId==='one','Rename updates the current label without replacing the editor');
virtueTest.clearMessages();
more('two').click();
const archiveAction = item('Archive');
archiveAction.click();
archiveAction.click();
const requests = virtueTest.messages.filter(m => m.op==='archiveJournal');
assert(requests.length===1 && requests[0].id==='two' && requests[0].fromJournalId==='one','Only one archive in flight');
journalError('Could not archive');
assert(!journalChangePending && visible().length===2 && !el('journal-error').hidden,'Errors keep the previous catalog');
choose('two','Archive');
journalCatalogUpdated(single,'two');
assert(!el('journal-archive').hidden && el('journal-archived').hidden && document.activeElement===archive &&
    el('journal-archive-count').textContent==='1','Newly archived journal is counted without expanding the section');
more('one').click();
assert(item('Archive').disabled && !item('Delete…'),'Keep last visible journal');
await virtueTest.key('Escape');
archive.click();
assert(!el('journal-archived').hidden && archive.getAttribute('aria-expanded')==='true','Archived journals expand on demand');
assert(section('sample')===before && journalId==='one','Archiving another journal keeps editor intact');
choose('two','Rename');
el('journal-rename-name').value='Notes <b>';
el('journal-rename').requestSubmit();
const request = virtueTest.messages.find(m=>m.op==='renameJournal');
assert(request?.id==='two' && request.fromJournalId==='one','Renaming an archived journal targets its own ID');
two.name=request.name;
journalCatalogUpdated(single,'two');
assert(document.activeElement===more('two') && el('journal-label').textContent===one.name &&
    el('journal-archived').querySelector('span').textContent===two.name,'Archived rename preserves visibility and current label');
more('two').click();
assert(visible().length===1 && item('Delete…') && item('Restore'),'Only archived journals offer deletion');
const trigger = item('Delete…').getBoundingClientRect();
assert(document.elementFromPoint(trigger.x+5,trigger.y+5)===item('Delete…'),'Menu extends beyond the scrolled list');
item('Delete…').click();
assert(el('journal-delete-confirm').getBoundingClientRect().right < trigger.left,
    'A second click at the same horizontal position cannot confirm deletion');
assert(el('journal-delete-title').textContent.includes(two.name) && !el('journal-delete').querySelector('img') &&
    document.activeElement===el('journal-delete-cancel'),'Confirm the exact name in plain text with Cancel focused');
await virtueTest.key('Escape');
assert(!el('journal-delete') && document.activeElement===more('two'),'Escape cancels and returns focus to the row');
choose('two','Delete…');
el('journal-delete-cancel').click();
assert(!virtueTest.messages.some(m=>m.op==='deleteJournal'),'Neither opening nor canceling deletes anything');
await virtueTest.key('Escape');
assert(!el('journal-picker').hidden && el('journal-choices').children.length===1,'Archived journal disappears');
el('journal-manage').click();
assert(el('journal-archived').hidden && archive.getAttribute('aria-expanded')==='false','Archived journals collapse when reopening');
archive.click();
choose('two','Restore');
assert(virtueTest.messages.some(m=>m.op==='unarchiveJournal' && m.id==='two'),'Can restore from manager');
journalCatalogUpdated(both,'two');
el('journal-management-back').click();
assert(el('journal-choices').children.length===2,'Restored journal appears in picker');
journalDialog.close();
await frames();
command('manage-journals');
assert(journalDialog.open && !el('journal-management').hidden,'Manage journals via commands');
virtueTest.clearMessages();
save();
choose('one','Archive');
const messages = virtueTest.messages.filter(m=>['save','archiveJournal'].includes(m.op));
assert(messages.length===2 && messages[0].op==='save' && messages[1].op==='archiveJournal' && messages[1].id==='one','Save before archiving active journal');
loadJournal({currentId:'two',journals:[two],archivedJournals:[one]},[]);
assert(!journalDialog.open && journalId==='two','Active archive switches journals');
command('manage-journals');
virtueTest.clearMessages();
archive.click();
choose('one','Delete…');
el('journal-delete-confirm').click();
el('journal-delete-confirm').click();
const deletes = virtueTest.messages.filter(m=>m.op==='deleteJournal');
assert(deletes.length===1 && deletes[0].id===one.id && deletes[0].confirmedName===one.name &&
    deletes[0].fromJournalId===two.id,'Confirm deletion once for the named archived journal');
await virtueTest.key('Escape');
assert(journalChangePending && el('journal-delete'),'Cannot dismiss while deletion is pending');
journalError('Could not delete');
assert(!el('journal-error').hidden && el('journal-delete'),'Failure leaves the confirmation available');
journalCatalogUpdated({currentId:'two',journals:[two],archivedJournals:[{...one,deleting:true}]},'one');
more('one').click();
assert(menu.children.length===1 && document.activeElement===item('Retry deletion…'),
    'Partially deleted journals can only retry deletion');
item('Retry deletion…').click();
el('journal-delete-confirm').click();
journalCatalogUpdated({currentId:'two',journals:[two]},'one');
assert(el('journal-archive').hidden && !el('journal-delete') && document.activeElement===el('journal-management-back'),
    'Successful deletion clears the prompt and refreshes the list');
const many = Array.from({length:20}, (_,i) => ({id:'journal-'+i,name:'Journal '+i}));
journalCatalogUpdated({currentId:'two',journals:[two,...many.slice(1)],archivedJournals:[one,many[0]]});
archive.focus();
await virtueTest.key('\r');
await frames();
const listRect = el('journal-management-list').getBoundingClientRect();
const first = more('one').getBoundingClientRect();
assert(first.bottom<=listRect.bottom+1 && first.top>=listRect.top-1 && el('journal-archive-count').textContent==='2',
    'Expanding Archived reveals its first item even in a long list');
await virtueTest.mouse('down',first.x+8,first.y+8);
await virtueTest.mouse('up',first.x+8,first.y+8);
assert(!menu.hidden && item('Restore'),'Clicking the ellipsis opens a menu for that journal');
await virtueTest.mouse('down',first.x-50,first.y+8);
await virtueTest.mouse('up',first.x-50,first.y+8);
assert(menu.hidden && journalDialog.open,'Clicking the journal name dismisses only its menu');
return 'Rename, archive, restore, permanent deletion and save ordering';
