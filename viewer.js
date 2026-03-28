/**
 * GeoJSON Viewer - Version Haute Fidélité (Synchrone & Monolithique)
 * Correction de createREGL et suppression des imports pour compatibilité brute.
 */

// --- CONFIGURATION REGL ---
const canvas = document.getElementById('canvas');
if (!window.createREGL) {
    console.error("Erreur: createREGL n'est pas disponible. Vérifiez le chargement du CDN.");
}
const regl = window.createREGL({
    canvas,
    extensions: ['OES_element_index_uint']
});
const d3 = window.d3;
const earcut = window.earcut;

// --- LOGIQUE GÉOMÉTRIE (INTERNE) ---

const projMercator = d3.geoMercator().scale(120).translate([0, 0]);

function flattenRings(rings) {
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

function getThickLineGeometry(rings, clampLat = 89.9) {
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
                    indices.push(vertexOffset + i * 2, vertexOffset + i * 2 + 1, vertexOffset + nextI * 2);
                    indices.push(vertexOffset + i * 2 + 1, vertexOffset + nextI * 2 + 1, vertexOffset + nextI * 2);
                }
            }
            vertexOffset += loopLen * 2;
        });
    });
    return { p, pr, n, sides, indices };
}

function geometryBoxProjected(input, projFunc) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function processGeometry(geometry) {
        if (!geometry || !geometry.coordinates) return;
        const coords = geometry.type === "Polygon" ? [geometry.coordinates] : (geometry.type === "MultiPolygon" ? geometry.coordinates : []);
        const updateBounds = (pt) => {
            let safePt = [pt[0], Math.max(-85.051128, Math.min(85.051128, pt[1]))];
            const projPt = projFunc(safePt);
            if (projPt) {
                minX = Math.min(minX, projPt[0]); maxX = Math.max(maxX, projPt[0]);
                minY = Math.min(minY, projPt[1]); maxY = Math.max(maxY, projPt[1]);
            }
        };
        if (geometry.type === "Point") updateBounds(geometry.coordinates);
        else if (geometry.type === "MultiPoint" || geometry.type === "LineString") geometry.coordinates.forEach(updateBounds);
        else if (geometry.type === "MultiLineString") geometry.coordinates.forEach(r => r.forEach(updateBounds));
        else coords.forEach(poly => {
            const rings = Array.isArray(poly[0][0]) ? poly : [poly];
            rings.forEach(ring => ring.forEach(updateBounds));
        });
    }
    if (input.type === "FeatureCollection") input.features.forEach(f => processGeometry(f.geometry));
    else if (input.type === "Feature") processGeometry(input.geometry);
    else processGeometry(input);
    return [[minX, minY], [maxX, maxY]];
}

function rewind(feature) {
    const rewindRing = (ring, dir) => {
        let area = 0;
        for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
            area += (ring[i][0] - ring[j][0]) * (ring[j][1] + ring[i][1]);
        }
        if (area >= 0 !== dir) ring.reverse();
    };
    if (feature.geometry.type === 'Polygon') feature.geometry.coordinates.forEach((r, i) => rewindRing(r, i === 0));
    else if (feature.geometry.type === 'MultiPolygon') feature.geometry.coordinates.forEach(p => p.forEach((r, i) => rewindRing(r, i === 0)));
}

// --- SHADERS (INTERNES) ---

const polygonShaders = {
    vert: `precision highp float; attribute vec2 position; uniform vec3 color; uniform vec2 translate; uniform float scale; uniform vec2 resolution; varying vec3 vColor;
    void main() { vColor = color; vec2 p = position * scale + translate; vec2 clipSpace = (p / resolution) * 2.0 - 1.0; gl_Position = vec4(clipSpace * vec2(1, -1), 0, 1); }`,
    frag: `precision highp float; varying vec3 vColor; void main() { gl_FragColor = vec4(vColor, 1.0); }`
};

