import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = join(root, "node_modules", "@capy", "plugin-sdk");

export function bootstrap() {
  if (!existsSync(target)) mkdirSync(target, { recursive: true });
  cpSync(join(root, "test", "stubs", "plugin-sdk"), target, { recursive: true });
  return target;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`stubbed @capy/plugin-sdk at ${bootstrap()}`);
}
