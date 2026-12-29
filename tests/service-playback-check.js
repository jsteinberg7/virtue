const catalog = {currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
const apple = {type:'song',id:'a',title:'Apple track',url:'https://music.apple.com/us/album/example/123?i=456&share=private'};
const spotify = {type:'song',id:'s',title:'Spotify track',url:'https://open.spotify.com/intl-en/track/1234567890123456789012?si=private'};
const entry = {id:'day',title:'Private title',date:'2026-12-08',blocks:[paragraph('Private writing'),spotify],attachments:[apple]};
const messages = () => virtueTest.messages.filter(m=>m.op==='songPlayback');
const last = () => messages().at(-1);
const card = id => section('day').querySelector('virtue-song-card[data-block="'+id+'"]');
const button = id => card(id).querySelector('.song-open');
const destinations = [], src = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'src');
Object.defineProperty(HTMLIFrameElement.prototype,'src',{...src,set(value){ destinations.push(value); src.set.call(this,'about:blank'); }});
window.virtueAppleMusicAvailable = true;
loadJournal(catalog,[entry]);
setEntryPlayersEnabled(true);
await new Promise(resolve=>setTimeout(resolve,300));
assert(!destinations.length && !messages().length,'Viewing a direct-play song never starts a provider session, even with automatic previews enabled');
button('a').click();
const first = last();
assert(first?.url==='https://music.apple.com/us/song/456' && first.action==='play' && first.journalId==='sample' &&
    Object.keys(first).sort().join(',')==='action,id,journalId,op,url' && !destinations.length,
    'One click starts an Apple album track through the bridge with only its canonical URL and local request scope');
button('a').click();
assert(messages().length===1 && button('a').getAttribute('aria-busy')==='true','Repeated clicks while starting do not duplicate playback');
songPlaybackResult(first.id,'playing','');
assert(button('a').getAttribute('aria-label')==='Pause Apple track on Apple Music','Successful playback immediately exposes Pause');
section('day').querySelector('.entry-songs').click();
const duplicate = attachmentDialog.querySelector('.song-open');
assert(duplicate.getAttribute('aria-label')===button('a').getAttribute('aria-label'),'The entry and attachment-list controls agree');
duplicate.click();
const pause = last();
assert(pause.id!==first.id && pause.action==='pause','The attachment-list control pauses the original session');
songPlaybackResult(first.id,'ended','');
assert(duplicate.getAttribute('aria-busy')==='true','A late event for a superseded request leaves the new action alone');
songPlaybackResult(pause.id,'paused','');
el('entry-attachments-close').click(); await frames(1);
button('a').click();
assert(last().action==='play' && last().url===first.url,'The same control resumes a paused song');
songPlaybackResult(last().id,'playing','');
refresh(entry);
await frames(1);
assert(last().action==='play' && button('a').getAttribute('aria-label').startsWith('Pause '),'Redrawing the same entry preserves the live control');
button('s').click();
const switched = last();
assert(messages().at(-2).action==='stop' && switched.action==='play' &&
    switched.url==='https://open.spotify.com/track/1234567890123456789012' && !destinations.length,
    'Switching from Apple Music to Spotify stops the previous provider and sends the track without tracking parameters');
songPlaybackResult(switched.id,'error','Spotify playback is unavailable.');
const preview = card('s').querySelector('.track-preview');
assert(card('s').querySelector('[role="status"]').textContent==='Spotify playback is unavailable.' && !preview.hidden,
    'Provider failure displays a reason while keeping Preview available');
preview.click();
const frame = card('s').querySelector('iframe');
const destination = new URL(destinations[0]);
assert(frame && destination.origin==='https://open.spotify.com' && destination.pathname==='/embed/track/1234567890123456789012' &&
    [...destination.searchParams.keys()].every(key=>key==='theme') &&
    frame.referrerPolicy==='no-referrer' && !frame.sandbox.contains('allow-top-navigation'),'Preview opens only the chosen provider in an isolated frame');
button('s').click();
assert(!card('s').querySelector('iframe') && last().action==='play','Choosing direct playback closes an open preview');
songPlaybackResult(last().id,'playing','');
preview.click();
assert(last().action==='stop' && card('s').querySelector('iframe'),'Opening a preview stops direct playback');
preview.click();
button('s').click();
songPlaybackResult(last().id,'playing','');
entry.blocks = entry.blocks.filter(block=>block!==spotify);
refresh(entry); await frames(1);
assert(last().action==='stop','Removing the last card for a playing track stops playback');
button('a').click();
const leaving = last();
window.virtueAppleMusicAvailable = false;
loadJournal({currentId:'other',journals:[{id:'other',name:'Other'}]},[entry]);
assert(last().action==='stop' && last().journalId===leaving.journalId,'A journal change stops the old session with its original scope');
songPlaybackResult(leaving.id,'playing','');
assert(button('a').getAttribute('aria-label').startsWith('Play preview of'),
    'An Apple build without MusicKit leads with a usable Preview and ignores old session updates');
