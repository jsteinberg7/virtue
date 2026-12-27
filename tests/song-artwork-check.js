const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'work',name:'Work'}]};
const entry = {id:'a',title:'The evening walk',date:'2026-12-06',blocks:[paragraph('Private writing.')]};
const url = 'https://music.amazon.com/tracks/B012345678';
const requests = () => virtueTest.messages.filter(m=>m.op==='songMetadata');
const card = () => section('a').querySelector('.entry-soundtrack');
const canvas = document.createElement('canvas');
canvas.width = canvas.height = 16;
const ctx = canvas.getContext('2d'); ctx.fillStyle = '#ba543e'; ctx.fillRect(0,0,16,16);
const artwork = canvas.toDataURL('image/jpeg').split(',')[1];
const details = {title:'Tide pools',artist:'Harbor trio',artwork};
function add(link, title = '', placement = 'entry') {
    showSongDialog(entry);
    el('song-link-tab').click();
    el('song-url').value = link;
    el('song-name').value = title;
    el('song-placement').value = placement;
    el('song-link-panel').requestSubmit();
    return requests().at(-1);
}
async function coverPixels() {
    for (let count=0;count<32;count++) {
        const picture=card()?.querySelector('canvas');
        if (picture) return picture.getContext('2d').getImageData(4,4,1,1).data;
        await frames(1);
    }
}
loadJournal(catalog,[entry]);
const first = add(url);
assert(first?.url===url && first.entryId===entry.id && first.journalId==='personal' && !JSON.stringify(first).includes('Private writing'),
    'Adding an Amazon share looks up only the selected song');
finishSongMetadata(first.requestId,details);
const art = await coverPixels();
assert(art && art[0]>150 && art[1]<110 && card().textContent.includes(details.artist) && card().textContent.includes(details.title),
    'The public song data paints the actual cover, track and artist in the entry');
flushJournalSave();
const persisted=JSON.parse(virtueTest.messages.findLast(m=>m.op==='save').snapshot)[0];
assert(persisted.attachments[0].artwork===artwork && persisted.attachments[0].title===details.title,
    'Cover and credits reach autosave');
const override = add('https://music.amazon.com/tracks/B012345679','Our walk home','inline');
finishSongMetadata(override.requestId,details);
const inline=entry.blocks.find(b=>b.type==='song');
assert(inline.title==='Our walk home' && inline.artist===details.artist && inline.artwork===artwork,
    'An explicit title wins and inline songs still receive credits and artwork');
const removed = add('https://music.amazon.com/tracks/B012345670');
const removedSong=entry.attachments.at(-1);
removeEntryAttachment(entry,removedSong);
finishSongMetadata(removed.requestId,details);
assert(!entry.attachments.includes(removedSong) && !removedSong.artwork,'A late reply cannot resurrect a removed song');
const stale = add('https://music.amazon.com/tracks/B012345671');
const saved = structuredClone(persisted);
loadJournal({...catalog,currentId:'work'},[saved]);
const count = requests().length;
finishSongMetadata(stale.requestId,{title:'Stale title',artist:'Stale artist',artwork});
assert(await coverPixels() && saved.attachments[0].title===details.title && requests().length===count
    && !document.querySelector('iframe,img[src^="https:"]'),
    'Reopening paints saved artwork offline and ignores a reply from another journal');
const prose=section('a').querySelector('.prose');
prose.focus(); getSelection().collapse(prose.firstChild,0);
const paste=new DataTransfer(); paste.setData('text/plain',url);
prose.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:paste}));
const pasted = saved.blocks.find(b=>b.type==='song');
assert(pasted?.url===url && requests().length===count+1,'Pasting a music URL directly into prose enriches its inline card');
finishSongMetadata(requests().at(-1).requestId,{});
assert(!pasted.artwork && pasted.url===url,'An unavailable service leaves the saved link usable');
showSongDialog(saved,pasted);
el('song-lookup').click();
finishSongMetadata(requests().at(-1).requestId,details);
assert(el('song-details-preview').textContent.includes(details.artist) && !pasted.artwork,
    'Looking up an older link previews its details before saving');
el('song-link-panel').requestSubmit();
assert(pasted.title===details.title && pasted.artwork===artwork,'Saving the preview adds artwork to the existing inline song');
return 'Verified public-link credits and cover pixels, custom titles, inline placement, persistence, removal and offline reopening.';
