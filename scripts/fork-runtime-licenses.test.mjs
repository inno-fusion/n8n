import assert from 'node:assert/strict';
import test from 'node:test';

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
	componentFor,
	declaredLicenses,
	inventory,
	normalizeLicenseRefs,
	preserveRegistryTerms,
	runtimeSbom,
} from './fork-runtime-licenses.mjs';
import { renderSbom } from './licenses/render-licenses-md.mjs';

const registryPurl = 'pkg:npm/%40n8n/sandbox-client@0.1.1';

test('uses CycloneDX name for custom license references and retains text', () => {
	const license = { id: 'LicenseRef-n8n-enterprise', text: { content: 'Original terms' } };
	const sbom = normalizeLicenseRefs({
		components: [{ purl: 'pkg:npm/sdk@1.0.0', licenses: [{ license }] }],
	});
	assert.deepEqual(sbom.components[0].licenses, [
		{ license: { name: 'LicenseRef-n8n-enterprise', text: license.text } },
	]);
	assert.equal(license.id, 'LicenseRef-n8n-enterprise');
});

test('does not change real SPDX identifiers', () => {
	const sbom = { components: [{ licenses: [{ license: { id: 'MIT' } }] }] };
	assert.deepEqual(normalizeLicenseRefs(sbom), sbom);
});

test('preserves registry package terms instead of the modified workspace license', async () => {
	const text = await readFile(
		new URL('./licenses/fork/sandbox-client-0.1.1-LICENSE.md', import.meta.url),
		'utf8',
	);
	const terms = {
		[registryPurl]: {
			name: 'LicenseRef-n8n-sustainable-use',
			text,
			url: 'https://github.com/n8n-io/n8n-sandbox-service/blob/b9b4ee5995296b2d2c791a68711ed7e9886a0d57/LICENSE.md',
		},
	};
	const sbom = preserveRegistryTerms(
		{
			components: [
				{
					...componentFor({ name: '@n8n/sandbox-client', version: '0.1.1' }),
					licenses: [
						{
							license: {
								name: 'LicenseRef-n8n-sustainable-use',
								text: { content: 'Open Freedom License' },
							},
						},
					],
				},
			],
		},
		terms,
	);
	const license = sbom.components[0].licenses[0].license;
	assert.match(license.text.content, /Sustainable Use License/);
	assert.doesNotMatch(license.text.content, /Open Freedom/);
	const rendered = await renderSbom(sbom, {}, { skipFirstParty: () => false });
	assert.match(rendered.markdown, /@n8n\/sandbox-client 0\.1\.1/);
	assert.match(rendered.markdown, /Sustainable Use License/);
	assert.equal(rendered.summary.externalComponents, 1);
});

test('requires new evidence when the registry SDK version changes', () => {
	const component = componentFor({ name: '@n8n/sandbox-client', version: '0.2.0' });
	assert.throws(
		() =>
			preserveRegistryTerms(
				{ components: [component] },
				{ [registryPurl]: { name: 'LicenseRef-n8n-sustainable-use', text: 'Verified terms' } },
			),
		/Unverified registry license/,
	);
});

test('reads current and legacy license declarations from real manifests', () => {
	assert.deepEqual(declaredLicenses({ license: 'MIT' }), [{ expression: 'MIT' }]);
	assert.deepEqual(declaredLicenses({ license: { type: 'Apache-2.0' } }), [
		{ expression: 'Apache-2.0' },
	]);
	assert.deepEqual(declaredLicenses({ licenses: [{ type: 'MIT' }, { type: 'BSD-2-Clause' }] }), [
		{ expression: 'MIT' },
		{ expression: 'BSD-2-Clause' },
	]);
	assert.deepEqual(declaredLicenses({}), []);
});

test('encodes scoped package identity without changing the version', () => {
	const component = componentFor({ name: '@example/runtime', version: '1.2.3', license: 'MIT' });
	assert.equal(component.group, '@example');
	assert.equal(component.name, 'runtime');
	assert.equal(component.purl, 'pkg:npm/%40example/runtime@1.2.3');
	assert.equal(component['bom-ref'], component.purl);
});

test('keeps unscoped package identity intact', () => {
	assert.equal(componentFor({ name: 'runtime', version: '1.2.3' }).purl, 'pkg:npm/runtime@1.2.3');
});

