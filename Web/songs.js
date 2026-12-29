'use strict';

const amazonMarkets = new Set('com ca co.uk de fr it es co.jp com.au com.br com.mx in'.split(' '));

function musicLink(value, explicit = false) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    if (!/^https:\/\//i.test(text) || /[\s\\\x00-\x1f\x7f]/u.test(text)) return null;
    let url;
    try { url = new URL(text); } catch { return null; }
    if (url.username || url.password || url.port || url.pathname === '/') return null;
    const host = url.hostname;
    const market = host.match(/^(music\.|www\.)?amazon\.(.+)$/);
    if (market && amazonMarkets.has(market[2]) &&
        (market[1] === 'music.' || url.pathname.startsWith('/music/player/'))) {
        return {url, service:'Amazon Music'};
    }
    if (['open.spotify.com','spotify.link','spotify.app.link'].includes(host)) return {url, service:'Spotify'};
    if (['music.apple.com','geo.music.apple.com'].includes(host)) return {url, service:'Apple Music'};
    // These shorteners also serve retail links. Treat one as music only when the user chooses Add song.
    if (explicit && ['amzn.to','a.co'].includes(host)) return {url, service:'Amazon Music'};
    if (explicit && host === 'apple.co') return {url, service:'Apple Music'};
    return null;
}

function songLabel(song) {
    if (!song) return 'Saved link';
    const {url, service} = song;
    const parts = url.pathname.split('/').filter(Boolean);
    const kind = parts.find(p => ['song','track','tracks','album','albums','playlist','playlists','artist','artists'].includes(p));
    if (service === 'Apple Music' && (kind === 'song' || (kind === 'album' && !url.searchParams.has('i')))) {
        const slug = parts[parts.indexOf(kind) + 1];
        if (slug && !/^\d+$/.test(slug)) {
            try { return decodeURIComponent(slug).replace(/-/g,' '); } catch { /* Keep the generic label below. */ }
        }
    }
    if (url.searchParams.has('trackAsin') || url.searchParams.has('i') || ['track','tracks','song'].includes(kind)) return 'Song link';
    if (kind) return kind[0].toUpperCase() + kind.slice(1).replace(/s$/,'') + ' link';
    return 'Music link';
}

const musicPaths = {
    play: 'M7 4.5 17 10 7 15.5Z',
    chevronUp: 'M5 12.5 10 7.5 15 12.5',
    pause: 'M7 5v10m6-10v10',
    note: 'M8 13.5V5l8-2v8.5M8 8l8-2M8 13.5c0 1.3-1.3 2.5-3 2.5s-2.5-.7-2.5-1.6c0-1.3 1.3-2.4 3-2.4 1.4 0 2.5.5 2.5 1.5Zm8-2c0 1.3-1.3 2.5-3 2.5s-2.5-.7-2.5-1.6c0-1.3 1.3-2.4 3-2.4 1.4 0 2.5.5 2.5 1.5Z',
    player:'M2.5 4.5h15v11h-15zM8.5 7.5l4 2.5-4 2.5z',
    close: 'm5.5 5.5 9 9m0-9-9 9',
    open: 'M8 5H5v10h10v-3M10 4h6v6m0-6-7 7',
    edit: 'm12 5 3 3M4 16l3.5-.7L16 6.8a1.5 1.5 0 0 0-2.8-2.8l-8.5 8.5Z',
    search: 'M13.2 13.2 17 17M14.5 9a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0',
    plus: 'M10 4v12M4 10h12'
};
function musicIcon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox','0 0 20 20');
    svg.setAttribute('aria-hidden','true');
    path.setAttribute('d',musicPaths[name]);
    svg.append(path);
    return svg;
}
function describeMusicButton(button, label) {
    button.dataset.tip = label;
    button.setAttribute('aria-label',label);
}
function musicButton(icon, label, cls = 'song-icon') {
    const button = node('button',cls);
    button.type = 'button';
    button.append(musicIcon(icon));
    describeMusicButton(button,label);
    return button;
}
function songInfo(title, subtitle) {
    const info = node('span','song-info'), name = node('strong'), detail = node('small');
    name.textContent = title;
    name.dataset.searchable = '';
    detail.textContent = subtitle;
    detail.dataset.searchable = '';
    info.append(name,detail);
    return info;
}

function songJPEG(value) {
    return typeof value === 'string' && value.length <= 65536 && value.startsWith('/9j/') ? value : '';
}

// Native writes baseline JPEGs. Check their dimensions before allocating pixels,
// since restored journal data can also come from other versions or tools.
function smallSongCover(bytes) {
    for (let at=2; at+8 < bytes.length && bytes[at] === 255;) {
        if (bytes[at+1] === 255) { at++; continue; }
        const marker = bytes[at+1], length = bytes[at+2]*256 + bytes[at+3];
        if (length < 2 || at+2+length > bytes.length) return false;
        if ([0xc0,0xc1,0xc2].includes(marker)) {
            const h = bytes[at+5]*256 + bytes[at+6], w = bytes[at+7]*256 + bytes[at+8];
            return length >= 8 && w > 0 && h > 0 && w <= 512 && h <= 512;
        }
        at += length+2;
    }
    return false;
}

