const catalog={currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'other',name:'Other'}]};
const source='https://music.amazon.com/tracks/B000000002';
const cover=document.createElement('canvas');
cover.width=cover.height=16;
const paint=cover.getContext('2d'); paint.fillStyle='#b84b42'; paint.fillRect(0,0,16,16);
const artwork=cover.toDataURL('image/jpeg').split(',')[1];
const sample=(id,attachments=[],blocks=[paragraph('Sample journal text.')])=>({id,title:'Sample entry '+id,date:'2026-06-01',attachments,blocks});
const songs=Array.from({length:5},(_,i)=>({id:'song-'+i,type:'song',title:'A long recording title for the evening walk '+i,
    artist:'A sample performer',artwork,url:source}));
const local={id:'local',type:'audio',soundtrack:true,src:'../media/silence.wav',title:'Old local recording',artwork};
const photo={type:'image',src:'photos/coast.jpg',name:'Coast'};
const inline={id:'in-prose',type:'song',title:'Deliberately inline',url:'https://music.apple.com/us/song/123'};
const first=sample('album',[photo,...songs]);
const bodyOnly=sample('body',[],[paragraph('Before the song.'),inline,paragraph('After the song.')]);
const records=[first,bodyOnly,...Array.from({length:50},(_,i)=>sample('legacy-'+i,[{...local}]))];
const outbound=[];
const src=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'src');
Object.defineProperty(HTMLIFrameElement.prototype,'src',{...src,set(url){outbound.push(url);src.set.call(this,'about:blank');}});
loadJournal(catalog,records);
const article=section('album'), photos=article.querySelector('.entry-attachments');
const header=()=>article.querySelector('.entry-soundtrack');
const manage=()=>header().querySelector('.entry-songs');
const play=()=>header().querySelector('.song-open');
const title=()=>header().querySelector('.entry-song-title');
const original=JSON.stringify(records);
await frames(2);
assert(header().previousElementSibling===photos && header().nextElementSibling.matches('h1') &&
    !article.querySelector('h1 ~ .entry-track,.entry-header-player iframe'),'The photo and music previews share the header before the title');
assert(header().querySelectorAll('.song-cover-stack song-cover').length===3 &&
    /5/.test(manage().getAttribute('aria-label')) && title().textContent.includes(songs[0].title),
    'The compact group caps its covers and announces the count while identifying the selected recording');
assert(manage() instanceof HTMLButtonElement && play() instanceof HTMLButtonElement && !manage().contains(play()) &&
    !play().contains(manage()) && manage().tabIndex===0 && play().tabIndex===0 &&
    play().getAttribute('aria-label').includes('Amazon Music') && header().querySelector('.entry-track-picker')?.getAttribute('aria-label'),
    'Choosing, managing and playing a recording have distinct accessible controls');
const body=section('body');
assert(!body.querySelector('.entry-soundtrack') && body.querySelector('.entry-songs') &&
    body.querySelectorAll('.prose')[0].nextElementSibling.matches('[data-block="in-prose"]'),
    'Intentional inline music stays between its original paragraphs and the empty header still offers Add');
assert(document.querySelectorAll('.entry-soundtrack .local-play').length===50 &&
    !document.querySelector('audio,iframe,.entry-soundtrack .local-seek,img[src^="http"]') && !outbound.length &&
    !virtueTest.messages.some(m=>['songMetadata','songPlayback','musicSearch','song','chooseEntryAttachments'].includes(m.op)),
    'Fifty previously saved local songs expose Play without creating audio elements, starting lookups, or contacting providers');

async function waitForCover(element) {
    for (let i=0;i<80 && !element.querySelector('song-cover canvas');i++) {
        await frames(1);
        await new Promise(resolve=>setTimeout(resolve,10));
    }
    return !!element.querySelector('song-cover canvas');
}
header().scrollIntoView({block:'center'});
const far=section('legacy-49').querySelector('.entry-soundtrack');
assert(await waitForCover(header()) && !far.querySelector('canvas'),'The visible saved cover decodes while the offscreen recording keeps a placeholder');
far.scrollIntoView({block:'center'});
assert(await waitForCover(far) && !outbound.length,'Scrolling to an older recording displays its saved artwork offline');
header().scrollIntoView({block:'center'});
select('album');
setJournalFocus(true,false);
assert(photos.getClientRects().length && manage().getClientRects().length && play().getClientRects().length &&
    !outbound.length,'Zen keeps attached photos and song controls visible without loading a provider');
