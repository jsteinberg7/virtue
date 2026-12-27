'use strict';

(() => {
    let session = null;

    function open({onSave, onClose}) {
        if (session || typeof onSave !== 'function') return false;
        const dialog = document.createElement('dialog');
        dialog.id = 'drawing-dialog';
        dialog.setAttribute('aria-label','Drawing');
        dialog.innerHTML = `
            <div class="drawing-head">
                <strong>Drawing</strong>
                <button data-action="undo" aria-label="Undo" data-tip="Undo" data-shortcut="undo">
                    <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M7 4 3 8l4 4M3 8h9.5a4.5 4.5 0 0 1 0 9H9"/></svg>
                </button>
                <button data-action="redo" aria-label="Redo" data-tip="Redo" data-shortcut="redo">
                    <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m13 4 4 4-4 4m4-4H7.5a4.5 4.5 0 0 0 0 9H11"/></svg>
                </button>
                <button data-action="clear" data-tip="Clear canvas">Clear</button>
            </div>
            <canvas width="1728" height="1080" aria-label="Drawing canvas" role="img"></canvas>
            <div class="drawing-tools">
                <div role="group" aria-label="Tool">
                    <button data-action="pen" data-tip="Pen" aria-label="Pen" autofocus>
                        <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m3 17 1-4L14 3q1-1 2 0l1 1q1 1 0 2L7 16Zm9-12 3 3"/></svg>
                    </button>
                    <button data-action="eraser" data-tip="Eraser" aria-label="Eraser">
                        <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 17-3-3a1.5 1.5 0 0 1 0-2l9-9a1.5 1.5 0 0 1 2 0l3 3a1.5 1.5 0 0 1 0 2l-9 9H6Zm0-8 5 5M8 17h9"/></svg>
                    </button>
                </div>
                <div role="group" aria-label="Stroke width" class="drawing-sizes"></div>
                <div role="group" aria-label="Ink color" class="drawing-colors"></div>
            </div>
            <div class="drawing-bottom">
                <span role="status"></span>
                <button data-action="cancel">Cancel</button>
                <button data-action="insert">Insert drawing</button>
            </div>`;
        const canvas = dialog.querySelector('canvas'), ctx = canvas.getContext('2d');
        const action = name => dialog.querySelector('[data-action="' + name + '"]');
        const status = dialog.querySelector('[role=status]');
        const {width,height} = canvas;
        const history = [];
        let cursor = 0, stroke = null, saving = false, confirming = false, hasInk = false;
        let erasing = false, weight = 5, color;
        const controls = [];
        function choice(group, name, select, active) {
            const button = document.createElement('button');
            button.dataset.tip = name;
            button.setAttribute('aria-label',name);
            button.onclick = () => { select(); update(); };
            controls.push([button,active]);
            dialog.querySelector(group).append(button);
            return button;
        }

        function dismiss() {
            if (session?.dialog !== dialog) return;
            session = null;
            window.removeEventListener('keydown',keyDown,true);
            history.length = 0;
            stroke = null;
            canvas.width = canvas.height = 0;
            dialog.close();
            dialog.remove();
            onClose?.();
        }

        function update() {
            const busy = saving || confirming || !!stroke;
            for (const button of dialog.querySelectorAll('button')) button.disabled = busy;
            action('undo').disabled = busy || !cursor;
            action('redo').disabled = busy || cursor === history.length;
            action('clear').disabled = busy || !hasInk;
            action('pen').setAttribute('aria-pressed',String(!erasing));
            action('eraser').setAttribute('aria-pressed',String(erasing));
            for (const [button,active] of controls) button.setAttribute('aria-pressed',String(active()));
            action('cancel').disabled = saving || !!stroke;
            action('cancel').textContent = confirming ? 'Keep drawing' : 'Cancel';
            action('insert').disabled = saving || !!stroke || !hasInk;
            action('insert').textContent = confirming ? 'Discard' : saving ? 'Inserting…' : 'Insert drawing';
            dialog.classList.toggle('drawing-discard',confirming);
            canvas.classList.toggle('drawing-erase',erasing);
        }

        function cancel() {
            if (saving || stroke) return;
            if (!hasInk) return dismiss();
            confirming = !confirming;
            status.textContent = confirming ? 'Discard drawing?' : '';
            update();
            action('cancel').focus();
        }

        // Keep transparent ink while editing so erasing the last mark can
        // disable Insert. Composite onto the same paper only during export.
        function refreshInk() {
            const top = history[cursor-1];
            if (!top) hasInk = false;
            else if (top.visible != null) hasInk = top.visible;
            else {
                const pixels = ctx.getImageData(0,0,width,height).data;
                top.visible = hasInk = new Uint32Array(pixels.buffer).some(pixel => pixel !== 0);
            }
            update();
        }

        function draw(mark, index) {
            const {points,ink,size} = mark;
            const point = points[index];
            ctx.globalCompositeOperation = ink ? 'source-over' : 'destination-out';
            ctx.fillStyle = ctx.strokeStyle = ink || '#000';
            ctx.lineCap = 'round';
            ctx.lineWidth = size;
            ctx.beginPath();
            if (!index) {
                ctx.arc(point.x,point.y,size/2,0,Math.PI*2);
                ctx.fill();
            } else {
                ctx.moveTo(points[index-1].x,points[index-1].y);
                ctx.lineTo(point.x,point.y);
                ctx.stroke();
            }
        }

        function replay() {
            ctx.clearRect(0,0,width,height);
            for (let i=0;i<cursor;i++) {
                const mark = history[i];
                if (mark.clear) ctx.clearRect(0,0,width,height);
                else for (let j=0;j<mark.points.length;j++) draw(mark,j);
            }
            refreshInk();
        }

        function step(delta) {
            if (stroke || saving || confirming || cursor+delta<0 || cursor+delta>history.length) return;
            cursor += delta;
            replay();
        }

        function commit(mark) {
            history.length = cursor;
            history.push(mark);
            cursor++;
            status.textContent = '';
            refreshInk();
        }

        // All points use backing-store coordinates, so resizing the dialog
        // or changing page zoom never stretches or clears a drawing.
        function sample(event) {
            const rect = canvas.getBoundingClientRect();
            const samples = event.getCoalescedEvents?.();
            for (const item of samples?.length ? samples : [event]) {
                const x = (item.clientX-rect.left)*width/rect.width;
                const y = (item.clientY-rect.top)*height/rect.height;
                const last = stroke.points.at(-1);
                if (last?.x === x && last.y === y) continue;
                stroke.points.push({x,y});
                draw(stroke,stroke.points.length-1);
            }
        }
        canvas.onpointerdown = event => {
            if (stroke || saving || confirming || event.button !== 0 || (erasing && !hasInk)) return;
            event.preventDefault();
            if (event.isTrusted) canvas.setPointerCapture(event.pointerId);
            stroke = {id:event.pointerId, points:[], ink:erasing ? null : color, size:erasing ? weight*6 : weight};
            sample(event);
            update();
        };
        canvas.onpointermove = event => {
            if (stroke?.id === event.pointerId) sample(event);
        };
        canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = event => {
            if (stroke?.id !== event.pointerId) return;
            if (event.type === 'pointerup') sample(event);
            const completed = stroke;
            stroke = null;
            if (completed.ink) completed.visible = true;
            commit(completed);
        };

        async function save() {
            if (saving || stroke || !hasInk) return;
            if (confirming) return dismiss();
            saving = true;
            status.textContent = '';
            update();
            const output = document.createElement('canvas');
            try {
                output.width = width;
                output.height = height;
                const image = output.getContext('2d');
                image.fillStyle = canvas.style.backgroundColor;
                image.fillRect(0,0,width,height);
                image.drawImage(canvas,0,0);
                const png = output.toDataURL('image/png');
                output.width = output.height = 0;
                if (!png.startsWith('data:image/png;base64,') || await onSave(png) === false) throw Error();
            } catch {
                if (session?.dialog !== dialog) return;
                saving = false;
                status.textContent = 'Couldn’t insert drawing. Try again.';
                update();
                return;
            }
            dismiss();
        }

        function keyDown(event) {
            if (event.isComposing || event.defaultPrevented) return;
            const key = shortcutForEvent(event);
            if (key && (key === shortcutBinding('undo') || key === shortcutBinding('redo'))) {
                event.preventDefault();
                event.stopImmediatePropagation();
                step(key === shortcutBinding('undo') ? -1 : 1);
            }
        }
        dialog.oncancel = event => { event.preventDefault(); cancel(); };
        dialog.onclose = dismiss;
        action('pen').onclick = () => { erasing = false; update(); };
        action('eraser').onclick = () => { erasing = true; update(); };
        action('undo').onclick = () => step(-1);
        action('redo').onclick = () => step(1);
        for (const name of ['undo','redo']) action(name).setAttribute('aria-keyshortcuts',shortcutBinding(name));
        action('clear').onclick = () => {
            ctx.clearRect(0,0,width,height);
            commit({clear:true,visible:false});
        };
        action('cancel').onclick = cancel;
        action('insert').onclick = save;

        for (const [name,size] of [['Fine',3],['Medium',5],['Bold',11]]) {
            const button = choice('.drawing-sizes',name,() => { weight = size; },() => weight === size);
            button.style.setProperty('--dot',size+2+'px');
        }
        document.body.append(dialog);
        // Freeze the paper and palette for this session if the system
        // switches appearance while a drawing is in progress.
        canvas.style.backgroundColor = getComputedStyle(canvas).backgroundColor;
        const colors = [['Ink',getComputedStyle(canvas).color],['Blue','#3987eb'],['Teal','#0ca084'],
            ['Orange','#e68134'],['Red','#e4515b'],['Violet','#9271e7']];
        color = colors[0][1];
        for (const [name,value] of colors) {
            const button = choice('.drawing-colors',name,() => { color = value; erasing = false; },() => color === value);
            button.style.setProperty('--swatch',value);
        }
        session = {dialog,dismiss,step};
        window.addEventListener('keydown',keyDown,true);
        update();
        dialog.showModal();
        return true;
    }

    window.VirtueDrawing = {
        open,
        close:() => session?.dismiss(),
        undo:() => session?.step(-1),
        redo:() => session?.step(1),
        isOpen:() => !!session
    };
})();
