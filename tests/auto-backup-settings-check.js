const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'}]};
const entriesForTest = [{id:'a',title:'Private fixture',date:'2026-12-07',blocks:[{id:'p',type:'text',text:'Private journal writing.'}]}];
loadJournal(catalog,entriesForTest);
const events = () => virtueTest.messages.filter(message=>message.op==='autoBackup');
const latest = () => events().at(-1)?.action;
const notice = el('backup-notice'), setup = el('automatic-backup-setup'), retry = el('automatic-backup-retry');
const disable = el('automatic-backup-disable'), status = el('automatic-backup-status'), last = el('automatic-backup-last');
const off = {enabled:false,pending:false,running:false,offer:false};
const on = {...off,enabled:true,lastSaved:'2026-12-07T17:30:00Z'};
const show = state => setAutoBackupStatus(state);
assert(latest()==='status' && !events().some(m=>m.action==='setup'),'Opening a journal asks for status without enabling cloud backups');
show({...off,offer:true});
assert(!notice.hidden && !document.querySelector('dialog[open]'),'Backup invitation stays in the sidebar');
setJournalFocus(true,false);
assert(notice.getClientRects().length===0,'Zen stays clear of the setup invitation');
setJournalFocus(false,false);
el('backup-notice-dismiss').click();
assert(latest()==='dismiss' && notice.hidden,'Dismiss records the choice without starting a backup');
show(off);
assert(!el('backup-notice-open').hasAttribute('title'),'Clear the reason when the warning clears');
assert(notice.hidden,'Previously dismissed suggestion stays out of the sidebar');
show({...off,error:'Choose an iCloud Drive folder.'});
assert(!notice.hidden && !el('backup-notice-open').textContent.includes('Set up'),'An interrupted setup keeps a route to the error and recovery');
show(off);
command('palette'); commandQuery.value='icloud'; renderPicker();
const row = pickerItems.findIndex(item=>item.id==='automatic-backups');
assert(row>=0,'Command palette finds iCloud backups');
runRow(row);
assert(settingsDialog.open && settingsQuery.value==='iCloud' && !el('automatic-backup-row').hidden,'Command opens the searchable backup setting');
settingsQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(document.activeElement===setup && !setup.hidden && retry.hidden && disable.hidden,'Search selects the visible setup action');
setup.click();
assert(latest()==='setup' && status.textContent.startsWith('Off'),'Setup asks native for consent and waits for confirmation');
show({...on,pending:true});
assert(status.textContent.includes('waiting') && !last.hidden && setup.hidden && !disable.hidden,'Pending changes retain the last local archive timestamp');
show({...on,pending:true,running:true});
assert(status.textContent.includes('Creating') && disable.disabled,'Active archive creation is visible');
show(on);
assert(status.textContent.startsWith('On') && last.textContent.includes('iCloud Drive folder') && !last.textContent.includes('uploaded'),'Status reports archive creation separately from upload');
const upload = el('automatic-backup-upload');
assert(upload.textContent.includes('hasn’t confirmed'),'Local disk archive alone cannot confirm a remote copy');
show({...on,upload:'waiting'}); assert(upload.textContent.startsWith('Waiting'),'Offline queue is distinct from an uploaded backup');
show({...on,upload:'uploading'}); assert(upload.textContent.startsWith('Uploading'),'Upload in progress is visible');
show({...on,upload:'uploaded'}); assert(upload.textContent==='Synced to iCloud.','Positive provider confirmation is shown separately from archive time');
const checks=[];
const schedule = window.setTimeout;
window.setTimeout = (fn,ms,...args) => {
    if (ms!==6000 && ms!==30000) return schedule(fn,ms,...args);
    checks.push({fn,ms});
    return -checks.length;
};
try {
    closeSettings();
    const before = events().length;
    show({...on,upload:'unknown',confirmingUpload:true});
    show({...on,upload:'unknown',confirmingUpload:true,pending:true});
    assert(notice.hidden && checks.length===1 && checks[0].ms===6000 && upload.textContent.includes('Checking'),
        'An inconclusive upload gets a single prompt recheck without raising a failure or opening settings');
    checks.shift().fn();
    assert(events().length===before+1 && latest()==='status','A background recheck only requests metadata');
    show({...on,upload:'uploaded'});
    assert(notice.hidden && !checks.length,'A transient failure stays quiet when the recheck confirms sync');
    openSettings();
    el('settings-nav').querySelector('[data-category=backups]').click();
    show({...on,upload:'failed',uploadError:'iCloud storage is full.'});
    assert(checks[0]?.ms===6000 && el('backup-notice-open').title==='iCloud storage is full.', 'Fresh failures show the reason and schedule a prompt metadata recheck');
    show({...on,upload:'failed'});
    assert(checks.length===1,'An autosave does not postpone the first recheck');
    checks.shift().fn();
    show({...on,upload:'failed'});
    assert(checks[0]?.ms===30000,'A persistent failure returns to the usual polling interval');
} finally { window.setTimeout=schedule; }
assert(retry.getClientRects().length,'Backups shows the retry action for a persistent failure');
retry.click();
assert(!notice.hidden && upload.textContent.includes('Finder') && latest()==='status','An iCloud upload error offers a metadata recheck without creating duplicate archives');
assert(notice.textContent.includes('iCloud upload failed'),'A provider failure is identified in the sidebar');
show({...on,upload:'failed',uploadWarning:true,checkingUpload:true});
assert(!notice.hidden && retry.disabled && retry.textContent==='Checking…','Checking does not clear the provider error');
closeSettings();
for (const [state,label] of [['unknown','sync unconfirmed'],['waiting','Waiting for iCloud'],['uploading','Uploading to iCloud']]) {
    show({...on,upload:state,uploadWarning:true});
    assert(!notice.hidden && notice.textContent.includes(label),'Dismissing settings keeps the upload warning until confirmed: '+state);
}
el('backup-notice-open').click();
assert(!retry.disabled && !retry.hidden && retry.dataset.autoBackup==='status','Unresolved sync offers a status check, not a second archive');
show({...on,pending:true,upload:'failed',uploadError:'iCloud storage is full.'});
assert(!notice.hidden && notice.textContent.includes('iCloud upload failed') && status.textContent==='iCloud storage is full.' &&
    upload.hidden,'New edits do not obscure a confirmed upload failure');
