/**
 * convert.cjs - Conversion GeoJSON -> Binaire pour geojson_viewer
 * Ce script transforme un fichier GeoJSON en un format binaire propriétaire (.bin)
 * optimisé pour un chargement direct dans les buffers WebGL (REGL).
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const earcut = require('earcut').default;
const d3 = require('d3');

const inputFile = process.argv[2];
if (!inputFile) {
    console.error("Usage: node convert.cjs <file.geojson>");
    process.exit(1);
}


if (!fs.existsSync(inputFile)) {
    console.error(`Erreur: Fichier introuvable : ${inputFile}`);
    process.exit(1);
}

const geojson = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
const baseName = path.basename(inputFile, path.extname(inputFile));
const outputFolder = path.join(__dirname, 'data');
const outputFile = path.join(outputFolder, `${baseName}.bin`);
const indexFile = path.join(outputFolder, 'index.json');

if (!fs.existsSync(outputFolder)) {
    fs.mkdirSync(outputFolder);
}

// Projection Mercator identique à celle du viewer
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

// --- LOGIQUE GÉOMÉTRIE (GLOBAL DEDUPLICATION) ---

class GlobalVertexManager {
    constructor(precision = 1e7) {
        this.precision = precision;
        this.vertexMap = new Map();
        this.vertices = []; // [x, y, x, y, ...]
    }
    getOrCreate(pt) {
        const sx = Math.round(pt[0] * this.precision);
        const sy = Math.round(pt[1] * this.precision);
        const key = `${sx},${sy}`;
        if (this.vertexMap.has(key)) return this.vertexMap.get(key);
        const idx = this.vertices.length / 2;
        this.vertices.push(pt[0], pt[1]);
        this.vertexMap.set(key, idx);
        return idx;
    }
}

class GlobalLineManager {
    constructor(vertexManager) {
        this.vm = vertexManager;
        this.lineVertexMap = new Map();
        this.p = []; this.pr = []; this.n = []; this.sides = [];
        this.vertexCount = 0;
    }
    getOrCreateVertices(currIdx, prevIdx, nextIdx) {
        // Tri des indices voisins pour grer les deux sens de lecture (Topologie)
        const vMin = Math.min(prevIdx, nextIdx);
        const vMax = Math.max(prevIdx, nextIdx);
        const key = `${currIdx}_${vMin}_${vMax}`;
        
        if (this.lineVertexMap.has(key)) return this.lineVertexMap.get(key);

        const startIdx = this.vertexCount;
        const p_val = [this.vm.vertices[currIdx * 2], this.vm.vertices[currIdx * 2 + 1]];
        const pr_val = [this.vm.vertices[vMin * 2], this.vm.vertices[vMin * 2 + 1]];
        const n_val = [this.vm.vertices[vMax * 2], this.vm.vertices[vMax * 2 + 1]];
        const SCALE = 1e6; // Précision : 0.1mm environ
        for (let side of [1, -1]) {
            this.p.push(p_val[0], p_val[1]);
            
            // Calcul des Deltas (offsets relatifs)
            const dpr = [
                Math.max(-32767, Math.min(32767, Math.round((pr_val[0] - p_val[0]) * SCALE))),
                Math.max(-32767, Math.min(32767, Math.round((pr_val[1] - p_val[1]) * SCALE)))
            ];
            const dn = [
                Math.max(-32767, Math.min(32767, Math.round((n_val[0] - p_val[0]) * SCALE))),
                Math.max(-32767, Math.min(32767, Math.round((n_val[1] - p_val[1]) * SCALE)))
            ];
            
            this.pr.push(dpr[0], dpr[1]);
            this.n.push(dn[0], dn[1]);
            this.sides.push(side);
        }
        this.vertexCount += 2;
        this.lineVertexMap.set(key, startIdx);
        return startIdx;
    }
}

function processGeoJSON(data) {
    const features = data.features || (data.type === 'Feature' ? [data] : []);
    const vm = new GlobalVertexManager();
    const lm = new GlobalLineManager(vm);

    let polyIndices = [];
    let lineIndices = [];

    console.log(`Début du traitement GLOBAL de ${features.length} entités...`);

    features.forEach((feature, idx) => {
        if (!feature || !feature.geometry) return;
        if (idx % 1000 === 0) console.log(`  Progrès: ${idx}/${features.length} entités...`);

        const ringSets = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : (feature.geometry.type === 'MultiPolygon' ? feature.geometry.coordinates : []);

        ringSets.forEach(rings => {
            // 1. POLYGONES (REMPLISSAGE)
            let ptsLocalIdx = [];
            let holes = [];
            let currentOffset = 0;

            rings.forEach((ring, rIdx) => {
                if (currentOffset > 0 && rIdx > 0) holes.push(currentOffset);
                ring.forEach(pt => {
                    const latMerc = Math.max(-85.051128, Math.min(85.051128, pt[1]));
                    const pxM = projMercator([pt[0], latMerc]);
                    if (pxM) {
                        const globalIdx = vm.getOrCreate(pxM);
                        ptsLocalIdx.push(globalIdx);
                        currentOffset++;
                    }
                });
            });

            // On a besoin de coordonnées locales pour earcut, mais on utilise les indices réels pour le binaire
            if (ptsLocalIdx.length >= 3) {
                const flatCoord = [];
                ptsLocalIdx.forEach(gIdx => {
                    flatCoord.push(vm.vertices[gIdx * 2], vm.vertices[gIdx * 2 + 1]);
                });
                const tris = earcut(flatCoord, holes);
                tris.forEach(tIdx => polyIndices.push(ptsLocalIdx[tIdx]));
            }

            // 2. LIGNES (STROKE)
            rings.forEach(ring => {
                if (ring.length < 2) return;
                // On utilise la même logique de découpe que getThickLineGeometry mais avec le GlobalLineManager
                let pathSegments = [];
                let currentPath = [];
                for (let j = 0; j < ring.length - 1; j++) {
                    const pt1 = ring[j], pt2 = ring[j + 1];
                    const dLon = Math.abs(pt1[0] - pt2[0]);
                    if (dLon > 180) {
                        currentPath.push(pt1);
                        if (currentPath.length >= 2) pathSegments.push(currentPath);
                        currentPath = [];
                        continue;
                    }
                    // Simplification : on ne subdivise pas ici pour rester léger, 
                    // mais on pourrait le faire si les segments sont trop longs.
                    currentPath.push(pt1);
                }
                if (currentPath.length > 0) {
                    currentPath.push(ring[ring.length - 1]);
                    if (currentPath.length >= 2) pathSegments.push(currentPath);
                }

                pathSegments.forEach(path => {
                    const N = path.length;
                    const pathGlobalIdx = path.map(pt => {
                        const latMerc = Math.max(-85.051128, Math.min(85.051128, pt[1]));
                        const pxM = projMercator([pt[0], latMerc]);
                        return vm.getOrCreate(pxM);
                    });
                    const isClosed = (pathGlobalIdx[0] === pathGlobalIdx[N - 1]);
                    const loopLen = isClosed ? N - 1 : N;

                    for (let i = 0; i < loopLen; i++) {
                        let pIdx = i === 0 ? (isClosed ? loopLen - 1 : 0) : i - 1;
                        let cIdx = i;
                        let nIdx = i === loopLen - 1 ? (isClosed ? 0 : loopLen - 1) : i + 1;

                        const strokeBaseIdx = lm.getOrCreateVertices(pathGlobalIdx[cIdx], pathGlobalIdx[pIdx], pathGlobalIdx[nIdx]);

                        if (i < loopLen - 1 || isClosed) {
                            let nextI = i === loopLen - 1 ? 0 : i + 1;
                            const nextStrokeBaseIdx = lm.getOrCreateVertices(pathGlobalIdx[nextI], pathGlobalIdx[cIdx], pathGlobalIdx[nextI === loopLen - 1 && isClosed ? 0 : (nextI === loopLen - 1 ? nextI : nextI + 1)]);

                            // 2 triangles (6 indices)
                            lineIndices.push(strokeBaseIdx, strokeBaseIdx + 1, nextStrokeBaseIdx);
                            lineIndices.push(strokeBaseIdx + 1, nextStrokeBaseIdx + 1, nextStrokeBaseIdx);
                        }
                    }
                });
            });
        });
        features[idx] = null;
    });

    console.log(`  Dédoublonnage terminé. Sommets uniques: ${vm.vertices.length / 2}, Sommets de ligne: ${lm.vertexCount}`);

    return {
        polyPos: Buffer.from(new Float32Array(vm.vertices).buffer),
        polyIndices: Buffer.from(new Uint32Array(polyIndices).buffer),
        lineP: Buffer.from(new Float32Array(lm.p).buffer),
        linePr: Buffer.from(new Int16Array(lm.pr).buffer), // Delta Int16
        lineN: Buffer.from(new Int16Array(lm.n).buffer),   // Delta Int16
        lineSides: Buffer.from(new Float32Array(lm.sides).buffer),
        lineIndices: Buffer.from(new Uint32Array(lineIndices).buffer)
    };
}

console.log(`Lecture de ${inputFile}...`);
const start = Date.now();
const raw = processGeoJSON(geojson);
const duration = (Date.now() - start) / 1000;
console.log(`Gomtrie calcule en ${duration.toFixed(2)}s.`);

const header = {
    polyCount: raw.polyPos.length / 8,      // 2 floats (8 bytes) per vertex
    polyIndexCount: raw.polyIndices.length / 4, // 1 uint32 (4 bytes) per index
    lineCount: raw.lineSides.length / 4,   // 1 float (4 bytes) per vertex
    indexCount: raw.lineIndices.length / 4, // 1 uint32 (4 bytes) per index
    deltaScale: 1e6, // Échelle des deltas
    offsets: {
        poly: 0,
        polyIndices: raw.polyPos.length,
        lineP: raw.polyPos.length + raw.polyIndices.length,
        linePr: raw.polyPos.length + raw.polyIndices.length + raw.lineP.length,
        lineN: raw.polyPos.length + raw.polyIndices.length + raw.lineP.length + raw.linePr.length,
        lineSides: raw.polyPos.length + raw.polyIndices.length + raw.lineP.length + raw.linePr.length + raw.lineN.length,
        lineIndices: raw.polyPos.length + raw.polyIndices.length + raw.lineP.length + raw.linePr.length + raw.lineN.length + raw.lineSides.length
    }
};

const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');

// Padding pour aligner la suite sur 4 octets (multiple de 4 pour les Float32Array)
const padding = (4 - (headerBuf.length % 4)) % 4;
const paddedHeaderBuf = Buffer.concat([headerBuf, Buffer.alloc(padding, 32)]); // 32 = espace

const magic = Buffer.from('GEOB');
const headerLenBuf = Buffer.alloc(4);
headerLenBuf.writeUInt32LE(paddedHeaderBuf.length, 0);

const finalBuf = Buffer.concat([
    magic,
    headerLenBuf,
    paddedHeaderBuf,
    raw.polyPos,
    raw.polyIndices,
    raw.lineP,
    raw.linePr,
    raw.lineN,
    raw.lineSides,
    raw.lineIndices
]);

console.log(`Compression du binaire (${(finalBuf.length / 1024 / 1024).toFixed(2)} Mo)...`);
const compressedBuf = zlib.gzipSync(finalBuf, { level: 9 });

fs.writeFileSync(outputFile, compressedBuf);
console.log(`Fichier généré : ${outputFile} (${(compressedBuf.length / 1024 / 1024).toFixed(2)} Mo)`);

// Mise  jour de l'index
let index = [];
if (fs.existsSync(indexFile)) {
    index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
}
if (!index.includes(baseName)) {
    index.push(baseName);
    fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
    console.log(`Index mis  jour dans ${indexFile}.`);
}
