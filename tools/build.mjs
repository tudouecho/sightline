/**
 * 打包为可直接双击运行的经典脚本（IIFE），把 Three.js 与全部源码打进 dist/app.js。
 * 运行：node tools/build.mjs
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const candidates = [
  process.env.ESBUILD_BIN,
  join(root, "node_modules/.bin/esbuild"),
].filter(Boolean);
const bin = candidates.find((p) => existsSync(p));
if (!bin) {
  console.error("未找到 esbuild。请安装 esbuild 或设置 ESBUILD_BIN 环境变量后重试。");
  process.exit(1);
}
mkdirSync(join(root, "dist"), { recursive: true });
const minify = !process.argv.includes("--no-minify");
const args = [
  join(root, "src/main.js"),
  "--bundle",
  "--format=iife",
  "--target=es2020",
  "--legal-comments=inline",
  `--outfile=${join(root, "dist/app.js")}`,
  ...(minify ? ["--minify"] : []),
];
const result = spawnSync(bin, args, { stdio: "inherit" });
if (result.status !== 0) process.exit(result.status || 1);
console.log(`✓ dist/app.js 已生成（${minify ? "minified" : "unminified"}）`);
