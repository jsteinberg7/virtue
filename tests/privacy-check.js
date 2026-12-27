const mark = 'Journal fixture unique to local text';
const entry = {id:'privacy',date:'2026-12-07',title:'Private fixture',blocks:[
    {id:'prose',type:'text',text:mark + ' <em>literal</em>'},
    {id:'valid',type:'media',items:[{type:'image',name:'Coast',src:'photos/coast.jpg'}]},
    {id:'unavailable',type:'media',items:[
        {type:'document',name:'Unrecognized attachment type',src:'../media/sample.txt'},
        {type:'image',name:'Linked reference',src:'https://example.org/photo.jpg'}]},
    {id:'music',type:'song',title:'A recording',url:'https://open.spotify.com/track/0000000000000000000000'}
]};
loadJournal({currentId:'personal',journals:[{id:'personal',name:'Personal'}]},[entry]);
const article = section(entry.id);
assert(article.querySelector('.prose').textContent.includes('<em>literal</em>') &&
    !article.querySelector('.prose em'),'Journal text renders literally');
assert(article.querySelectorAll('img').length === 1 &&
    article.querySelector('img').getAttribute('src') === 'photos/coast.jpg','Only managed media is loaded');
assert(article.querySelector('[data-block="unavailable"]').innerText.includes('Attachment unavailable'),'Unsupported attachment is visible as unavailable');
assert(attachmentSource('../media/fixture file.png') === '../media/fixture%20file.png','Valid local attachment name remains usable');
assert(!article.querySelector('iframe') && !virtueTest.messages.some(m=>['musicSearch','songMetadata','songPlayback'].includes(m.op)),'Opening a journal does not open a player or look up a song');
const song = article.querySelector('.song-open');
song.click();
const playback = virtueTest.messages.findLast(m=>m.op==='songPlayback');
assert(playback?.action==='play' && Object.keys(playback).sort().join(',')==='action,id,journalId,op,url' &&
    playback.url===entry.blocks.at(-1).url && !article.querySelector('iframe'),'One-click playback sends the selected track without any journal text');
songPlaybackResult(playback.id,'playing','');
song.click();
assert(virtueTest.messages.at(-1).action==='pause','The same compact control pauses the track');
command('song');
const query = el('song-query');
query.value = 'Morning walk';
query.dispatchEvent(new Event('input'));
await new Promise(resolve=>setTimeout(resolve,500));
const outbound = virtueTest.messages.filter(m=>m.op==='musicSearch');
assert(outbound.length===1 && Object.keys(outbound[0]).sort().join(',')==='id,op,query' && outbound[0].query==='Morning walk',
    'Music search sends only the typed catalog query and a request id');
return 'Passive reading, local attachment paths, isolated opt-in player and search payload.';
