// Vite resolves the same TypeScript and plugin imports here as in the desktop launcher.
import { parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import { runnerImport } from 'vite';

const { module } = await runnerImport(join(import.meta.dirname, 'devPages.ts'), { configFile: false });
await module.watchPages(workerData, parentPort);
