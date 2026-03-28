const fs = require('fs');
const path = 'c:/Users/Romuald/prog/world-map-webgl/world-map-webgl-v2/geojson_viewer/geojson/osm-countries-0-00001.geojson';
const content = fs.readFileSync(path, 'utf8');
const data = JSON.parse(content);

const innerTags = new Set();
const boundaries = new Set();
const adminLevels = new Set();
const maritimes = new Set();

data.features.forEach(f => {
    const t = f.properties.tags || {};
    Object.keys(t).forEach(k => innerTags.add(k));
    if (t.boundary) boundaries.add(t.boundary);
    if (t.admin_level) adminLevels.add(t.admin_level);
    if (t.maritime) maritimes.add(t.maritime);
});

console.log('Unique Tag Keys:', Array.from(innerTags).sort());
console.log('Boundary values:', Array.from(boundaries));
console.log('Admin Level values:', Array.from(adminLevels));
console.log('Maritime values:', Array.from(maritimes));
