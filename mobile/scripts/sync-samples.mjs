// The iOS widget cannot import TypeScript, so it bundles a copy of the sample
// snapshots. Run after editing src/shared/samples.json.
import { copyFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
copyFileSync(join(root, 'src/shared/samples.json'), join(root, 'targets/widget/assets/samples.json'))
console.log('copied samples.json into targets/widget/assets')
