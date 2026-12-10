import fs from 'node:fs';
const npm=JSON.parse(fs.readFileSync('package-lock.json','utf8'));
let yaml=fs.readFileSync('pnpm-lock.yaml','utf8');
if(!yaml.includes('      prosemirror-inputrules:'))yaml=yaml.replace('      react:\n','      prosemirror-inputrules:\n        specifier: 1.7.0\n        version: 1.7.0\n      react:\n');
const names=['prosemirror-inputrules','prosemirror-state','prosemirror-transform','prosemirror-model','prosemirror-view','orderedmap'];
const packages=names.map(name=>{const p=npm.packages['node_modules/'+name];return `  ${name}@${p.version}:\n    resolution: {integrity: ${p.integrity}}\n`;}).join('\n');
const snapshots=names.map(name=>{const p=npm.packages['node_modules/'+name];const deps=Object.keys(p.dependencies??{}).map(dep=>`      ${dep}: ${npm.packages['node_modules/'+dep].version}`).join('\n');return `  ${name}@${p.version}:${deps?'\n    dependencies:\n'+deps:' {}'}\n`;}).join('\n');
yaml=yaml.replace('packages:\n','packages:\n\n'+packages).replace('snapshots:\n','snapshots:\n\n'+snapshots);
fs.writeFileSync('pnpm-lock.yaml',yaml);
// Keep the original package registry integrity/version, only the new dependency
// and its missing transitive graph are inserted; unrelated stale importers remain.
