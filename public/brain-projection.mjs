// One perspective contract for anatomy, measured fibres, picking and port tips.
// Positions are the original anatomical coordinates; no data is transformed here.
export const BRAIN_FOCAL_DISTANCE = 4;

export const brainProjectionGLSL = `
    vec3 rotateBrain(vec3 p, vec2 angle) {
        p.xz=mat2(cos(angle.x),sin(angle.x),-sin(angle.x),cos(angle.x))*p.xz;
        p.yz=mat2(cos(angle.y),sin(angle.y),-sin(angle.y),cos(angle.y))*p.yz;
        return p;
    }
    float brainW(float z) { return 1.-z*.25; }
    vec2 projectBrain(vec3 p, vec2 fit, vec3 camera) {
        return p.xy*fit*camera.z/brainW(p.z)+camera.xy;
    }
    vec4 clipBrain(vec3 p, vec2 fit, vec3 camera) {
        float w=brainW(p.z);
        // Pinhole camera at z=4, near=1, far=8. The nonconstant w also
        // makes interpolated surface positions/normals perspective-correct.
        return vec4(p.xy*fit*camera.z+camera.xy*w, (9./7.)*w-4./7., w);
    }
`;

export function projectBrainPoint(point, yaw, pitch, fit) {
    const [x,y,z]=point, cy=Math.cos(yaw), sy=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
    const rx=cy*x-sy*z, rz=sy*x+cy*z;
    const ry=cp*y-sp*rz, depth=sp*y+cp*rz;
    const perspective=1/(1-depth/BRAIN_FOCAL_DISTANCE);
    return [rx*fit[0]*perspective,ry*fit[1]*perspective,depth];
}

export function frameBrain(points,yaw,pitch,fit,camera,xy) {
    let at=0,x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
    for (const point of points) {
        const [x,y]=projectBrainPoint(point,yaw,pitch,fit);
        if (xy) { xy[at++]=x;xy[at++]=y; }
        x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
    }
    const pad=.94;
    const scale=Math.min(camera[2],2*pad/Math.max(.001,x1-x0),2*pad/Math.max(.001,y1-y0));
    const detail=Math.min(1,Math.max(0,(camera[2]-1.17)/.32));
    const ease=detail*detail*(3-2*detail);
    const axis=(low,high,pan)=>{
        const value=Math.min(pad-high*scale,Math.max(-pad-low*scale,pan));
        return value+(pan-value)*ease;
    };
    return [axis(x0,x1,camera[0]),axis(y0,y1,camera[1]),scale+(camera[2]-scale)*ease];
}
