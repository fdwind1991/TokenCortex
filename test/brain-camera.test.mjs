import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { CAMERA_LIMITS, createBrainCamera } from '../public/brain-camera.mjs';

class Plane extends EventTarget {
    constructor() {
        super();
        this.ownerDocument = new EventTarget();
        this.ownerDocument.defaultView = new EventTarget();
        this.ownerDocument.hidden = false;
        this.ownerDocument.activeElement = null;
        this.isConnected = true;
        this.blocked = false;
        this.rect = {left:10,top:20,width:400,height:300};
        this.captured = new Set();
    }
    getBoundingClientRect() { return {...this.rect}; }
    closest() { return this.blocked ? this : null; }
    focus() { this.ownerDocument.activeElement = this; }
    setPointerCapture(id) { this.captured.add(id); }
    hasPointerCapture(id) { return this.captured.has(id); }
    releasePointerCapture(id) {
        this.captured.delete(id);
        send(this, 'lostpointercapture', {pointerId:id});
    }
}
function send(plane, type, values = {}) {
    const event = new Event(type, {cancelable:true});
    for (const [key,value] of Object.entries({pointerId:1,pointerType:'mouse',button:0,
        clientX:210,clientY:170,timeStamp:0,deltaMode:0,...values})) {
        Object.defineProperty(event, key, {value});
    }
    plane.dispatchEvent(event);
    return event;
}
function setup(t, initial) {
    const plane = new Plane(), lifetime = new AbortController();
    const mode = {enabled:true,reduced:false};
    const observed = {changes:0,picks:[],hovers:[]};
    const camera = createBrainCamera(plane, {signal:lifetime.signal,initial,
        enabled:() => mode.enabled,reducedMotion:() => mode.reduced,
        onChange:() => observed.changes++,onPick:event => observed.picks.push(event),
        onHover:value => observed.hovers.push(value)});
    t.after(() => camera.dispose());
    return {plane,lifetime,mode,observed,camera};
}
const close = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual-expected) < tolerance, `${actual} != ${expected}`);
function orbit(plane) {
    send(plane, 'pointerdown', {timeStamp:0});
    send(plane, 'pointermove', {clientX:240,clientY:180,timeStamp:16});
    send(plane, 'pointermove', {clientX:260,clientY:190,timeStamp:32});
    send(plane, 'pointerup', {clientX:260,clientY:190,timeStamp:40});
}

test('a small tap keeps the camera still and selects the original event once', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {plane,camera,observed} = setup(t), before = camera.state;
    send(plane, 'pointerdown');
    const move = send(plane, 'pointermove', {clientX:214,clientY:172,timeStamp:12});
    const up = send(plane, 'pointerup', {clientX:214,clientY:172,timeStamp:24});
    assert.deepEqual(camera.state, before);
    assert.equal(move.defaultPrevented, false);
    assert.equal(camera.interacting, false);
    assert.equal(plane.captured.size, 0);
    t.mock.timers.tick(299);
    assert.equal(observed.picks.length, 0);
    t.mock.timers.tick(1);
    assert.deepEqual(observed.picks, [up]);
    t.mock.timers.tick(500);
    assert.equal(observed.picks.length, 1);
    assert.equal(camera.tick(16), false);
});

test('orbit has a drag threshold, preserves picking, and settles after release', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {plane,camera,observed} = setup(t);
    send(plane, 'pointerdown');
    send(plane, 'pointermove', {clientX:216,timeStamp:10});
    assert.equal(camera.dragging, false);
    assert.equal(camera.state.yaw, -.29);
    send(plane, 'pointermove', {clientX:240,timeStamp:20});
    assert.equal(camera.dragging, true);
    const held = camera.state;
    assert.equal(camera.tick(16), false, 'A stationary held pointer needs no camera animation loop');
    assert.deepEqual(camera.state, held);
    send(plane, 'pointerup', {clientX:240,timeStamp:30});
    assert.equal(camera.tick(16), true);
    assert.ok(camera.state.yaw > held.yaw);
    let frames = 1;
    while (camera.tick(16) && frames < 200) frames++;
    assert.ok(frames < 200, 'Momentum must reach rest');
    const settled = camera.state;
    assert.equal(camera.tick(64), false);
    assert.deepEqual(camera.state, settled);
    t.mock.timers.tick(1000);
    assert.equal(observed.picks.length, 0);
});

