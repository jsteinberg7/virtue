const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'work',name:'Work'}]};
const entry = {id:'first',title:'A morning walk',date:'2026-12-07',blocks:[paragraph('BeforeAfter')]};
const oldSong = {id:'legacy',type:'song',url:'https://music.apple.com/us/song/123',title:'Old song'};
const stamp = '2026-12-06T09:06:00-08:00';
const other = {id:'other',title:'Second entry',date:'2026-12-06',writtenAt:stamp,blocks:[paragraph('Other writing'),oldSong]};
const source = 'https://music.amazon.com/albums/B000000001?trackAsin=B000000002';
const shortLink = 'https://amzn.to/example';
const track = {url:'https://music.apple.com/us/song/456',title:'Found track',artist:'Sample artist',trackId:'456'};
const tray = el('entry-attachments-dialog'), picker = el('songDialog');
const songRows = () => [...el('entry-attachment-list').querySelectorAll('.song-card')];
const songs = e => (e.attachments || []).filter(item => item.type === 'song');
const chip = e => section(e.id).querySelector('.entry-songs');
const messages = op => virtueTest.messages.filter(message => message.op === op);

// Exercise the real frame and its teardown while keeping the provider entirely offline.
const destinations = [];
const srcProperty = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'src');
Object.defineProperty(HTMLIFrameElement.prototype,'src',{
    ...srcProperty, set(url) { destinations.push(url); srcProperty.set.call(this,'about:blank'); }
});
function addLink(url, title) {
    el('song-link-tab').click();
    el('song-url').value = url;
    el('song-name').value = title;
    el('song-link-panel').requestSubmit();
}
async function search(text) {
    el('song-search-tab').click();
    const query = el('song-query');
    query.value = text;
    query.dispatchEvent(new Event('input'));
    for (let attempt = 0; attempt < 30; attempt++) {
        const request = messages('musicSearch').findLast(message => message.query === text);
        if (request) return request.id;
        await new Promise(resolve => setTimeout(resolve,50));
    }
    throw Error('No catalog request for the test query');
}
function cancelPicker() {
    picker.dispatchEvent(new Event('cancel',{cancelable:true}));
}
function placement(value) {
    el('song-placement').value = value;
    el('song-placement').dispatchEvent(new Event('change',{bubbles:true}));
}
function placeCaret(e, offset) {
    const field = section(e.id).querySelector('.prose');
    field.focus();
    getSelection().collapse(field.firstChild,offset);
}

loadJournal(catalog,[entry,other]);
entry.attachments = [{type:'image',src:'photos/coast.jpg',name:'Coast'}];
refresh(entry);
chip(entry).click();
assert(picker.open && !tray.open && el('song-placement-control').hidden,'An empty music note opens the song picker directly for this entry');
cancelPicker();
const bodyBefore = JSON.stringify(entry.blocks);
placeCaret(entry,6);
command('song');
assert(picker.open && el('song-placement')?.value === 'entry','Add song defaults to entry placement');
addLink('https://example.org/track/unsafe','Invalid');
assert(picker.open && el('song-url').getAttribute('aria-invalid') === 'true' && !songs(entry).length,
    'An unsupported music URL cannot become an attachment');
addLink(source,'Morning song');
await frames(1);
assert(!picker.open && !tray.open && songs(entry)[0]?.url === source && !songs(other).length,
    'The default command attaches a song to the current entry');
assert(JSON.stringify(entry.blocks) === bodyBefore && !section(entry.id).querySelector('.song-card'),
    'Attaching leaves the paragraph and its inline layout untouched');
section(entry.id).querySelector('.entry-attachments').click();
if (el('photo-gallery').open) el('photo-gallery-manage').click();
assert(tray.open && !songRows().length && el('entry-attachments-song').hidden &&
    el('entry-attachment-list').textContent.includes('Coast'),'The photo preview opens a media-only list');
tray.close(); await frames(1);
chip(entry).click();
assert(el('entry-attachments-files').hidden && el('entry-attachments-photos').hidden &&
    !el('entry-attachment-list').textContent.includes('Coast'),'The music note opens a song-only list');
assert(tray.open && songRows()[0]?.textContent.includes('Morning song') && destinations.length === 0 &&
    !messages('musicSearch').length,'Browsing the entry or attachment list does not contact a music service');
songRows()[0].querySelector('.song-open').click();
assert(tray.querySelector('iframe') && destinations.length === 1 &&
    new URL(destinations[0]).href === 'https://music.amazon.com/embed/B000000002/',
    'Play constructs the chosen Amazon track player inside the attachment list');
