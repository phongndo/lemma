import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";
import { finish, record } from "../../../packages/core/bench/budgets.ts";

/**
 * The web app's built entry chunk, raw and compressed as the host serves it (brotli at quality 10, gzip at level 9,
 * as the build writes the copies beside each file), and the whole first load: the entry, the modules it preloads, and
 * its stylesheet, as `dist/index.html` names them. Reads `apps/web/dist`, so build it first (`pnpm web:size` does).
 *
 *   node apps/web/scripts/bundle-size.ts [dist]
 */

const dist = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "dist"));
const html = readFileSync(join(dist, "index.html"), "utf8");
const entry = /<script type="module"[^>]*\ssrc="\/([^"]+)"/.exec(html)?.[1];
if (entry === undefined) throw new Error(`${dist}/index.html names no module script`);
const linked = [...html.matchAll(/<link rel="(?:modulepreload|stylesheet)"[^>]*\shref="\/([^"]+)"/g)].map((match) => match[1]!);

const sizes = (file: string) => {
  const data = readFileSync(join(dist, file));
  return {
    raw: data.length,
    gzip: gzipSync(data, { level: zlib.Z_BEST_COMPRESSION }).length,
    brotli: brotliCompressSync(data, { params: { [zlib.BROTLI_PARAM_QUALITY]: 10, [zlib.BROTLI_PARAM_SIZE_HINT]: data.length } }).length,
  };
};
const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
const show = (name: string, size: ReturnType<typeof sizes>) =>
  console.log(`${name.padEnd(26)} ${kb(size.raw).padStart(11)} raw  ${kb(size.gzip).padStart(10)} gzip  ${kb(size.brotli).padStart(10)} brotli`);

const main = sizes(entry);
const load = [entry, ...linked].map(sizes).reduce((sum, size) => ({ raw: sum.raw + size.raw, gzip: sum.gzip + size.gzip, brotli: sum.brotli + size.brotli }));
show(`Entry chunk (${entry.replace(/^assets\//, "")})`, main);
show(`First load (${1 + linked.length} files)`, load);
record("Web entry chunk bytes", main.raw, "bytes");
record("Web entry chunk gzip bytes", main.gzip, "bytes");
record("Web entry chunk brotli bytes", main.brotli, "bytes");
record("Web first load bytes", load.raw, "bytes");
record("Web first load brotli bytes", load.brotli, "bytes");
finish("web-bundle", { entry, files: [entry, ...linked] });