test('release displacement cannot turn a missed move event into a selection', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {plane,camera,observed} = setup(t);
    send(plane, 'pointerdown');
    send(plane, 'pointerup', {clientX:245,timeStamp:35});
    t.mock.timers.tick(1000);
    assert.equal(observed.picks.length, 0);
    assert.notEqual(camera.state.yaw, -.29);
});

test('momentum uses elapsed time and reduced motion stops at the current angle', t => {
    const a = setup(t), b = setup(t);
    orbit(a.plane); orbit(b.plane);
    a.camera.tick(64);
    for (let i=0;i<4;i++) b.camera.tick(16);
    close(a.camera.state.yaw, b.camera.state.yaw);
    close(a.camera.state.pitch, b.camera.state.pitch);
    const angle = a.camera.state.yaw;
    a.mode.reduced = true;
    assert.equal(a.camera.tick(16), false);
    close(a.camera.state.yaw, angle, 1e-12);
    const stopped = a.camera.state;
    assert.equal(a.camera.tick(64), false);
    assert.deepEqual(a.camera.state, stopped);
    assert.equal(a.observed.changes, b.observed.changes, 'tick must not schedule its own frames');
});

test('pixel, line and page wheels give the same bounded dolly anchored under the cursor', t => {
    const {plane,camera,mode} = setup(t);
    mode.reduced = true;
    const pointer = {clientX:310,clientY:170};
    const event = send(plane, 'wheel', {...pointer,deltaY:-80,deltaMode:0});
    assert.equal(event.defaultPrevented, true);
    const pixels = camera.state;
    assert.ok(pixels.zoomFactor > 1);
    close((.5-pixels.panNDC[0])/pixels.zoomFactor, .5);
    close(pixels.panNDC[1], 0);
    camera.reset();
    send(plane, 'wheel', {...pointer,deltaY:-5,deltaMode:1});
    assert.deepEqual(camera.state, pixels);
    camera.reset();
    send(plane, 'wheel', {...pointer,deltaY:-80/300,deltaMode:2,ctrlKey:true});
    assert.deepEqual(camera.state, pixels);
    assert.equal(send(plane, 'wheel', {deltaY:0}).defaultPrevented, false);
    camera.zoomBy(1e6);
    assert.equal(camera.state.zoomFactor, CAMERA_LIMITS.maxZoom);
    camera.zoomBy(1e-6);
    assert.equal(camera.state.zoomFactor, CAMERA_LIMITS.minZoom);
    for (const factor of [NaN,Infinity,-1,0]) assert.equal(camera.zoomBy(factor), false);
    assert.ok(camera.state.panNDC.every(value => Number.isFinite(value) && Math.abs(value) <= CAMERA_LIMITS.pan));
});

test('wheel smoothing finishes and switching reduced motion does not rewind rotation', t => {
    const {plane,camera,mode,observed} = setup(t);
    orbit(plane);
    camera.tick(32);
    const yaw = camera.state.yaw;
    send(plane, 'wheel', {deltaY:-100});
    const before = camera.state.zoomFactor, changes = observed.changes;
    assert.equal(camera.tick(16), true);
    assert.ok(camera.state.zoomFactor > before);
    assert.equal(observed.changes, changes);
    mode.reduced = true;
    assert.equal(camera.tick(16), false);
    close(camera.state.yaw, yaw);
    assert.ok(camera.state.zoomFactor > before);
    const fixed = camera.state;
    assert.equal(camera.tick(1000), false);
    assert.deepEqual(camera.state, fixed);
    mode.reduced = false;
    camera.zoomBy(1.2);
    let frames = 0;
    while (camera.tick(16) && frames < 200) frames++;
    assert.ok(frames < 200);
});