// Covers travel inside the journal. Decode only visible covers, without loading a URL.
const visibleSongCovers = new IntersectionObserver(changes => {
    for (const change of changes) {
        const cover = change.target;
        cover.visible = change.isIntersecting;
        if (cover.visible && !cover.querySelector('canvas')) cover.draw();
        else if (!cover.visible && cover.querySelector('canvas')) cover.replaceChildren(musicIcon('note'));
    }
});
class SongCover extends HTMLElement {
    set artwork(value) {
        this.jpeg = songJPEG(value);
        this.replaceChildren(musicIcon('note'));
        if (this.isConnected) {
            if (this.jpeg && this.visible) this.draw();
            this.connectedCallback();
        }
    }
    connectedCallback() {
        if (this.jpeg && !this.querySelector('canvas')) visibleSongCovers.observe(this);
    }
    disconnectedCallback() { this.visible = false; visibleSongCovers.unobserve(this); }
    async draw() {
        const jpeg = this.jpeg;
        if (!jpeg || !this.isConnected) return;
        let bitmap;
        try {
            const bytes = Uint8Array.from(atob(jpeg),ch => ch.charCodeAt(0));
            if (!smallSongCover(bytes)) return;
            bitmap = await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
            if (!this.visible || !this.isConnected || jpeg !== this.jpeg || bitmap.width > 512 || bitmap.height > 512) return;
            const canvas = node('canvas');
            canvas.width = canvas.height = 112;
            const side = Math.min(bitmap.width,bitmap.height);
            canvas.getContext('2d').drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,
                side,side,0,0,112,112);
            this.replaceChildren(canvas);
        } catch { /* Missing or unreadable artwork keeps the music note. */ }
        finally { bitmap?.close(); }
    }
}
customElements.define('song-cover',SongCover);
function songCover(jpeg) {
    const cover = node('song-cover');
    cover.setAttribute('aria-hidden','true');
    cover.artwork = jpeg;
    return cover;
}

let openSongPlayer = null;
let entryPlayersEnabled = false, entryPlayerTimer;
const soundtrackSelection = new WeakMap();

// One native playback session can be shown in both the journal and its attachment list.
let servicePlayback = null;
function cardsForTrack(url) {
    return document.querySelectorAll('virtue-song-card[data-track-url="' + CSS.escape(url) + '"]');
}
function paintTrack(url) {
    for (const card of cardsForTrack(url)) card.updatePlayback();
}
function stopServicePlayback() {
    if (!servicePlayback) return;
    const prior = servicePlayback;
    servicePlayback = null;
    post({op:'songPlayback',action:'stop',journalId:prior.journalId});
    paintTrack(prior.url);
}
function releaseMissingTrack(url) {
    if (!url || servicePlayback?.url !== url) return;
    // Entry edits can replace a card with a new instance for the same song.
    queueMicrotask(() => {
        if (servicePlayback?.url === url && !cardsForTrack(url).length) stopServicePlayback();
    });
}
customElements.define('virtue-song-card',class extends HTMLElement {
    connectedCallback() { if (servicePlayback && this.dataset.trackUrl === servicePlayback.url) this.updatePlayback(); }
    disconnectedCallback() { releaseMissingTrack(this.dataset.trackUrl); }
});
function toggleServicePlayback(card, mode = '') {
    const url = card.dataset.trackUrl;
    if (!url || !card.isConnected) return;
    if (servicePlayback && (servicePlayback.url !== url || servicePlayback.mode !== mode)) stopServicePlayback();
    if (servicePlayback?.state === 'pending') return;
    const action = servicePlayback?.state === 'playing' ? 'pause' : 'play';
    closeSongPlayer();
    for (const media of document.querySelectorAll('audio,video')) if (!media.paused) media.pause();
    const id = uid();
    servicePlayback = {url,id,journalId,state:'pending',action,card,mode};
    for (const view of cardsForTrack(url)) view.querySelector('.song-playback-status').textContent = '';
    paintTrack(url);
    post({op:'songPlayback',action,id,journalId,url,...(mode ? {mode} : {})});
}
window.songPlaybackResult = (id,state,message) => {
    const playback = servicePlayback;
    if (!playback || playback.id !== id || playback.journalId !== journalId) return;
    if (state === 'previewPlaying' || state === 'previewPaused') {
        playback.mode = 'preview';
        playback.state = state === 'previewPlaying' ? 'playing' : 'paused';
    } else if (state === 'playing' || state === 'paused') playback.state = state;
    else if (state === 'error' || state === 'ended') servicePlayback = null;
    else return;
    paintTrack(playback.url);
    if (state === 'error') {
        const card = playback.card.isConnected ? playback.card : cardsForTrack(playback.url)[0];
        if (card?.dataset.trackUrl === playback.url) {
            card.querySelector('.song-playback-status').textContent = message ||
                (playback.mode==='preview' ? 'Apple Music has no preview for this recording.' : 'Full playback is unavailable.');
        }
    }
};
window.addEventListener('pagehide',stopServicePlayback);

// Paused and metadata-only players can still hold a file open in WebKit's GPU
// process. Reset the actual decoder before the encrypted volume is ejected.
function unloadLocalMedia(container) {
    for (const media of container.querySelectorAll('audio,video')) {
        media.pause();
        media.removeAttribute('src');
        for (const source of media.querySelectorAll('source')) source.remove();
        media.load();
    }
}

function releaseEditorMedia() {
    entryPlayersEnabled = false;
    clearTimeout(entryPlayerTimer);
    closeSongPlayer();
    stopServicePlayback();
    unloadLocalMedia(document);
}

function applePreviewCredit(card) {
    const credit=node('small','apple-preview-credit');
    const link=node('a');
    link.textContent='Listen on Apple Music';
    link.onclick=event=>{
        event.preventDefault();
        if (card.dataset.trackUrl) post({op:'song',url:link.href});
    };
    credit.append(document.createTextNode('Preview courtesy of iTunes · '),link);
    credit.hidden=true;
    return credit;
}