const lineShaders = {
    vert: `precision highp float; attribute vec2 p, pr, n; attribute float side; uniform vec3 color; uniform vec2 translate, resolution; uniform float scale, thickness; varying vec3 vColor;
    void main() { vColor = color; vec2 pPx = p * scale + translate; vec2 prPx = pr * scale + translate; vec2 nPx = n * scale + translate;
        vec2 diff1 = pPx - prPx; vec2 diff2 = nPx - pPx; vec2 dir1 = vec2(1, 0); vec2 dir2 = vec2(1, 0);
        if (length(diff1) > 0.001) dir1 = normalize(diff1); if (length(diff2) > 0.001) dir2 = normalize(diff2);
        if (length(diff1) <= 0.001) dir1 = dir2; if (length(diff2) <= 0.001) dir2 = dir1;
        vec2 dirSum = dir1 + dir2; vec2 miterDir = normalize(dirSum); if (length(dirSum) < 0.0001) miterDir = vec2(-dir1.y, dir1.x);
        vec2 normal = vec2(-miterDir.y, miterDir.x); vec2 lineNormal = vec2(-dir1.y, dir1.x);
        float miterDot = dot(normal, lineNormal); float miterLen = thickness / max(abs(miterDot), 0.1); miterLen = min(miterLen, thickness * 3.0);
        vec2 finalPos = pPx + normal * side * (miterLen / 2.0); vec2 clipSpace = (finalPos / resolution) * 2.0 - 1.0; gl_Position = vec4(clipSpace * vec2(1, -1), 0, 1); }`,
    frag: `precision highp float; varying vec3 vColor; void main() { gl_FragColor = vec4(vColor, 1.0); }`
};

// --- LOGIQUE RENDU SANS IMPORTS ---

const drawPolygons = regl({
    vert: polygonShaders.vert, frag: polygonShaders.frag,
    attributes: { position: regl.prop('positions') },
    uniforms: { translate: regl.prop('translate'), scale: regl.prop('scale'), resolution: regl.prop('resolution'), color: regl.prop('colors') },
    elements: regl.prop('indices'), depth: { enable: false }
});

const drawLines = regl({
    vert: lineShaders.vert, frag: lineShaders.frag,
    attributes: { p: regl.prop('p'), pr: regl.prop('pr'), n: regl.prop('n'), side: regl.prop('side') },
    uniforms: { translate: regl.prop('translate'), scale: regl.prop('scale'), resolution: regl.prop('resolution'), thickness: regl.prop('thickness'), color: regl.prop('lineColors') },
    elements: regl.prop('lineIndices'), depth: { enable: false }
});

// État Applicatif
let renderList = [];
let zoomState = { x: 0, y: 0, k: 1, kMin: 1 };
let width = window.innerWidth, height = window.innerHeight;

function updateZoomDisplay() {
    // Le zoom affiche maintenant le facteur de grossissement (x1, x2, etc.)
    document.getElementById('zoom-hud').innerText = `ZOOM : ${zoomState.k.toFixed(1)}`;
}

function processGeoJSON(data) {
    document.getElementById('loading').style.display = 'block';
    renderList = [];
    const features = data.features || (data.type === 'Feature' ? [data] : []);

    let polyPos = [], polyIndices = [];
    let lineP = [], linePr = [], lineN = [], lineSides = [], lineIndices = [];
    let polyVertexOffset = 0;
    let lineVertexOffset = 0;
    const fillColor = [0.2, 0.2, 0.2]; // Gris #333

    features.forEach(feature => {
        if (!feature.geometry) return;
        rewind(feature);
        const ringSets = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : (feature.geometry.type === 'MultiPolygon' ? feature.geometry.coordinates : []);
        ringSets.forEach(rings => {
            const flat = flattenRings(rings);
            if (flat.pts.length >= 6) {
                for (let i = 0; i < flat.pts.length / 2; i++) {
                    polyPos.push(flat.pts[i * 2], flat.pts[i * 2 + 1]);
                }
                const tris = earcut(flat.pts, flat.holes);
                tris.forEach(idx => polyIndices.push(idx + polyVertexOffset));
                polyVertexOffset += flat.pts.length / 2;
            }
            const lg = getThickLineGeometry(rings);
            if (lg.p.length > 0) {
                for (let i = 0; i < lg.p.length / 2; i++) {
                    lineP.push(lg.p[i * 2], lg.p[i * 2 + 1]);
                    linePr.push(lg.pr[i * 2], lg.pr[i * 2 + 1]);
                    lineN.push(lg.n[i * 2], lg.n[i * 2 + 1]);
                    lineSides.push(lg.sides[i]);
                }
                lg.indices.forEach(idx => lineIndices.push(idx + lineVertexOffset));
                lineVertexOffset += lg.p.length / 2;
            }
        });
    });

    if (polyPos.length > 0 || lineP.length > 0) {
        renderList.push({
            positions: regl.buffer(polyPos),
            indices: regl.elements({ data: polyIndices, type: 'uint32' }),
            p: regl.buffer(lineP), pr: regl.buffer(linePr), n: regl.buffer(lineN), side: regl.buffer(lineSides),
            lineIndices: regl.elements({ data: lineIndices, type: 'uint32' }),
            colors: [0.2, 0.2, 0.2],
            lineColors: [1.0, 1.0, 1.0]
        });
    }
    document.getElementById('loading').style.display = 'none';
    autoCenter(data);
}

