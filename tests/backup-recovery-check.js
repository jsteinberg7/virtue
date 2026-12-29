loadJournal({currentId:'demo',journals:[{id:'demo',name:'Demo'}]},[{id:'entry',title:'Sample',blocks:[paragraph('Synthetic')]}]);
const on = {enabled:true,lastSaved:'2026-01-02T12:33:01Z',upload:'uploaded'};
const open = () => el('backup-notice-open').click();
const action = () => virtueTest.messages.filter(m=>m.op==='autoBackup').at(-1).action;
const primary = () => el('automatic-backup-row').querySelector('.recommended');
const problem = () => el('automatic-backup-status').textContent;
setAutoBackupStatus({...on,error:'Select your backup folder again.',recoveryAction:'setup'});
open();
assert(settingsDialog.classList.contains('backup-detail') && primary()===document.activeElement && primary().dataset.autoBackup==='setup','Notice leads directly to folder repair');
assert(!settingsQuery.getClientRects().length && !el('settings-nav').getClientRects().length &&
    !el('automatic-backup-disable').getClientRects().length,'Recovery hides search, categories and the disable button');
assert(problem().includes('folder') && el('automatic-backup-last').textContent.includes('Previous') && !el('backup-local').hidden,'Separates previous upload from current failure');
primary().click();assert(action()==='setup','Repair calls setup');
setAutoBackupStatus({...on,upload:'failed',uploadError:'Check the file in Finder.',recoveryAction:'reveal'});
primary().click();
assert(action()==='reveal' && problem().includes('Finder'),'Reveal requests only the known archive');
setAutoBackupStatus({...on,upload:'failed',uploadError:'Free up iCloud space.',recoveryAction:'status'});
primary().click();
assert(action()==='status' && primary().textContent==='Check again' && problem().includes('space'),'Quota issue asks for a status check');
setAutoBackupStatus({...on,upload:'unknown',uploadError:'The previous backup is missing.',recoveryAction:'retry'});
assert(primary().textContent==='Back up now' && !el('backup-local').textContent.includes('created'),'Missing file does not imply a successful backup');
primary().click();assert(action()==='retry','Request a new archive');
setAutoBackupStatus(on);
assert(el('backup-notice').hidden && !primary() && !el('automatic-backup-upload').hidden,'Confirmed sync clears the warning');
el('backup-all-settings').click();
assert(settingsQuery.getClientRects().length && !settingsQuery.value && el('settings-title').textContent==='Settings' &&
    document.activeElement===el('settings-nav').querySelector('[data-category=backups][aria-current=page]') &&
    settingsDialog.querySelector('[data-storage=restore]').getClientRects().length,'All settings returns focus to Backups and shows manual recovery');
closeSettings();
return 'Direct recovery, context-sensitive actions, no false sync claims, return to settings.';
