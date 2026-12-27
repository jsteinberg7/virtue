'use strict';

const wordSegmenter = new Intl.Segmenter(undefined, {granularity:'word'});
const wordCache = new WeakMap();
const countSettings = el('count-settings');
const countButton = countSettings.querySelector('summary');
let countPreferences, countFrame, countTimer;

// Keep one character count per second in memory. The timer never recounts the journal.
const typingSpeed = el('typing-speed');
const typingBuckets = [];
let typingStarted, lastTyped, speedTimer, typingKey = false;

function displayTypingSpeed(wpm) {
    const rate = el('typing-rate');
    const label = countPreferences.wpm ? wpm + ' WPM' : '';
    if (rate.textContent === label) return;
    rate.textContent = label;
    typingSpeed.toggleAttribute('data-active', wpm > 0);
    // The dial spans 0–120 WPM. The numeric readout stays unbounded.
    typingSpeed.style.setProperty('--angle', (Math.min(wpm,120) * 2 - 120) + 'deg');
}

function resetTypingSpeed() {
    clearInterval(speedTimer);
    speedTimer = null;
    typingKey = false;
    typingBuckets.length = 0;
    displayTypingSpeed(0);
}

function refreshTypingSpeed() {
    if (!speedTimer) return;
    const now = performance.now();
    if (now - lastTyped >= 5000) { resetTypingSpeed(); return; }
    const elapsed = Math.min(30000,now - typingStarted);
    if (elapsed < 1000) return;
    const second = Math.floor((now - typingStarted) / 1000);
    while (typingBuckets[0].second < second - 30) typingBuckets.shift();
    const characters = typingBuckets.reduce((sum,bucket) => sum + bucket.count,0);
    displayTypingSpeed(Math.round(characters / 5 * 60000 / elapsed));
}

function recordTyping(event) {
    const committed = event.type === 'compositionend';
    const typed = typingKey && event.inputType === 'insertText' && !event.isComposing;
    typingKey = false;
    if (!countPreferences.wpm || !event.isTrusted || !(typed || committed) || !event.data || !writingFields.has(event.target)) return;
    const now = performance.now();
    if (speedTimer && now - lastTyped >= 5000) resetTypingSpeed();
    if (!speedTimer) {
        typingStarted = now;
        speedTimer = setInterval(refreshTypingSpeed,1000);
    }
    lastTyped = now;
    const second = Math.floor((now - typingStarted) / 1000);
    if (typingBuckets.at(-1)?.second !== second) typingBuckets.push({second,count:0});
    typingBuckets.at(-1).count += committed ? Array.from(event.data).length : 1;
}

// WebKit also sends trusted insertText events for paste and programmatic edits.
const typingHosts = el('entries');
typingHosts.addEventListener('keydown', event => {
    typingKey = countPreferences.wpm && event.isTrusted && !event.defaultPrevented && !event.isComposing &&
        !event.metaKey && !event.ctrlKey && !event.repeat && event.key.length === 1 && writingFields.has(event.target);
});
for (const type of ['keyup','paste','drop']) typingHosts.addEventListener(type, () => { typingKey = false; },true);
typingHosts.addEventListener('input',recordTyping);
typingHosts.addEventListener('compositionend',recordTyping);
window.addEventListener('blur', resetTypingSpeed);

// Imported journals can contain hundreds of thousands of words, sometimes in one paragraph.
// Yield within long fields as well as between short ones so WebKit can handle input.
function* wordsIn(field, text) {
    const cached = wordCache.get(field);
    if (cached && cached.text === text) return cached.words;
    let words = 0, parts = 0;
    for (const part of wordSegmenter.segment(text || '')) {
        if (part.isWordLike) words++;
        if (++parts % 512 === 0) yield;
    }
    wordCache.set(field, {text, words});
    return words;
}

