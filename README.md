# Antigravity Bot

A local-first, multi-bot desktop & mobile PWA companion powered by Google Antigravity Agent Communication Protocol (ACP).

## Architecture

- **Server (`server/`)**: Node.js + TypeScript + Fastify + SQLite (`better-sqlite3`). Exposes REST API, SSE sync stream (`/api/sync/stream`), and acts as local hub.
- **Web (`web/`)**: React 19 + TypeScript + Vite + TailwindCSS. Responsive desktop modal and standalone iOS/Android PWA views.
- **ACP Integration**: Connects to the local Antigravity server agent runner.

## Development

```bash
# Install dependencies
npm install

# Run tests
npm test

# Build server and web client
npm run build

# Start local server
npm start
```

## License

MIT
