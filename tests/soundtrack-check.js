const amazon={type:'song',id:'song-a',url:'https://music.amazon.com/tracks/B000000002',title:'Recorded memory'};
const catalog={currentId:'personal',journals:[{id:'personal',name:'Personal'}]};
const first={id:'a',date:'2026-06-01',title:'Harbor',blocks:[paragraph('Journal text stays on this Mac.')],attachments:[amazon]};
const second={id:'b',date:'2026-06-02',title:'The walk',blocks:[paragraph('Unsent thoughts.')]};
const destinations=[], src=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'src');
Object.defineProperty(HTMLIFrameElement.prototype,'src',{...src,set(value){destinations.push(value);src.set.call(this,'about:blank');}});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Offscreen WebKit can decode the WAV and start playback while its clock stays
// at zero. Wait for the media event, then exercise the seek control separately.
function mediaEvent(container, type, action) {
    return new Promise((resolve,reject) => {
        const timeout = setTimeout(() => finish(null),8000);
        function finish(event) {
            clearTimeout(timeout);
            container.removeEventListener(type,finish,true);
            container.removeEventListener('error',finish,true);
            if (event?.type===type && event.isTrusted && event.target instanceof HTMLAudioElement) resolve(event.target);
            else reject(Error('No trusted audio '+type+' event'));
        }
        container.addEventListener(type,finish,true);
        container.addEventListener('error',finish,true);
        action();
    });
}
loadJournal(catalog,[first,second]);
el('index-entry-'+first.id).click();
assert(section('a').querySelector('.entry-soundtrack').previousElementSibling.matches('.entry-attachments') && !document.querySelector('iframe'),
    'The music preview sits next to photos without contacting its provider');
const preview = section('a').querySelector('.entry-soundtrack .song-open');
assert(preview.getAttribute('aria-label').includes('Amazon Music preview'),
    'The online card labels the Amazon preview before it opens');
preview.click();
const consent = section('a').querySelector('.song-player-preference input');
consent.click();
assert(virtueTest.messages.some(m=>m.op==='entrySongPlayers' && m.enabled),'The entry can remember the choice directly');
await wait(450);
const frame=section('a').querySelector('.entry-header-player iframe');
assert(frame && !attachmentDialog.open && destinations.length===1 && destinations[0]==='https://music.amazon.com/embed/B000000002/',
    'The official Play control loads directly on the selected entry after opt-in');
assert(frame.referrerPolicy==='no-referrer' && frame.allow.includes("autoplay 'none'"),'The player cannot autoplay or receive a journal URL');
select('b');
assert(!document.querySelector('iframe'),'Moving away tears down the previous automatic player');
setEntryPlayersEnabled(false);
select('a');
await wait(300);
assert(destinations.length===1,'Turning off automatic players restores click-to-connect');
select('b');
showSongDialog(second,null,false,'entry');
el('song-file').click();
const request=virtueTest.messages.findLast(m=>m.source==='songFile');
assert(request.entryId==='b' && el('song-file').disabled,'File selection is scoped to the intended entry');
finishSongFile(request.requestId,[{type:'audio',name:'Local melody.wav',src:'../media/silence.wav'}],'');
const article = section('b');
const play=section('b').querySelector('button[aria-label="Play Local melody"]');
assert(play && !article.querySelector('audio,.local-seek') && second.attachments[0].title==='Local melody','A local recording offers Play without constructing media or a seek bar before the first click');
const audio = await mediaEvent(article,'playing',()=>play.click());
assert(!audio.paused && audio.duration===2 && audio.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA &&
    play.getAttribute('aria-label')==='Pause Local melody','One click on the card plays a real local WAV');
