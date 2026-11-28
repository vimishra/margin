// Records how js-yaml writes front matter, for the Rust server's test (crates/margin-server/tests/yaml.rs): a mix of
// real-looking headers and strings chosen to hit every quoting rule. Run with --write to re-record.
import fs from 'node:fs'
import yaml from 'js-yaml'

let seed = 7
const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 2147483648)
const pick = (a) => a[Math.floor(rand() * a.length)]
const atoms = ['a', 'Z', '0', '7', ' ', '  ', ':', ': ', '#', ' #', '-', '- ', '?', ',', '[', ']', '{', '}', '&', '*', '!', '|', '>', "'", '"', '%', '@', '`', '\n', '\t', '\\', 'é', '日本', '😀', '\u00a0', '\u2028', '\u0007', '.', 'e', 'x', 'true', 'null', '~', 'yes', '0x1F', '1e5', '.inf', '2026-11-28', '2026-11-28T10:00:00Z', '12:30', '<<', '=', 'b', 'o', '_']
const strings = new Set(['', 'plain', 'Meeting notes', '0123456789', '12e45', 'a1b2c3d4e5', '2026-10-29T16:33:39.966Z', 'yes', 'No', 'on', '1:20', 'true', 'TRUE', 'null', '~', '- item', 'key: value', 'a #b', 'a#b', 'trailing ', ' leading', 'multi\nline', 'ends\n', 'ends\n\n', '\n', ' indented\nnext', 'tab\there', '#tag', '@due', '[[Link]]', 'http://example.com/a?b=c#d', 'C:\\path', 'quote\'s', '"dq"', '0', '-1', '+1', '0b101', '0o17', '0x', '1.', '.5', '1_000', 'Ünïcödé', '\u0000', '\u0085', '\ufeff'])
while (strings.size < 3000) {
  let s = ''
  const n = 1 + Math.floor(rand() * 5)
  for (let i = 0; i < n; i++) s += pick(atoms)
  strings.add(s)
}
const cases = []
for (const s of strings) cases.push({ data: { id: 'abc', v: s }, out: '' })
for (const s of [...strings].slice(0, 400)) cases.push({ data: { [s || 'k']: 1 }, out: '' })
cases.push({ data: { id: 'x1', title: 'A: b', type: 'daily', tags: ['meeting', 'work stuff', '#x'], pinned: true, created: '2026-10-29T16:33:39.966Z', updated: '2026-11-23T07:23:38.930Z', view: 'canvas', rating: 5, score: 1.5, neg: -2, flag: false, nothing: null, list: [], obj: {}, nested: { a: 1, b: ['x', 'y'], c: { d: 'e' } }, deep: [['a', 'b'], { k: 'v', l: [1, 2] }], long: 'x'.repeat(300), big: 1e21 }, out: '' })
for (const c of cases) c.out = yaml.dump(c.data, { lineWidth: -1 })
fs.writeFileSync('crates/margin-server/tests/yaml-cases.json', JSON.stringify(cases))
console.log(`${cases.length} cases`)
