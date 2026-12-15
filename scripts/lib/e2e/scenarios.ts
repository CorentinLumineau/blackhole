import * as fs from 'fs';
import * as path from 'path';

// Scenario directory discovery, shared by the runner and the coverage inputs without pulling in
// the runner's test fixtures.

export const CHECKOUT_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const SCENARIOS_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'scenarios');

export function listScenarios(scenariosDir: string = SCENARIOS_DIR): string[] {
  return fs.readdirSync(scenariosDir).filter((id) => fs.existsSync(path.join(scenariosDir, id, 'scenario.json'))).sort();
}
