import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { app } from 'electron';

/**
 * Resolves an injectable script path (dev vs production) and caches its content.
 * Call once per script at construction time.
 */
export function loadInjectScript(filename: string): string {
  const prodPath = join(process.resourcesPath, 'scripts/inject/', filename);
  const scriptPath = existsSync(prodPath)
    ? prodPath
    : join(app.getAppPath(), 'scripts/inject/', filename);
  return readFileSync(scriptPath, 'utf-8');
}