setEntryPlayersEnabled(false);
const count = messages().length, framesBefore=destinations.length;
const center=button('a').getBoundingClientRect(), x=center.left+center.width/2, y=center.top+center.height/2;
await virtueTest.mouse('down',x,y); await virtueTest.mouse('up',x,y);
assert(messages().length===count+1 && last().url===first.url && last().mode==='preview' && last().action==='play' &&
    destinations.length===framesBefore,'One native click on a previously saved Apple link requests a stream without a subscriber account or a web player');
const sample=last();
const credit=card('a').querySelector('.apple-preview-credit');
const creditVisible=()=>!!credit.getClientRects().length;
assert(!creditVisible(),'Starting a sample leaves the entry clear until playback begins');
songPlaybackResult(sample.id,'previewPlaying','');
assert(button('a').getAttribute('aria-label').startsWith('Pause preview of') && creditVisible() &&
    credit.textContent.includes('courtesy of iTunes') && credit.querySelector('a').href===first.url,'The playing sample is identified with attribution and a direct Apple Music track link');
const bounds=credit.getBoundingClientRect(), header=credit.closest('.entry-soundtrack').getBoundingClientRect();
assert(bounds.width>0 && bounds.height>0 && bounds.bottom<=header.bottom && bounds.left>=header.left &&
    bounds.right<=header.right && header.bottom<=section('day').querySelector('h1').getBoundingClientRect().top+1,
    'The active preview credit leaves the entry title unobstructed');
button('a').click();
assert(last().action==='pause' && last().mode==='preview','Pausing a sample stays in preview mode');
songPlaybackResult(last().id,'previewPaused','');
assert(!creditVisible(),'Pausing removes the preview credit from the entry');
button('a').click();
songPlaybackResult(last().id,'previewPlaying','');
assert(creditVisible(),'Resuming restores the preview credit');
songPlaybackResult(last().id,'ended','');
assert(!creditVisible(),'A finished preview leaves no attribution popup behind');
button('a').click();
songPlaybackResult(last().id,'previewPlaying','');
assert(creditVisible(),'Replaying a finished preview restores its credit');
const text=section('day').querySelector('.prose'); text.focus(); getSelection().collapse(text.firstChild,0);
const clipboard=new DataTransfer(); clipboard.setData('text/plain','https://music.apple.com/us/song/new-track/789?tracking=removed');
text.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));
const pasted=entry.blocks.find(b=>b.type==='song' && b.url.includes('new-track'));
button(pasted.id).click();
assert(!card('a').querySelector('.apple-preview-credit').getClientRects().length,
    'Switching to an inline track clears the stopped header preview credit');
assert(last().mode==='preview' && last().url==='https://music.apple.com/us/song/789' && messages().at(-2).action==='stop' &&
    destinations.length===framesBefore,'Pasted inline links play with the first click before their optional metadata is available');
songPlaybackResult(sample.id,'previewPlaying','');
assert(button(pasted.id).getAttribute('aria-busy')==='true','A late response cannot replace the newer playback request');
songPlaybackResult(last().id,'error','Apple Music has no preview for this recording.');
assert(card(pasted.id).querySelector('.song-playback-status').textContent.includes('no preview') &&
    !card(pasted.id).querySelector('.apple-preview-credit').getClientRects().length &&
    !card(pasted.id).querySelector('iframe'),'An unavailable sample explains the failure without leaving a preview credit or opening the browser');
const short={id:'short-apple',type:'song',url:'https://apple.co/FixtureSong?share=omit'};
entry.blocks.push(short); refresh(entry);
button(short.id).click();
const resolving=last();
assert(resolving.mode==='preview' && resolving.url==='https://apple.co/FixtureSong','An existing short Apple song link plays before its canonical metadata arrives');
short.playerUrl='https://music.apple.com/us/song/789';
card(short.id).updateDetails(); await frames(1);
assert(last().id===resolving.id,'Metadata arriving during the lookup keeps the same playback request');
songPlaybackResult(resolving.id,'previewPlaying','');
const shortCredit=card(short.id).querySelector('.apple-preview-credit a');
assert(shortCredit.href===short.playerUrl && button(short.id).getAttribute('aria-label').startsWith('Pause preview'),
    'The active short link retains playback and credits the resolved track');
window.virtueAppleMusicAvailable=true; loadJournal(catalog,[entry]);
button('a').click(); const subscriberRequest=last();
songPlaybackResult(subscriberRequest.id,'previewPlaying','');
assert(!subscriberRequest.mode && button('a').getAttribute('aria-label').startsWith('Pause preview of') &&
    !card('a').querySelector('.apple-preview-credit').hidden,'A configured install clearly identifies a sample when native full playback falls back for a free account');
button('a').click();
assert(last().mode==='preview' && last().action==='pause','Pausing a subscription fallback controls the sample that is actually playing');
assert(!musicEmbed('https://music.apple.com/us/album/123').trackURL &&
    !musicEmbed('https://open.spotify.com/playlist/1234567890123456789012').trackURL,'Albums and playlists keep their existing provider players');
return 'One-click native playback, synchronized controls, resume, stale replies, fallback preview, capability checks, redraw, removal and journal isolation.';
