import type { WebFile } from "@lemma/contracts";
import type { Plugin } from "@lemma/core";
import type { LocalPlugin } from "@lemma/composition";
import { errorMessage } from "@lemma/contracts";
import { extractCandidates } from "../model/candidates.ts";

interface LoadedFiles {
  readonly plugins: readonly LocalPlugin[];
  /** Files that failed to load or export no plugin, each naming the file. */
  readonly problems: readonly string[];
  /**
   * A file failed in a way the next load may not: its import threw (the host restarting, a dropped connection), or its
   * classes could not be fetched. The next load tries it again; one that loaded, or exports no plugin, is kept.
   */
  readonly retry: boolean;
}

/** A script's import, by its URL: kept once it has loaded, dropped when it threw so the next load imports it again. */
type ScriptLoad = { readonly _tag: "Loading"; readonly loaded: Promise<LoadedFiles> } | { readonly _tag: "Loaded"; readonly loaded: LoadedFiles };

const isPlugin = (value: unknown): value is Plugin =>
  typeof value === "object" && value !== null && typeof (value as Plugin).id === "string" && typeof (value as Plugin).layer === "function";

/**
 * Loads the web halves and stylesheets the host lists into the page. A web
 * half (a script) is an ES module whose
 * default export is a plugin, or a function that receives
 * `api` (`ui/api.ts`: `defineWebPlugin`, Effect UI's views, the page's atoms,
 * the contracts, and the bundled plugins) and returns one; it runs with the page's permissions
 * and token. It must be the plugin its file is named for (`WebFile.plugin`):
 * the host knows a web half's id by that, without running it. A stylesheet
 * is linked after the app's own, so it can override any `--` token; a
 * plugin's is linked only while that plugin runs. File URLs change when a
 * file does, so an edited file is imported again.
 *
 * A script's Tailwind classes work as the app's own do: while any script is
 * loaded, the page compiles the app's classes and the scripts' into one sheet
 * of utilities (`ui/utilities.ts`), and drops it when none is.
 */
