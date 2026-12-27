'use strict';

const minimap = el('minimap');
const minimapResizer = el('minimap-resizer');
const editorRegion = el('editor-region');
let preferredMinimapWidth = null;

function minimapWidthLimit() {
    const width = editorRegion.clientWidth;
    return Math.max(45,Math.min(360,Math.floor(width*.45),width-240));
}

function syncMinimapWidth() {
    const limit = minimapWidthLimit();
    minimap.style.maxWidth = limit+'px';
    minimapResizer.setAttribute('aria-valuemax',limit);
    const width = Math.round(minimap.getBoundingClientRect().width);
    if (width) {
        minimapResizer.setAttribute('aria-valuenow',width);
        minimapResizer.setAttribute('aria-valuetext',width+' pixels wide');
    }
}

function setMinimapWidth(width) {
    if (width !== null && (!Number.isInteger(width) || width < 45 || width > 360)) return;
    preferredMinimapWidth = width;
    minimap.style.width = width === null ? '' : width+'px';
    syncMinimapWidth();
}

function setMinimapEnabled(enabled) {
    minimap.hidden = enabled !== true;
    minimapResizer.hidden = minimap.hidden;
    document.dispatchEvent(new Event('virtue-minimap-change'));
}
function toggleMinimap() {
    const enabled = minimap.hidden;
    setMinimapEnabled(enabled);
    post({op:'minimap',enabled});
}

