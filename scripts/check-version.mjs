// The version is set in package.json (the app, the installers and tauri.conf.json read it from there) and repeated
// once for Rust in Cargo.toml's [workspace.package]. npm test fails when the two differ.
import fs from 'node:fs'

const npm = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const cargo = /\[workspace\.package\][^[]*?\nversion\s*=\s*"([^"]+)"/.exec(fs.readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8'))?.[1]
if (npm !== cargo) {
  console.error(`Version mismatch: package.json says ${npm}, Cargo.toml's [workspace.package] says ${cargo}. Make them the same.`)
  process.exit(1)
}
console.log(`version ${npm} (package.json and Cargo.toml agree)`)