show({...on,upload:'uploaded',uploadWarning:false,pending:true});
assert(settingsDialog.open && notice.hidden && retry.hidden && !el('automatic-backup-row').classList.contains('backup-problem') &&
    el('automatic-backup-reveal').hidden && el('backup-local').hidden && !el('backup-notice-open').hasAttribute('title') &&
    !el('backup-notice-open').hasAttribute('aria-description'),'Confirmation clears the failure badge, reason and recovery actions');
assert(status.textContent==='Newer changes are waiting for the next backup.' && !last.hidden &&
    !upload.hidden && upload.textContent==='Last backup synced to iCloud.',
    'The sync confirmation applies only to the previous backup while newer edits await archiving');
show({...on,upload:'uploaded',uploadWarning:false});
assert(notice.hidden && retry.hidden && upload.textContent==='Synced to iCloud.','Cloud confirmation clears the warning');
el('backup-all-settings').click();
show({...on,pending:true,error:'Reconnect your iCloud Drive folder.'});
assert(status.textContent.includes('Reconnect') && [retry,setup,disable].every(button=>button.getClientRects().length),'A failed backup can be retried, repaired or turned off');
retry.click(); assert(latest()==='retry','Retry reaches native');
show({...on,pending:true,running:true,error:'Reconnect your iCloud Drive folder.'});
assert(!notice.hidden && notice.textContent.includes('Retrying') && status.textContent.includes('Reconnect') && retry.disabled,'Retry preserves the archive failure until the save succeeds');
show({...on,pending:true,error:'Reconnect your iCloud Drive folder.'});
setup.click(); assert(latest()==='setup','Repair reopens native setup');
disable.click(); assert(latest()==='disable','Turn off explicitly requests disabling');
closeSettings();
el('backup-notice-open').click();
assert(settingsDialog.open && !el('automatic-backup-row').hidden && el('backup-notice-dismiss').hidden,'Sidebar backup problem opens the actionable status');
closeSettings(); show(off);
assert(!el('backup-notice-open').hasAttribute('title'),'Clear the reason when the warning clears');
assert(notice.hidden && last.hidden && upload.hidden && !disable.getClientRects().length,'Turning off or switching to another library clears earlier status');
show({...off,offer:true}); el('backup-notice-open').click();
assert(latest()==='setup' && notice.hidden,'Setup invitation starts the native flow once');
assert(events().every(m=>Object.keys(m).sort().join(',')==='action,op'),'Cloud settings requests contain no journal content or password');
return 'One-time invitation, Zen, searchable settings, recovery actions, local archive timestamps and private bridge messages';