function autoCenter(data) {
    const box = geometryBoxProjected(data, projMercator);
    if (box[0][0] === Infinity) return;
    const boxW = box[1][0] - box[0][0], boxH = box[1][1] - box[0][1];

    // On calcule l'échelle totale pour remplir 85% de l'écran
    const totalKToFit = Math.min((width * 0.85) / boxW, (height * 0.85) / boxH);

    // Comme l'échelle finale est (k * sMerc), on calcule le k initial nécessaire
    const sMerc = 1.333333;
    zoomState.k = totalKToFit / sMerc;

    zoomState.x = width / 2 - ((box[0][0] + box[1][0]) / 2) * (zoomState.k * sMerc);
    zoomState.y = height / 2 - ((box[0][1] + box[1][1]) / 2) * (zoomState.k * sMerc);

    // Limites de zoom : on peut dézoomer (0.1) et zoomer jusqu'à 1 900 000 (Haute Résolution)
    zoomHandler.scaleExtent([0.1, 1900000]);
    updateZoomDisplay();

    // Initialisation du transform D3
    d3.select(canvas).call(zoomHandler.transform, d3.zoomIdentity.translate(zoomState.x, zoomState.y).scale(zoomState.k));
}

// --- INTERACTIONS ---
let zoomAnimationId = null;
function interpolateZoomScale(fromK, toK, mousePoint, duration = 350) {
    if (zoomAnimationId) cancelAnimationFrame(zoomAnimationId);
    const startTime = performance.now();

    const startX = zoomState.x;
    const startY = zoomState.y;
    const startK = zoomState.k;

    function animate(currentTime) {
        const elapsed = currentTime - startTime;
        const t = Math.min(1, elapsed / duration);

        // Ease-out cubic: ralentissement sur la fin
        const easedT = 1 - Math.pow(1 - t, 3);
        const currentK = startK + (toK - startK) * easedT;

        const kRatio = currentK / startK;
        const mx = mousePoint[0], my = mousePoint[1];

        // On ajuste x et y pour rester centré sur la souris durant l'interpolation
        zoomState.x = mx - (mx - startX) * kRatio;
        zoomState.y = my - (my - startY) * kRatio;
        zoomState.k = currentK;
        updateZoomDisplay();

        if (t < 1) {
            zoomAnimationId = requestAnimationFrame(animate);
        } else {
            zoomAnimationId = null;
            d3.select(canvas).property("__zoom", d3.zoomIdentity.translate(zoomState.x, zoomState.y).scale(zoomState.k));
        }
    }
    zoomAnimationId = requestAnimationFrame(animate);
}

const zoomHandler = d3.zoom()
    .scaleExtent([0.1, 30000]) // Valeur de sécurité, sera écrasée par autoCenter
    .on('start', () => { if (zoomAnimationId) cancelAnimationFrame(zoomAnimationId); })
    .on('zoom', (event) => {
        const newK = event.transform.k;
        const isWheel = event.sourceEvent && event.sourceEvent.type === 'wheel';

        if (isWheel && newK !== zoomState.k) {
            const rect = canvas.getBoundingClientRect();
            interpolateZoomScale(zoomState.k, newK, [event.sourceEvent.clientX - rect.left, event.sourceEvent.clientY - rect.top]);
        } else {
            if (!isWheel && zoomAnimationId) {
                cancelAnimationFrame(zoomAnimationId);
                zoomAnimationId = null;
            }
            zoomState.x = event.transform.x;
            zoomState.y = event.transform.y;
            zoomState.k = event.transform.k;
        }
        updateZoomDisplay();
    });
