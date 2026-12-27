'use strict';

// direction is the screen-space movement that increases this panel's width.
function bindPanelDivider(handle,pane,{direction,min,max,collapseAt,preview,commit,restore,collapse}) {
    let drag = null;
    const width = () => Math.round(pane.getBoundingClientRect().width);
    const clamp = value => Math.max(min,Math.min(max(),Math.round(value)));
    const requested = x => drag.width + direction*(x-drag.x);
    function end() {
        drag = null;
        handle.classList.remove('resizing');
    }
    handle.addEventListener('pointerdown',event => {
        if (event.button!==0 || drag) return;
        event.preventDefault();
        drag = {id:event.pointerId,x:event.clientX,width:width()};
        handle.setPointerCapture(event.pointerId);
        handle.classList.add('resizing');
    });
    handle.addEventListener('pointermove',event => {
        if (drag?.id===event.pointerId) preview(clamp(requested(event.clientX)));
    });
    handle.addEventListener('pointerup',event => {
        if (drag?.id!==event.pointerId) return;
        const start=drag.width, next=requested(event.clientX);
        end();
        if (next<collapseAt) { restore(); collapse(); }
        else if (clamp(next)!==start) commit(clamp(next));
        else restore();
    });
    handle.addEventListener('lostpointercapture', () => {
        if (drag) { end(); restore(); }
    });
    handle.addEventListener('dblclick', () => commit(null));
    handle.addEventListener('keydown',event => {
        if (event.defaultPrevented || event.metaKey || event.altKey || event.ctrlKey) return;
        const step = direction*(event.shiftKey ? 32 : 8);
        const values = {ArrowLeft:width()-step,ArrowRight:width()+step,Home:min,End:max()};
        if (event.key === 'Enter') { event.preventDefault(); commit(null); }
        else if (Object.hasOwn(values,event.key)) { event.preventDefault(); commit(clamp(values[event.key])); }
    });
}
