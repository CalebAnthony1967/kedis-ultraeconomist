import fs from 'node:fs';
import path from 'node:path';
import base44 from '@base44/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const API_ROOT = path.resolve(process.cwd(), 'api');

function createLocalApiPlugin(mode) {
  return {
    name: 'kedis-local-api-routes',
    apply: 'serve',
    configureServer(server) {
      const env = loadEnv(mode, process.cwd(), '');
      for (const [key, value] of Object.entries(env)) {
        if (process.env[key] === undefined) {
          process.env[key] = value;
        }
      }

      server.middlewares.use(async (req, res, next) => {
        try {
          const urlObj = new URL(req.url || '/', 'http://localhost');
          const pathname = urlObj.pathname;

          if (!pathname.startsWith('/api/') || pathname.startsWith('/api/_lib/')) {
            return next();
          }

          const relPath = pathname.replace(/^\/api\//, '').replace(/\.js$/, '');
          if (!relPath || relPath.includes('..')) {
            return next();
          }

          const candidateFile = path.resolve(API_ROOT, `${relPath}.js`);
          if (!candidateFile.startsWith(`${API_ROOT}${path.sep}`) || !fs.existsSync(candidateFile)) {
            return next();
          }

          const mod = await server.ssrLoadModule(`/api/${relPath}.js`);
          if (typeof mod?.default !== 'function') {
            return next();
          }

          req.query = Object.fromEntries(urlObj.searchParams.entries());

          if (req.method !== 'GET' && req.method !== 'HEAD' && req.body === undefined) {
            const chunks = [];
            for await (const chunk of req) {
              chunks.push(chunk);
            }
            const rawBody = Buffer.concat(chunks).toString('utf8').trim();
            if (rawBody) {
              try {
                req.body = JSON.parse(rawBody);
              } catch {
                req.body = rawBody;
              }
            } else {
              req.body = {};
            }
          }

          if (typeof res.status !== 'function') {
            res.status = (code) => {
              res.statusCode = code;
              return res;
            };
          }
          if (typeof res.json !== 'function') {
            res.json = (payload) => {
              if (!res.headersSent) {
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
              }
              res.end(JSON.stringify(payload));
              return res;
            };
          }
          if (typeof res.send !== 'function') {
            res.send = (payload) => {
              if (payload !== undefined && typeof payload === 'object' && !Buffer.isBuffer(payload)) {
                return res.json(payload);
              }
              res.end(payload === undefined ? '' : String(payload));
              return res;
            };
          }

          await mod.default(req, res);
        } catch (err) {
          if (!res.writableEnded) {
            const msg = String(err?.message || 'Local API middleware error');
            if (!res.headersSent) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: msg }));
            } else {
              const contentType = String(res.getHeader?.('Content-Type') || '');
              if (contentType.includes('text/event-stream')) {
                try {
                  res.write(`data: ${JSON.stringify({ type: 'error', message: msg })}\n\n`);
                  res.write('data: [DONE]\n\n');
                } catch {
                  // ignore socket write error
                }
              }
              try {
                res.end();
              } catch {
                // ignore socket close error
              }
            }
          }
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const inAiStudio = Boolean(process.env.CONTROL_PLANE_PORT);
  const disableHmr = process.env.DISABLE_HMR === 'true' || inAiStudio;
  const appPort = Number(process.env.DEFAULT_APP_PORT) || 3000;

  return {
    cacheDir: inAiStudio ? '/tmp/.vite' : 'node_modules/.vite',
    plugins: [
      createLocalApiPlugin(mode),
      base44({
        // Support for legacy code that imports the base44 SDK with @/integrations, @/entities, etc.
        // can be removed if the code has been updated to use the new SDK imports from @base44/sdk
        legacySDKImports: process.env.BASE44_LEGACY_SDK_IMPORTS === 'true',
        hmrNotifier: !disableHmr,
        navigationNotifier: true,
        analyticsTracker: true,
        visualEditAgent: !disableHmr,
      }),
      react(),
    ],
    optimizeDeps: {
      entries: ['index.html'],
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      chunkSizeWarningLimit: 5000,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/plotly.js-dist-min') || id.includes('node_modules/react-plotly.js')) {
              return 'plotly';
            }
            if (id.includes('node_modules/three')) {
              return 'three';
            }
            if (id.includes('node_modules/pdfjs-dist')) {
              return 'pdfjs';
            }
            if (id.includes('node_modules/xlsx') || id.includes('node_modules/docx') || id.includes('node_modules/mammoth')) {
              return 'docs';
            }
            if (id.includes('node_modules/recharts')) {
              return 'charts';
            }
            if (id.includes('node_modules/react') || id.includes('node_modules/react-dom') || id.includes('node_modules/react-router-dom')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/@supabase') || id.includes('node_modules/@tanstack')) {
              return 'vendor-data';
            }
          },
        },
      },
    },
    server: {
      port: appPort,
      host: '0.0.0.0',
      allowedHosts: true,
      // HMR is disabled in AI Studio.
      hmr: !disableHmr,
      // Disable Chokidar file watching in AI Studio to prevent startup stalls over FUSE.
      watch: disableHmr ? null : {},
    },
  };
});
