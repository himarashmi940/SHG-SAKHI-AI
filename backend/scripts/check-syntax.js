import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

function javascriptFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return javascriptFiles(path)
    return entry.isFile() && path.endsWith('.js') ? [path] : []
  })
}

const root = resolve('src')
const files = [...javascriptFiles(root), ...javascriptFiles(resolve('test'))]
let failed = false

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' })
  if (result.error) {
    console.error(`Could not check ${file}:`, result.error)
    failed = true
  } else if (result.status !== 0) {
    failed = true
  }
}

if (failed) process.exitCode = 1
else console.info(`Syntax check passed for ${files.length} JavaScript files.`)
