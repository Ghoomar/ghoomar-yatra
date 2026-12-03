import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');
export const DEFAULT_ENV_PATH = path.join(WORKSPACE_ROOT, '.env.local');

let cachedEnv = null;
let cachedEnvPath = null;

function stripWrappingQuotes(value) {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * Parses a dotenv-style file safely without ever logging or exposing secret values.
 */
export function loadEnvLocal(options = {}) {
  const envPath = options.path ? path.resolve(options.path) : DEFAULT_ENV_PATH;
  const forceReload = options.reload === true;

  if (!forceReload && cachedEnv && cachedEnvPath === envPath) {
    return { ...cachedEnv };
  }

  const parsed = {};
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const cleaned = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
      const eqIdx = cleaned.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      const rawVal = cleaned.slice(eqIdx + 1).trim();
      parsed[key] = stripWrappingQuotes(rawVal);
    }
  }

  cachedEnv = parsed;
  cachedEnvPath = envPath;
  return { ...parsed };
}

/**
 * Returns the value of a required environment variable from process.env or .env.local.
 * Throws a safe error containing only the variable name if missing or empty.
 */
export function getRequiredEnv(name, options = {}) {
  const fromProcess = process.env[name];
  if (typeof fromProcess === 'string' && fromProcess.trim().length > 0) {
    return fromProcess.trim();
  }

  const parsed = loadEnvLocal(options);
  const fromFile = parsed[name];
  if (typeof fromFile === 'string' && fromFile.trim().length > 0) {
    return fromFile.trim();
  }

  throw new Error(`Missing required environment variable: ${name}`);
}

/**
 * Checks whether an environment variable is configured (non-empty) without exposing its value.
 */
export function hasEnv(name, options = {}) {
  if (typeof process.env[name] === 'string' && process.env[name].trim().length > 0) {
    return true;
  }
  const parsed = loadEnvLocal(options);
  return typeof parsed[name] === 'string' && parsed[name].trim().length > 0;
}

/**
 * Returns only the sorted list of variable names present in .env.local (never values).
 */
export function getEnvVarNames(options = {}) {
  const parsed = loadEnvLocal(options);
  return Object.keys(parsed).sort();
}
