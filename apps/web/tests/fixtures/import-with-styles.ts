import { registerHooks } from "node:module";

// Only suppress side-effect stylesheet imports while loading the UI under test.
// Leave other modules and the process's existing hooks untouched.
export async function importWithStyles<T>(load: () => Promise<T>): Promise<T> {
  const css = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
    },
  });
  try {
    return await load();
  } finally {
    css.deregister();
  }
}
