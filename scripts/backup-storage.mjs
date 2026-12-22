// Downloads every file in the procurement-docs bucket into a folder, keeping the paths.
// A database dump holds only the file list, not the files, so the nightly backup runs this too.
// Usage: SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_KEY=... node scripts/backup-storage.mjs <out dir>
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY, out = process.argv[2];
const BUCKET = "procurement-docs";
if (!url || !key || !out) { console.error("Set SUPABASE_URL and SUPABASE_SERVICE_KEY and give an output folder"); process.exit(2); }
const headers = { apikey: key, authorization: `Bearer ${key}` };

async function list(prefix) {
  const files = [];
  for (let offset = 0; ; offset += 1000) {
    const r = await fetch(`${url}/storage/v1/object/list/${BUCKET}`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }),
    });
    if (!r.ok) throw new Error(`list ${prefix}: ${r.status} ${await r.text()}`);
    const page = await r.json();
    for (const e of page) {
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) files.push(...await list(path)); else files.push(path);
    }
    if (page.length < 1000) return files;
  }
}

const files = await list("");
let bytes = 0;
for (const path of files) {
  const r = await fetch(`${url}/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, { headers });
  if (!r.ok) throw new Error(`download ${path}: ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await mkdir(dirname(join(out, path)), { recursive: true });
  await writeFile(join(out, path), buf);
  bytes += buf.length;
}
console.log(`storage: ${files.length} files, ${bytes} bytes`);
