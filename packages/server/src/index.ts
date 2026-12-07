export { buildApp, type AppOptions } from './app.js';
export { startServer, type RunningServer, type StartOptions } from './start.js';
export { findRunningServer, readRuntime, type RuntimeInfo } from './runtime.js';
export { Hub } from './ws/hub.js';
export { VERSION } from '@logicboard/core';
export type { HostedServer, HostedServerOptions } from './serve.js';
import type { HostedServer, HostedServerOptions } from './serve.js';

/** The account server. Loaded on demand, so local mode never loads node:sqlite (Node 22.5+). */
export async function startHosted(opts: HostedServerOptions): Promise<HostedServer> {
  return (await import('./serve.js')).startHosted(opts);
}
