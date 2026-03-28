# GeoJSON Viewer Pro (Autonome)

Cet outil permet de visualiser n'importe quel fichier GeoJSON via une URL. Il génère les données binaires (triangulation) à la volée sur votre carte graphique via WebGL.

## Installation

1. Allez dans le dossier :
   ```bash
   cd geojson_viewer
   ```

2. Installez les dépendances du serveur :
   ```bash
   npm install
   ```

## Lancement

1. Démarrez le serveur local :
   ```bash
   node server.js
   ```

2. Ouvrez votre navigateur sur :
   `http://localhost:3005`

## Fonctionnalités

- **Indépendant** : Ce dossier est autonome. Vous pouvez le copier ailleurs, il fonctionnera toujours (tant que vous avez Node.js).
- **Téléchargement auto** : Entrez une URL GeoJSON (ex: GitHub), le serveur le télécharge et le met en cache localement dans `uploads/`.
- **Projection Mercator** : Optimisé pour la performance.
- **Recentrage auto** : La vue s'ajuste automatiquement pour englober tout le GeoJSON chargé.
- **Bordures ajustables** : Utilisez le slider pour changer l'épaisseur.
- **Couleur #333** : Les polygones sont remplis par défaut avec cette couleur sombre.

## Dépendances (via CDN)
- Regl (WebGL)
- D3 (Géographie & Math)
- Earcut (Triangulation rapide)
