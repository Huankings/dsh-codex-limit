import { build } from 'esbuild'
await build({
  entryPoints: ['src/host.js'],
  outfile: 'lib/host.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
})
await build({
  entryPoints: ['src/client.jsx'],
  outfile: 'lib/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'chrome124',
  external: ['react', 'react-dom'],
  loader: { '.css': 'text' },
  banner: {
    js: "window.__ModuleLoader__.load({id:'dsh-codex-limit',factory:function(require){var module={exports:{}}; var exports=module.exports;",
  },
  footer: { js: 'return module.exports; }});' },
})
