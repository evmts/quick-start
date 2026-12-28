import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'
import { onTestFinished, test } from 'vitest'

test('the counter budget requires its built entry even with a valid lazy chunk', () => {
	const dir = mkdtempSync(join(tmpdir(), 'quick-start-budget-'))
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
	const output = join(dir, 'dist')
	mkdirSync(join(dir, 'bench'))
	mkdirSync(join(output, 'assets'), { recursive: true })
	copyFileSync(new URL('./frontend.mjs', import.meta.url), join(dir, 'bench/frontend.mjs'))
	const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
	assert.ok(html.includes('/src/main.ts'))
	writeFileSync(join(output, 'index.html'), html.replace('/src/main.ts', '/assets/counter.js?v=1'))
	writeFileSync(join(output, 'assets/lazy.js'), 'export const lazy = true')
	const run = () =>
		spawnSync(execPath, ['--experimental-vm-modules', 'bench/frontend.mjs'], {
			cwd: dir,
			encoding: 'utf8',
		})
	const missing = run()
	assert.equal(missing.status, 1)
	assert.match(missing.stderr, /Missing or empty module/)
	assert.equal(missing.stdout, '')
	writeFileSync(join(output, 'assets/counter.js'), 'import "./lazy.js"')
	const built = run()
	assert.equal(built.status, 0, built.stderr)
	assert.equal(JSON.parse(built.stdout).scripts, 2)
	assert.equal(JSON.parse(built.stdout).samples.length, 5)

	// Spaces compress to almost nothing, so only the raw limit is passed.
	writeFileSync(join(output, 'assets/large.css'), ' '.repeat(1_600_000))
	const raw = run()
	assert.equal(raw.status, 1)
	assert.match(raw.stderr, /^rawBytes exceeds the frontend budget by \d+/m)
	assert.doesNotMatch(raw.stderr, /gzipBytes/)
	// Random bytes do not compress, so only the gzip limit is passed.
	writeFileSync(join(output, 'assets/large.css'), randomBytes(450_000))
	const gzip = run()
	assert.equal(gzip.status, 1)
	assert.match(gzip.stderr, /^gzipBytes exceeds the frontend budget by \d+/m)
	assert.doesNotMatch(gzip.stderr, /rawBytes/)
})
