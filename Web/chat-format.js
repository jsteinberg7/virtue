'use strict';

const chatUUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/.source;
// A model may wrap an ID in inline code or invent a label for a Markdown link.
const chatCitation = new RegExp(
    '(?:\\b(?:the +)?(?:journal +|saved +)?(entry|journal|chat|block)(?:[ _-]*id)?(?: *[:=#] *| +))?' +
    '(?:\\[[^\\[\\]\\n]*\\]\\((' + chatUUID + ')\\)|`(' + chatUUID + ')(?:`|$)|\\b(' + chatUUID + ')\\b)', 'gi');

function readableChatReferences(text, {currentEntry, partial = false, savedChats = []} = {}) {
    if (partial) {
        // Streaming snapshots can end in the middle of a UUID or before the closing backtick.
        text = text.replace(/(?<![\w-])(`?)([0-9a-f]{1,8}(?:-[0-9a-f-]{0,26})?)$/i, (match, tick, prefix) => {
            if (!tick && prefix.length < 4) return match;
            const start = prefix.toLowerCase();
            return [entries,journals,savedChats].some(items => items.some(item => item.id.toLowerCase().startsWith(start))) ? '…' : match;
        });
    }
    // Omit parenthetical identifiers when the model already supplied a title.
    text = text.replace(new RegExp(' +\\((?:entry|chat|journal|block)[ _-]*id *[:=]? *`?'+chatUUID+'`?\\)', 'gi'),'');
    return text.replace(chatCitation, (original, kind, link, code, bare, offset) => {
        const id = (link || code || bare).toLowerCase();
        const entry = entries.find(e => e.id.toLowerCase() === id);
        if (!entry) {
            const journal = journals.find(j => j.id.toLowerCase() === id);
            if (journal?.name) return '“'+journal.name+'”';
            const chatTitle = savedChats.find(c => c.id.toLowerCase() === id)?.title || window.savedJournalChatTitle?.(id);
            if (chatTitle) return '“'+chatTitle+'”';
            const label = kind || /\b(entry|journal|chat|block)(?:[ _-]*id)?\s*\(\s*$/i.exec(text.slice(Math.max(0,offset-24),offset))?.[1];
            return label ? 'that '+label.toLowerCase() : original;
        }
        const title = entry.title?.trim();
        const date = validEntryDate(entry.date) && fmt(entry.date,{month:'long',day:'numeric',year:'numeric'});
        if (title) return '“'+title+'”'+(date ? ' ('+date+')' : '');
        if (date) return 'the entry from '+date;
        return entry.id === currentEntry ? 'the current entry' : 'an untitled entry';
    });
}

// Model text can contain private writing and arbitrary markup. Build only text,
// emphasis, code spans and list elements. Nothing in a reply initiates a request.
function chatAnswerBody(text) {
    const body = node('div','chat-answer');
    let list = null;
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const bullet = line.match(/^\s*([-*•]|\d{1,3}\.)\s+(.+)$/);
        let block;
        if (bullet) {
            const tag = /^\d/.test(bullet[1]) ? 'ol' : 'ul';
            if (list?.localName !== tag) {
                list = node(tag);
                if (tag === 'ol') list.start = parseInt(bullet[1],10);
                body.append(list);
            }
            block = node('li');
            list.append(block);
        } else {
            list = null;
            block = node('p');
            body.append(block);
        }
        const words = bullet ? bullet[2] : line;
        let cursor = 0;
        for (const match of words.matchAll(/\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|(?<!\*)\*([^*\n]+)\*(?!\*)/g)) {
            block.append(words.slice(cursor,match.index));
            const mark = node(match[1] ? 'code' : match[2] ? 'strong' : 'em');
            mark.textContent = match[1] || match[2] || match[3];
            block.append(mark);
            cursor = match.index + match[0].length;
        }
        block.append(words.slice(cursor));
    }
    return body;
}
