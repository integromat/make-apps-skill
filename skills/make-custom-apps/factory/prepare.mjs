#!/usr/bin/env node
// Stage the bundled compiler and the skill's pinned editor schemas. No install or network here.
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const factory = dirname(fileURLToPath(import.meta.url));
const skill = dirname(factory);

export function prepare(destination) {
  const parent = realpathSync(dirname(resolve(destination)));
  const target = join(parent, basename(resolve(destination)));
  const outside = relative(skill, target);
  if (!outside.startsWith('..' + sep) || lstatSync(target, { throwIfNoEntry: false })) {
    throw Error('Choose a new working directory outside the skill.');
  }
  mkdirSync(target, { mode: 0o700 });
  try {
    for (const dir of ['factory', 'references']) {
      const source = join(skill, dir);
      cpSync(source, join(target, dir), {
        recursive: true,
        filter(path) {
          if (lstatSync(path).isSymbolicLink()) throw Error('Unexpected symlink in the skill.');
          return !['node_modules', '__pycache__', 'dist', 'build'].includes(basename(path)) &&
            !basename(path).startsWith('.');
        },
      });
    }
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  return join(target, 'factory');
}

if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  if (process.argv.length !== 3) {
    console.error('Usage: node factory/prepare.mjs <new-working-directory>');
    process.exitCode = 1;
  } else {
    try {
      console.log(prepare(process.argv[2]));
    } catch {
      console.error('Cannot prepare the factory. Choose a new directory outside the skill with an existing parent.');
      process.exitCode = 1;
    }
  }
}
