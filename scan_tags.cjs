const fs = require('fs');
const path = 'c:/Users/Romuald/prog/world-map-webgl/world-map-webgl-v2/geojson_viewer/geojson/osm-countries-0-00001.geojson';
const content = fs.readFileSync(path, 'utf8');
const data = JSON.parse(content);

const tags = new Set();
const boundaries = new Set();
const adminLevels = new Set();

data.features.forEach(f => {
    Object.keys(f.properties).forEach(k => tags.add(k));
    if (f.properties.boundary) boundaries.add(f.properties.boundary);
    if (f.properties.admin_level) adminLevels.add(f.properties.admin_level);
});

console.log('Unique Property Keys:', Array.from(tags).sort());
console.log('Boundary values:', Array.from(boundaries));
console.log('Admin Level values:', Array.from(adminLevels));
