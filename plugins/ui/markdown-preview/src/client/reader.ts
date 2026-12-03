export type ViewMode = 'preview' | 'source';

/** One state per live tab, independent of which file its siblings show. */
export class ReaderState {
  private mode: ViewMode = 'preview';
  private readonly listeners = new Set<() => void>();
  private readonly offsets: Record<ViewMode, number> = { preview: 0, source: 0 };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getMode = (): ViewMode => this.mode;

  toggle(): void {
    this.mode = this.mode === 'preview' ? 'source' : 'preview';
    for (const listener of this.listeners) listener();
  }

  offset(mode: ViewMode): number { return this.offsets[mode]; }

  remember(mode: ViewMode, top: number): void {
    if (Number.isFinite(top) && top >= 0) this.offsets[mode] = top;
  }
}

export function tabReaders(): (signal: AbortSignal) => ReaderState {
  const tabs = new WeakMap<AbortSignal, ReaderState>();
  return (signal) => {
    let reader = tabs.get(signal);
    if (reader === undefined) {
      reader = new ReaderState();
      tabs.set(signal, reader);
    }
    return reader;
  };
}
