// Check plugin.json and skills/ against the Agent Plugins 1.0.0 manifest rules
// that Capy's plugin loader enforces, so a broken manifest fails here instead
// of in the importer.
import fs from "node:fs";
import path from "node:path";

const schema = {
  properties: ["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"],
  required: ["$schema", "name"],
};

let failed = 0;
const check = (name, ok, detail = "") => {
  if (ok) console.log(`ok: ${name}`);
  else {
    failed += 1;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

const manifestPath = process.argv[2] ?? "plugin.json";
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const keys = Object.keys(manifest);

check("every manifest key is allowed", keys.every((k) => schema.properties.includes(k)), keys.filter((k) => !schema.properties.includes(k)).join(", "));
check("required keys present", schema.required.every((k) => k in manifest), schema.required.filter((k) => !(k in manifest)).join(", "));
check("$schema matches the 1.0.0 manifest schema", manifest.$schema === "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", String(manifest.$schema));
check("name matches the spec pattern", /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(manifest.name) && manifest.name.length <= 64, manifest.name);
check("extensions is an object of objects", Object.values(manifest.extensions ?? {}).every((v) => v && typeof v === "object" && !Array.isArray(v)));
check("no hooks key until the importer accepts one", !("hooks" in (manifest.extensions?.["ai.capy"] ?? {})));

const skillsDir = "skills";
const names = fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir).filter((n) => fs.statSync(path.join(skillsDir, n)).isDirectory()) : [];
check("skills/ exists with at least one skill", names.length > 0, names.join(", "));
for (const name of names) {
  check(`skill folder name ${name} is valid`, /^[a-z0-9-]{1,64}$/.test(name));
  const file = path.join(skillsDir, name, "SKILL.md");
  if (!fs.existsSync(file)) {
    check(`skills/${name}/SKILL.md exists`, false);
    continue;
  }
  const text = fs.readFileSync(file, "utf8");
  const front = text.match(/^---\n([\s\S]*?)\n---/);
  check(`skills/${name}/SKILL.md has frontmatter`, !!front);
  const description = front?.[1].match(/^description:\s*(.+)$/m)?.[1] ?? "";
  check(`skills/${name} description is present and under 1024 chars`, description.length > 0 && description.length <= 1024, `${description.length} chars`);
}

console.log(failed === 0 ? "manifest: all checks passed" : `manifest: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