function isEntrySong(item) {
    return item?.type === 'song' || (item?.type === 'audio' && item.soundtrack === true);
}
function entrySongTitle(item) {
    return item.title || item.name || (item.type === 'audio' ? 'Audio file' : songLabel(musicLink(item.url,true)));
}
customElements.define('virtue-local-track',class extends HTMLElement {
    disconnectedCallback() {
        // A timeline reorder can move the same card to a different position.
        queueMicrotask(() => { if (!this.isConnected) unloadLocalMedia(this); });
    }
});
function localSoundtrack(entry, item, managing, compact = false) {
    const card = node('virtue-local-track','local-soundtrack'), title = entrySongTitle(item);
    if (!compact) card.append(songCover(item.artwork),songInfo(title,item.artist || 'Audio file'));
    const src = attachmentSource(item.src);
    if (src && item.src.startsWith('../media/') && !Object.hasOwn(item,'photoId')) {
        const play = musicButton('play','Play ' + title,'local-play');
        card.append(play);
        function makeAudio() {
            const audio = node('audio'), seek = node('input','local-seek'), elapsed = node('span','local-elapsed');
            audio.preload = 'none'; audio.hidden = true; audio.src = src;
            seek.type = 'range'; seek.min = '0'; seek.step = '1'; seek.value = '0'; seek.disabled = true;
            seek.setAttribute('aria-label','Seek in ' + title);
            elapsed.textContent = '0:00';
            elapsed.setAttribute('aria-hidden','true');
            const time = t => Math.floor(t/60) + ':' + String(Math.floor(t%60)).padStart(2,'0');
            const syncTime = () => {
                const t = audio.currentTime || 0, duration = audio.duration;
                elapsed.textContent = time(t);
                if (Number.isFinite(duration) && duration > 0) {
                    seek.disabled = false;
                    seek.max = String(duration); seek.value = String(t);
                    seek.setAttribute('aria-valuetext',time(t) + ' of ' + time(duration));
                    seek.style.setProperty('--played',(t/duration*100)+'%');
                }
            };
            const syncButton = () => {
                const playing = !audio.paused && !audio.ended;
                play.replaceChildren(musicIcon(playing ? 'pause' : 'play'));
                describeMusicButton(play,(playing ? 'Pause ' : 'Play ') + title);
            };
            audio.onplay = () => { card.querySelector('[role="status"]')?.remove(); syncButton(); };
            audio.onpause = audio.onended = syncButton;
            audio.ontimeupdate = audio.ondurationchange = audio.onloadedmetadata = syncTime;
            seek.oninput = () => { if (!seek.disabled) {audio.currentTime = Number(seek.value); syncTime();} };
            play.before(seek,elapsed);
            card.append(audio);
            return audio;
        }
        let audio = compact ? null : makeAudio();
        play.onclick = async () => {
            audio ||= makeAudio();
            if (!audio.paused) { audio.pause(); return; }
            try { await audio.play(); }
            catch {
                if (!card.isConnected || card.querySelector('[role="status"]')) return;
                const error = node('small','local-audio-error');
                error.setAttribute('role','status');
                error.textContent = 'Couldn’t play this audio file.';
                card.append(error);
            }
        };
    }
    if (managing) {
        const remove = musicButton('close','Remove ' + title);
        remove.onclick = () => removeEntryAttachment(entry,item);
        card.append(remove);
    }
    return card;
}
function entrySoundtrack(entry, wrapper = node('span','entry-music-header')) {
    const songs = entryItems(entry).filter(isEntrySong);
    const song = songs.includes(soundtrackSelection.get(entry)) ? soundtrackSelection.get(entry) : songs[0];
    let button = wrapper.querySelector('.entry-songs');
    if (!button) { button = entrySongButton(entry); wrapper.append(button); }
    updateEntrySongButton(button,songs,song);
    wrapper.classList.toggle('entry-soundtrack',!!songs.length);
    for (const child of [...wrapper.children]) if (!child.matches('.entry-songs')) child.remove();
    if (!songs.length) {
        wrapper.removeAttribute('role');
        wrapper.removeAttribute('aria-label');
        return wrapper;
    }
    wrapper.setAttribute('role','group');
    wrapper.setAttribute('aria-label','Entry soundtrack');
    if (songs.length > 1) {
        const chooser = node('span','entry-track-choice');
        const count = node('span');
        count.textContent = String(songs.length);
        count.setAttribute('aria-hidden','true');
        const picker = node('select','entry-track-picker');
        picker.setAttribute('aria-label','Choose an attached song');
        for (const [index, item] of songs.entries()) {
            picker.add(new Option(entrySongTitle(item),String(index)));
        }
        picker.value = String(songs.indexOf(song));
        picker.onchange = () => {
            soundtrackSelection.set(entry,songs[picker.selectedIndex]);
            updateEntrySoundtrack(entry);
            section(entry.id).querySelector('.entry-track-picker')?.focus({preventScroll:true});
        };
        chooser.append(count,picker);
        wrapper.append(chooser);
    }
    wrapper.append(song.type === 'audio' ? localSoundtrack(entry,song,false,true) : renderSong(entry,song,true,true));
    return wrapper;
}
function updateEntrySoundtrack(entry) {
    const article = section(entry.id);
    if (!article) return;
    const wrapper = article.querySelector('.entry-music-header');
    if (openSongPlayer && wrapper.contains(openSongPlayer.button)) closeSongPlayer();
    entrySoundtrack(entry,wrapper);
    scheduleEntryPlayer();
}
function setEntryPlayersEnabled(enabled) {
    entryPlayersEnabled = enabled === true;
    el('settings-entry-players').checked = entryPlayersEnabled;
    if (!entryPlayersEnabled && openSongPlayer?.automatic) closeSongPlayer();
    scheduleEntryPlayer();
}
function saveEntryPlayerPreference(enabled) {
    setEntryPlayersEnabled(enabled);
    post({op:'entrySongPlayers',enabled});
}
function scheduleEntryPlayer() {
    clearTimeout(entryPlayerTimer);
    const article = section(active);
    if (openSongPlayer && (!openSongPlayer.button.isConnected || !openSongPlayer.slot.isConnected || (openSongPlayer.automatic && !article?.contains(openSongPlayer.slot)))) closeSongPlayer();
    if (!entryPlayersEnabled || !article) return;
    entryPlayerTimer = setTimeout(() => {
        if (section(active) !== article || !article.isConnected || document.querySelector('dialog[open]') ||
            journalIsFocused() || openSongPlayer || servicePlayback || Array.from(document.querySelectorAll('audio,video')).some(media=>!media.paused)) return;
        const control = article.querySelector('.entry-soundtrack .song-open') || article.querySelector('.song-card .song-open');
        control?.loadEntryPlayer?.();
    },240);
}
function updatePlayerToggle({button, slot, label}, expanded) {
    const header = slot.classList.contains('entry-header-player');
    button.setAttribute('aria-expanded',String(expanded));
    describeMusicButton(button,expanded ? (header ? 'Collapse player' : 'Close player') : label);
    if (header) button.querySelector('.song-action').replaceChildren(musicIcon(expanded ? 'chevronUp' : 'play'));
    if (button.classList.contains('track-preview')) button.textContent = expanded ? 'Close preview' : 'Preview';
}
function closeSongPlayer() {
    if (!openSongPlayer) return;
    const {slot, owner} = openSongPlayer;
    updatePlayerToggle(openSongPlayer,false);
    openSongPlayer = null;
    slot.replaceChildren();
    owner.removeAttribute('data-player-open');
    owner.removeAttribute('data-entry-player');
    if (slot.classList.contains('entry-header-player')) slot.remove();
}
function showPlayerLabel(embed, title) {
    const type = embed.service === 'Amazon Music' || embed.trackURL ? ' preview' : ' player';
    return 'Show ' + embed.service + type + ' for ' + title;
}
function attachPlayer(button, slot, embed, title) {
    button.dataset.playerTitle = title;
    const label = () => showPlayerLabel(embed,button.dataset.playerTitle);
    describeMusicButton(button,label());
    button.setAttribute('aria-expanded','false');
    slot.id = 'player-' + uid();
    button.setAttribute('aria-controls',slot.id);
    function show(automatic) {
        const wasOpen = openSongPlayer?.button === button;
        closeSongPlayer();
        if (wasOpen) return;
        stopServicePlayback();
        for (const media of document.querySelectorAll('audio,video')) if (!media.paused) media.pause();
        const frame = node('iframe','song-frame');
        frame.title = embed.service + ' player for ' + button.dataset.playerTitle;
        if (embed.service === 'Amazon Music') frame.classList.add('amazon-frame');
        frame.referrerPolicy = 'no-referrer';
        frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');
        frame.allow = "autoplay 'none'; encrypted-media";
        frame.height = embed.height;
        frame.src = playerSource(embed);
        const header = button.closest('.entry-track');
        if (header) header.closest('article').querySelector('h1').after(slot);
        const owner = header || slot.parentElement;
        slot.append(frame);
        openSongPlayer = {button, slot, owner, label:label(), automatic};
        owner.dataset.playerOpen = 'true';
        if (automatic) owner.dataset.entryPlayer = 'true';
        if (!entryPlayersEnabled && header && !button.classList.contains('track-preview')) {
            const preference = node('label','song-player-preference'), checkbox = node('input');
            checkbox.type = 'checkbox';
            preference.append(checkbox,document.createTextNode('Load music players when I open entries'));
            checkbox.onchange = () => {
                saveEntryPlayerPreference(checkbox.checked);
                if (checkbox.checked) {
                    openSongPlayer.automatic = true;
                    owner.dataset.entryPlayer = 'true';
                    frame.focus();
                    preference.remove();
                }
            };
            slot.append(preference);
        }
        updatePlayerToggle(openSongPlayer,true);
    }
    button.onclick = () => show(false);
    button.loadEntryPlayer = () => { if (!openSongPlayer) show(true); };
}
document.addEventListener('play', event => {
    if (event.target instanceof HTMLMediaElement && !event.target.paused) {
        closeSongPlayer();
        stopServicePlayback();
        for (const media of document.querySelectorAll('audio,video')) {
            if (media !== event.target && !media.paused) media.pause();
        }
    }
}, true);

