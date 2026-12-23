import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { initObs, log } from './obs.ts';
import { VERSION } from './version.ts';

const port = Number(process.env.PORT) || 3000;
// On the deployment HOST=127.0.0.1: only Caddy, on the same machine, reaches the API (docs/deploy.md).
const host = process.env.HOST || '0.0.0.0';
const db = openDb();
initObs(db, 'api');
createApp(db).listen(port, host, () => {
  log('info', 'api started', { host, port, commit: VERSION.commit });
});
