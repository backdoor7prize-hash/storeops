import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve('public');
const distDir = path.resolve('dist');

fs.rmSync(distDir, { recursive: true, force: true });
fs.cpSync(srcDir, distDir, { recursive: true });
console.log('Built StoreOps static bundle from public/ into dist/.');
