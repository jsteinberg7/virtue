const catalog = {currentId:'sample',journals:[{id:'sample',name:'Example'}]};
const create = (id,date)=>({id,title:id,date,blocks:[paragraph(id+' example')]});
const a=create('First','2023-08-01'), b=create('Middle','2024-02-03'), c=create('Last','2025-04-01');
a.importFingerprint='synthetic';
a.importReview={stats:{entries:3},annotations:[]};
a.importedAt=123;
b.blocks.push({id:uid(),type:'media',items:[{type:'video',src:'../media/test.mov',name:'sample'}]});
b.attachments=[{type:'image',src:'photos/coast.jpg',name:'sample'}];
const row = e=>el('index-entry-'+e.id);
const trash = e=>row(e).parentElement.querySelector('.entry-trash');
const confirm = ()=>el('delete-entry-confirm').click();
const saved = ()=>virtueTest.messages.findLast(m=>m.op==='save')?.snapshot;
const undo = async()=>{await frames(2);await virtueTest.history('undo');await frames(2);};
const redo = async()=>{await virtueTest.history('redo');await frames(2);};
loadJournal(catalog,[a,c,b]);
await frames(2);
assert(active===c.id && getComputedStyle(trash(c)).opacity==='0' &&
    getComputedStyle(trash(c)).pointerEvents==='none','Current entry keeps delete hidden while writing');
trash(c).focus();
// The background WKWebView sets activeElement without taking system focus.
assert(document.activeElement===trash(c) && (!document.hasFocus() || getComputedStyle(trash(c)).opacity==='1'),
    'Delete remains keyboard reachable and appears when the view has focus');
section(c.id).querySelector('.prose').focus();
assert(getComputedStyle(trash(c)).opacity==='0','Returning to writing hides delete');
trash(a).click();
assert(entryDeletion.open && el('delete-entry-target').textContent==='First · Aug 1, 2023' &&
    document.activeElement===el('delete-entry-cancel'),'Confirm the targeted row with a safe default');
el('delete-entry-cancel').click();
assert(entries.length===3 && active===c.id && !entryDeletion.open,'Cancel does not alter selection');
trash(a).click();confirm();
assert(entries.length===2 && active===c.id && !section(a.id) && !row(a) && !el('index-year-2023') &&
    c.importReview===a.importReview && saved()===JSON.stringify(entries),'Noncurrent deletion keeps selection and import review');
await undo();
assert(active===a.id && entries[0]===a && !c.importFingerprint && row(a),'Undo puts metadata back');
row(b).click();
const original = JSON.stringify(entries), article=section(b.id), field=article.querySelector('.prose');
const key=new KeyboardEvent('keydown',{key:'Backspace',bubbles:true,cancelable:true});
row(b).dispatchEvent(key);
assert(key.defaultPrevented && entryDeletion.open,'Sidebar Delete opens confirmation');
confirm();
assert(active===c.id && !section(b.id) && !row(b) && saved()===JSON.stringify(entries),'Delete follows displayed order');
await undo();
assert(active===b.id && section(b.id)===article && field.isConnected && JSON.stringify(entries)===original &&
    article.querySelector('video').getAttribute('src')==='../media/test.mov','Undo restores original article, attachments, video and source order');
await redo();
assert(!section(b.id) && entries.length===2 && saved()===JSON.stringify(entries),'Redo persists removal');
setTimelineOrder('newest');
command('palette');
commandQuery.value='delete entry';
renderPicker();
assert(pickerItems[0].id==='delete-entry','Deletion is easy to find by name');
runRow(0);
assert(entryDeletion.open,'Palette command asks for confirmation');
confirm();
assert(entries.length===1 && current()===a,'Newest first moves to the older neighbor');
trash(a).click();confirm();
assert(saved()==='[]' && emptyJournalDraft && current().title==='' && active!==a.id &&
    getComputedStyle(trash(current())).display==='none','Final deletion persists an empty journal and shows a fresh draft');
const revision=saveRevision;
saveStatus(false,revision,journalId);
el('retry-save').click();
assert(saved()==='[]' && saveRevision===revision,'Retry never saves a placeholder entry');
await undo();
assert(entries.length===1 && !emptyJournalDraft && current()===a && JSON.parse(saved())[0].id===a.id,'Undo removes the empty placeholder');
await redo();
const fresh=section(active).querySelector('.prose');
fresh.focus();getSelection().collapse(fresh,0);document.execCommand('insertText',false,'New');
flushJournalSave();
assert(!emptyJournalDraft && JSON.parse(saved())[0].blocks[0].text==='New' && getComputedStyle(trash(current())).display!=='none',
    'First edit after clearing a journal saves normally');
trash(current()).click();
loadJournal({currentId:'other',journals:[{id:'other',name:'Other'}]},[create('Other','2024-05-01')]);
confirm();
assert(entries.length===1 && active==='Other' && !entryDeletion.open,'Stale confirmation is harmless');
return 'Entry deletion, keyboard, cancel, import metadata, media, undo/redo, final entry, retry and journal isolation.';
