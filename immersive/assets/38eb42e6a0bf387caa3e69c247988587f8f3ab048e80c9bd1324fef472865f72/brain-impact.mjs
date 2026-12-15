// A bounded visual echo of existing incoming packet arrivals. No clock, timer,
// event generator or minimum energy is introduced by this display layer.
export const IMPACT_PHASE_LENGTH=.22;

export function createBrainImpactField() {
    const positions=new Float32Array(16),colors=new Float32Array(16);
    const slots=Array.from({length:4},()=>({id:-1,age:0,strength:0,
        point:new Float64Array(3),color:new Float64Array(3)}));
    let count=0;
    const vector=value=>value?.length===3 && Array.from(value).every(x=>Number.isFinite(x) && Math.abs(x)<1e6);
    function write(index) {
        const slot=slots[index],at=index*4;
        positions.set(slot.point,at);positions[at+3]=slot.age;
        colors.set(slot.color,at);colors[at+3]=slot.strength;
    }
    return {
        positions,colors,
        get count(){return count;},
        clear(){count=0;positions.fill(0);colors.fill(0);for (const slot of slots) slot.strength=0;},
        add({id,point,color,clock,arrival,strength}={}) {
            if (!Number.isSafeInteger(id) || id<0 || !vector(point) || !vector(color) ||
                !Number.isFinite(clock) || !Number.isFinite(arrival) || !Number.isFinite(strength) ||
                strength<=0 || strength>1e6) return false;
            const age=clock-arrival;
            if (age<0 || age>=IMPACT_PHASE_LENGTH) return false;
            let index=slots.findIndex((slot,i)=>i<count && slot.id===id && Math.abs(slot.age-age)<1e-8);
            if (index>=0) {
                const slot=slots[index],total=slot.strength+strength;
                for (let axis=0;axis<3;axis++) slot.color[axis]=(slot.color[axis]*slot.strength+color[axis]*strength)/total;
                slot.strength=total;write(index);return true;
            }
            if (count<slots.length) index=count++;
            else {
                index=0;
                for (let i=1;i<count;i++) if (slots[i].strength<slots[index].strength) index=i;
                if (strength<=slots[index].strength) return false;
            }
            const slot=slots[index];slot.id=id;slot.age=age;slot.strength=strength;
            slot.point.set(point);slot.color.set(color);write(index);return true;
        }
    };
}
