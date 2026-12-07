export {};

type TestQueryList<E> = Iterable<E> & {
  readonly length: number;
  readonly [index: number]: E;
  item(index: number): E | null;
  forEach(callback: (value: E, index: number, parent: TestQueryList<E>) => void, thisArg?: unknown): void;
};

type AnyElement = globalThis.HTMLElement & {
  textContent: string;
  [key: string]: any;
};

declare module "happy-dom/lib/nodes/document/Document.js" {
  export default interface Document {
    readonly activeElement: AnyElement | null;
    querySelector<E = AnyElement>(selector: string): E | null;
    querySelectorAll<E = AnyElement>(selector: string): TestQueryList<E>;
    addEventListener(type: string, listener: any, options?: any): void;
    removeEventListener(type: string, listener: any, options?: any): void;
    dispatchEvent(event: any): boolean;
  }
}

declare module "happy-dom/lib/nodes/element/Element.js" {
  export default interface Element {
    hidden: boolean;
    focus(): void;
    click(): void;
    querySelector<E = AnyElement>(selector: string): E | null;
    querySelectorAll<E = AnyElement>(selector: string): TestQueryList<E>;
    addEventListener(type: string, listener: any, options?: any): void;
    removeEventListener(type: string, listener: any, options?: any): void;
    dispatchEvent(event: any): boolean;
  }
}

declare module "happy-dom/lib/nodes/shadow-root/ShadowRoot.js" {
  export default interface ShadowRoot {
    querySelector<E = AnyElement>(selector: string): E | null;
    querySelectorAll<E = AnyElement>(selector: string): TestQueryList<E>;
    dispatchEvent(event: any): boolean;
  }
}

declare module "happy-dom/lib/nodes/document-fragment/DocumentFragment.js" {
  export default interface DocumentFragment {
    querySelector<E = AnyElement>(selector: string): E | null;
    querySelectorAll<E = AnyElement>(selector: string): TestQueryList<E>;
    dispatchEvent(event: any): boolean;
  }
}

declare module "happy-dom/lib/event/EventTarget.js" {
  export default class EventTarget {
    addEventListener(type: string, listener: any, options?: any): void;
    removeEventListener(type: string, listener: any, options?: any): void;
    dispatchEvent(event: any): boolean;
  }
}

declare module "happy-dom/lib/window/BrowserWindow.js" {
  export default interface BrowserWindow {
    confirm?(message?: string): boolean;
    addEventListener(type: string, listener: any, options?: any): void;
    removeEventListener(type: string, listener: any, options?: any): void;
    dispatchEvent(event: any): boolean;
  }
}

declare module "react" {
  export function createElement<P extends object>(
    type: ((props: P) => any) | ((props?: P) => any) | ComponentClass<P> | string,
    props?: (Attributes & Omit<P, "children"> & { children?: ReactNode }) | null,
    ...children: ReactNode[]
  ): ReactElement<P>;
}

declare module "*dev-server.mjs" {
  export const isRuntimeBuildFile: (filePath: string) => boolean;
  export const startDevServer: (...args: any[]) => Promise<any>;
}

declare module "react-dom/client" {
  export function createRoot(container: any, options?: RootOptions): Root;
}

declare global {
  interface Body {
    json(): Promise<any>;
  }
  interface EventTarget {
    dispatchEvent(event: any): boolean;
  }
}