test('inventories all four direct musl bindings and deduplicates pnpm links by realpath', async () => {
	const closure = await mkdtemp(path.join(os.tmpdir(), 'n8n-binding-inventory-'));
	try {
		const modules = path.join(closure, 'node_modules');
		const storePackage = path.join(modules, '.pnpm/runtime@1.0.0/node_modules/runtime');
		await mkdir(storePackage, { recursive: true });
		await writeFile(
			path.join(storePackage, 'package.json'),
			JSON.stringify({ name: 'runtime', version: '1.0.0', license: 'MIT' }),
		);
		await symlink(storePackage, path.join(modules, 'runtime'));
		await symlink('../absent-undici', path.join(path.dirname(storePackage), 'undici'));
		await symlink('absent-package', path.join(modules, 'optional-absent'));
		await symlink('absent-scope', path.join(modules, '@optional-absent'));
		await writeFile(path.join(modules, 'not-a-package.json'), '{}');
		await symlink('not-a-package.json', path.join(modules, 'not-a-package-link'));
		const names = [
			'canvas-linux-x64-musl',
			'canvas-linux-arm64-musl',
			'image-linux-x64-musl',
			'image-linux-arm64-musl',
		];
		for (const name of names) {
			const dir = path.join(modules, '@napi-rs', name);
			await mkdir(path.join(dir, 'test/fixture'), { recursive: true });
			await writeFile(
				path.join(dir, 'package.json'),
				JSON.stringify({ name: '@napi-rs/' + name, version: '1.0.0', license: 'MIT' }),
			);
			await writeFile(
				path.join(dir, 'test/fixture/package.json'),
				JSON.stringify({ name: 'not-a-runtime-package', version: '9.0.0' }),
			);
		}
		const { result, manifests } = await inventory(closure);
		assert.equal(manifests, 5);
		assert.equal(result.size, 5);
		for (const name of names) {
			assert.equal(
				result.get('pkg:npm/%40napi-rs/' + name + '@1.0.0').component.licenses[0].expression,
				'MIT',
			);
		}
	} finally {
		await rm(closure, { recursive: true, force: true });
	}
});

test('rejects incomplete package identity instead of creating fake attribution', () => {
	assert.throws(() => componentFor({ name: 'runtime' }));
	assert.throws(() => componentFor({ version: '1.2.3' }));
});

test('does not hide a physically present package with a missing manifest', async () => {
	const closure = await mkdtemp(path.join(os.tmpdir(), 'n8n-broken-package-'));
	try {
		await mkdir(path.join(closure, 'node_modules/.pnpm'), { recursive: true });
		await mkdir(path.join(closure, 'node_modules/broken-package'));
		await assert.rejects(inventory(closure), { code: 'ENOENT' });
	} finally {
		await rm(closure, { recursive: true, force: true });
	}
});

test('inventories shipped native SBOMs without duplicating packages or inheriting third-party terms', async () => {
	const closure = await mkdtemp(path.join(os.tmpdir(), 'n8n-license-test-'));
	try {
		const dir = path.join(closure, 'node_modules/.pnpm/native@1.0.0/node_modules/native');
		await mkdir(dir, { recursive: true });
		const pkg = componentFor({ name: 'native', version: '1.0.0', license: 'MIT' });
		await writeFile(
			path.join(dir, 'sbom.cdx.json'),
			JSON.stringify({
				metadata: { component: pkg },
				components: [
					{
						type: 'library',
						name: 'native-local',
						version: '1.0.0',
						purl: 'pkg:cargo/native-local@1.0.0',
						properties: [{ name: 'cdx:rust:source', value: 'local' }],
					},
					{
						type: 'library',
						name: 'third-party',
						version: '2.0.0',
						purl: 'pkg:cargo/third-party@2.0.0',
						licenses: [{ license: { id: 'Apache-2.0' } }],
					},
					{ type: 'file', name: 'native.node' },
				],
			}),
		);
		const result = await runtimeSbom([pkg], closure);
		assert.equal(result.nestedSbomFiles, 1);
		assert.equal(result.mergedComponents, 2);
		assert.equal(result.sbom.components.length, 3);
		assert.deepEqual(result.sbom.components[1].licenses, pkg.licenses);
		assert.equal(result.sbom.components[2].licenses[0].license.id, 'Apache-2.0');
		const rendered = await renderSbom(result.sbom, {}, { skipFirstParty: () => false });
		assert.equal(rendered.summary.externalComponents, 3);
		assert.match(rendered.markdown, /third-party 2\.0\.0/);
	} finally {
		await rm(closure, { recursive: true, force: true });
	}
});
