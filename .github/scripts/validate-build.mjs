import { lstat, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import lock from '../../package-lock.json' with { type: 'json' };
import {
  audiencePattern,
  productionTarget,
  issuerPattern,
  previewWorkerName,
  previewDatabaseId,
} from '../../hosting-targets.ts';

function requireOutput(condition, description) {
  if (!condition) throw new Error(`Invalid Cloudflare Build Output: ${description}`);
}

async function entries(directory) {
  requireOutput((await lstat(directory)).isDirectory(), 'expected a real directory');
  const children = await readdir(directory, { withFileTypes: true });
  for (const child of children) {
    requireOutput(
      (child.name === '.cloudflare' || /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(child.name)) &&
        (child.isFile() || child.isDirectory()),
      'unsupported path or file type'
    );
  }
  return children;
}

async function expectLayout(directory, files, directories) {
  const children = await entries(directory);
  requireOutput(
    isDeepStrictEqual(
      children
        .filter((child) => child.isFile())
        .map(({ name }) => name)
        .sort(),
      files
    ) &&
      isDeepStrictEqual(
        children
          .filter((child) => child.isDirectory())
          .map(({ name }) => name)
          .sort(),
        directories
      ),
    'unexpected files or directories'
  );
}

async function filesWithin(directory) {
  const children = await entries(directory);
  const paths = await Promise.all(
    children.map(async (child) => {
      if (child.isFile()) return [child.name];
      return (await filesWithin(join(directory, child.name))).map(
        (file) => `${child.name}/${file}`
      );
    })
  );
  return paths.flat();
}

export async function validateBuildOutput(directory, target, { isolated = true } = {}) {
  const cloudflare = join(directory, '.cloudflare');
  const output = join(cloudflare, 'output');
  const version = join(output, 'v1');
  const workers = join(version, 'workers');
  const worker = join(workers, 'default');
  if (isolated) {
    await expectLayout(directory, [], ['.cloudflare']);
    await expectLayout(cloudflare, [], ['output']);
  }
  await expectLayout(output, [], ['v1']);
  await expectLayout(version, ['config.json'], ['workers']);
  await expectLayout(workers, [], ['default']);
  await expectLayout(worker, ['worker.config.json'], ['assets', 'bundle']);

  const root = JSON.parse(await readFile(join(version, 'config.json'), 'utf8'));
  requireOutput(
    isDeepStrictEqual(root, {
      producer: {
        name: '@cloudflare/vite-plugin',
        version: lock.packages['node_modules/@cloudflare/vite-plugin'].version,
      },
      buildContext: { isPreview: target.preview, mode: target.mode },
    }),
    'unexpected root metadata or build context'
  );

  const { manifest, ...config } = JSON.parse(
    await readFile(join(worker, 'worker.config.json'), 'utf8')
  );
  requireOutput(
    isDeepStrictEqual(config, {
      name: target.worker,
      compatibilityDate: '2026-11-30',
      workersDev: !target.preview,
      previewUrls: target.preview,
      assets: { runWorkerFirst: ['/api/*'] },
      env: target.env ?? {
        DB: { type: 'd1', id: previewDatabaseId },
        ACCESS_ISSUER: { type: 'text', value: target.issuer },
        ACCESS_AUDIENCE: { type: 'text', value: target.audience },
      },
    }),
    'unexpected Worker target, routing, Access settings, bindings or class exports'
  );

  const bundle = await filesWithin(join(worker, 'bundle'));
  const moduleTypes = Object.fromEntries(
    bundle.map((file) => [file, { type: file.endsWith('.map') ? 'sourcemap' : 'esm' }])
  );
  requireOutput(
    bundle.every((file) => /\.(?:m?js|map)$/.test(file)),
    'unexpected Worker module'
  );
  requireOutput(
    manifest &&
      typeof manifest.mainModule === 'string' &&
      Object.hasOwn(moduleTypes, manifest.mainModule) &&
      moduleTypes[manifest.mainModule].type === 'esm' &&
      isDeepStrictEqual(manifest, {
        type: manifest.type,
        mainModule: manifest.mainModule,
        modules: manifest.type === 'partial' ? {} : moduleTypes,
      }) &&
      (manifest.type === 'partial' || manifest.type === 'complete'),
    'manifest entries must name checked Worker modules'
  );

  const assets = await filesWithin(join(worker, 'assets'));
  const required = ['index.html', 'manifest.webmanifest'];
  for (const file of required) {
    requireOutput(assets.includes(file), `missing static asset ${file}`);
  }
  requireOutput(
    assets.some((file) => /^assets\/[a-zA-Z0-9_-]+\.js$/.test(file)),
    'missing JavaScript bundle'
  );
  for (const file of assets) {
    requireOutput(
      required.includes(file) ||
        /^assets\/[a-zA-Z0-9_-]+\.(?:js|css)$/.test(file) ||
        /^(?:assets\/)?[a-zA-Z0-9_-]+\.(?:svg|png|jpe?g|webp|avif|ico|woff2)$/.test(file),
      `unexpected static asset ${file}`
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [directory, environment, scope] = process.argv.slice(2);
  const preview = environment === 'preview';
  requireOutput(
    directory && (preview || environment === 'production'),
    'expected a directory and target'
  );
  const { ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience } = process.env;
  requireOutput(
    issuerPattern.test(issuer ?? '') && audiencePattern.test(audience ?? ''),
    'expected trusted Access issuer and application audience'
  );
  const target = preview
    ? { mode: 'shared-preview', preview, worker: previewWorkerName, issuer, audience }
    : productionTarget(process.env);
  await validateBuildOutput(resolve(directory), target, { isolated: scope !== 'workspace' });
}
