import { mkdir,copyFile,readdir } from 'node:fs/promises';
await mkdir('public',{recursive:true});
for(const name of await readdir('web')) await copyFile(`web/${name}`,`public/${name==='index.html'?'workspace.html':name}`);
