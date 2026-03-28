const d3 = window.d3;

export const projMercator = d3.geoMercator().scale(120).translate([0, 0]);

export function flattenRings(rings) {
    let pts = [], holes = [];
    rings.forEach((ring, i) => {
        if (pts.length > 0 && i > 0) holes.push(pts.length / 2);
        ring.forEach(pt => {
            const latMerc = Math.max(-85.051128, Math.min(85.051128, pt[1]));
            const pxM = projMercator([pt[0], latMerc]);
            if (pxM) pts.push(pxM[0], pxM[1]);
        });
    });
    return { pts, holes };
}

export function getThickLineGeometry(rings, clampLat = 89.9) {
    let p = [], pr = [], n = [], sides = [], indices = [];
    let vertexOffset = 0;

    rings.forEach(ring => {
        if (ring.length < 2) return;

        let paths = [];
        let currentPath = [];

        for (let j = 0; j < ring.length - 1; j++) {
            const pt1_raw = ring[j];
            const pt2_raw = ring[j + 1];

            const dLon = Math.abs(pt1_raw[0] - pt2_raw[0]);
            const EPS = 0.05;
            const isLonEdge = (Math.abs(Math.abs(pt1_raw[0]) - 180) < EPS && Math.abs(Math.abs(pt2_raw[0]) - 180) < EPS);

            if (dLon > 180 || isLonEdge) {
                currentPath.push([pt1_raw[0], Math.max(-clampLat, Math.min(clampLat, pt1_raw[1]))]);
                if (currentPath.length >= 2) paths.push(currentPath);
                currentPath = [];
                continue;
            }

            const dLat = Math.abs(pt1_raw[1] - pt2_raw[1]);
            const dist = Math.max(dLon, dLat);
            const numSteps = Math.ceil(dist / 2.0);

            for (let s = 0; s < numSteps; s++) {
                const t1 = s / numSteps;
                const lon = pt1_raw[0] + (pt2_raw[0] - pt1_raw[0]) * t1;
                const lat = Math.max(-clampLat, Math.min(clampLat, pt1_raw[1] + (pt2_raw[1] - pt1_raw[1]) * t1));
                currentPath.push([lon, lat]);
            }
        }

        if (currentPath.length > 0) {
            const lastPt = ring[ring.length - 1];
            currentPath.push([lastPt[0], Math.max(-clampLat, Math.min(clampLat, lastPt[1]))]);
            if (currentPath.length >= 2) paths.push(currentPath);
        }

        paths.forEach(path => {
            const N = path.length;
            const localMerc = [];
            for (let i = 0; i < N; i++) {
                const latMerc = Math.max(-85.051128, Math.min(85.051128, path[i][1]));
                localMerc.push(projMercator([path[i][0], latMerc]));
            }

            const isClosed = (path[0][0] === path[N - 1][0] && path[0][1] === path[N - 1][1]);
            const loopLen = isClosed ? N - 1 : N;

            for (let i = 0; i < loopLen; i++) {
                let pIdx = i === 0 ? (isClosed ? loopLen - 1 : 0) : i - 1;
                let cIdx = i;
                let nIdx = i === loopLen - 1 ? (isClosed ? 0 : loopLen - 1) : i + 1;

                const pushAll = (arr, val) => { arr.push(val[0], val[1]); };

                for (let side of [1, -1]) {
                    pushAll(p, localMerc[cIdx]);
                    pushAll(pr, localMerc[pIdx]);
                    pushAll(n, localMerc[nIdx]);
                    sides.push(side);
                }

                if (i < loopLen - 1 || isClosed) {
                    let nextI = i === loopLen - 1 ? 0 : i + 1;
                    let v0 = vertexOffset + i * 2;
                    let v1 = vertexOffset + i * 2 + 1;
                    let v2 = vertexOffset + nextI * 2;
                    let v3 = vertexOffset + nextI * 2 + 1;
                    indices.push(v0, v1, v2, v1, v3, v2);
                }
            }
            vertexOffset += loopLen * 2;
        });
    });

    return { p, pr, n, sides, indices };
}

export function geometryBoxProjected(input, projFunc) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    function processGeometry(geometry) {
        if (!geometry || !geometry.coordinates) return;
        const coords = geometry.type === "Polygon" ? [geometry.coordinates] : (geometry.type === "MultiPolygon" ? geometry.coordinates : []);

        const updateBounds = (pt) => {
            const latLimit = 89.9;
            let safePt = [pt[0], Math.max(-latLimit, Math.min(latLimit, pt[1]))];
            const projPt = projFunc(safePt);
            if (projPt) {
                minX = Math.min(minX, projPt[0]); maxX = Math.max(maxX, projPt[0]);
                minY = Math.min(minY, projPt[1]); maxY = Math.max(maxY, projPt[1]);
            }
        };

        if (geometry.type === "Point") updateBounds(geometry.coordinates);
        else if (geometry.type === "MultiPoint" || geometry.type === "LineString") geometry.coordinates.forEach(updateBounds);
        else if (geometry.type === "MultiLineString") geometry.coordinates.forEach(r => r.forEach(updateBounds));
        else {
            coords.forEach(poly => {
                const rings = Array.isArray(poly[0][0]) ? poly : [poly];
                rings.forEach(ring => ring.forEach(updateBounds));
            });
        }
    }

    if (input.type === "FeatureCollection") input.features.forEach(f => processGeometry(f.geometry));
    else if (input.type === "Feature") processGeometry(input.geometry);
    else processGeometry(input);

    return [[minX, minY], [maxX, maxY]];
}

export function rewind(feature) {
    const rewindRing = (ring, dir) => {
        let area = 0;
        for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
            area += (ring[i][0] - ring[j][0]) * (ring[j][1] + ring[i][1]);
        }
        if (area >= 0 !== dir) ring.reverse();
    };

    if (feature.geometry.type === 'Polygon') {
        feature.geometry.coordinates.forEach((r, i) => rewindRing(r, i === 0));
    } else if (feature.geometry.type === 'MultiPolygon') {
        feature.geometry.coordinates.forEach(p => p.forEach((r, i) => rewindRing(r, i === 0)));
    }
}
