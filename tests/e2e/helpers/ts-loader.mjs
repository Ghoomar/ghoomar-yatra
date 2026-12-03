import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { WORKSPACE_ROOT } from './env.mjs';

const nativeRequire = createRequire(import.meta.url);
const globalModuleCache = new Map();

const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.json'];

function resolveFileCandidate(basePath) {
  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return basePath;
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    const withExt = basePath + ext;
    if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
      return withExt;
    }
  }
  if (fs.existsSync(basePath) && fs.statSync(basePath).isDirectory()) {
    for (const ext of RESOLVE_EXTENSIONS) {
      const indexFile = path.join(basePath, 'index' + ext);
      if (fs.existsSync(indexFile) && fs.statSync(indexFile).isFile()) {
        return indexFile;
      }
    }
  }
  return null;
}

function resolveImportTarget(specifier, fromFile) {
  if (specifier.startsWith('@/')) {
    const candidate = path.join(WORKSPACE_ROOT, 'src', specifier.slice(2));
    const resolved = resolveFileCandidate(candidate);
    if (!resolved) {
      throw new Error(`Unable to resolve alias import "${specifier}" from ${fromFile}`);
    }
    return resolved;
  }
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const candidate = path.resolve(path.dirname(fromFile), specifier);
    const resolved = resolveFileCandidate(candidate);
    if (!resolved) {
      throw new Error(`Unable to resolve relative import "${specifier}" from ${fromFile}`);
    }
    return resolved;
  }
  return null;
}

/**
 * Loads a TypeScript / JSON / JS module from the workspace using installed typescript@5.x + vm.
 * Resolves `@/*` -> `src/*` and relative imports cleanly.
 */
export function loadTsModule(targetPath, options = {}) {
  const { mocks = null, fresh = false } = options;
  const cache = mocks || fresh ? new Map() : globalModuleCache;

  const absoluteInput = path.isAbsolute(targetPath)
    ? targetPath
    : path.resolve(WORKSPACE_ROOT, targetPath);

  const entryFile = resolveFileCandidate(absoluteInput);
  if (!entryFile) {
    const err = new Error(`Module not found: ${targetPath} (resolved: ${absoluteInput})`);
    err.code = 'ENOENT';
    throw err;
  }

  function loadInternal(filePath) {
    const normalizedPath = path.resolve(filePath);
    if (cache.has(normalizedPath)) {
      return cache.get(normalizedPath).exports;
    }

    if (normalizedPath.endsWith('.json')) {
      const jsonData = JSON.parse(fs.readFileSync(normalizedPath, 'utf8'));
      const mod = { exports: jsonData };
      cache.set(normalizedPath, mod);
      return mod.exports;
    }

    const source = fs.readFileSync(normalizedPath, 'utf8');
    const transpiled = ts.transpileModule(source, {
      fileName: normalizedPath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
        resolveJsonModule: true,
        isolatedModules: true,
      },
      reportDiagnostics: false,
    });

    const moduleObj = { exports: {} };
    cache.set(normalizedPath, moduleObj);

    const localRequire = (specifier) => {
      if (mocks && Object.prototype.hasOwnProperty.call(mocks, specifier)) {
        return mocks[specifier];
      }
      if (
        specifier.startsWith('@/') ||
        specifier.startsWith('./') ||
        specifier.startsWith('../')
      ) {
        const resolvedTarget = resolveImportTarget(specifier, normalizedPath);
        return loadInternal(resolvedTarget);
      }
      return nativeRequire(specifier);
    };

    const wrapper = `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`;
    const fn = vm.runInThisContext(wrapper, { filename: normalizedPath });
    fn(moduleObj.exports, localRequire, moduleObj, normalizedPath, path.dirname(normalizedPath));

    return moduleObj.exports;
  }

  return loadInternal(entryFile);
}

export function clearTsLoaderCache() {
  globalModuleCache.clear();
}

export function workspaceModuleExists(targetPath) {
  const absoluteInput = path.isAbsolute(targetPath)
    ? targetPath
    : path.resolve(WORKSPACE_ROOT, targetPath);
  return resolveFileCandidate(absoluteInput) !== null;
}
