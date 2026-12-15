// Input and manual camera motion only. The renderer owns projection, data,
// picking, the animation frame and the separate selection/focus camera rig.
export const CAMERA_LIMITS = Object.freeze({minZoom:.65, maxZoom:4, pitch:1.3, pan:1.25});

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
const snapshot = pose => ({...pose, panNDC:[...pose.panNDC]});
const PICK_DELAY = 300;
const DECAY = 205;

export function createBrainCamera(element, {
    signal, initial = {}, enabled = () => true, reducedMotion = () => false,
    onChange = () => {}, onPick = () => {}, onHover = () => {},
} = {}) {
    const defaults = {
        yaw:finite(initial.yaw, -.29),
        pitch:clamp(finite(initial.pitch, -.18), -CAMERA_LIMITS.pitch, CAMERA_LIMITS.pitch),
        zoomFactor:clamp(finite(initial.zoomFactor, 1), CAMERA_LIMITS.minZoom, CAMERA_LIMITS.maxZoom),
        panNDC:[0,1].map(axis => clamp(finite(initial.panNDC?.[axis], 0), -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan)),
    };
    let pose = snapshot(defaults), goal = snapshot(defaults);
    let velocity = [0,0,0,0], gesture = null, pendingPick = null, disposed = false;
    const pointers = new Map(), cleanup = [];
    const document = element.ownerDocument;
    const listen = (target, type, listener, options) => {
        target?.addEventListener(type, listener, options);
        cleanup.push(() => target?.removeEventListener(type, listener, options));
    };
    const usable = () => !disposed && !signal?.aborted && !document?.hidden && enabled() &&
        element.isConnected !== false && !element.closest?.('[hidden],[inert]');
    const bounds = () => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? rect : null;
    };
    const ndc = (point, rect) => [2 * (point.x - rect.left) / rect.width - 1,
        1 - 2 * (point.y - rect.top) / rect.height];
    const clearPick = () => {
        if (pendingPick) clearTimeout(pendingPick.timer);
        pendingPick = null;
    };
    const release = id => {
        try { if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id); }
        catch { /* The browser may already have released a canceled pointer. */ }
    };
    function cancel() {
        clearPick();
        const ids = [...pointers.keys()];
        pointers.clear();
        gesture = null;
        velocity = [0,0,0,0];
        goal = snapshot(pose);
        // Clear ownership before release, which can dispatch lostpointercapture.
        for (const id of ids) release(id);
    }
    function accepts(event) {
        if (!usable()) { cancel(); return false; }
        // A hit plane may contain a hint, but controls embedded in it keep their
        // own keys, clicks and scrolling. No input listener lives on document.
        const target = event?.target;
        if (target && target !== element && target.closest?.('button,a,input,select,textarea,[contenteditable]')) return false;
        return !!bounds();
    }
    function setPose(value = {}) {
        if (disposed) return;
        cancel();
        pose = {
            yaw:finite(value.yaw, pose.yaw),
            pitch:clamp(finite(value.pitch, pose.pitch), -CAMERA_LIMITS.pitch, CAMERA_LIMITS.pitch),
            zoomFactor:clamp(finite(value.zoomFactor, pose.zoomFactor), CAMERA_LIMITS.minZoom, CAMERA_LIMITS.maxZoom),
            panNDC:[0,1].map(axis => clamp(finite(value.panNDC?.[axis], pose.panNDC[axis]), -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan)),
        };
        goal = snapshot(pose);
        onChange();
    }
    const reset = () => { if (!disposed) setPose(defaults); };
    function dolly(factor, anchor = [0,0]) {
        if (!(factor > 0) || !Number.isFinite(factor)) return false;
        const zoomFactor = clamp(goal.zoomFactor * factor, CAMERA_LIMITS.minZoom, CAMERA_LIMITS.maxZoom);
        if (zoomFactor === goal.zoomFactor) return false;
        const ratio = zoomFactor / goal.zoomFactor;
        goal.panNDC = goal.panNDC.map((value, axis) =>
            clamp(anchor[axis] - (anchor[axis] - value) * ratio, -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan));
        goal.zoomFactor = zoomFactor;
        if (reducedMotion()) {
            pose.zoomFactor = goal.zoomFactor;
            pose.panNDC = [...goal.panNDC];
        }
        onChange();
        return true;
    }
    function zoomBy(factor) {
        if (!usable()) { cancel(); return false; }
        if (pointers.size) cancel();
        clearPick();
        velocity = [0,0,0,0];
        return dolly(factor);
    }
    function pair() {
        const [a,b] = pointers.values();
        return {x:(a.x + b.x)/2, y:(a.y + b.y)/2, distance:Math.hypot(a.x - b.x, a.y - b.y)};
    }
    function begin(kind, point, rect, tap, doubleTap = false) {
        gesture = {kind, point, rect, origin:snapshot(pose),
            time:point.time, moved:!tap, tap, doubleTap,
            sensitivity:clamp(4 / rect.width, .0042, .012)};
        velocity = [0,0,0,0];
        goal = snapshot(pose);
    }
    function move(next, time, coast) {
        const elapsed = Math.max(8, time - gesture.time);
        const values = [next.yaw - pose.yaw, next.pitch - pose.pitch,
            next.panNDC[0] - pose.panNDC[0], next.panNDC[1] - pose.panNDC[1]];
        const limits = [.002,.0015,.004,.004];
        velocity = velocity.map((value, i) => coast && !reducedMotion()
            ? (elapsed > 85 ? 0 : .52 * value) + .48 * clamp(values[i] / elapsed, -limits[i], limits[i]) : 0);
        pose = next;
        goal = snapshot(pose);
        gesture.time = time;
        onChange();
    }
    function pointerDown(event) {
        if (!accepts(event) || event.button !== 0 || pointers.has(event.pointerId) || pointers.size >= 2) return;
        if (pointers.size && (event.pointerType !== 'touch' || [...pointers.values()].some(point => point.type !== 'touch'))) return;
        const rect = bounds();
        const point = {x:event.clientX, y:event.clientY, time:event.timeStamp, type:event.pointerType};
        const doubleTap = !!pendingPick && pendingPick.type === point.type &&
            point.time - pendingPick.time <= PICK_DELAY && Math.hypot(point.x - pendingPick.x, point.y - pendingPick.y) <= 24;
        clearPick();
        pointers.set(event.pointerId, point);
        try { element.setPointerCapture?.(event.pointerId); }
        catch { /* Synthetic input and already-ended pointers cannot be captured. */ }
        element.focus?.({preventScroll:true});
        if (pointers.size === 2) begin('pinch', {...pair(),time:point.time}, rect, false);
        else begin(event.shiftKey ? 'pan' : 'orbit', point, rect, true, doubleTap);
    }
    function pointerMove(event) {
        if (!accepts(event)) return;
        if (!pointers.has(event.pointerId)) {
            if (!pointers.size && event.pointerType === 'mouse') {
                const [x,y] = ndc({x:event.clientX,y:event.clientY}, bounds());
                onHover({x,y,active:true});
            }
            return;
        }
        const point = {x:event.clientX, y:event.clientY, time:event.timeStamp, type:event.pointerType};
        pointers.set(event.pointerId, point);
        const next = snapshot(pose), origin = gesture.origin;
        if (gesture.kind === 'pinch') {
            const current = pair();
            // Coincident contacts cannot define a pinch scale yet.
            if (gesture.point.distance < 8 || current.distance < 8) {
                begin('pinch', {...current,time:point.time}, bounds(), false);
                return;
            }
            next.zoomFactor = clamp(origin.zoomFactor * current.distance / gesture.point.distance,
                CAMERA_LIMITS.minZoom, CAMERA_LIMITS.maxZoom);
            const ratio = next.zoomFactor / origin.zoomFactor;
            const from = ndc(gesture.point, gesture.rect), to = ndc(current, gesture.rect);
            next.panNDC = origin.panNDC.map((value, axis) =>
                clamp(to[axis] - (from[axis] - value) * ratio, -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan));
            move(next, point.time, false);
        } else {
            const dx = point.x - gesture.point.x, dy = point.y - gesture.point.y;
            if (!gesture.moved && Math.hypot(dx,dy) < 7) return;
            gesture.moved = true;
            gesture.tap = false;
            if (gesture.kind === 'pan') {
                next.panNDC = [clamp(origin.panNDC[0] + 2 * dx / gesture.rect.width, -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan),
                    clamp(origin.panNDC[1] - 2 * dy / gesture.rect.height, -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan)];
            } else {
                next.yaw = origin.yaw + dx * gesture.sensitivity;
                next.pitch = clamp(origin.pitch + dy * gesture.sensitivity * .78, -CAMERA_LIMITS.pitch, CAMERA_LIMITS.pitch);
            }
            move(next, point.time, true);
        }
        event.preventDefault();
    }
    function pointerUp(event) {
        if (!pointers.has(event.pointerId)) return;
        if (!accepts(event)) return;
        const last = pointers.get(event.pointerId);
        if (last.x !== event.clientX || last.y !== event.clientY) pointerMove(event);
        if (!pointers.has(event.pointerId)) return;
        const previous = gesture;
        pointers.delete(event.pointerId);
        release(event.pointerId);
        if (pointers.size) {
            const point = {...pointers.values().next().value,time:event.timeStamp};
            begin('orbit', point, bounds(), false);
            return;
        }
        gesture = null;
        if (!previous.moved || event.timeStamp - previous.time > 85 || reducedMotion()) velocity = [0,0,0,0];
        if (previous.tap && !previous.moved) {
            if (previous.doubleTap) reset();
            else {
                const pick = {x:event.clientX,y:event.clientY,time:event.timeStamp,type:event.pointerType};
                pick.timer = setTimeout(() => {
                    if (pendingPick !== pick) return;
                    pendingPick = null;
                    if (usable()) onPick(event);
                }, PICK_DELAY);
                pendingPick = pick;
            }
        }
        onChange();
    }
    function keyDown(event) {
        if (document?.activeElement !== element || event.target !== element || event.altKey || event.ctrlKey || event.metaKey || !accepts(event)) return;
        const arrows = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]};
        const arrow = arrows[event.key];
        if (!arrow && !['Home','+','=','-','_'].includes(event.key)) return;
        event.preventDefault();
        cancel();
        if (event.key === 'Home') return reset();
        if (!arrow) return dolly(event.key === '+' || event.key === '=' ? 1.2 : 1/1.2);
        if (event.shiftKey) pose.panNDC = pose.panNDC.map((value, axis) =>
            clamp(value + arrow[axis] * .12, -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan));
        else {
            pose.yaw += arrow[0] * .18;
            pose.pitch = clamp(pose.pitch - arrow[1] * .13, -CAMERA_LIMITS.pitch, CAMERA_LIMITS.pitch);
        }
        goal = snapshot(pose);
        onChange();
    }
    function tick(elapsedMs) {
        if (!usable()) { cancel(); return false; }
        if (reducedMotion()) {
            velocity = [0,0,0,0];
            pose.zoomFactor = goal.zoomFactor;
            pose.panNDC = [...goal.panNDC];
            return false;
        }
        const elapsed = clamp(finite(elapsedMs, 0), 0, 64);
        if (!pointers.size) {
            const decay = Math.exp(-elapsed / DECAY), distance = DECAY * (1-decay);
            pose.yaw += velocity[0] * distance;
            const pitch = pose.pitch + velocity[1] * distance;
            pose.pitch = clamp(pitch, -CAMERA_LIMITS.pitch, CAMERA_LIMITS.pitch);
            if (pose.pitch !== pitch) velocity[1] = 0;
            pose.panNDC = pose.panNDC.map((value, axis) => {
                const next = value + velocity[axis + 2] * distance;
                const bounded = clamp(next, -CAMERA_LIMITS.pan, CAMERA_LIMITS.pan);
                goal.panNDC[axis] += bounded - value;
                if (bounded !== next) velocity[axis + 2] = 0;
                return bounded;
            });
            velocity = velocity.map(value => Math.abs(value * decay) < .00001 ? 0 : value * decay);
        }
        const ease = 1 - Math.exp(-elapsed / 90);
        const approach = (current, target) => Math.abs(target-current) < .0001 ? target : current + (target-current) * ease;
        pose.zoomFactor = approach(pose.zoomFactor, goal.zoomFactor);
        pose.panNDC = pose.panNDC.map((value, axis) => approach(value, goal.panNDC[axis]));
        return !pointers.size && velocity.some(Boolean) || pose.zoomFactor !== goal.zoomFactor || pose.panNDC.some((value, axis) => value !== goal.panNDC[axis]);
    }
    function dispose() {
        if (disposed) return;
        cancel();
        disposed = true;
        for (const remove of cleanup.splice(0)) remove();
    }
    const api = {get state() { return snapshot(pose); }, get interacting() { return pointers.size > 0; },
        get dragging() { return !!gesture?.moved; }, tick, setPose, zoomBy, reset, cancel, dispose};
    if (signal?.aborted) { disposed = true; return api; }
    listen(element, 'pointerdown', pointerDown);
    listen(element, 'pointermove', pointerMove);
    listen(element, 'pointerup', pointerUp);
    for (const type of ['pointercancel','lostpointercapture']) listen(element, type, event => { if (pointers.has(event.pointerId)) cancel(); });
    listen(element, 'pointerleave', event => {
        onHover({x:0,y:0,active:false});
        if (pointers.has(event.pointerId) && !element.hasPointerCapture?.(event.pointerId)) cancel();
    });
    listen(element, 'wheel', event => {
        if (!accepts(event) || !Number.isFinite(event.deltaY) || !event.deltaY) return;
        const rect = bounds();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
        const delta = clamp(event.deltaY * unit, -400, 400);
        if (pointers.size) cancel();
        clearPick();
        velocity = [0,0,0,0];
        dolly(Math.exp(-delta * .0018), ndc({x:event.clientX,y:event.clientY}, rect));
        event.preventDefault();
    }, {passive:false});
    listen(element, 'dblclick', event => { if (accepts(event)) { event.preventDefault(); reset(); } });
    listen(element, 'keydown', keyDown);
    listen(element, 'blur', cancel);
    listen(document, 'visibilitychange', () => { if (document.hidden) cancel(); });
    listen(document?.defaultView, 'blur', cancel);
    listen(document?.defaultView, 'resize', cancel);
    listen(signal, 'abort', dispose, {once:true});
    return api;
}