test('two fingers zoom and pan together, rebasing each contact transition without a jump or pick', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {plane,camera,observed} = setup(t), before = camera.state;
    send(plane, 'pointerdown', {pointerType:'touch',clientX:160,timeStamp:0});
    send(plane, 'pointerdown', {pointerId:2,pointerType:'touch',clientX:260,timeStamp:10});
    assert.deepEqual(camera.state, before);
    assert.equal(camera.dragging, true);
    send(plane, 'pointermove', {pointerType:'touch',clientX:140,clientY:180,timeStamp:20});
    send(plane, 'pointermove', {pointerId:2,pointerType:'touch',clientX:300,clientY:200,timeStamp:24});
    const pinched = camera.state;
    close(pinched.zoomFactor, Math.hypot(160,20)/100);
    close(pinched.panNDC[0], .05);
    close(pinched.panNDC[1], -2/15);
    assert.equal(pinched.yaw, before.yaw);
    assert.equal(pinched.pitch, before.pitch);
    send(plane, 'pointerup', {pointerId:2,pointerType:'touch',clientX:300,clientY:200,timeStamp:30});
    assert.deepEqual(camera.state, pinched);
    assert.equal(camera.interacting, true);
    send(plane, 'pointermove', {pointerType:'touch',clientX:150,clientY:185,timeStamp:40});
    close(camera.state.yaw-pinched.yaw, .1);
    close(camera.state.zoomFactor, pinched.zoomFactor);
    send(plane, 'pointerup', {pointerType:'touch',clientX:150,clientY:185,timeStamp:48});
    t.mock.timers.tick(1000);
    assert.equal(observed.picks.length, 0);
    assert.equal(plane.captured.size, 0);
});

test('shift drag pans without orbiting and a held release has no residual throw', t => {
    const {plane,camera} = setup(t), before = camera.state;
    send(plane, 'pointerdown', {shiftKey:true});
    send(plane, 'pointermove', {clientX:250,clientY:140,timeStamp:20});
    close(camera.state.panNDC[0], .2);
    close(camera.state.panNDC[1], .2);
    assert.equal(camera.state.yaw, before.yaw);
    assert.equal(camera.state.pitch, before.pitch);
    send(plane, 'pointerup', {clientX:250,clientY:140,timeStamp:200});
    assert.equal(camera.tick(16), false);
});

test('keyboard commands require focus on the hit plane and preserve other shortcuts', t => {
    const {plane,camera,mode} = setup(t), initial = camera.state;
    assert.equal(send(plane, 'keydown', {key:'ArrowRight'}).defaultPrevented, false);
    assert.deepEqual(camera.state, initial);
    plane.focus();
    assert.equal(send(plane, 'keydown', {key:'ArrowRight'}).defaultPrevented, true);
    close(camera.state.yaw, initial.yaw+.18);
    send(plane, 'keydown', {key:'ArrowUp',shiftKey:true});
    close(camera.state.panNDC[1], .12);
    assert.equal(camera.state.pitch, initial.pitch);
    const moved = camera.state;
    assert.equal(send(plane, 'keydown', {key:'Home',ctrlKey:true}).defaultPrevented, false);
    assert.equal(send(plane, 'keydown', {key:'Escape'}).defaultPrevented, false);
    assert.deepEqual(camera.state, moved);
    mode.reduced = true;
    send(plane, 'keydown', {key:'+'});
    close(camera.state.zoomFactor, 1.2);
    send(plane, 'keydown', {key:'Home'});
    assert.deepEqual(camera.state, initial);
    const input = {closest:() => ({})};
    plane.ownerDocument.activeElement = input;
    assert.equal(send(plane, 'keydown', {target:input,key:'ArrowLeft'}).defaultPrevented, false);
    assert.equal(send(plane, 'wheel', {target:input,deltaY:-100}).defaultPrevented, false);
    assert.deepEqual(camera.state, initial);
});

test('double click and double tap reset the camera without committing their first pick', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {plane,camera,observed} = setup(t), initial = camera.state;
    camera.setPose({zoomFactor:2,panNDC:[.2,-.3],yaw:1,pitch:.4});
    send(plane, 'pointerdown');
    send(plane, 'pointerup', {timeStamp:20});
    send(plane, 'dblclick', {timeStamp:110});
    assert.deepEqual(camera.state, initial);
    t.mock.timers.tick(500);
    assert.equal(observed.picks.length, 0);
    camera.setPose({zoomFactor:3});
    send(plane, 'pointerdown', {pointerType:'touch',timeStamp:600});
    send(plane, 'pointerup', {pointerType:'touch',timeStamp:620});
    send(plane, 'pointerdown', {pointerType:'touch',timeStamp:700});
    send(plane, 'pointerup', {pointerType:'touch',timeStamp:720});
    t.mock.timers.tick(500);
    assert.deepEqual(camera.state, initial);
    assert.equal(observed.picks.length, 0);
});