const seek = section('b').querySelector('.local-seek');
await mediaEvent(audio,'seeked',()=>{
    seek.value='1';
    seek.dispatchEvent(new Event('input'));
});
assert(audio.currentTime>=0.99,'The local seek control moves to the second half of the recording');
play.click();
assert(audio.paused && destinations.length===1,'Local playback and pause need no music service');
section('b').querySelector('.entry-songs').click();
attachmentDialog.querySelector('[aria-label="Remove Local melody"]').click();
assert(!section('b').querySelector('.entry-soundtrack'),'Removing a soundtrack updates the entry immediately');
await frames();
await virtueTest.history('undo');
assert(section('b').querySelector('.entry-soundtrack .local-play') && !section('b').querySelector('audio'),'Undo restores the compact local control without starting playback');
attachmentDialog.close();
const stored=structuredClone(second);
loadJournal(catalog,[stored]);
assert(section('b').querySelector('.entry-soundtrack .local-play') && !section('b').querySelector('audio') && stored.attachments[0].src==='../media/silence.wav','Local song placement survives reopening');
const p=section('b').querySelector('.prose');
p.focus();
const range=document.createRange();
range.setStart(p.firstChild,0);
range.setEnd(p.firstChild,6);
getSelection().removeAllRanges();
getSelection().addRange(range);
showSongDialog(current());
el('song-placement').value='inline';
el('song-file').click();
const inlineRequest=virtueTest.messages.findLast(m=>m.source==='songFile');
finishSongFile(inlineRequest.requestId,[{type:'audio',name:'Inline.wav',src:'../media/silence.wav',title:'Evening tide',artist:'Harbor trio'}],'');
assert(current().blocks.map(b=>b.text??'').join('')==='Unsent thoughts.' && current().blocks[1].type==='media',
    'Adding audio after a selection preserves every word');
const inline = section('b').querySelector('.inline-soundtrack');
assert(inline?.textContent.includes('Harbor trio') && inline.querySelector('[aria-label="Play Evening tide"]'),
    'An inline recording shows the artist and track name from its file');
current().blocks.push({type:'song',id:'spotify',title:'Other recording',url:'https://open.spotify.com/track/1234567890123456789012'});
refresh(current());
const serviceButton = section('b').querySelector('[data-block="spotify"] .song-open');
const fileButton = section('b').querySelector('.inline-soundtrack .local-play');
const fileAudio = section('b').querySelector('.inline-soundtrack audio');
serviceButton.click();
songPlaybackResult(virtueTest.messages.at(-1).id,'playing','');
await mediaEvent(fileAudio,'playing',()=>fileButton.click());
assert(!fileAudio.paused && virtueTest.messages.findLast(m=>m.op==='songPlayback').action==='stop',
    'Starting a local recording stops the active service player');
serviceButton.click();
assert(fileAudio.paused && virtueTest.messages.at(-1).action==='play','Starting a service track pauses the local recording');
assert(!audio.isConnected && !audio.hasAttribute('src') && audio.readyState===HTMLMediaElement.HAVE_NOTHING,
    'Removing a recording releases its decoder even when another reference keeps the card alive');
const beforeFreeze=JSON.stringify(entries);
releaseEditorMedia();
assert(virtueTest.messages.findLast(m=>m.op==='songPlayback').action==='stop' &&
    !fileAudio.hasAttribute('src') && fileAudio.readyState===HTMLMediaElement.HAVE_NOTHING,
    'Freezing cancels pending service playback and unloads the paused local recording');
assert(JSON.stringify(entries)===beforeFreeze,'Decoder teardown preserves every saved media reference');
const recording={type:'audio',src:'../media/silence.wav',name:'Voice note'};
const clip={...recording,type:'video',name:'Movie'};
first.blocks.push({id:'recordings',type:'media',items:[recording,clip]});
first.attachments.push(clip);
loadJournal(catalog,[first]);
showEntryAttachments(first);
attachmentList.querySelector('.attachment-open').click();
const previewVideo=attachmentPreview.querySelector('video');
clearAttachmentPreview();
assert(!previewVideo.hasAttribute('src'),'Closing an attachment preview releases its file');
attachmentDialog.close();
await frames();
const playing=section('a').querySelector('audio'), movie=section('a').querySelector('video');
await mediaEvent(playing,'playing',()=>playing.play());
const snapshot=JSON.stringify(entries);
releaseEditorMedia();
assert(playing.paused && [playing,movie].every(item=>!item.hasAttribute('src') && item.readyState===HTMLMediaElement.HAVE_NOTHING) &&
    JSON.stringify(entries)===snapshot,'Freezing unloads playing audio and metadata-only video without editing the journal');
section('a').querySelector('.entry-soundtrack .song-open').click();
assert(document.querySelector('iframe'),'An embedded player is active');
setEntryPlayersEnabled(true);
const attempts=destinations.length;
releaseEditorMedia();
await wait(350);
assert(!document.querySelector('iframe') && !openSongPlayer && destinations.length===attempts,
    'Freezing closes the embedded player and cancels scheduled reloads');
return 'Embedded Amazon previews, playback privacy, local WAV playback, exclusive service/file audio, removal/Undo and reopening.';
