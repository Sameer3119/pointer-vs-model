import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.join(__dirname, 'models');

// Only the active Mixamo clips are bundled into dist/models to keep deployments fast and lean.
const ACTIVE_MODELS = [
  'Idle.fbx',
  'Idle 2.fbx',
  'Running.fbx',
  'Running Turn 180.fbx',
  'Change Direction.fbx',
  'Running Tired.fbx',
  'Drunk Running Left Turn.fbx',
  'Jab Cross.fbx',
  'Fist Fight A.fbx',
  'Zombie Reaction Hit.fbx',
  'Laughing.fbx'
];

function computeAssetVersions() {
  const versions = {};
  for (const file of ACTIVE_MODELS) {
    const full = path.join(MODELS_DIR, file);
    if (!fs.existsSync(full)) continue;
    const data = fs.readFileSync(full);
    versions[file] = crypto.createHash('sha256').update(data).digest('hex').slice(0, 10);
  }
  return versions;
}

function modelsAssetPlugin() {
  const serveModels = (req, res, next) => {
    const rawUrl = (req.url || '').split('?')[0];
    const modelsIdx = rawUrl.indexOf('/models/');
    if (modelsIdx < 0) return next();
    const relName = decodeURIComponent(rawUrl.slice(modelsIdx + '/models/'.length));
    const safeName = path.basename(relName);
    const full = path.join(MODELS_DIR, safeName);
    if (!full.startsWith(MODELS_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.statusCode = 404;
      res.end('Model not found');
      return;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    fs.createReadStream(full).pipe(res);
  };

  return {
    name: 'practical-human-models',
    configureServer(server) {
      server.middlewares.use(serveModels);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveModels);
    },
    closeBundle() {
      const outDir = path.join(__dirname, 'dist', 'models');
      fs.mkdirSync(outDir, { recursive: true });
      for (const file of ACTIVE_MODELS) {
        const src = path.join(MODELS_DIR, file);
        if (!fs.existsSync(src)) {
          throw new Error(`Missing required active FBX asset: models/${file}`);
        }
        fs.copyFileSync(src, path.join(outDir, file));
      }
    }
  };
}

export default defineConfig({
  base: '/pointer-vs-model/',
  publicDir: 'public',
  plugins: [modelsAssetPlugin()],
  define: {
    __ASSET_VERSIONS__: JSON.stringify(computeAssetVersions())
  },
  server: {
    port: 5173,
    strictPort: false
  },
  preview: {
    port: 4173,
    strictPort: false
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'three',
              test: /node_modules[\\/]three[\\/]/
            }
          ]
        }
      }
    }
  }
});
