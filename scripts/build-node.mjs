import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
};

await build({ ...common, entryPoints: ['server/index.ts'], outfile: 'dist-node/server.js' });
await build({ ...common, entryPoints: ['mcp/index.ts'], outfile: 'dist-node/mcp.js' });
await build({ ...common, entryPoints: ['cli/index.ts'], outfile: 'dist-node/cli.js' });
console.log('built dist-node/server.js, mcp.js and cli.js');