function renderSong(entry, block, attached = false, soundtrack = false, audition = false) {
    const source = musicLink(block.url,true), title = block.title || songLabel(source);
    let embed;
    const legacy = !attached && !source && webLink(block.url);
    const address = source?.url || (legacy && legacy.startsWith('https://') ? new URL(legacy) : null);
    const card = node('virtue-song-card',soundtrack ? 'entry-track' : 'song-card'), row = node('div','song-row'), slot = node('div','song-player');
    card.dataset.block = block.id;
    const main = node('button','song-open');
    main.type = 'button';
    const preview = node('button','track-preview'), status = node('small','song-playback-status');
    preview.type = 'button';
    preview.textContent = 'Preview';
    status.setAttribute('role','status');
    const cover = soundtrack ? null : songCover(block.artwork), info = soundtrack ? null : songInfo(title,'');
    const action = node('span','song-action');
    const credit = applePreviewCredit(card);
    if (cover) main.append(cover,info);
    main.append(action);
    card.updatePlayback = () => {
        const playback = servicePlayback?.url === card.dataset.trackUrl ? servicePlayback : null;
        const pending = playback?.state === 'pending', playing = playback?.state === 'playing';
        const sample = playback ? playback.mode==='preview' : card.dataset.previewOnly==='true';
        credit.hidden = !(playing && sample);
        if (!credit.hidden) credit.querySelector('a').href=embed.trackURL || card.dataset.trackUrl;
        action.replaceChildren(pending ? '…' : musicIcon(playing ? 'pause' : 'play'));
        main.setAttribute('aria-busy',String(pending));
        main.setAttribute('aria-disabled',String(pending));
        const verb = pending ? (playback.action === 'pause' ? 'Pausing ' : 'Starting ') : playing ? 'Pause ' : 'Play ';
        describeMusicButton(main,verb + (sample ? 'preview of ' : '') + main.dataset.playerTitle + ' on ' + embed.service);
        if (embed.service==='Apple Music') {
            preview.textContent=playing && sample ? 'Pause preview' : 'Play preview';
            describeMusicButton(preview,preview.textContent+' of '+main.dataset.playerTitle+' on Apple Music');
        }
    };
    card.updateDetails = () => {
        const name = block.title || songLabel(source);
        const next = (!attached || source) && window.musicEmbed(block.playerUrl || block.url);
        main.dataset.playerTitle = preview.dataset.playerTitle = name;
        if (!action.firstChild || next?.src !== embed?.src || next?.trackURL !== embed?.trackURL) {
            const previous = card.dataset.trackUrl;
            if (openSongPlayer?.slot === slot) closeSongPlayer();
            embed = next;
            const direct = embed?.trackURL;
            const appleTrack = direct && embed.service==='Apple Music';
            const sampleOnly = appleTrack && (audition || !embed.src || window.virtueAppleMusicAvailable===false);
            const previewLabel = !direct && (embed?.service === 'Amazon Music' || !!embed?.trackURL);
            action.classList.toggle('song-preview-label',previewLabel);
            preview.hidden = !direct || sampleOnly;
            status.textContent = '';
            delete card.dataset.trackUrl;
            delete card.dataset.previewOnly;
            credit.hidden=true;
            for (const attr of ['aria-controls','aria-expanded','aria-busy','aria-disabled']) main.removeAttribute(attr);
            delete main.loadEntryPlayer;
            action.replaceChildren(previewLabel && !soundtrack ? 'Preview' : musicIcon(embed ? (soundtrack ? 'play' : 'player') : 'search'));
            if (direct) {
                card.dataset.trackUrl = embed.trackURL;
                if (source?.url.hostname==='apple.co' && embed.service==='Apple Music') {
                    const short=window.musicEmbed(source.url.href)?.trackURL;
                    if (short && servicePlayback?.url===short) card.dataset.trackUrl=short;
                }
                if (sampleOnly) card.dataset.previewOnly='true';
                main.onclick = () => toggleServicePlayback(card,sampleOnly ? 'preview' :
                    servicePlayback?.url===card.dataset.trackUrl ? servicePlayback.mode : '');
                if (appleTrack) preview.onclick = () => toggleServicePlayback(card,'preview');
                else attachPlayer(preview,slot,embed,name);
            } else if (embed) attachPlayer(main,slot,embed,name);
            else main.onclick = () => showSongDialog(entry,block,true,null,main);
            releaseMissingTrack(previous);
        }
        if (cover && cover.jpeg !== songJPEG(block.artwork)) cover.artwork = block.artwork;
        if (info) {
            info.firstChild.textContent = name;
            const provider=card.dataset.previewOnly==='true' ? 'Apple Music preview' : embed?.service || source?.service || address?.hostname;
            info.lastChild.textContent = [block.artist,provider].filter(Boolean).join(' · ');
        }
        const label = embed ? showPlayerLabel(embed,name) : 'Find a recording';
        if (card.dataset.trackUrl) card.updatePlayback();
        const previewButton = card.dataset.trackUrl ? preview : main;
        if (openSongPlayer?.button === previewButton) {
            openSongPlayer.label = label;
            slot.querySelector('iframe').title = embed.service + ' player for ' + name;
        } else if (!(embed?.service==='Apple Music' && embed.trackURL)) describeMusicButton(previewButton,label);
    };
    card.updateDetails();
    if (soundtrack) {
        slot.classList.add('entry-header-player');
        card.append(main,status,credit);
        return card;
    }
    row.append(main,preview);
    if (address) {
        const link = musicButton('open','Open in ' + (source?.service || address.hostname));
        link.onclick = () => post({op:source ? 'song' : 'openLink',url:address.href});
        row.append(link);
    }
    const edit = musicButton('edit','Edit song','song-icon song-edit');
    edit.onclick = () => showSongDialog(entry,block,false,null,edit);
    row.append(edit);
    card.append(row,status,credit,slot);
    return card;
}

