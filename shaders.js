export const polygonShaders = {
    vert: `
    precision highp float;
    attribute vec2 position;
    attribute vec3 color;
    uniform vec2 translate;
    uniform float scale;
    uniform vec2 resolution;
    varying vec3 vColor;

    void main() {
        vColor = color;
        vec2 p = position * scale + translate;
        vec2 clipSpace = (p / resolution) * 2.0 - 1.0;
        gl_Position = vec4(clipSpace * vec2(1, -1), 0, 1);
    }
    `,
    frag: `
    precision highp float;
    varying vec3 vColor;
    void main() {
        gl_FragColor = vec4(vColor, 1.0);
    }
    `
};

export const lineShaders = {
    vert: `
    precision highp float;
    attribute vec2 p, pr, n;
    attribute float side;
    attribute vec3 color;
    uniform vec2 translate, resolution;
    uniform float scale, thickness;
    varying vec3 vColor;

    void main() {
        vColor = color;
        // Pixel positions
        vec2 pPx = p * scale + translate;
        vec2 prPx = pr * scale + translate;
        vec2 nPx = n * scale + translate;

        vec2 diff1 = pPx - prPx;
        vec2 diff2 = nPx - pPx;

        vec2 dir1 = vec2(1, 0);
        vec2 dir2 = vec2(1, 0);
        
        if (length(diff1) > 0.001) dir1 = normalize(diff1);
        if (length(diff2) > 0.001) dir2 = normalize(diff2);

        // Handle degenerates (caps)
        if (length(diff1) <= 0.001) dir1 = dir2;
        if (length(diff2) <= 0.001) dir2 = dir1;

        vec2 dirSum = dir1 + dir2;
        vec2 miterDir = normalize(dirSum);
        if (length(dirSum) < 0.0001) miterDir = vec2(-dir1.y, dir1.x); // Fallback for 180 deg turn

        vec2 normal = vec2(-miterDir.y, miterDir.x);
        
        vec2 lineNormal = vec2(-dir1.y, dir1.x);
        float miterDot = dot(normal, lineNormal);
        float miterLen = thickness / max(abs(miterDot), 0.1);
        miterLen = min(miterLen, thickness * 3.0); // Reduced miter limit to avoid spikes

        vec2 finalPos = pPx + normal * side * (miterLen / 2.0);
        vec2 clipSpace = (finalPos / resolution) * 2.0 - 1.0;
        gl_Position = vec4(clipSpace * vec2(1, -1), 0, 1);
    }
    `,
    frag: `
    precision highp float;
    varying vec3 vColor;
    void main() {
        gl_FragColor = vec4(vColor, 1.0);
    }
    `
};
