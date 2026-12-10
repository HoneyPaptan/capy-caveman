// Test-only stand-in for the real @capy/plugin-sdk. The published SDK is not
// installable outside Capy, so the harness links this copy into node_modules to
// import hooks.js unchanged. definePlugin is the identity function by contract.
export function definePlugin(plugin) {
  return plugin;
}

export function beforeToolHook(spec) {
  return spec;
}

export function afterToolHook(spec) {
  return spec;
}

export function sessionStartHook(spec) {
  return spec;
}