const songDialog = node('dialog');
songDialog.id = 'songDialog';
songDialog.setAttribute('aria-labelledby','song-heading');
songDialog.innerHTML = `
    <div class="song-dialog-head"><h2 id="song-heading">Add song</h2></div>
    <label id="song-placement-control" for="song-placement">Placement
        <select id="song-placement">
            <option value="entry">Attach to entry</option>
            <option value="inline">Insert inline</option>
        </select>
    </label>
    <div class="song-tabs" role="tablist" aria-label="Song source">
        <button type="button" id="song-search-tab" role="tab" aria-controls="song-search-panel">Search</button>
        <button type="button" id="song-link-tab" role="tab" aria-controls="song-link-panel">Paste link</button>
    </div>
    <section id="song-search-panel" role="tabpanel" aria-labelledby="song-search-tab">
        <div class="song-search-field"><input id="song-query" type="search" maxlength="160" placeholder="Search Apple Music by song or artist" aria-label="Search Apple Music by song or artist" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false"></div>
        <p id="song-search-status" role="status"></p>
        <div id="song-results"></div>
    </section>
    <form id="song-link-panel" novalidate role="tabpanel" aria-labelledby="song-link-tab">
        <label for="song-url">Music link</label>
        <input id="song-url" type="url" placeholder="Amazon Music, Spotify, or Apple Music link" autocomplete="off" spellcheck="false" aria-describedby="song-error">
        <p id="song-error" role="alert"></p>
        <div id="song-details-preview" hidden></div>
        <button id="song-lookup" type="button">Look up song details</button>
        <p id="song-lookup-status" role="status"></p>
        <label for="song-name">Title <span>(optional)</span></label>
        <input id="song-name" type="text" placeholder="Use the song’s title" autocomplete="off" autocorrect="off" spellcheck="false">
        <div class="song-actions">
            <button id="song-remove" type="button">Remove song</button>
            <button id="song-submit" type="submit" data-tip="Save song" aria-keyshortcuts="Enter">Add song</button>
        </div>
    </form>
    <button type="button" id="song-file">Choose audio file…</button>`;
document.body.append(songDialog);
const closeSong = musicButton('close','Close');
closeSong.id = 'song-cancel';
closeSong.setAttribute('aria-keyshortcuts','Escape');
songDialog.querySelector('.song-dialog-head').append(closeSong);
songDialog.querySelector('.song-search-field').prepend(musicIcon('search'));
let songContext = null;
let songDrafts = new WeakMap();
let songSearchId = null, songSearchTimer = null;
const songQuery = el('song-query'), songResults = el('song-results'), songSearchStatus = el('song-search-status');

