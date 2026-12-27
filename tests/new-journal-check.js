loadJournal({currentId:'one',journals:[{id:'one',name:'Personal'}]},[
    {id:'sample',title:'Harbor',date:'2026-02-13',blocks:[paragraph('Synthetic')]}]);
await frames();
const before = section('sample');
virtueTest.clearMessages();
command('newJournal');
const fromFile = el('journal-import'), blank = el('journal-blank');
assert(journalDialog.open && !journalDialog.matches(':modal') && document.activeElement === fromFile,
    'New journal opens the lightweight chooser from the command');
for (const mode of ['light','dark']) {
    await virtueTest.appearance(mode);
    const rect = journalDialog.getBoundingClientRect();
    assert(Math.abs(rect.x + rect.width / 2 - innerWidth / 2) < 2 && Math.abs(rect.y + rect.height / 2 - innerHeight / 2) < 2,
        'New journal is centered in ' + mode + ' mode');
    assert(fromFile.offsetWidth === blank.offsetWidth && fromFile.offsetHeight === blank.offsetHeight &&
        fromFile.offsetLeft < blank.offsetLeft && journalDialog.scrollWidth <= journalDialog.clientWidth,
        'Both choices fit side by side in ' + mode + ' mode');
}
await virtueTest.key('ArrowDown');
await virtueTest.key('ArrowLeft');
assert(document.activeElement === fromFile,'Left returns to import');
await virtueTest.key('\r');
await frames();
const requests = virtueTest.messages.filter(m=>['newJournal','importNew','import','switchJournal'].includes(m.op));
assert(!journalDialog.open && requests.length === 1 && requests[0].op === 'import' && requests[0].journalId === 'one' &&
    journalId === 'one' && section('sample') === before,'Import only requests the native chooser and leaves the editor intact');
command('newJournal');
blank.click();
const name = el('journal-name');
name.value = 'Travel';
el('journal-back').click();
assert(document.activeElement === blank,'Back returns to Start from scratch');
blank.click();
command('newJournal');
assert(document.activeElement === name && name.value === 'Travel','Back and the shortcut preserve the draft');
name.value = '    ';
await virtueTest.key('\r');
assert(name.getAttribute('aria-invalid') === 'true' && !el('journal-error').hidden,'Reject an empty name');
virtueTest.clearMessages();
name.value = '  Field notes  ';
await virtueTest.key('\r');
el('journal-form').requestSubmit();
el('journal-back').click();
const creates = virtueTest.messages.filter(m=>m.op==='newJournal');
assert(creates.length === 1 && creates[0].name === 'Field notes' && !el('journal-name').closest('[hidden]') && name.readOnly,
    'One trimmed create request locks the form during creation');
journalError('That name is already in use.');
assert(document.activeElement === name && !name.readOnly && !el('journal-error').hidden,'A rejected name stays editable');
await virtueTest.key('Escape');
assert(el('journal-error').hidden && document.activeElement === blank,'Backing out clears the error');
await virtueTest.key('Escape');
assert(!journalDialog.open,'Escaping a shortcut-opened chooser returns directly to the editor');
return 'New journal, import routing and blank creation';
