'use strict';

// Derive provider URLs from known share-link formats. Discard unrelated query parameters.
function musicEmbed(value) {
    const song = musicLink(value, true);
    if (!song) return null;
    const {url, service} = song;
    let src, height, trackURL;
    if (service === 'Amazon Music') {
        const market = /^(?:music\.|www\.)?amazon\.(.+)$/.exec(url.hostname);
        const path = /^(?:\/music\/player)?\/(?:albums?|tracks?|songs?|embed)\/([A-Z0-9]{10})\/?$/i.exec(url.pathname);
        if (!market || !path) return null;
        const asin = url.searchParams.get('trackAsin') || path[1];
        if (!/^[A-Z0-9]{10}$/i.test(asin)) return null;
        src = 'https://music.amazon.' + market[1] + '/embed/' + asin.toUpperCase() + '/';
        height = 352;
    } else if (service === 'Spotify') {
        const path = /^\/(?:intl-[a-z-]+\/)?(?:embed\/)?(track|album|playlist)\/([a-zA-Z0-9]{22})\/?$/.exec(url.pathname);
        if (url.hostname !== 'open.spotify.com' || !path) return null;
        src = 'https://open.spotify.com/embed/' + path[1] + '/' + path[2];
        if (path[1] === 'track') trackURL = 'https://open.spotify.com/track/' + path[2];
        height = 152;
    } else {
        if (url.hostname==='apple.co' && /^\/(?:d\/)?[a-zA-Z0-9_-]{1,96}\/?$/.test(url.pathname))
            return {service,trackURL:url.origin+url.pathname};
        const path = /^\/[a-z]{2}\/(song|album|playlist)\/(?:[^/]+\/)?([0-9]+|pl\.[a-zA-Z0-9-]+)\/?$/.exec(url.pathname);
        if (!['music.apple.com','geo.music.apple.com'].includes(url.hostname) || !path) return null;
        const embed = new URL(url.pathname, 'https://embed.music.apple.com');
        const track = url.searchParams.get('i');
        if (track && /^[0-9]+$/.test(track)) embed.searchParams.set('i', track);
        const id = path[1] === 'song' ? path[2] : path[1] === 'album' ? track : null;
        if (id && /^[0-9]{1,20}$/.test(id)) trackURL = 'https://music.apple.com/' + url.pathname.split('/')[1] + '/song/' + id;
        src = embed.href;
        height = path[1] === 'song' || embed.searchParams.has('i') ? 175 : 360;
    }
    return {src, height, service, trackURL};
}

function playerSource(embed) {
    const choice = document.documentElement.dataset.appearance;
    const dark = choice === 'dark' || (choice !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    const url = new URL(embed.src);
    if (embed.service === 'Apple Music') url.searchParams.set('theme',dark ? 'dark' : 'light');
    if (embed.service === 'Spotify' && dark) url.searchParams.set('theme','0');
    return url.href;
}
