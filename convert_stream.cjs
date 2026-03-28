/**
 * convert_stream.cjs - Conversion GeoJSON énorme -> Binaire pour geojson_viewer
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const earcut = require('earcut').default;
const d3 = require('d3');

const inputFile = process.argv[2];
if (!inputFile) {
    console.error("Usage: node convert_stream.cjs <file.geojson>");
    process.exit(1);
}

if (!fs.existsSync(inputFile)) {
    console.error(`Erreur: Fichier introuvable : ${inputFile}`);
    process.exit(1);
}

const baseName = path.basename(inputFile, path.extname(inputFile));
const outputFolder = path.join(__dirname, 'data');
const outputFile = path.join(outputFolder, `${baseName}.bin`);
const indexFile = path.join(outputFolder, 'index.json');

if (!fs.existsSync(outputFolder)) fs.mkdirSync(outputFolder);

const projMercator = d3.geoMercator().scale(120).translate([0, 0]);

class GlobalVertexManager {
    constructor(precision = 1e7) {
        this.precision = precision;
        this.vertexMap = new Map();
        this.vertices = [];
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
        const vMin = Math.min(prevIdx, nextIdx);
        const vMax = Math.max(prevIdx, nextIdx);
        const key = `${currIdx}_${vMin}_${vMax}`;
        if (this.lineVertexMap.has(key)) return this.lineVertexMap.get(key);

        const startIdx = this.vertexCount;
        const p_val = [this.vm.vertices[currIdx * 2], this.vm.vertices[currIdx * 2 + 1]];
        const pr_val = [this.vm.vertices[vMin * 2], this.vm.vertices[vMin * 2 + 1]];
        const n_val = [this.vm.vertices[vMax * 2], this.vm.vertices[vMax * 2 + 1]];
        const SCALE = 1e6;

        for (let side of [1, -1]) {
            this.p.push(p_val[0], p_val[1]);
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

async function processGeoJSONStream(filePath) {
    const vm = new GlobalVertexManager();
    const lm = new GlobalLineManager(vm);
    let polyIndices = [];
    let lineIndices = [];

    const rl = readline.createInterface({
        input: fs.createReadStream(filePath, { encoding: 'utf8' }),
        crlfDelay: Infinity
    });

    console.log('Lecture du fichier en streaming...');
    let count = 0;

    for await (const line of rl) {
        if (!line.trim() || line.includes('"type": "FeatureCollection"') || line.includes('[') || line.includes(']')) continue;

        let feature;
        try {
            feature = JSON.parse(line.replace(/,$/, '')); // enlever la virgule finale si elle existe
        } catch (e) {
            continue;
        }

        if (!feature.geometry) continue;
        count++;
        if (count % 1000 === 0) console.log(`  Progrès: ${count} entités...`);

        const ringSets = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] :
                         (feature.geometry.type === 'MultiPolygon' ? feature.geometry.coordinates : []);

        ringSets.forEach(rings => {
            // POLYGONES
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
            if (ptsLocalIdx.length >= 3) {
                const flatCoord = [];
                ptsLocalIdx.forEach(gIdx => flatCoord.push(vm.vertices[gIdx * 2], vm.vertices[gIdx * 2 + 1]));
                const tris = earcut(flatCoord, holes);
                tris.forEach(tIdx => polyIndices.push(ptsLocalIdx[tIdx]));
            }

            // LIGNES
            rings.forEach(ring => {
                if (ring.length < 2) return;
                const pathGlobalIdx = ring.map(pt => {
                    const latMerc = Math.max(-85.051128, Math.min(85.051128, pt[1]));
                    const pxM = projMercator([pt[0], latMerc]);
                    return vm.getOrCreate(pxM);
                });
                const N = pathGlobalIdx.length;
                const isClosed = pathGlobalIdx[0] === pathGlobalIdx[N - 1];
                const loopLen = isClosed ? N - 1 : N;

                for (let i = 0; i < loopLen; i++) {
                    let pIdx = i === 0 ? (isClosed ? loopLen - 1 : 0) : i - 1;
                    let cIdx = i;
                    let nIdx = i === loopLen - 1 ? (isClosed ? 0 : loopLen - 1) : i + 1;

                    const strokeBaseIdx = lm.getOrCreateVertices(pathGlobalIdx[cIdx], pathGlobalIdx[pIdx], pathGlobalIdx[nIdx]);

                    if (i < loopLen - 1 || isClosed) {
                        let nextI = i === loopLen - 1 ? 0 : i + 1;
                        const nextStrokeBaseIdx = lm.getOrCreateVertices(pathGlobalIdx[nextI], pathGlobalIdx[cIdx], pathGlobalIdx[nextI === loopLen - 1 && isClosed ? 0 : (nextI === loopLen - 1 ? nextI : nextI + 1)]);
                        lineIndices.push(strokeBaseIdx, strokeBaseIdx + 1, nextStrokeBaseIdx);
                        lineIndices.push(strokeBaseIdx + 1, nextStrokeBaseIdx + 1, nextStrokeBaseIdx);
                    }
                }
            });
        });
    }

    console.log(`Total entités traitées: ${count}`);
    return {
        polyPos: Buffer.from(new Float32Array(vm.vertices).buffer),
        polyIndices: Buffer.from(new Uint32Array(polyIndices).buffer),
        lineP: Buffer.from(new Float32Array(lm.p).buffer),
        linePr: Buffer.from(new Int16Array(lm.pr).buffer),
        lineN: Buffer.from(new Int16Array(lm.n).buffer),
        lineSides: Buffer.from(new Float32Array(lm.sides).buffer),
        lineIndices: Buffer.from(new Uint32Array(lineIndices).buffer)
    };
}

(async () => {
    const start = Date.now();
    const raw = await processGeoJSONStream(inputFile);
    const duration = (Date.now() - start) / 1000;
    console.log(`Géométrie calculée en ${duration.toFixed(2)}s.`);

    const header = {
        polyCount: raw.polyPos.length / 8,
        polyIndexCount: raw.polyIndices.length / 4,
        lineCount: raw.lineSides.length / 4,
        indexCount: raw.lineIndices.length / 4,
        deltaScale: 1e6
    };

    const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
    const padding = (4 - (headerBuf.length % 4)) % 4;
    const paddedHeaderBuf = Buffer.concat([headerBuf, Buffer.alloc(padding, 32)]);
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

    // Mise à jour de l'index
    let index = [];
    if (fs.existsSync(indexFile)) index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    if (!index.includes(baseName)) {
        index.push(baseName);
        fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
        console.log(`Index mis à jour dans ${indexFile}.`);
    }
})();