const metadataRequests = new Map();
const latestSongLookup = new WeakMap();
function resetSongMetadataRequests() {
    for (const job of metadataRequests.values()) clearTimeout(job.timer);
    metadataRequests.clear();
}
function requestSongMetadata(entry, url, receive) {
    const requestId = uid();
    const timer = setTimeout(() => finishSongMetadata(requestId,{}),18000);
    metadataRequests.set(requestId,{journalId,entry,url,receive,timer});
    post({op:'songMetadata',requestId,journalId,entryId:entry.id,url});
    return requestId;
}
function finishSongMetadata(requestId, details) {
    const job = metadataRequests.get(requestId);
    if (!job) return;
    clearTimeout(job.timer);
    metadataRequests.delete(requestId);
    if (job.journalId !== journalId || !entries.includes(job.entry)) return;
    const clean = {};
    for (const key of ['title','artist']) {
        if (typeof details?.[key] === 'string' && details[key].trim()) clean[key] = details[key].trim().slice(0,300);
    }
    const jpeg = songJPEG(details?.artwork);
    if (jpeg) clean.artwork = jpeg;
    const original = musicLink(job.url,true), resolved = musicLink(details?.playerUrl,true);
    if (original && resolved && resolved.service === original.service && window.musicEmbed(resolved.url.href)) clean.playerUrl = resolved.url.href;
    job.receive(clean);
}
function showSongDetails(details) {
    const preview = el('song-details-preview');
    preview.hidden = !(details?.title || details?.artist || details?.artwork);
    preview.replaceChildren();
    if (!preview.hidden) preview.append(songCover(details.artwork),songInfo(details.title || 'Song',details.artist || ''));
}
el('song-lookup').onclick = () => {
    const context = songContext, source = musicLink(el('song-url').value,true);
    if (!context || !source) return;
    if (context.lookupId && metadataRequests.has(context.lookupId)) return;
    el('song-lookup').disabled = true;
    el('song-lookup-status').textContent = 'Looking up song details…';
    const requestId = requestSongMetadata(context.entry,source.url.href,details => {
        if (context !== songContext || context.lookupId !== requestId || musicLink(el('song-url').value,true)?.url.href !== source.url.href) return;
        context.lookupId = null;
        context.details = {url:source.url.href,...details};
        el('song-lookup').disabled = false;
        el('song-lookup-status').textContent = details.title || details.artist || details.artwork ? '' : 'No song details available from this link.';
        showSongDetails({...((source.url.href === context.block?.url) ? context.block : {}),...details});
    });
    context.lookupId = requestId;
};

function setSongTab(tab, focusInput = true) {
    if (openSongPlayer && songDialog.contains(openSongPlayer.slot)) closeSongPlayer();
    clearTimeout(songSearchTimer);
    songSearchId = null;
    for (const mode of ['search','link']) {
        const active = mode === tab;
        const tabButton = el('song-'+mode+'-tab');
        tabButton.setAttribute('aria-selected',String(active));
        tabButton.tabIndex = active ? 0 : -1;
        el('song-'+mode+'-panel').hidden = !active;
    }
    if (tab === 'search' && el('song-query').value.trim()) queueSongSearch();
    if (focusInput) el(tab === 'search' ? 'song-query' : 'song-url').focus();
}
for (const mode of ['search','link']) el('song-'+mode+'-tab').onclick = () => setSongTab(mode);
songDialog.querySelector('.song-tabs').onkeydown = event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const mode = event.key === 'Home' ? 'search' : event.key === 'End' ? 'link' :
        (el('song-search-panel').hidden ? 'search' : 'link');
    setSongTab(mode,false);
    el('song-'+mode+'-tab').focus();
};

