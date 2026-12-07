/// <reference types="vite/client" />
export {};

declare module "undici-types" {
  interface BodyMixin {
    readonly json: () => Promise<any>;
  }
}

declare global {
  interface ImportMeta {
    readonly env?: Record<string, string | boolean | undefined>;
  }
  interface Body {
    json(): Promise<any>;
  }
  interface Window {
    Vosk?: {
      Model: new (url: string, level: number) => {
        on: (e: string, cb: (v: { result?: boolean }) => void) => void;
        KaldiRecognizer: new (rate: number) => {
          setWords: (b: boolean) => void;
          acceptWaveformFloat: (f: Float32Array, rate: number) => void;
          retrieveFinalResult: () => void;
          remove: () => void;
          on: (e: string, cb: (v: { result?: { text?: string; result?: { word: string; conf?: number }[] } }) => void) => void;
        };
      };
    };
    sampleModel?: {
      on: (e: string, cb: (v: { result?: boolean }) => void) => void;
      KaldiRecognizer: new (rate: number) => {
        setWords: (b: boolean) => void;
        acceptWaveformFloat: (f: Float32Array, rate: number) => void;
        retrieveFinalResult: () => void;
        remove: () => void;
        on: (e: string, cb: (v: { result?: { text?: string; result?: { word: string; conf?: number }[] } }) => void) => void;
      };
    };
    desktopApi?: any;
  }
}
