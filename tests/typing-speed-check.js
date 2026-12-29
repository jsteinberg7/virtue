const catalog = {currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
loadJournal(catalog,[{id:'entry',title:'Spring',date:'2026-03-08',blocks:[paragraph('Garden')]}]);
const field = section(active).querySelector('.prose'), speed = el('typing-speed');
const focusField = () => { field.focus(); getSelection().collapse(field,0); };
const type = async ch => {
    const inserted = new Promise(resolve => field.addEventListener('input',resolve,{once:true}));
    await virtueTest.key(ch);
    await inserted;
};
assert(!speed.hidden && el('count-wpm').checked && !speedTimer,'Typing speed starts enabled and idle');
setCountPreferences({words:false,pages:true,scope:'journal'});
assert(!speed.hidden && !el('count-words').checked && el('count-pages').checked && el('count-scope').value==='journal',
    'Older preferences without WPM gain the live counter and keep their other settings');
setCountPreferences({wpm:false});
focusField();
await type('a');
assert(speed.hidden && !el('count-wpm').checked && !speedTimer,'A saved opt-out disables typing measurement');
openSettings();
el('settings-nav').querySelector('[data-category=writing]').click();
assert(el('settings-wpm').getClientRects().length && !el('settings-wpm').checked,'Writing settings reflect the saved opt-out');
el('settings-wpm').click();
assert(el('count-wpm').checked && speed.textContent==='0 WPM' && !speed.hidden,
    'Writing settings enable the live counter in the footer');
const prefs = virtueTest.messages.filter(m=>m.op==='countPreferences').at(-1).preferences;
assert(prefs.wpm && prefs.words && !prefs.pages && prefs.scope==='entry','Only count preferences are sent to native settings');
el('settings').close();
await frames();
focusField();
document.execCommand('insertText',false,'programmatic edit');
const clip = new DataTransfer();
clip.setData('text/plain','pasted words');
field.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clip,bubbles:true,cancelable:true}));
field.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',data:'あ',isComposing:true,bubbles:true}));
field.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'rendered',bubbles:true}));
assert(field.innerText.includes('pasted words') && !speedTimer,'Paste, commands, composition updates and synthetic input do not count');

const realNow = performance.now.bind(performance);
let time = realNow();
performance.now = () => time;
try {
    for (const ch of 'rose ') { await type(ch); time += 200; }
    refreshTypingSpeed();
    assert(speed.textContent==='60 WPM','Five typed characters in one second equal 60 WPM including spaces');
    const dial = speed.querySelector('svg'), needle = dial.querySelector('.needle');
    const width = speed.getBoundingClientRect().width;
    assert(dial.getClientRects().length && dial.getAttribute('aria-hidden')==='true' &&
        speed.style.getPropertyValue('--angle')==='0deg','At 60 WPM the decorative needle points straight up');
    assert((parseFloat(getComputedStyle(needle).transitionDuration)>0) === matchMedia('(prefers-reduced-motion:no-preference)').matches,
        'Only animate the dial when system motion preferences allow it');
    displayTypingSpeed(156);
    assert(speed.textContent==='156 WPM' && speed.style.getPropertyValue('--angle')==='120deg' &&
        speed.getBoundingClientRect().width===width,'Fast typing fills the dial without clipping the speed or moving the footer');
    refreshTypingSpeed();
    enterJournalFocus();
    assert(speed.getClientRects().length && !el('count-summary').getClientRects().length,'Zen mode shows only the selected speed');
    exitJournalFocus();
    focusField();
    for (let i=0;i<8;i++) { time += 4000; await type('b'); }
    refreshTypingSpeed();
    assert(speed.textContent==='3 WPM','The rolling 30-second window drops the initial burst of typing');
    time += 5000;
    refreshTypingSpeed();
    assert(speed.textContent==='0 WPM' && !speedTimer && !typingBuckets.length,'Idle clears the sample and stops the timer');

    assert(speed.style.getPropertyValue('--angle')==='-120deg' && !speed.hasAttribute('data-active'),'The idle dial rests at zero');
    enterJournalFocus();
    assert(!speed.getClientRects().length,'Idle Zen mode stays clear of counters');
    exitJournalFocus();
    focusField();

    // WebCheck sends ASCII keys only. Exercise the IME event sequence at the handler boundary.
    const ime = {target:field, isTrusted:true, data:'かな'};
    recordTyping({...ime,type:'input',inputType:'insertCompositionText',isComposing:true});
    recordTyping({...ime,type:'compositionend'});
    recordTyping({...ime,type:'input',inputType:'insertFromComposition'});
    time += 1000;
    refreshTypingSpeed();
    assert(speed.textContent==='24 WPM','IME commits count once, excluding intermediate text');
    window.dispatchEvent(new Event('blur'));
    assert(speed.textContent==='0 WPM' && !speedTimer,'Leaving the app clears the speed');
} finally { delete performance.now; }

el('count-words').click();
assert(el('count-summary').hidden && !speed.hidden,'Speed works without word or page counts');
focusField();
await type('s');
el('count-wpm').click();
assert(!speedTimer && !typingBuckets.length && speed.hidden && !el('count-summary').hidden,
    'Turning speed off immediately drops the live sample');
setCountPreferences(prefs);
assert(el('count-wpm').checked && !speed.hidden && speed.textContent==='0 WPM','Restoring the preference starts with an empty sample');