setJournalFocus(false,false);

for (const mode of ['light','dark']) {
    document.documentElement.dataset.appearance=mode;
    await frames(1);
    const p=photos.getBoundingClientRect(), h=header().getBoundingClientRect(), label=title();
    assert(Math.min(p.bottom,h.bottom)>Math.max(p.top,h.top) && h.left>=p.right-1 && h.height<=44,
        'Photo and music previews sit side by side on a compact header in '+mode);
    const color=getComputedStyle(label).color;
    const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(n=>Number(n)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
    const lum=s=>rgb(s).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
    const a=lum(color),b=lum(getComputedStyle(document.body).backgroundColor);
    assert((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,'Song titles remain legible in '+mode);
}
article.style.width='290px';
article.style.maxWidth='290px';
await frames(1);
const narrow=article.getBoundingClientRect();
assert(manage().getBoundingClientRect().right<=narrow.right+1 && play().getBoundingClientRect().right<=narrow.right+1 &&
    photos.getBoundingClientRect().left>=narrow.left-1 && title().clientWidth<title().scrollWidth,
    'A narrow entry truncates the long title while keeping the photo and music controls in bounds');
article.style.removeProperty('width'); article.style.removeProperty('max-width');

manage().focus();
await virtueTest.key('\r');
assert(attachmentDialog.open && attachmentDialog.querySelectorAll('.song-card').length===5 && !attachmentDialog.querySelector('.attachment-thumb') &&
    !document.querySelector('iframe'),'The keyboard opens the song-only manager without loading a provider');
el('entry-attachments-close').click(); await frames(1);
assert(document.activeElement===manage(),'Closing the song manager restores focus to this header');
const pick=header().querySelector('.entry-track-picker');
pick.selectedIndex=3; pick.dispatchEvent(new Event('change',{bubbles:true}));
assert(title().textContent.includes(songs[3].title) && !outbound.length && JSON.stringify(records)===original,
    'Changing the preview selects the intended song without opening a provider or mutating journal data');
photos.click();
assert(el('photo-gallery').open && !attachmentDialog.open && !outbound.length,'The neighboring photo button still opens its own gallery');
el('photo-gallery').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
play().focus();
await virtueTest.key('\r'); await frames(1);
const player=article.querySelector('.entry-header-player iframe');
assert(player?.referrerPolicy==='no-referrer' && player.allow.includes("autoplay 'none'") &&
    outbound.length===1 && outbound[0]==='https://music.amazon.com/embed/B000000002/',
    'The separate keyboard playback action loads only the chosen provider inside the current entry');
const headerIcon=()=>play().querySelector('.song-action svg');
assert(headerIcon()?.isEqualNode(musicIcon('chevronUp')) && play().getAttribute('aria-expanded')==='true' &&
    play().getAttribute('aria-label').startsWith('Collapse player'),'An expanded player offers a labeled up chevron');
play().click();
assert(!player.isConnected && headerIcon()?.isEqualNode(musicIcon('play')) && play().getAttribute('aria-expanded')==='false',
    'Collapsing the player restores the compact play button');
setJournalFocus(true,false);
play().click();
assert(journalIsFocused() && article.querySelector('.entry-header-player iframe')?.getClientRects().length &&
    outbound.length===2 && outbound[1]===outbound[0],'Playing an attached song in Zen reveals the selected player');
setJournalFocus(false,false);
loadJournal({...catalog,currentId:'other'},[sample('album',[{...local}])]);
assert(!document.querySelector('iframe,audio') && !section('album').textContent.includes(songs[3].title) &&
    !virtueTest.messages.some(m=>m.op==='songPlayback'),'Changing journals tears down the preview and clears the previous selection');
return 'Header groups, placement, accessibility, narrow width, themes, lazy local playback, explicit provider contact and journal switching.';