function* countWords(journal) {
    let total = 0, fields = 0;
    for (const entry of journal) {
        if (!entry) continue;
        total += yield* wordsIn(entry,entry.title);
        for (const block of entry.blocks) {
            if (block.type !== 'text') continue;
            total += yield* wordsIn(block,block.text);
            if (++fields % 8 === 0) yield;
        }
    }
    return total;
}

function refreshCounts() {
    clearTimeout(countTimer);
    const {words, pages, scope} = countPreferences;
    const parts = [];
    if (!words && !pages) { displayCounts(parts); return; }
    parts.push(scope === 'journal' ? 'Journal' : 'Entry');
    const counter = countWords(scope === 'journal' ? entries : [current()]);
    function advance() {
        const until = performance.now()+4;
        do {
            const step = counter.next();
            if (!step.done) continue;
            const total = step.value;
            if (words) parts.push(total.toLocaleString() + (total === 1 ? ' word' : ' words'));
            if (pages) {
                const estimate = Math.ceil(total / 250);
                parts.push('≈' + estimate.toLocaleString() + (estimate === 1 ? ' page' : ' pages'));
            }
            displayCounts(parts);
            return;
        } while (performance.now() < until);
        if (!el('count-summary').textContent.startsWith(parts[0]+' · ')) displayCounts([parts[0],'Counting…']);
        countButton.setAttribute('aria-busy','true');
        countTimer = setTimeout(advance,0);
    }
    advance();
}

function displayCounts(parts) {
    countButton.removeAttribute('aria-busy');
    el('count-summary').hidden = !parts.length && countPreferences.wpm;
    const summary = parts.join(' · ') || 'Word and page counts';
    if (el('count-summary').textContent !== summary) el('count-summary').textContent = summary;
    countButton.setAttribute('aria-label', parts.length ? 'Word and page counts, ' + parts.join(', ').replace('≈', 'about ') : 'Word and page counts');
}

function scheduleCounts() {
    clearTimeout(countTimer);
    if (countFrame) return;
    countFrame = requestAnimationFrame(() => { countFrame = 0; refreshCounts(); });
}

function setCountPreferences(saved) {
    countPreferences = {
        words: typeof saved?.words === 'boolean' ? saved.words : true,
        pages: saved?.pages === true,
        wpm: saved?.wpm !== false,
        scope: saved?.scope === 'journal' ? 'journal' : 'entry'
    };
    el('count-words').checked = countPreferences.words;
    el('count-pages').checked = countPreferences.pages;
    el('count-wpm').checked = countPreferences.wpm;
    if (typingSpeed.hidden === countPreferences.wpm) {
        typingSpeed.hidden = !countPreferences.wpm;
        resetTypingSpeed();
        if (countPreferences.wpm) countButton.setAttribute('aria-describedby','typing-speed');
        else countButton.removeAttribute('aria-describedby');
    }
    el('count-scope').value = countPreferences.scope;
    refreshCounts();
}

function openCountSettings() {
    countSettings.open = true;
    el('count-scope').focus();
}

setCountPreferences(null);
function updateCountPreferences(saved) {
    setCountPreferences(saved);
    post({op:'countPreferences', preferences:countPreferences});
    const summary = countPreferences.words || countPreferences.pages ? countButton.getAttribute('aria-label') : '';
    el('count-announcement').textContent = [summary, countPreferences.wpm && 'Live typing speed'].filter(Boolean).join(', ') || 'Counts hidden';
}
countSettings.addEventListener('change', () =>
    updateCountPreferences({words:el('count-words').checked, pages:el('count-pages').checked,
        wpm:el('count-wpm').checked, scope:el('count-scope').value}));
countSettings.addEventListener('keydown', event => {
    if (event.key === 'Escape' && countSettings.open) {
        event.preventDefault();
        countSettings.open = false;
        countButton.focus();
    }
});
document.addEventListener('pointerdown', event => {
    if (countSettings.open && !countSettings.contains(event.target)) countSettings.open = false;
});
countSettings.addEventListener('focusout', event => {
    if (event.relatedTarget && !countSettings.contains(event.relatedTarget)) countSettings.open = false;
});