d3.select(canvas).call(zoomHandler);

function resize() {
    width = window.innerWidth; height = window.innerHeight;
    canvas.width = width; canvas.height = height;
    regl.poll();
}
window.addEventListener('resize', resize);
resize();

let lastTime = performance.now();
let frameCount = 0;
let fps = 0;

regl.frame(() => {
    const now = performance.now();
    const delta = now - lastTime;
    lastTime = now;
    
    regl.clear({ color: [0.06, 0.09, 0.16, 1] });

    // Calcul FPS lissé sur 30 images
    frameCount++;
    if (frameCount >= 30) {
        fps = Math.round(1000 / delta);
        document.getElementById('perf-hud').innerText = `${fps} FPS`;
        frameCount = 0;
    }

    // Facteurs de synchronisation avec le projet PRO
    const sMerc = 1.333333;
    const currentScale = zoomState.k * sMerc;

    // Ajustement de l'épaisseur des lignes
    const thickness = 1.0 * Math.pow(Math.min(zoomState.k, 2000), 0.256);

    renderList.forEach(item => {
        if (item.positions) {
            drawPolygons({
                positions: item.positions,
                colors: item.colors,
                indices: item.indices,
                translate: [zoomState.x, zoomState.y],
                scale: currentScale,
                resolution: [width, height]
            });
        }
        if (item.p) {
            drawLines({
                p: item.p,
                pr: item.pr,
                n: item.n,
                side: item.side,
                lineColors: item.lineColors,
                lineIndices: item.lineIndices,
                translate: [zoomState.x, zoomState.y],
                scale: currentScale,
                resolution: [width, height],
                thickness: thickness
            });
        }
    });

    const end = performance.now();
    totalActiveTime += (end - start);
    frameCount++;

    if (frameCount >= 30) {
        const avgActiveTime = totalActiveTime / 30;
        document.getElementById('perf-hud').innerText = `ACTIVE : ${avgActiveTime.toFixed(3)} ms`;
        frameCount = 0;
        totalActiveTime = 0;
    }
});

// --- CHARGEMENT ---
async function loadURL(url) {
    try {
        let resp = await fetch(url);
        if (!resp.ok) {
            resp = await fetch(`http://localhost:3005/api/download?url=${encodeURIComponent(url)}`);
            const proxyData = await resp.json();
            resp = await fetch(proxyData.path);
        }
        const data = await resp.json();
        processGeoJSON(data);
        document.getElementById('status').innerText = `Chargé. Entités : ${data.features ? data.features.length : '1'}`;
    } catch (e) { alert("Erreur : " + e.message); }
}

// Chargement par défaut via input file
document.getElementById('file').onchange = (e) => {
    const f = e.target.files[0]; if (!f) return;
    const r = new FileReader(); r.onload = (ev) => { processGeoJSON(JSON.parse(ev.target.result)); }; r.readAsText(f);
};

// --- CHARGEMENT INITIAL (NE 5M) ---
loadURL('https://raw.githubusercontent.com/datasets/geo-countries/master/data/countries.geojson');

// --- LOGIQUE BINAIRE ---

const btnShowBinaries = document.getElementById('btn-show-binaries');
const binaryModal = document.getElementById('binary-modal');
const closeModal = document.getElementById('close-modal');
const binaryList = document.getElementById('binary-list');

if (btnShowBinaries) {
    btnShowBinaries.onclick = async () => {
        binaryModal.style.display = 'block';
        await loadBinaryIndex();
    };
}

if (closeModal) {
    closeModal.onclick = () => {
        binaryModal.style.display = 'none';
    };
}

window.onclick = (event) => {
    if (event.target == binaryModal) binaryModal.style.display = 'none';
};

async function loadBinaryIndex() {
    binaryList.innerHTML = '<div style="opacity: 0.5; text-align: center; padding: 20px;">Chargement...</div>';
    try {
        const resp = await fetch('data/index.json');
        if (!resp.ok) throw new Error("Index non trouvé (créez un binaire d'abord)");
        const names = await resp.json();
        updateBinaryList(names);
    } catch (e) {
        binaryList.innerHTML = `<div style="color: #ef4444; text-align: center; padding: 20px; font-size: 0.9rem;">${e.message}</div>`;
    }
}

