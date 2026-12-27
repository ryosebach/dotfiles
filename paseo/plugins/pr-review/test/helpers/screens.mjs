/**
 * Runs the hooks of the plugin's screens (client/queries.ts, client/front.ts and client/list-cursor.ts)
 * without the app: this file stands in for React, for Paseo's side of the hooks and for the React half
 * of TanStack Query, and keeps the other half, which decides what is read and when, as it is. Import
 * it before the client's modules.
 *
 * A screen is a function that calls hooks, as a component does. The daemon answers each call at once
 * from `answers`, and `calls` says what it was asked: the method, and the pull request's number.
 */
import { registerHooks } from "node:module";
import { QueryClient, QueryObserver, environmentManager, focusManager } from "@tanstack/query-core";

const STANDS_IN = new Set(["react", "react-native", "@getpaseo/plugin/client", "@getpaseo/plugin/client/ui", "@tanstack/react-query"]);
registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromClient = context.parentURL?.includes("/client/") && !context.parentURL.includes("/node_modules/");
    // parts.tsx draws, which Node cannot load; its errorText is below.
    if (fromClient && (STANDS_IN.has(specifier) || specifier === "./parts")) return { url: import.meta.url, format: "module", shortCircuit: true };
    const found = nextResolve(specifier, context);
    // What is loaded as on a phone asks a web.ts of its own.
    return fromClient && specifier === "./web" && context.parentURL.includes(ON_A_PHONE) ? { ...found, url: found.url + ON_A_PHONE } : found;
  },
});
const ON_A_PHONE = "?phone";
export const Platform = { OS: "web", select: (values) => values[Platform.OS] ?? values.default };
/** Loads a file of the client's as the phone app does, off the web. */
export async function loadOnAPhone(name) {
  Platform.OS = "ios";
  try {
    return await import(`../../client/${name}${ON_A_PHONE}`);
  } finally {
    Platform.OS = "web";
  }
}
// Without a window the library takes itself for a server, which keeps no timers.
environmentManager.setIsServer(() => false);

export const client = new QueryClient();
client.mount();
export const calls = [];
export const answers = {};
/** Empties the record, and gives what was in it: "pr.detail 1", or "prs.list". */
export const taken = () => calls.splice(0).map(({ method, input }) => (input.number === undefined ? method : `${method} ${input.number}`)).sort();
/** Lets the answers on their way arrive. */
export const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};
/** What the library hears when the user leaves the window, and comes back to it. */
export async function leaveAndReturn() {
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await settle();
}

let drawing = null;
const slot = (first) => {
  const at = drawing.next;
  drawing.next += 1;
  if (!(at in drawing.slots)) drawing.slots[at] = first();
  return drawing.slots[at];
};
/**
 * Puts a screen up. `inFront` is what Paseo says of it: a screen's scopes come a moment after its
 * first draw, and are gone while another screen is in front.
 */
export const open = (hooks, options) => openAtOnce([hooks, options])[0];
/** Puts several up in one go, as the app does with those that were open when the plugin is loaded again. */
export function openAtOnce(...screens) {
  const opened = screens.map(([hooks, { inFront = true } = {}]) => made(hooks, inFront));
  for (const { draw } of opened) draw();
  for (const { screen } of opened) screen.effects.forEach((effect) => effect());
  for (const { screen, draw } of opened) {
    screen.scoped = true;
    draw();
  }
  return opened.map(({ screen, draw }) => ({
    get result() {
      return draw();
    },
    /** Another screen comes in front of it, or it is in front again. */
    async put(place) {
      screen.inFront = place === "in front";
      draw();
      await settle();
    },
    close: () => screen.slots.forEach((each) => each.close?.()),
  }));
}
function made(hooks, inFront) {
  const screen = { slots: [], next: 0, values: new Map(), effects: [], layout: [], scoped: false, inFront, result: null };
  const draw = () => {
    screen.busy = true;
    do {
      do {
        screen.again = false;
        screen.next = 0;
        screen.layout = [];
        const outer = drawing;
        drawing = screen;
        screen.result = hooks();
        drawing = outer;
      } while (screen.again);
      for (const run of screen.layout) run();
    } while (screen.again);
    screen.busy = false;
    return screen.result;
  };
  screen.draw = draw;
  return { screen, draw };
}

export const createContext = (value) => {
  const context = { value };
  context.Provider = context;
  return context;
};
/** What `<Context.Provider value>` does, for the hooks a screen calls after it. */
export const provide = (context, value) => drawing.values.set(context, value);
export const useContext = (context) => (drawing.values.has(context) ? drawing.values.get(context) : context.value);
export const useCallback = (callback) => callback;
const given = (value, ...from) => (typeof value === "function" ? value(...from) : value);
export const useState = (initial) => {
  const screen = drawing;
  const state = slot(() => ({ value: given(initial) }));
  const set = (next) => {
    const value = given(next, state.value);
    if (Object.is(state.value, value)) return;
    state.value = value;
    if (screen.busy) screen.again = true;
    else screen.draw();
  };
  return [state.value, set];
};
export const useRef = (initial) => slot(() => ({ current: initial }));
export const useSyncExternalStore = (subscribe, snapshot) => {
  const screen = drawing;
  slot(() => ({ close: subscribe(() => screen.draw()) }));
  return snapshot();
};

/** Once, after the first draw, which is all the hooks here ask for. */
export const useEffect = (effect) => void slot(() => ({ effect: drawing.effects.push(effect) }));
/** After each draw that changes what it goes by. */
export const useLayoutEffect = (effect, goesBy) => {
  const held = slot(() => ({ close: () => held.stop?.() }));
  if (held.goesBy?.every((each, at) => Object.is(each, goesBy[at]))) return;
  drawing.layout.push(() => {
    held.stop?.();
    held.goesBy = goesBy;
    held.stop = effect();
  });
};

export const useActionScope = () => (drawing.scoped && drawing.inFront ? {} : null);
export const useRpc = (contract) => (input) => {
  calls.push({ method: contract.name, input });
  return Promise.resolve(answers[contract.name] ?? {});
};
export const useToast = () => ({ show() {}, error() {} });
export const errorText = (error) => String(error);

export const useQueryClient = () => client;
export const useMutation = () => ({});
export const useQuery = (options) => {
  const { observer } = slot(() => {
    const made = new QueryObserver(client, options);
    return { observer: made, close: made.subscribe(() => undefined) };
  });
  observer.setOptions(options);
  return observer.getCurrentResult();
};