export function createFileLoader(token: string | undefined, api: () => Promise<unknown>) {
  // In a web file's path (`/api/web/t/<token>/…`), so a module it imports by a relative path carries it too.
  const withToken = (url: string) =>
    token === undefined
      ? url
      : url.startsWith("/api/web/")
        ? `/api/web/t/${encodeURIComponent(token)}/${url.slice("/api/web/".length)}`
        : `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
  const links = new Map<string, HTMLLinkElement>();
  // By URL: an unchanged file keeps the same plugin definitions, which the kernel leaves running on reload.
  const scripts = new Map<string, ScriptLoad>();
  /** How many times each URL's import has thrown: a retry imports it under a new address, which no cache has failed. */
  const failures = new Map<string, number>();
  const candidates = new Map<string, Promise<readonly string[]>>();
  let utilities: HTMLStyleElement | undefined;
  // The latest load's sheet wins over an earlier one still compiling.
  let generation = 0;

  /** A script's class names, kept once fetched; a fetch that fails is dropped, so the next load fetches again. */
  const candidatesOf = (file: WebFile) => {
    let found = candidates.get(file.url);
    if (found === undefined) {
      found = fetch(withToken(file.url)).then(async (response) => {
        if (!response.ok) throw new Error(`${file.name}: ${response.status} ${response.statusText}`);
        return extractCandidates(await response.text());
      });
      const fetched = found;
      candidates.set(file.url, fetched);
      fetched.catch(() => {
        if (candidates.get(file.url) === fetched) candidates.delete(file.url);
      });
    }
    return found;
  };

  /** Compiles the utilities the scripts use, with the app's own; a problem when that fails. */
  const syncUtilities = async (files: readonly WebFile[]): Promise<{ readonly problems: readonly string[]; readonly retry: boolean }> => {
    const current = ++generation;
    const scriptFiles = files.filter((file) => file.kind === "script");
    if (scriptFiles.length === 0) {
      utilities?.remove();
      utilities = undefined;
      return { problems: [], retry: false };
    }
    let used: readonly string[];
    try {
      used = (await Promise.all(scriptFiles.map(candidatesOf))).flat();
    } catch (error) {
      return { problems: [`Web halves' Tailwind classes: cannot fetch a script: ${errorMessage(error)}`], retry: true };
    }
    try {
      const css = await (await import("./utilities.ts")).compileUtilities(used);
      if (current !== generation) return { problems: [], retry: false };
      if (utilities === undefined) {
        utilities = document.createElement("style");
        utilities.dataset.lemmaUtilities = "";
        document.head.append(utilities);
      }
      utilities.textContent = css;
      return { problems: [], retry: false };
    } catch (error) {
      return { problems: [`Web halves' Tailwind classes: cannot compile: ${errorMessage(error)}`], retry: false };
    }
  };

  /**
   * Links the stylesheets of `files` that apply, and unlinks the rest: one of a plugin (a package's `lemma.styles`,
   * `WebFile.plugin`) while `runs` says that plugin runs, and one of no plugin (`theme.css`) always.
   */
  const syncStyles = (files: readonly WebFile[], runs: (pluginId: string) => boolean) => {
    const wanted = new Set(files.filter((file) => file.kind === "style" && (file.plugin === undefined || runs(file.plugin))).map((file) => file.url));
    for (const [url, link] of links) {
      if (wanted.has(url)) continue;
      link.remove();
      links.delete(url);
    }
    for (const url of wanted) {
      if (links.has(url)) continue;
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = withToken(url);
      link.dataset.lemmaUi = "";
      document.head.append(link);
      links.set(url, link);
    }
  };

  const importScript = async (file: WebFile): Promise<LoadedFiles> => {
    const where = `${file.source === "user" ? "~/.lemma/plugins" : ".lemma/plugins"}/${file.name}`;
    const failed = failures.get(file.url) ?? 0;
    const url = failed === 0 ? file.url : `${file.url}${file.url.includes("?") ? "&" : "?"}attempt=${failed}`;
    let module: { default?: unknown };
    try {
      module = await import(/* @vite-ignore */ withToken(url));
    } catch (error) {
      failures.set(file.url, failed + 1);
      return { plugins: [], problems: [`${where}: cannot load: ${errorMessage(error)}`], retry: true };
    }
    try {
      const made =
        typeof module.default === "function" && !isPlugin(module.default) ? (module.default as (api: unknown) => unknown)(await api()) : module.default;
      if (!isPlugin(made)) {
        return {
          plugins: [],
          problems: [`${where}: its default export is no plugin; export defineWebPlugin({ … }), or a function of the api returning one`],
          retry: false,
        };
      }
      // Named for another plugin, the host would take its row for this file's, and this plugin's for a typo.
      if (file.plugin !== undefined && made.id !== file.plugin) {
        return {
          plugins: [],
          problems: [`${where}: defines "${made.id}", but a web half is the plugin its file is named for: give it the id "${file.plugin}", or rename the file`],
          retry: false,
        };
      }
      return { plugins: [{ plugin: made, source: file.source }], problems: [], retry: false };
    } catch (error) {
      // Its default export, a function of the api, threw: the file is at fault until it changes.
      return { plugins: [], problems: [`${where}: cannot load: ${errorMessage(error)}`], retry: false };
    }
  };

  const scriptOf = (file: WebFile): Promise<LoadedFiles> | LoadedFiles => {
    const found = scripts.get(file.url);
    if (found !== undefined) return found.loaded;
    const loaded = importScript(file);
    scripts.set(file.url, { _tag: "Loading", loaded });
    void loaded.then((done) => {
      if (scripts.get(file.url)?.loaded !== loaded) return;
      if (done.retry) scripts.delete(file.url);
      else scripts.set(file.url, { _tag: "Loaded", loaded: done });
    });
    return loaded;
  };

  /**
   * Forgets what is kept of a URL `files` no longer lists: an edited file is listed under a new URL. Loads run one at a
   * time, so none is under way for a URL dropped. The browser keeps a module it imported regardless.
   */
  const forget = (files: readonly WebFile[]) => {
    const listed = new Set(files.map((file) => file.url));
    for (const kept of [scripts, failures, candidates]) for (const url of kept.keys()) if (!listed.has(url)) kept.delete(url);
  };

  return {
    /** Imports the scripts of `files`, and compiles their utilities: what a plan is made from, before it runs. */
    load: async (files: readonly WebFile[]): Promise<LoadedFiles> => {
      forget(files);
      const compiled = syncUtilities(files);
      const loaded = await Promise.all(files.filter((file) => file.kind === "script").map(scriptOf));
      const utilitiesDone = await compiled;
      return {
        plugins: loaded.flatMap((entry) => entry.plugins),
        problems: [...loaded.flatMap((entry) => entry.problems), ...utilitiesDone.problems],
        retry: utilitiesDone.retry || loaded.some((entry) => entry.retry),
      };
    },
    /** Links the stylesheets that apply (`syncStyles`), once the plan they go with runs: a plan refused restyles nothing. */
    styles: syncStyles,
  };
}
