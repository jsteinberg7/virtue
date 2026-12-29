const entry = {id:'day',date:'2026-12-08',title:'Harbor',blocks:[paragraph('First'),paragraph('Last')]};
loadJournal({currentId:'personal',journals:[{id:'personal',name:'Personal'}]},[entry]);
await frames();
const header = document.querySelector('main > header'), insert = el('insert-menu-button'), menu = el('insert-menu');
const visible = node => node.getClientRects().length;
const visibleButtons = node => [...node.querySelectorAll('button')].filter(visible).map(b=>b.id).join();
const rect = node => node.getBoundingClientRect();
const middle = rect(header).left + rect(header).width/2;
assert(visibleButtons(header) === 'find,bookmarks-open,insert-menu-button,focusMode,reflect' &&
    rect(el('bookmarks-open')).right < middle && rect(insert).left > middle,
    'Find and Saved sit on the left with only Insert, Zen and Chat on the right');

const zen = el('focusMode');
assert(!insert.textContent.trim() && insert.querySelector('svg[aria-hidden="true"]') &&
    insert.getAttribute('aria-label') === 'Insert' && insert.dataset.tip === 'Insert' &&
    rect(insert).width === rect(zen).width && rect(insert).height === rect(zen).height &&
    getComputedStyle(insert).backgroundColor === getComputedStyle(zen).backgroundColor,
    'Insert uses a single named icon with a tooltip and the same size and surface as Zen');
const field = section(entry.id).querySelector('.prose');
field.focus();
getSelection().collapse(field.firstChild,3);
const {left,top,width,height} = rect(insert);
await virtueTest.mouse('down',left+width/2,top+height/2);
await virtueTest.mouse('up',left+width/2,top+height/2);
const expanded = () => insert.getAttribute('aria-expanded') === 'true';
assert(expanded() && visibleButtons(menu) === 'attach,insert-table,insert-drawing,insert-reference,insert-time-break,insert-idea,song-add',
    'Clicking Insert reveals media, table, drawing, entry reference, time break, idea and song');
assert(el('attach').querySelector('kbd').textContent === shortcutLabel(shortcutBinding('media')),
    'The menu shows the current media shortcut');
await virtueTest.key('Escape');
await frames();
assert(!visible(menu) && !expanded() && document.activeElement === field &&
    getSelection().anchorNode === field.firstChild && getSelection().anchorOffset === 3,
    'Escape after a pointer click returns to the writing caret');

setShortcutOverrides({table:'Control+T'});
insert.focus();
await virtueTest.key('\r');
assert(expanded() && document.activeElement === el('attach'),'Return opens Insert on the first item');
await virtueTest.key('ArrowDown');
assert(document.activeElement === el('insert-table') && el('insert-table').querySelector('kbd').textContent === '⌃T',
    'Down moves to Table with its updated shortcut');
await virtueTest.key('ArrowDown');
assert(document.activeElement === el('insert-drawing'), 'Down from Table moves to Draw');
await virtueTest.key('Escape');
await frames();
assert(!visible(menu) && document.activeElement === insert,'Keyboard dismissal returns to Insert');
await virtueTest.key('\r');
await virtueTest.key('ArrowDown');
await virtueTest.key('\r');
await frames();
assert(!visible(menu) && !expanded() && entry.blocks[1].table && entry.blocks.at(-1).text === 'Last' &&
    document.activeElement === section(entry.id).querySelector('table .prose'),
    'Return inserts a table after the active paragraph and focuses the first cell');
return 'Toolbar grouping, pointer and keyboard access, caret restoration and table placement';
