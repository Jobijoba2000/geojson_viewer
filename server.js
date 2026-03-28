import express from 'express';
import cors from 'cors';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3005;

app.use(cors());
app.use(express.json());

// Route spécifique pour servir les fichiers .bin avec compression GZip
app.get('**/*.bin', (req, res, next) => {
    const filePath = path.join(__dirname, req.path);
    if (fs.existsSync(filePath)) {
        res.set('Content-Encoding', 'gzip');
        res.set('Content-Type', 'application/octet-stream');
        res.sendFile(filePath);
    } else {
        next();
    }
});

app.use(express.static(__dirname));

const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

app.get('/api/download', async (req, res) => {
    const { url } = req.query;

    if (!url) {
        return res.status(400).json({ error: 'URL is required' });
    }

    try {
        const urlObj = new URL(url);

        // Basic SSRF protection
        if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
            return res.status(400).json({ error: 'Only http and https protocols are allowed' });
        }

        const forbiddenHosts = ['localhost', '127.0.0.1', '0.0.0.0', '::1'];
        if (forbiddenHosts.includes(urlObj.hostname.toLowerCase())) {
            return res.status(403).json({ error: 'Access to local resources is forbidden' });
        }

        // Create a filename from the URL
        let filename = path.basename(urlObj.pathname);
        if (!filename.endsWith('.json') && !filename.endsWith('.geojson')) {
            filename += '.geojson';
        }

        // Add a simple hash to avoid collisions if multiple URLs have the same basename
        const hash = Buffer.from(url).toString('base64').substring(0, 8).replace(/[^a-z0-9]/gi, '_');
        filename = `${hash}_${filename}`;

        const filePath = path.join(UPLOADS_DIR, filename);

        if (fs.existsSync(filePath)) {
            console.log(`Using cached file: ${filename}`);
            return res.json({ path: `uploads/${filename}` });
        }

        console.log(`Downloading: ${url}`);
        const response = await axios.get(url, { responseType: 'stream' });
        const writer = fs.createWriteStream(filePath);

        response.data.pipe(writer);

        writer.on('finish', () => {
            console.log(`Saved to: ${filePath}`);
            res.json({ path: `uploads/${filename}` });
        });

        writer.on('error', (err) => {
            console.error('Writer error:', err);
            res.status(500).json({ error: 'Failed to save file' });
        });

    } catch (error) {
        console.error('Download error:', error.message);
        res.status(500).json({ error: `Failed to download: ${error.message}` });
    }
});

app.listen(PORT, () => {
    console.log(`GeoJSON Viewer Server running at http://localhost:${PORT}`);
    console.log(`Serving frontend from ${__dirname}`);
});
