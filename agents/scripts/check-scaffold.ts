import { readFileSync } from "node:fs";

const files = ["tools.ts", "omega.capabilities.json", "skills.ts"];
// Generated tool and skill placeholders are release blockers; reviewed implementations clear these markers.
const markers = [
  "replaceBeforeProduction: true",
  "omega-init-scaffold",
  "scaffoldStatus",
  "Generated skill manifests",
  "0.0.0-omega-init",
  "Replace with a reviewed manifest before release."
];
const findings = files.flatMap((file) => {
  let content = "";
  try {
    content = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return markers
    .filter((marker) => content.includes(marker))
    .map((marker) => ({ file, marker }));
});

if (findings.length > 0 && process.env.OMEGA_ALLOW_SCAFFOLD_TOOLS !== "1") {
  console.error("Generated scaffold placeholders are still present. Replace tool/skill implementations and their capability metadata before production release.");
  for (const finding of findings) {
    console.error(`- ${finding.file}: ${finding.marker}`);
  }
  console.error("Set OMEGA_ALLOW_SCAFFOLD_TOOLS=1 only for local experiments.");
  process.exitCode = 1;
} else {
  console.log("No blocking scaffold tool markers found.");
}