function showSongDialog(entry = current(), block = null, matchSource = false, fixedPlacement = null, focus = document.activeElement) {
    if (!entry || !entries.includes(entry) || songDialog.open) return;
    let range = null;
    if (!block && !fixedPlacement && target) {
        const field = section(entry.id).querySelector('.prose[data-field="' + CSS.escape(target) + '"]');
        range = insertionRange(field,null)?.cloneRange();
    }
    const origin = block ? (entryItems(entry).includes(block) ? 'entry' : 'inline') : null;
    const originalURL = block?.url || '', originalTitle = block?.title || '';
    const draft = songDrafts.get(block || entry);
    songDrafts.delete(block || entry);
    songContext = {journalId,entry,block,origin,focus,range,matchSource,originalURL,originalTitle,anchor:focus.matches('h1[data-field]') ? 'title' : target};
    el('song-placement').value = fixedPlacement || (matchSource ? origin : draft?.placement) || origin || 'entry';
    el('song-placement-control').hidden = !!fixedPlacement || matchSource;
    el('song-heading').textContent = matchSource ? 'Find a recording' : block ? 'Edit song' : 'Add song';
    el('song-url').value = draft?.url ?? originalURL;
    el('song-lookup').disabled = !musicLink(el('song-url').value,true);
    el('song-lookup-status').textContent = '';
    showSongDetails(el('song-url').value === originalURL ? block : null);
    el('song-name').defaultValue = originalTitle;
    el('song-name').value = draft?.title ?? originalTitle;
    el('song-remove').hidden = !block;
    el('song-file').hidden = !!block;
    setSongFileOpening(false);
    el('song-submit').textContent = block ? 'Save' : 'Add song';
    el('song-error').textContent = '';
    el('song-url').removeAttribute('aria-invalid');
    el('song-query').value = '';
    clearSongSearchResults();
    const tab = (draft || block) && !matchSource ? 'link' : 'search';
    setSongTab(tab,false);
    el('song-url').autofocus = tab === 'link';
    el('song-query').autofocus = tab === 'search';
    songDialog.show();
}
function resetSongDialog() {
    songDrafts = new WeakMap();
    clearSongForm();
}
function clearSongForm() {
    if (openSongPlayer && songDialog.contains(openSongPlayer.slot)) closeSongPlayer();
    clearTimeout(songSearchTimer);
    songSearchId = null;
    songContext = null;
    pendingSongFile = null;
    if (songDialog.open) songDialog.close();
    for (const id of ['song-url','song-name','song-query']) el(id).value = '';
    el('song-name').defaultValue = '';
    clearSongSearchResults();
    el('song-error').textContent = '';
    el('song-lookup-status').textContent = '';
    showSongDetails(null);
}
function suspendSongForm() {
    const context = songContext;
    if (context) {
        const url = el('song-url').value, title = el('song-name').value;
        if (url !== context.originalURL || title !== context.originalTitle) {
            songDrafts.set(context.block || context.entry,{url,title,placement:el('song-placement').value});
        }
    }
    dismissSong(false);
}
window.addEventListener('pagehide',resetSongDialog);
function dismissSong(restoreFocus = true) {
    const context = songContext;
    clearSongForm();
    scheduleEntryPlayer();
    if (!context || context.journalId !== journalId || !entries.includes(context.entry)) return null;
    if (context.block && !(context.origin === 'entry' ? entryItems(context.entry) : context.entry.blocks).includes(context.block)) return null;
    if (restoreFocus && context.focus?.isConnected) context.focus.focus({preventScroll:true});
    if (restoreFocus && context.range?.startContainer.isConnected) {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(context.range);
    }
    return context;
}
function fillAttachedSong(entry,song,url,inFlight) {
    const originalURL = song.url, originalPlayer = song.playerUrl;
    const receive = details => {
        if (latestSongLookup.get(song) !== requestId || song.url !== originalURL || song.playerUrl !== originalPlayer ||
            (!entry.blocks.includes(song) && !entryItems(entry).includes(song))) return;
        let changed = false;
        for (const key of ['title','artist','artwork','playerUrl']) {
            if (details[key] && !song[key]) { song[key] = details[key]; changed = true; }
        }
        if (!changed) return;
        const selector = '[data-block="'+CSS.escape(song.id)+'"]';
        const article = section(entry.id);
        for (const card of article.querySelectorAll(selector)) card.updateDetails?.();
        if (attachmentDialog.open && attachmentEntry === entry)
            for (const card of attachmentList.querySelectorAll(selector)) card.updateDetails?.();
        const attached = entryItems(entry).filter(isEntrySong), index = attached.indexOf(song);
        if (index >= 0) {
            const picker = article.querySelector('.entry-track-picker');
            updateEntrySongButton(article.querySelector('.entry-songs'),attached,attached[picker?.selectedIndex ?? 0]);
            if (picker?.options[index] && song.title) picker.options[index].text = song.title;
        }
        save();
    };
    const pending = metadataRequests.get(inFlight);
    const requestId = pending?.url === url ? inFlight : requestSongMetadata(entry,url,receive);
    if (requestId === inFlight) pending.receive = receive;
    latestSongLookup.set(song,requestId);
}
function saveSong(data, lookup = null) {
    const placement = el('song-placement').value;
    const context = dismissSong();
    if (!context) return;
    const {entry,block,origin,range,anchor} = context;
    const song = Object.assign(block || {id:uid(),type:'song'},data);
    if (lookup) fillAttachedSong(entry,song,lookup,context.lookupId);
    if (placement === 'entry') {
        if (origin !== 'entry') {
            entry.attachments = entryItems(entry).concat(song);
            if (origin === 'inline') {
                entry.blocks.splice(entry.blocks.indexOf(song),1);
                refresh(entry);
                section(entry.id).querySelector('.entry-songs').focus({preventScroll:true});
            }
            recordWritingStart(entry);
        }
        refreshEntrySongs(entry,song.id);
        if (!block && attachmentDialog.open) attachmentDialog.close();
        save();
        return;
    }
    if (origin === 'inline') {
        refresh(entry);
        section(entry.id).querySelector('[data-block="'+CSS.escape(song.id)+'"] .song-edit').focus();
        save();
        return;
    }
    if (origin === 'entry') {
        entry.attachments.splice(entry.attachments.indexOf(song),1);
        if (attachmentDialog.open) attachmentDialog.close();
    }
    if (range && !range.collapsed) getSelection().collapseToEnd();
    insertBlock(entry,song,origin === 'entry' ? null : anchor);
}
closeSong.onclick = () => dismissSong();
let pendingSongFile = null;
function setSongFileOpening(opening) {
    const button = el('song-file');
    button.disabled = opening;
    button.textContent = opening ? 'Opening file picker…' : 'Choose audio file…';
}
el('song-file').onclick = () => {
    if (!songContext || pendingSongFile) return;
    const id = uid();
    pendingSongFile = {id,context:songContext};
    setSongFileOpening(true);
    post({op:'chooseEntryAttachments',source:'songFile',journalId,entryId:songContext.entry.id,requestId:id});
};
function finishSongFile(requestId, items, error) {
    if (!pendingSongFile || pendingSongFile.id !== requestId || pendingSongFile.context !== songContext) return;
    pendingSongFile = null;
    setSongFileOpening(false);
    if (error) {
        el('song-search-status').textContent = error;
        el('song-error').textContent = error;
        return;
    }
    const file = items?.[0];
    if (file?.type !== 'audio' || !attachmentSource(file.src) || !file.src.startsWith('../media/')) return;
    const inline = el('song-placement').value === 'inline';
    const context = dismissSong();
    if (!context) return;
    const title = file.title || file.name.replace(/\.[^.]+$/,'') || file.name;
    const item = {type:'audio',src:file.src,name:file.name,title,soundtrack:true,id:uid()};
    if (file.artist) item.artist = file.artist;
    if (songJPEG(file.artwork)) item.artwork = file.artwork;
    if (inline) {
        if (context.range && !context.range.collapsed) getSelection().collapseToEnd();
        insertBlock(context.entry,{id:uid(),type:'media',items:[item]},context.anchor);
    } else {
        context.entry.attachments = entryItems(context.entry).concat(item);
        recordWritingStart(context.entry);
        refreshEntrySongs(context.entry,item.id);
        if (attachmentDialog.open) attachmentDialog.close();
        save();
    }
}
songDialog.addEventListener('cancel',event => {event.preventDefault(); dismissSong();});
songDialog.addEventListener('close',() => { if (!songDialog.open && songContext) dismissSong(false); });
el('song-url').oninput = () => {
    el('song-error').textContent = ''; el('song-url').removeAttribute('aria-invalid');
    el('song-lookup-status').textContent = '';
    el('song-lookup').disabled = !musicLink(el('song-url').value,true);
    if (songContext) {
        songContext.details = null; songContext.lookupId = null;
        const name = el('song-name');
        if (songContext.block && name.value === songContext.block.title && el('song-url').value.trim() !== songContext.block.url) name.value = '';
    }
    showSongDetails(null);
};
el('song-link-panel').onsubmit = event => {
    event.preventDefault();
    const song = musicLink(el('song-url').value,true);
    if (!song) {
        el('song-error').textContent = 'Use an HTTPS share link from Amazon Music, Spotify, or Apple Music.';
        el('song-url').setAttribute('aria-invalid','true');
        el('song-url').focus();
        return;
    }
    const url = song.url.href, block = songContext?.block;
    const lookedUp = songContext?.details?.url === url ? songContext.details : null;
    const newLink = url !== block?.url;
    const name = el('song-name');
    const data = {url,title:name.value.trim() || lookedUp?.title || (!newLink && !name.defaultValue && block.title) || ''};
    if (block && newLink) Object.assign(data,{artist:'',trackId:'',playerUrl:'',artwork:''});
    if (lookedUp?.artist) data.artist = lookedUp.artist;
    if (lookedUp?.artwork) data.artwork = lookedUp.artwork;
    if (lookedUp?.playerUrl && (newLink || !block.playerUrl)) data.playerUrl = lookedUp.playerUrl;
    saveSong(data,!lookedUp && (newLink || songContext?.lookupId) ? url : null);
};
el('song-remove').onclick = () => {
    const context = dismissSong();
    if (!context?.block) return;
    const {entry,block,origin} = context;
    if (origin === 'entry') {
        removeEntryAttachment(entry,block);
        return;
    } else {
        entry.blocks.splice(entry.blocks.indexOf(block),1);
        refresh(entry);
        section(entry.id).querySelector('.prose')?.focus({preventScroll:true});
    }
    save();
};

