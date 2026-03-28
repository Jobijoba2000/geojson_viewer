const fs = require('fs');
const path = 'c:/Users/Romuald/prog/world-map-webgl/world-map-webgl-v2/geojson_viewer/geojson/osm-countries-0-00001.geojson';
const content = fs.readFileSync(path, 'utf8');
const data = JSON.parse(content);
console.log('Total features:', data.features.length);
for (let i = 0; i < Math.min(5, data.features.length); i++) {
    console.log(`Feature ${i} properties:`, JSON.stringify(data.features[i].properties, null, 2));
}