(() => {
    let drag = null;
    function constrainedWidth(width) { return Math.max(45,Math.min(minimapWidthLimit(),Math.round(width))); }
    function commitWidth(width) {
        const changed = width !== preferredMinimapWidth;
        setMinimapWidth(width);
        if (changed) post({op:'minimapWidth',width});
    }
    minimapResizer.addEventListener('pointerdown',event=>{
        if (event.button !== 0 || drag) return;
        event.preventDefault();
        drag = {id:event.pointerId, x:event.clientX, width:minimap.getBoundingClientRect().width};
        minimapResizer.setPointerCapture(event.pointerId);
        minimapResizer.classList.add('resizing');
    });
    minimapResizer.addEventListener('pointermove',event=>{
        if (drag?.id !== event.pointerId) return;
        minimap.style.width = constrainedWidth(drag.width+drag.x-event.clientX)+'px';
    });
    minimapResizer.addEventListener('pointerup',event=>{
        if (drag?.id !== event.pointerId) return;
        const width = constrainedWidth(drag.width+drag.x-event.clientX);
        const changed = width !== Math.round(drag.width);
        drag = null;
        minimapResizer.classList.remove('resizing');
        if (changed) commitWidth(width);
        else setMinimapWidth(preferredMinimapWidth);
    });
    minimapResizer.addEventListener('lostpointercapture',()=>{
        if (!drag) return;
        drag = null;
        minimapResizer.classList.remove('resizing');
        setMinimapWidth(preferredMinimapWidth);
    });
    minimapResizer.addEventListener('dblclick',()=>commitWidth(null));
    minimapResizer.addEventListener('keydown',event=>{
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (event.key === 'Enter') { event.preventDefault(); commitWidth(null); return; }
        const width = Math.round(minimap.getBoundingClientRect().width);
        const steps = {ArrowLeft:width+8,ArrowRight:width-8,Home:45,End:minimapWidthLimit()};
        if (!Object.hasOwn(steps,event.key)) return;
        event.preventDefault();
        const next = constrainedWidth(steps[event.key]);
        if (next !== width) commitWidth(next);
    });
    const layout = new ResizeObserver(syncMinimapWidth);
    layout.observe(editorRegion);
    layout.observe(minimap);

    const stream = el('stream'), articles = el('entries'), canvas = minimap.querySelector('canvas');
    const thumb = minimap.querySelector('.minimap-viewport'), ctx = canvas.getContext('2d');
    let frame = 0, dirty = true, track = 0, thumbHeight = 0, thumbTop = 0, dragOffset = null;
    let markers = [], bookmarked = [], bookmarksDirty = true, palette;
    let sampledFields = new WeakMap(), changedField = null, drawnHeight = 0;
    const probe = document.createElement('span');
    probe.hidden = true;
    minimap.append(probe);
    function resolvePalette() {
        function color(name) {
            probe.style.color = 'var(--' + name + ')';
            return getComputedStyle(probe).color;
        }
        return {ink:color('ink'),muted:color('muted'),accent:color('accent'),media:color('selected')};
    }
    const clamp = (v,max) => Math.max(0,Math.min(max,v));

    function schedule(rebuild = false) {
        dirty ||= rebuild;
        if (frame || minimap.hidden || document.body.classList.contains('focus-mode')) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (!minimap.clientHeight) return;
            if (dirty || changedField && articles.offsetHeight !== drawnHeight) draw();
            else if (changedField) {
                const sample = sampledFields.get(changedField);
                if (sample) paintTextRows(changedField,sample,true);
            }
            dirty = false;
            changedField = null;
            positionViewport();
        });
    }

    function positionViewport() {
        const travel = Math.max(0,stream.scrollHeight-stream.clientHeight);
        const fraction = travel ? clamp(stream.scrollTop/travel,1) : 0;
        thumbHeight = Math.min(track,Math.max(14,track*stream.clientHeight/Math.max(1,stream.scrollHeight)));
        thumbTop = fraction*(track-thumbHeight);
        thumb.style.height = thumbHeight + 'px';
        thumb.style.transform = 'translateY(' + thumbTop + 'px)';
        minimap.setAttribute('aria-valuenow',String(Math.round(fraction*100)));
    }

    // Find the first box ending past y. The DOM is in journal order. Only boxes
    // touched by this frame's pixel rows need geometry, even for very long journals.
    function atY(nodes, y, box) {
        let low = 0, high = nodes.length;
        while (low < high) {
            const mid = Math.floor((low+high)/2);
            if (box(nodes[mid]).bottom <= y) low = mid+1;
            else high = mid;
        }
        const found = nodes[low];
        return found && box(found).top <= y ? found : null;
    }

    function paintTextRows(field, sample, clear) {
        const text = field.textContent || '', {box,inkWidth,rows} = sample;
        const heading = field.tagName === 'H1', date = field.tagName === 'TIME', quote = field.classList.contains('quote');
        const lineHeight = heading ? 37 : date ? 14 : 27;
        const lines = Math.max(1,Math.round(box.height/lineHeight));
        const columns = Math.max(1,Math.ceil(text.length/lines));
        const charWidth = Math.min(inkWidth/columns,inkWidth/Math.max(1,box.width)*(heading ? 17 : 8));
        ctx.fillStyle = heading ? palette.ink : quote ? palette.accent : palette.muted;
        ctx.globalAlpha = heading ? .8 : date ? .5 : .75;
        for (const {y,docY} of rows) {
            // Bookmark ticks use a separate strip on the right edge.
            if (clear) ctx.clearRect(0,y,inkWidth+6,2);
            const line = clamp(Math.floor((docY-box.top)/lineHeight),lines-1);
            const str = text.slice(line*columns,line*columns+Math.min(120,columns));
            for (const match of str.matchAll(/\S+/g)) {
                ctx.fillRect((quote ? 6 : 4)+match.index*charWidth,y,Math.max(.55,match[0].length*charWidth-.22),heading ? 1.6 : 1);
            }
        }
    }

    function draw() {
        const width = minimap.clientWidth, height = minimap.clientHeight;
        if (!width || !height) return;
        const dpr = Math.min(2,devicePixelRatio || 1);
        canvas.width = Math.round(width*dpr);
        canvas.height = Math.round(height*dpr);
        ctx.setTransform(dpr,0,0,dpr,0,0);
        palette ||= resolvePalette();
        sampledFields = new WeakMap();
        drawnHeight = articles.offsetHeight;
        const long = Math.max(stream.clientHeight,stream.scrollHeight,1);
        // Keep a short entry small, then compress vertically once the journal fills the rail.
        const naturalScale = (width-11)/Math.max(1,Math.min(780,stream.clientWidth));
        const scale = Math.min(naturalScale,height/long);
        track = long*scale;
        const streamTop = stream.getBoundingClientRect().top-stream.scrollTop;
        const boxes = new Map(), children = new Map(), texts = new Map();
        function box(n) {
            if (!boxes.has(n)) {
                const r = n.getBoundingClientRect();
                boxes.set(n,{top:r.top-streamTop,bottom:r.bottom-streamTop,height:r.height,width:r.width});
            }
            return boxes.get(n);
        }
        const near = articles.children;
        const inkWidth = Math.max(3,width-12);
        // At most one sample for each two vertical pixels. A single enormous text
        // field uses the same drawing budget as a viewport full of small entries.
        for (let y=1;y<track;y+=2) {
            const docY = y/scale;
            const article = atY(near,docY,box);
            if (!article) continue;
            if (!children.has(article)) children.set(article,[...article.children].filter(n=>!n.hidden));
            const f = atY(children.get(article),docY,box);
            if (!f) continue;
            const b = box(f);
            if (f.matches('.gallery,.song')) {
                ctx.fillStyle = palette.media;
                ctx.globalAlpha = 1;
                ctx.fillRect(4,y,inkWidth*.82,1.7);
                continue;
            }
            if (!f.matches('h1,.prose,time')) continue;
            if (!sampledFields.has(f)) sampledFields.set(f,{box:b,inkWidth,rows:[]});
            const sample = sampledFields.get(f);
            sample.rows.push({y,docY});
        }
        for (const field of boxes.keys()) {
            const sample = sampledFields.get(field);
            if (sample) paintTextRows(field,sample,false);
        }
        if (bookmarksDirty) {
            bookmarked = [];
            for (const entry of displayedEntries) {
                if (!entry.bookmarks?.length) continue;
                const order = new Map(entry.blocks.map((b,i)=>[b.id,i+1]));
                order.set('title',0);
                const marks = entry.bookmarks.filter(mark=>order.has(mark.segments?.[0]?.fieldId)).slice();
                marks.sort((a,b)=>{
                    const x = a.segments[0], y = b.segments[0];
                    return order.get(x.fieldId)-order.get(y.fieldId) || x.start-y.start;
                });
                for (const bookmark of marks) bookmarked.push({entryId:entry.id,bookmark});
            }
            bookmarksDirty = false;
        }
        // If a span of ordered bookmarks fits on one pixel, show just one tick.
        // Bisecting by screen position still preserves isolated marks at either end.
        const bins = new Map(), measured = new Map();
        function markAt(i) {
            if (measured.has(i)) return measured.get(i);
            const item = bookmarked[i], seg = item.bookmark.segments[0];
            const article = section(item.entryId);
            const field = article?.querySelector('[data-field="' + CSS.escape(seg.fieldId) + '"]');
            if (!field) { measured.set(i,null); return null; }
            const rect = box(field);
            if (!texts.has(field)) texts.set(field,field.textContent);
            const y = Math.round((rect.top + rect.height*clamp(seg.start/Math.max(1,texts.get(field).length),1))*scale);
            measured.set(i,y);
            if (!bins.has(y)) bins.set(y,{...item,y});
            return y;
        }
        function markRange(lo,hi) {
            const first = markAt(lo), last = markAt(hi);
            if (hi-lo < 2 || first !== null && first === last) return;
            const mid = Math.floor((lo+hi)/2);
            markRange(lo,mid);
            markRange(mid,hi);
        }
        if (bookmarked.length) markRange(0,bookmarked.length-1);
        markers = [...bins.values()];
        ctx.globalAlpha = 1;
        ctx.fillStyle = palette.accent;
        for (const {y} of markers) ctx.fillRect(width-6,clamp(y-1,height-2),5,2);
    }

    function scrollThumb(top) {
        const span = track-thumbHeight;
        if (span>0) stream.scrollTop = clamp(top/span,1)*(stream.scrollHeight-stream.clientHeight);
    }
    const pointerY = e => e.clientY-minimap.getBoundingClientRect().top;
    minimap.addEventListener('pointerdown',e=>{
        if (e.button !== 0 || !track) return;
        const y = pointerY(e);
        if (e.clientX >= minimap.getBoundingClientRect().right-9) {
            const mark = markers.find(m => Math.abs(m.y-y)<=3);
            if (mark && showChatPassage({journalId,entryId:mark.entryId,segments:mark.bookmark.segments})) {
                e.preventDefault();
                return;
            }
        }
        dragOffset = y >= thumbTop && y <= thumbTop+thumbHeight ? y-thumbTop : thumbHeight/2;
        minimap.setPointerCapture(e.pointerId);
        scrollThumb(y-dragOffset);
    });
    minimap.addEventListener('pointermove',e=>{ if (dragOffset !== null) scrollThumb(pointerY(e)-dragOffset); });
    minimap.addEventListener('lostpointercapture',()=>{ dragOffset=null; });
    // The rail sits beside the scroll view. Forward each vertical wheel event, including trackpad inertia.
    let wheelPosition = 0, lastWheelTop = null;
    function scrollWithWheel(e) {
        const mode = e.deltaMode, delta = e.deltaY;
        if (!delta || e.ctrlKey || e.metaKey) return;
        // WebKit reports pixel-mode wheel deltas in unzoomed window points; scrollTop uses CSS pixels.
        let unit = 1 / editorZoomScale;
        if (mode === WheelEvent.DOM_DELTA_LINE) {
            unit = parseFloat(getComputedStyle(articles.querySelector('.prose') || stream).lineHeight) || 16;
        } else if (mode === WheelEvent.DOM_DELTA_PAGE) { unit = stream.clientHeight; }
        // WebKit can round scrollTop. Keep the fractional part until it moves a full pixel.
        if (stream.scrollTop !== lastWheelTop) wheelPosition = stream.scrollTop;
        wheelPosition = clamp(wheelPosition + delta*unit, Math.max(0,stream.scrollHeight-stream.clientHeight));
        stream.scrollTop = wheelPosition;
        lastWheelTop = stream.scrollTop;
        e.preventDefault();
    }
    minimap.addEventListener('wheel',scrollWithWheel,{passive:false});
    minimapResizer.addEventListener('wheel',scrollWithWheel,{passive:false});
    minimap.addEventListener('keydown',e=>{
        const page = stream.clientHeight*.9;
        const top = {ArrowUp:stream.scrollTop-40,ArrowDown:stream.scrollTop+40,PageUp:stream.scrollTop-page,
            PageDown:stream.scrollTop+page,Home:0,End:stream.scrollHeight}[e.key];
        if (top === undefined) return;
        e.preventDefault();
        stream.scrollTop = top;
    });
    stream.addEventListener('scroll',()=>schedule(),{passive:true});
    const resized = new ResizeObserver(()=>schedule(true));
    for (const area of [stream,articles,minimap]) resized.observe(area);
    const mutated = new MutationObserver(changes=>{
        if (changes.some(change=>change.target === articles)) bookmarksDirty = true;
        if (minimap.hidden || document.body.classList.contains('focus-mode')) {
            dirty = true;
            changedField = null;
            return;
        }
        for (const change of changes) {
            const element = change.target.nodeType === Node.TEXT_NODE ? change.target.parentElement : change.target;
            const field = element?.closest('[data-field]');
            if (!field || changedField && changedField !== field) dirty = true;
            else changedField = field;
        }
        schedule();
    });
    mutated.observe(articles,{childList:true,characterData:true,subtree:true});
    document.addEventListener('virtue-bookmarks-changed',()=>{ bookmarksDirty=true; schedule(true); });
    document.addEventListener('virtue-minimap-change',()=>schedule(true));
    function appearanceChanged() { palette=null; schedule(true); }
    new MutationObserver(appearanceChanged).observe(document.documentElement,{attributes:true,attributeFilter:['data-appearance']});
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change',appearanceChanged);
    document.addEventListener('load',event=>{ if (articles.contains(event.target)) schedule(true); },true);
})();