function updateBinaryList(names) {
    if (!names || names.length === 0) {
        binaryList.innerHTML = '<div style="opacity: 0.5; text-align: center; padding: 20px;">Aucun binaire disponible.</div>';
        return;
    }
    binaryList.innerHTML = names.map(name => `
        <div class="binary-item" onclick="loadBinary('${name}')" style="padding: 12px; margin-bottom: 8px; background: rgba(255,255,255,0.05); border-radius: 6px; cursor: pointer; transition: background 0.2s;">
            <div style="font-weight: bold; color: var(--accent);">${name}</div>
            <div style="font-size: 0.7rem; opacity: 0.5;">Fichier binaire optimisé (.bin)</div>
        </div>
    `).join('');

    document.querySelectorAll('.binary-item').forEach(el => {
        el.onmouseenter = () => el.style.background = 'rgba(255,255,255,0.1)';
        el.onmouseleave = () => el.style.background = 'rgba(255,255,255,0.05)';
    });
}

async function loadBinary(name) {
    binaryModal.style.display = 'none';
    document.getElementById('loading').style.display = 'block';
    document.getElementById('status').innerText = `Chargement binaire : ${name}...`;

    try {
        const resp = await fetch(`data/${name}.bin`);
        if (!resp.ok) throw new Error("Erreur lors du téléchargement du binaire");
        
        let arrayBuffer = await resp.arrayBuffer();

        // Auto-décompression si le binaire est gzippé (Magic 1F 8B)
        const check = new Uint8Array(arrayBuffer.slice(0, 2));
        if (check[0] === 0x1F && check[1] === 0x8B) {
            console.log("Décompression GZip détectée...");
            const ds = new DecompressionStream('gzip');
            const decompressedStream = new Response(arrayBuffer).body.pipeThrough(ds);
            arrayBuffer = await new Response(decompressedStream).arrayBuffer();
        }

        const view = new DataView(arrayBuffer);
        const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
        if (magic !== 'GEOB') throw new Error("Format binaire invalide (Magic mismatch)");

        const headerLen = view.getUint32(4, true);
        const headerText = new TextDecoder().decode(new Uint8Array(arrayBuffer, 8, headerLen));
        const header = JSON.parse(headerText);

        const binaryStart = 8 + headerLen;
        const o = header.offsets;

        const polyPos = new Float32Array(arrayBuffer, binaryStart + o.poly, header.polyCount * 2);
        const polyIndices = new Uint32Array(arrayBuffer, binaryStart + o.polyIndices, header.polyIndexCount);
        const lineP = new Float32Array(arrayBuffer, binaryStart + o.lineP, header.lineCount * 2);
        const linePrRaw = new Int16Array(arrayBuffer, binaryStart + o.linePr, header.lineCount * 2);
        const lineNRaw = new Int16Array(arrayBuffer, binaryStart + o.lineN, header.lineCount * 2);
        const lineSides = new Float32Array(arrayBuffer, binaryStart + o.lineSides, header.lineCount);
        const lineIndices = new Uint32Array(arrayBuffer, binaryStart + o.lineIndices, header.indexCount);

        const deltaScale = header.deltaScale || 1.0;
        const linePr = new Float32Array(header.lineCount * 2);
        const lineN = new Float32Array(header.lineCount * 2);

        for (let i = 0; i < header.lineCount * 2; i++) {
            linePr[i] = lineP[i] + linePrRaw[i] / deltaScale;
            lineN[i] = lineP[i] + lineNRaw[i] / deltaScale;
        }

        renderList = [{
            positions: regl.buffer(polyPos),
            indices: regl.elements({ data: polyIndices, type: 'uint32' }),
            p: regl.buffer(lineP),
            pr: regl.buffer(linePr),
            n: regl.buffer(lineN),
            side: regl.buffer(lineSides),
            lineIndices: regl.elements({ data: lineIndices, type: 'uint32' }),
            colors: [0.2, 0.2, 0.2],
            lineColors: [1.0, 1.0, 1.0]
        }];

        document.getElementById('status').innerText = `Binaire chargé : ${name} (${header.polyCount} tris)`;

    } catch (e) {
        alert("Erreur de chargement binaire : " + e.message);
        console.error(e);
    } finally {
        document.getElementById('loading').style.display = 'none';
    }
}

// Global pour les onclick
window.loadBinary = loadBinary;