el('entry-attachments-close').click();
await frames(1);
assert(!document.querySelector('iframe'),'Closing attachments tears down the provider player');

chip(entry).click();
el('entry-attachments-song').focus();
el('entry-attachments-song').click();
assert(picker.open && tray.open,'Songs can be added from the title attachment control');
cancelPicker();
assert(!picker.open && tray.open && document.activeElement === el('entry-attachments-song') &&
    songs(entry).length === 1,'Cancelling returns keyboard focus to the tray and preserves its songs');
el('entry-attachments-song').click();
addLink(shortLink,'Second song');
await frames(1);
assert(!tray.open && document.activeElement === chip(entry) && songs(entry).length === 2 &&
    chip(entry).getAttribute('aria-label').includes('2 songs') && section(entry.id).querySelector('.entry-track-choice span')?.textContent==='2','Two songs share one labeled header with a visible count');
chip(entry).click();
songRows()[1].querySelector('.song-open').click();
const matchedRequest = await search('A synthetic recording');
musicSearchResult(matchedRequest,[track],'');
el('song-query').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(!picker.open && tray.open && songs(entry)[1].url === shortLink && songs(entry)[1].playerUrl === track.url,
    'A keyboard-selected recording adds a player while preserving the original Amazon link');
songRows()[0].querySelector('.song-edit').click();
addLink(source,'Revised name');
assert(songs(entry)[0].title === 'Revised name' && document.activeElement === songRows()[0].querySelector('.song-edit') &&
    JSON.stringify(entry.blocks) === bodyBefore,'Editing updates the attached song and restores focus');

// Wait for the actual autosave timer, then read back exactly what crossed the save bridge.
let saved;
for (let attempt = 0; attempt < 30 && !saved; attempt++) {
    await new Promise(resolve => setTimeout(resolve,50));
    saved = messages('save').findLast(m => m.journalId === 'personal' &&
        JSON.parse(m.snapshot)[0].attachments?.some(item => item.title === 'Revised name'));
}
assert(saved && songs(JSON.parse(saved.snapshot)[0]).length === 2,'Both songs reach autosave');
loadJournal(catalog,JSON.parse(saved.snapshot));
const restored = entries.find(item=>item.id===entry.id);
chip(restored).click();
assert(songRows().length === 2 && songRows()[0].textContent.includes('Revised name') &&
    songs(restored)[1].url === shortLink && destinations.length === 1,
    'Titles, links and playback metadata survive reopening without loading a player');
songRows()[1].querySelector('[aria-label="Open in Amazon Music"]').click();
assert(messages('song').at(-1)?.url === shortLink,'Open in Amazon Music keeps the original share link');
const matchedCard = songRows()[1], preview = matchedCard.querySelector('.track-preview');
(preview.hidden ? matchedCard.querySelector('.song-open') : preview).click();
assert(messages('songPlayback').at(-1)?.mode==='preview' && messages('songPlayback').at(-1)?.url===track.url &&
    destinations.length===1,'A preview for a matched Apple recording plays its catalog sample directly');
songRows()[1].querySelector('.song-edit').click();
el('song-remove').click();
assert(tray.open && songs(restored).length === 1 && !document.querySelector('iframe') &&
    tray.contains(document.activeElement),'Removing the playing song keeps other attachments and clears its player');
el('entry-attachments-close').click();
await frames(1);

placeCaret(restored,6);
await frames();
el('insert-menu-button').focus();
await virtueTest.key('\r');
await virtueTest.key('ArrowUp');
await virtueTest.key('\r');
await frames();
assert(picker.open && !el('insert-menu').getClientRects().length,'Choosing Song with the keyboard closes Insert and opens the song picker');
placement('inline');
addLink(source,'Inline recording');
assert(restored.blocks.map(block => block.type).join() === 'text,song,text' &&
    restored.blocks[0].text === 'Before' && restored.blocks[2].text === 'After' && songs(restored).length === 1,
    'Explicit inline placement inserts at the original caret without altering entry songs');
const legacyEntry = entries[1];
section(legacyEntry.id).querySelector('.song-edit').click();
addLink(oldSong.url,'Renamed inline song');
assert(legacyEntry.blocks[1].id === 'legacy' && legacyEntry.blocks[1].title === 'Renamed inline song' &&
    !songs(legacyEntry).length,'Editing a pre-existing inline song preserves its location');
