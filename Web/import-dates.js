'use strict';

// Match importer.py's calendar rule for older imports. Work from the saved
// document order, before the timeline groups undated entries together.
function inferredImportDay(month, day, before, after) {
    const anchors = [before,after].filter(Boolean).sort();
    if (!anchors.length) return '';
    const first = anchors[0], last = anchors.at(-1);
    const start = Number(first.slice(0,4)), end = Number(last.slice(0,4));
    if (end - start > 4) return '';
    let match = '';
    for (let y=Math.max(1,start-1); y<=Math.min(9999,end+1); y++) {
        const date = [String(y).padStart(4,'0'),month.padStart(2,'0'),day.padStart(2,'0')].join('-');
        if (!validEntryDate(date)) continue;
        const nearby = anchors.every(d => Math.abs(Date.parse(d)-Date.parse(date)) <= 182*86400000);
        if ((date >= first && date <= last) || nearby) {
            if (match) return '';
            match = date;
        }
    }
    return match;
}

function incompleteWeekdayHeading(title) {
    return /^([^\r\n\t()]{1,120})[^\S\r\n]+\([^\S\r\n]*(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?),$/iu.exec(title);
}

function partialImportHeading(entry, includeWeekday = false) {
    if (entry.date !== '' || entry.writtenAt || entry.awaitingWriting) return null;
    // Only a manual date choice may resolve a weekday in an existing journal.
    if (includeWeekday) {
        const weekday = incompleteWeekdayHeading(entry.title);
        if (weekday && weekday[1].trim()) return weekday;
    }
    const parts = /^([\p{Lu}][\p{L}\p{M} ’'&‑-]{0,119})\((\d{1,2})\/(\d{1,2})\):?$/u.exec(entry.title);
    return parts && validEntryDate('2000-'+parts[2].padStart(2,'0')+'-'+parts[3].padStart(2,'0')) ? parts : null;
}

function setImportedDay(entry, parts, date) {
    entry.date = date;
    entry.inferredDateHeading = entry.title;
    // Preserve the full title if removing the suffix would break formatting or a saved passage.
    const title = parts[1].trimEnd();
    if (!entry.titleRuns && !entry.titleWritingTimes &&
        !bookmarkOffsets(entry,'title').some(mark => mark.end > title.length)) entry.title = title;
}

function repairImportedDates(rows) {
    let before = '', pending = [], changed = false;
    function resolve(after) {
        for (const {entry, parts} of pending) {
            const date = inferredImportDay(parts[2],parts[3],before,after);
            if (!date) continue;
            setImportedDay(entry,parts,date);
            changed = true;
        }
        pending = [];
        before = after;
    }
    let boundary = rows.length;
    for (const [index,entry] of rows.entries()) {
        if (index === boundary || entry.importFingerprint) {
            resolve('');
            const count = entry.importReview?.stats?.entries;
            boundary = Number.isInteger(count) && count > 0 ? index + count : rows.length;
        }
        if (entry.inferredDateHeading || entry.awaitingWriting) continue;
        if (entry.date === '' && !entry.writtenAt) {
            const parts = partialImportHeading(entry);
            if (parts) pending.push({entry,parts});
        } else if (validEntryDate(entry.date)) resolve(entry.date);
    }
    resolve('');
    return changed;
}