function queueSongSearch(event) {
    if (openSongPlayer && songDialog.contains(openSongPlayer.slot)) closeSongPlayer();
    clearTimeout(songSearchTimer);
    songSearchId = null;
    // Keep the last results in place while typing. They belong to the previous
    // query, so neither pointer nor keyboard selection should attach them.
    if (songResults.firstChild && !songResults.inert) songResults.inert = true;
    if (event?.isComposing || event?.type === 'compositionstart') return;
    const query = songQuery.value.trim();
    if (/^https?:\/\//i.test(query)) {
        el('song-url').value = query;
        el('song-url').oninput();
        songQuery.value = '';
        clearSongSearchResults();
        setSongTab('link');
        return;
    }
    if (query.length < 2) { clearSongSearchResults(); return; }
    if (songSearchStatus.firstChild && songSearchStatus.textContent !== 'Searching…') songSearchStatus.textContent = '';
    songSearchTimer = setTimeout(() => {
        songSearchId = uid();
        if (songSearchStatus.textContent !== 'Searching…') songSearchStatus.textContent = 'Searching…';
        post({op:'musicSearch',id:songSearchId,query});
    },200);
}
function clearSongSearchResults() {
    if (songResults.firstChild) songResults.replaceChildren();
    if (songResults.inert) songResults.inert = false;
    if (songSearchStatus.firstChild) songSearchStatus.textContent = '';
}
window.musicSearchResult = (id,tracks,error) => {
    if (!id || songSearchId !== id || !songContext) return;
    const context = songContext;
    songSearchId = null;
    const rows = [];
    for (const track of (Array.isArray(tracks) ? tracks : [])) {
        const source = musicLink(track.url), embed = source && window.musicEmbed(source.url.href);
        if (source?.service !== 'Apple Music' || !track.title) continue;
        const result = node('div','song-result'), row = node('div','song-result-row'), slot = node('div','song-player');
        if (embed?.trackURL) {
            const card=renderSong(context.entry,{...track,type:'song',id:uid()},false,true,true);
            card.className='result-audition';
            card.querySelector('.song-open').classList.add('song-audition');
            row.append(card);
        } else if (embed) {
            const preview = musicButton('play','Show player','song-audition');
            attachPlayer(preview,slot,embed,track.title);
            row.append(preview);
        }
        const add = node('button','song-result-add');
        add.type = 'button';
        describeMusicButton(add,'Attach ' + track.title);
        if (songJPEG(track.artwork)) add.append(songCover(track.artwork));
        add.append(songInfo(track.title,[track.artist,track.album].filter(Boolean).join(' · ')),musicIcon('plus'));
        add.onclick = () => {
            if (context !== songContext || !add.isConnected || songResults.inert) return;
            const retainSource = context.origin === 'inline' || musicLink(context.block?.url,true);
            const original = context.matchSource && retainSource && context.block;
            const artwork = songJPEG(track.artwork);
            saveSong({url:original?.url || source.url.href,playerUrl:original ? source.url.href : '',
                title:track.title,artist:track.artist || '',trackId:String(track.trackId || ''),artwork}, artwork ? null : source.url.href);
        };
        row.append(add);
        result.append(row,slot);
        rows.push(result);
    }
    songResults.replaceChildren(...rows);
    songResults.inert = false;
    songSearchStatus.textContent = rows.length ? '' : error || 'No songs found.';
};
songQuery.addEventListener('input',queueSongSearch);
songQuery.addEventListener('compositionstart',queueSongSearch);
songQuery.addEventListener('compositionend',queueSongSearch);
el('song-search-panel').onkeydown = event => {
    if (!['Enter','ArrowUp','ArrowDown'].includes(event.key) || event.isComposing || event.metaKey ||
        event.ctrlKey || event.altKey || songResults.inert) return;
    const buttons = Array.from(songResults.querySelectorAll('.song-result-add'));
    if (!buttons.length) return;
    const index = buttons.indexOf(event.target);
    if (event.key === 'Enter' && event.target === el('song-query')) {event.preventDefault();buttons[0].click();return;}
    if (event.key === 'Enter') return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? Math.min(index+1,buttons.length-1) : Math.max(index-1,-1);
    (next < 0 ? el('song-query') : buttons[next]).focus();
};
el('song-add').addEventListener('mousedown',event => {if (event.button === 0) event.preventDefault();});
el('song-add').onclick = () => showSongDialog();
