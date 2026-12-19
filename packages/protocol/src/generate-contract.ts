import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateContractFiles } from "./contract";
import { generateVectorFiles } from "./vectors";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMAS_DIR = join(PACKAGE_ROOT, "schemas");
const VECTORS_DIR = join(PACKAGE_ROOT, "vectors");

async function listExistingFiles(dir: string, root: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }

  const paths: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      paths.push(...(await listExistingFiles(full, root)));
    } else if (entry.isFile()) {
      paths.push(relative(root, full).split("\\").join("/"));
    }
  }
  return paths.sort();
}

export async function checkContractDrift(
  schemasDir: string = SCHEMAS_DIR,
): Promise<{ ok: boolean; diffs: string[] }> {
  const expected = generateContractFiles();
  const existing = await listExistingFiles(schemasDir, schemasDir);
  const diffs: string[] = [];

  for (const [relPath, expectedContent] of expected) {
    const fullPath = join(schemasDir, relPath);
    let actualContent: string;
    try {
      actualContent = await readFile(fullPath, "utf8");
    } catch {
      diffs.push(`missing: ${relPath}`);
      continue;
    }
    if (actualContent !== expectedContent) {
      diffs.push(`drifted: ${relPath}`);
    }
  }

  for (const relPath of existing) {
    if (!expected.has(relPath)) {
      diffs.push(`unexpected: ${relPath}`);
    }
  }

  return { ok: diffs.length === 0, diffs };
}

export async function writeContractFiles(schemasDir: string = SCHEMAS_DIR): Promise<string[]> {
  const expected = generateContractFiles();
  const written: string[] = [];
  for (const [relPath, content] of expected) {
    const fullPath = join(schemasDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
    written.push(relPath);
  }
  return written;
}

export async function checkVectorDrift(
  vectorsDir: string = VECTORS_DIR,
): Promise<{ ok: boolean; diffs: string[] }> {
  const expected = await generateVectorFiles();
  const existing = await listExistingFiles(vectorsDir, vectorsDir);
  const diffs: string[] = [];

  for (const [relPath, expectedContent] of expected) {
    const fullPath = join(vectorsDir, relPath);
    let actualContent: string;
    try {
      actualContent = await readFile(fullPath, "utf8");
    } catch {
      diffs.push(`missing: ${relPath}`);
      continue;
    }
    if (actualContent !== expectedContent) {
      diffs.push(`drifted: ${relPath}`);
    }
  }

  for (const relPath of existing) {
    if (!expected.has(relPath)) {
      diffs.push(`unexpected: ${relPath}`);
    }
  }

  return { ok: diffs.length === 0, diffs };
}

export async function writeVectorFiles(vectorsDir: string = VECTORS_DIR): Promise<string[]> {
  const expected = await generateVectorFiles();
  const written: string[] = [];
  for (const [relPath, content] of expected) {
    const fullPath = join(vectorsDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
    written.push(relPath);
  }
  return written;
}

if (import.meta.main) {
  const checkOnly = process.argv.includes("--check");
  if (checkOnly) {
    const [schemaResult, vectorResult] = await Promise.all([
      checkContractDrift(),
      checkVectorDrift(),
    ]);
    if (!schemaResult.ok || !vectorResult.ok) {
      if (!schemaResult.ok) {
        console.error("USP contract schemas are out of sync with packages/protocol/src:");
        for (const diff of schemaResult.diffs) {
          console.error(`  - ${diff}`);
        }
      }
      if (!vectorResult.ok) {
        console.error("USP hash vectors are out of sync with packages/protocol/src:");
        for (const diff of vectorResult.diffs) {
          console.error(`  - ${diff}`);
        }
      }
      console.error("Run `bun run --cwd packages/protocol generate:contract` to regenerate.");
      process.exit(1);
    }
    const vectorCount = (await generateVectorFiles()).size;
    console.log(
      `USP contract verified (${String(generateContractFiles().size)} schema files, ${String(vectorCount)} vector files).`,
    );
  } else {
    const [writtenSchemas, writtenVectors] = await Promise.all([
      writeContractFiles(),
      writeVectorFiles(),
    ]);
    console.log(
      `Generated ${String(writtenSchemas.length)} USP contract schema files in schemas/ and ${String(writtenVectors.length)} vector files in vectors/.`,
    );
  }
}