const originalParagraph = JSON.stringify(legacyEntry.blocks[0]);
section(legacyEntry.id).querySelector('.song-edit').click();
placement('entry');
el('song-link-panel').requestSubmit();
assert(!legacyEntry.blocks.some(b => b.type === 'song') && songs(legacyEntry)[0].id === 'legacy' &&
    songs(legacyEntry)[0].url === oldSong.url && songs(legacyEntry)[0].title === 'Renamed inline song' &&
    JSON.stringify(legacyEntry.blocks[0]) === originalParagraph && legacyEntry.writtenAt === stamp,
    'A legacy inline song moves into its title without retyping or changing its neighboring prose or entry time');
await frames(1);
chip(legacyEntry).click();
songRows()[0].querySelector('.song-edit').click();
placement('inline');
el('song-link-panel').requestSubmit();
assert(!songs(legacyEntry).length && legacyEntry.blocks.filter(b => b.type === 'song').length === 1 &&
    legacyEntry.blocks.find(b => b.type === 'song').id === 'legacy' &&
    JSON.stringify(legacyEntry.blocks[0]) === originalParagraph && legacyEntry.writtenAt === stamp,
    'Moving an entry song back inline preserves its identity, original paragraph and entry timestamp');

loadJournal(catalog,[]);
const draft = current();
document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
    key:'U',metaKey:true,shiftKey:true,bubbles:true,cancelable:true
}));
assert(picker.open && el('song-placement').value === 'entry','The default song shortcut opens entry placement on a blank draft');
addLink(source,'Only attachment');
flushJournalSave(true);
assert(!emptyJournalDraft && draft.writtenAt && !draft.blocks[0].text &&
    JSON.parse(messages('save').at(-1).snapshot)[0].attachments[0].title === 'Only attachment',
    'An entry consisting only of a song is timestamped and saved');
chip(draft).click();
el('entry-attachments-song').click();
const stale = await search('Stale lookup');
loadJournal({...catalog,currentId:'work'},[]);
musicSearchResult(stale,[track],'');
await frames(1);
assert(!picker.open && !tray.open && !el('song-results').children.length &&
    !songs(current()).length && !document.querySelector('iframe'),'Switching journals discards the previous picker and search response');
const coast = {id:'coast',date:'2026-03-10',title:'Coast',blocks:[paragraph('Tide')],
    attachments:[{id:'sound',type:'song',url:source,title:'Original title'}]};
const hills = {id:'hills',date:'2026-03-11',title:'Hills',blocks:[paragraph('Walk')]};
loadJournal(catalog,[coast,hills]);
const url = el('song-url'), title = el('song-name'), add = el('entry-attachments-song');
chip(coast).click(); add.click(); el('song-link-tab').click();
url.value='https://music.amazon.com/tra'; title.value='Unfinished';
const otherNote=chip(hills);
otherNote.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); otherNote.focus(); otherNote.click();
assert(picker.open && !tray.open && !url.value && !title.value,'A different entry opens its own song form');
cancelPicker(); chip(coast).click(); add.click();
assert(url.value==='https://music.amazon.com/tra' && title.value==='Unfinished' && !el('song-link-panel').hidden,
    'Returning to Add from the tray restores the partial link and title');
el('song-file').click();
finishSongFile(messages('chooseEntryAttachments').at(-1).requestId,[],'');
assert(picker.open && title.value==='Unfinished','Canceling the file chooser keeps the draft');
cancelPicker(); add.click();
assert(!url.value && !title.value && songs(coast).length===1,'Explicitly canceling discards the draft without attaching it');
cancelPicker(); songRows()[0].querySelector('.song-edit').click();
title.value='Pending revision';
section(hills.id).querySelector('.prose').focus();
assert(!picker.open && !tray.open && songs(coast)[0].title==='Original title','Leaving the form keeps unsubmitted edits out of the journal');
chip(coast).click(); add.click();
assert(!title.value,'An existing song draft does not fill the new-song form');
cancelPicker(); songRows()[0].querySelector('.song-edit').click();
assert(title.value==='Pending revision','Returning to the same song restores its edit');
section(hills.id).querySelector('.prose').focus();
loadJournal({...catalog,currentId:'work'},[coast,hills]);
chip(coast).click(); songRows()[0].querySelector('.song-edit').click();
assert(title.value==='Original title','Switching journals clears transient drafts even for reused fixture objects');
cancelPicker(); tray.close();
return 'Entry and inline placement, Amazon links, matching, keyboard, playback privacy, editing, autosave, reload and journal isolation.';