test('disabled, inert and hidden views cancel pending work without taking scrolling', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {plane,camera,mode,observed} = setup(t);
    send(plane, 'pointerdown'); send(plane, 'pointerup', {timeStamp:10});
    mode.enabled = false;
    assert.equal(send(plane, 'wheel', {deltaY:-100}).defaultPrevented, false);
    t.mock.timers.tick(1000);
    assert.equal(observed.picks.length, 0);
    mode.enabled = true;
    send(plane, 'wheel', {deltaY:-100});
    camera.tick(16);
    const position = camera.state;
    plane.blocked = true;
    assert.equal(camera.tick(16), false);
    assert.equal(send(plane, 'wheel', {deltaY:100}).defaultPrevented, false);
    assert.deepEqual(camera.state, position);
    plane.blocked = false;
    send(plane, 'pointerdown', {pointerType:'touch'});
    plane.ownerDocument.hidden = true;
    plane.ownerDocument.dispatchEvent(new Event('visibilitychange'));
    assert.equal(camera.interacting, false);
    assert.equal(plane.captured.size, 0);
    assert.equal(camera.tick(16), false);
    plane.ownerDocument.hidden = false;
    assert.equal(camera.tick(16), false);
    assert.equal(getEventListeners(plane.ownerDocument, 'wheel').length, 0);
    assert.equal(getEventListeners(plane.ownerDocument, 'keydown').length, 0);
});

test('cancel, lost capture, resize and disposal release both pointers and every deferred pick', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {plane,camera,lifetime,observed} = setup(t);
    send(plane, 'pointerdown', {pointerType:'touch',clientX:160});
    send(plane, 'pointerdown', {pointerId:2,pointerType:'touch',clientX:260});
    send(plane, 'pointercancel', {pointerId:2});
    assert.equal(camera.interacting, false); assert.equal(plane.captured.size, 0);
    send(plane, 'pointerdown');
    plane.releasePointerCapture(1);
    assert.equal(camera.interacting, false);
    orbit(plane);
    plane.ownerDocument.defaultView.dispatchEvent(new Event('resize'));
    assert.equal(camera.tick(16), false);
    send(plane, 'pointerdown', {timeStamp:100});
    send(plane, 'pointerup', {timeStamp:120});
    lifetime.abort();
    const pose = camera.state, changes = observed.changes;
    t.mock.timers.tick(1000);
    assert.equal(observed.picks.length, 0);
    assert.equal(getEventListeners(plane, 'wheel').length, 0);
    assert.equal(getEventListeners(plane, 'pointerdown').length, 0);
    assert.equal(getEventListeners(plane.ownerDocument.defaultView, 'resize').length, 0);
    assert.equal(getEventListeners(lifetime.signal, 'abort').length, 0);
    assert.equal(send(plane, 'wheel', {deltaY:-100}).defaultPrevented, false);
    camera.reset(); camera.setPose({yaw:5}); camera.dispose();
    assert.equal(camera.tick(16), false);
    assert.deepEqual(camera.state, pose);
    assert.equal(observed.changes, changes);
});

test('loader handoff is immediate, snapshots cannot mutate state, and reset restores defaults', t => {
    const {camera} = setup(t);
    camera.setPose({yaw:2.2,pitch:.5,zoomFactor:1.6,panNDC:[.1,-.2]});
    const value = camera.state;
    assert.equal(value.yaw, 2.2);
    value.panNDC[0] = 50; value.yaw = 30;
    assert.equal(camera.state.yaw, 2.2); assert.equal(camera.state.panNDC[0], .1);
    camera.setPose({yaw:NaN,pitch:100,zoomFactor:Infinity,panNDC:[-100,100]});
    assert.equal(camera.state.yaw, 2.2);
    assert.equal(camera.state.pitch, CAMERA_LIMITS.pitch);
    assert.equal(camera.state.zoomFactor, 1.6);
    assert.deepEqual(camera.state.panNDC, [-CAMERA_LIMITS.pan,CAMERA_LIMITS.pan]);
    camera.reset();
    assert.deepEqual(camera.state, {yaw:-.29,pitch:-.18,zoomFactor:1,panNDC:[0,0]});
    const aborted = new AbortController(); aborted.abort();
    const plane = new Plane(), idle = createBrainCamera(plane, {signal:aborted.signal});
    assert.equal(getEventListeners(plane, 'pointerdown').length, 0);
    assert.equal(idle.tick(16), false);
});
